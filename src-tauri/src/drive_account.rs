//! One Google account for Drive sync, on this PC (spec `drive-account` phase 1; the rules are in
//! `drive_account_rules.rs`).
//!
//! Each device writes Drive sync into the hidden app folder of its own Google account, so a PC
//! signed in with another account than the phone never sees the phone's changes through Drive.
//! Here this PC:
//! - publishes its own claim (the `driveAccount` key of its `device_name` change) when its
//!   connection changed: at every sync pass start, and right after connect and disconnect;
//! - reads the other members' claims from their newest stored `device_name` change;
//! - tells Connect which account to preselect and to accept;
//! - builds the Google Drive card's view.
//!
//! Privacy: an email, an account ID, `since` or a claim never goes to `activity::log`,
//! `activity::diagnostic`, a notification or the window title. Emails show only in the app.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use crate::{
    drive_account_rules::{self as rules, Account, Claim},
    google_drive::{DriveUser, GoogleDrive},
    lan_sync::cloud,
    protocol::RecordVersion,
    sync::{ChangeKind, ChangeRecord},
    vault::UnlockedVault,
};

/// This PC's live Drive connection as a claim. A saved account whose email Google didn't report
/// ("Google account") counts as not connected: it is published that way and never compared.
pub(crate) fn desired_claim(db: &Connection) -> Claim {
    let Some(saved) = cloud::account_identity(db) else {
        return Claim::Off;
    };
    let email = saved.email.trim();
    if !rules::valid_email(email) {
        return Claim::Off;
    }
    Claim::Usable(Account { email: email.to_owned(), id: saved.id.unwrap_or_default(), since: rules::since_text(&saved.connected_at) })
}

/// The `driveAccount` object every `device_name` change of this PC carries (renames too).
pub(crate) fn desired_json(db: &Connection) -> Value {
    rules::claim_json(desired_claim(db).account())
}

/// The claim in `device`'s newest `device_name` change about itself: `Ok(None)` when there is none,
/// `Err(())` when that change can't be read here (for example a key this PC doesn't hold yet).
fn newest_claim(db: &Connection, vault_id: &str, device: &str, content_key: &[u8]) -> Result<Option<Claim>, ()> {
    let change = db
        .query_row(
            "SELECT format_version, mutation_id, occurred_at_utc, payload_ciphertext, payload_nonce, sequence, previous_hash, hash
             FROM sync_operations
             WHERE vault_id = ?1 AND entity_type = 'device_name' AND entity_id = ?2 AND device_id = ?2 AND kind = 'upsert'
             ORDER BY sequence DESC LIMIT 1",
            params![vault_id, device],
            |row| {
                Ok(ChangeRecord {
                    format_version: row.get(0)?,
                    vault_id: vault_id.to_owned(),
                    device_id: device.to_owned(),
                    sequence: row.get::<_, i64>(5)? as u64,
                    previous_hash: row.get(6)?,
                    mutation_id: row.get(1)?,
                    entity_type: "device_name".to_owned(),
                    entity_id: device.to_owned(),
                    kind: ChangeKind::Upsert,
                    base_revision: 0,
                    record_version: RecordVersion::default(),
                    occurred_at_utc: row.get(2)?,
                    payload_ciphertext: row.get(3)?,
                    payload_nonce: row.get(4)?,
                    device_signature: String::new(),
                    hash: row.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|_| ())?;
    let Some(change) = change else { return Ok(None) };
    let plaintext = zeroize::Zeroizing::new(crate::payload::decrypt(content_key, &change).map_err(|_| ())?);
    let payload: Value = serde_json::from_slice(&plaintext).map_err(|_| ())?;
    Ok(Some(rules::parse_claim(&payload)))
}

/// The sync group as the rules see it: active members only, with this PC's live connection in
/// place of its published claim. `None` when this PC is not an active member of a group with at
/// least one other active member.
struct Group {
    vault_id: String,
    manager: String,
    local: String,
    members: Vec<(String, Claim)>,
}

fn group(vault: &mut UnlockedVault) -> Option<Group> {
    if !vault.is_enrolled().ok()? {
        return None;
    }
    let verified = crate::membership::verify(&vault.stored_membership().ok()?).ok()?;
    let local = vault.local_device_id()?;
    let active: Vec<&str> = verified.members.values().filter(|member| member.active).map(|member| member.device_id.as_str()).collect();
    if !active.contains(&local.as_str()) || active.len() < 2 {
        return None;
    }
    let content_key = vault.sync_content_key().ok()??;
    let db = vault.connection();
    let members = active
        .iter()
        .map(|device| {
            let claim = if *device == local {
                desired_claim(db)
            } else {
                newest_claim(db, &verified.vault_id, device, &*content_key).ok().flatten().unwrap_or(Claim::Absent)
            };
            ((*device).to_owned(), claim)
        })
        .collect();
    Some(Group { vault_id: verified.vault_id.clone(), manager: verified.manager_device_id.clone(), local, members })
}

/// Writes this PC's claim when the published one is absent or names another account (spec 3.5).
/// Returns true when a change was written. The vault lock must be held.
pub(crate) fn publish(vault: &mut UnlockedVault) -> Result<bool, String> {
    let Some(group) = group(vault) else { return Ok(false) };
    let Some(content_key) = vault.sync_content_key().map_err(|error| error.to_string())? else { return Ok(false) };
    let db = vault.connection();
    // A newest change this PC can't read is left alone: writing again would not make it readable.
    let Ok(published) = newest_claim(db, &group.vault_id, &group.local, &*content_key) else { return Ok(false) };
    if !rules::needs_publish(&published.unwrap_or(Claim::Absent), &desired_claim(db)) {
        return Ok(false);
    }
    vault.publish_drive_account().map_err(|error| error.to_string())
}

/// [publish] where a failure must not stop the caller (a sync pass): it is noted, never with an
/// account, and tried again at the next pass.
pub(crate) fn publish_quietly(vault: &mut UnlockedVault) {
    if let Err(error) = publish(vault) {
        crate::activity::diagnostic(crate::activity::Category::Sync, "Google account for Drive sync kept for a later sync", error);
    }
}

/// What the Google Drive card shows about the group's account (`CloudStatus.driveAccount`). Other
/// devices appear by name only; the only email is the group's (or, on a managing device, its own).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    /// The group's account, as its device stores it; "" when the group has none.
    pub group_email: String,
    /// The account Connect suggests and accepts; "" when any account is accepted.
    pub expected_email: String,
    /// "none", "offer" (not connected, an account is expected), "matches" or "differs" (connected).
    pub state: &'static str,
    /// The names of the other devices whose account is not the group's.
    pub differing: Vec<String>,
    /// The managing device's name, "" when unknown.
    pub manager_name: String,
}

/// The card's view, or `None` when this PC isn't in a group with another active device (the card
/// then shows what it always did).
pub(crate) fn view(vault: &mut UnlockedVault) -> Option<View> {
    let group = group(vault)?;
    let connected = cloud::account_identity(vault.connection()).is_some();
    let found = rules::group_account(&group.manager, &group.members);
    let expected = rules::expected_account(&group.manager, &group.members, &group.local);
    let live = group.members.iter().find(|(device, _)| *device == group.local).and_then(|(_, claim)| claim.account());
    let state = match (connected, live, found) {
        (false, _, _) if expected.is_some() => "offer",
        (true, Some(live), Some((_, account))) if rules::same_account(live, account) => "matches",
        (true, Some(_), Some(_)) => "differs",
        _ => "none",
    };
    let differing = found
        .map(|(_, account)| rules::differing(&group.members, account))
        .unwrap_or_default()
        .into_iter()
        .filter(|device| *device != group.local)
        .map(|device| vault.display_name_of(device).unwrap_or_else(|| "Paired device".to_owned()))
        .collect();
    Some(View {
        group_email: found.map(|(_, account)| account.email.clone()).unwrap_or_default(),
        expected_email: expected.map(|account| account.email).unwrap_or_default(),
        state,
        differing,
        manager_name: vault.display_name_of(&group.manager).unwrap_or_default(),
    })
}

/// What Connect does on this PC: the account Google's page preselects, and the account it must be.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ConnectPlan {
    /// The only account accepted; `None` accepts any (an unpaired PC, or a group without an account).
    pub expected: Option<Account>,
    /// Preselected on Google's page: the expected account, else this PC's own saved account (a sign-in again).
    pub hint: Option<String>,
}

pub(crate) fn connect_plan(vault: &mut UnlockedVault) -> ConnectPlan {
    let expected = group(vault).and_then(|group| rules::expected_account(&group.manager, &group.members, &group.local));
    let own = desired_claim(vault.connection()).account().map(|account| account.email.clone());
    ConnectPlan { hint: expected.as_ref().map(|account| account.email.clone()).or(own), expected }
}

/// Why a sign-in was not used. `message` is for the person (it names both accounts and is shown
/// only in the app); `log` is for Activity and names none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Refusal {
    pub message: String,
    pub log: &'static str,
}

/// Spec 4.3: accepted when nothing is expected or it is the expected account. Checked before
/// anything is saved; the caller drops the refused token without revoking it (another device of
/// the person's may use the same grant).
pub(crate) fn check_sign_in(expected: Option<&Account>, user: &DriveUser) -> Result<(), Refusal> {
    let Some(expected) = expected else { return Ok(()) };
    if user.email.trim().is_empty() {
        return Err(Refusal {
            message: "Couldn't check which Google account you signed in with, so nothing changed. Try again.".to_owned(),
            log: "Google Drive not connected: the Google account couldn't be checked",
        });
    }
    let signed_in = Account { email: user.email.clone(), id: user.id.clone(), since: String::new() };
    if rules::same_account(&signed_in, expected) {
        return Ok(());
    }
    Err(Refusal {
        message: format!(
            "You signed in as {}, but your devices use {} for Google Drive sync, so nothing changed. To use another account, change it on your managing phone. If you lost it, see Managing device in Devices & sync.",
            user.email, expected.email
        ),
        log: "Google Drive not connected: a different Google account",
    })
}

/// After a successful pass with a connection saved before this update: reads Drive's account ID
/// once, saves it with the email Google reports now, and publishes the claim if it changed.
pub(crate) fn read_id_once(state: &crate::ManagedState, drive: &mut GoogleDrive) {
    let unread = |state: &crate::ManagedState| -> Option<String> {
        let mut app = state.lock().ok()?;
        let vault = app.unlocked.as_mut()?;
        cloud::account_identity(vault.connection()).filter(|saved| saved.id.is_none()).map(|saved| saved.email)
    };
    let Some(saved) = unread(state) else { return };
    // The network call runs without the vault lock.
    let Ok(user) = drive.user() else { return };
    let Ok(mut app) = state.lock() else { return };
    let Some(vault) = app.unlocked.as_mut() else { return };
    // Still the same saved connection, and still unread.
    if !cloud::account_identity(vault.connection()).is_some_and(|now| now.email == saved && now.id.is_none()) {
        return;
    }
    let email = if user.email.is_empty() { saved } else { user.email };
    if let Err(error) = cloud::save_account_id(vault.connection(), &email, &user.id) {
        crate::activity::diagnostic(crate::activity::Category::Sync, "Could not save the Google Drive account ID", error);
        return;
    }
    publish_quietly(vault);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(email: &str, id: &str) -> DriveUser {
        DriveUser { email: email.into(), id: id.into() }
    }

    #[test]
    fn connect_accepts_only_the_expected_account_and_says_why_without_logging_it() {
        let ada = Account { email: "ada@example.com".into(), id: "111".into(), since: "2026-12-01T10:00:00Z".into() };
        assert_eq!(check_sign_in(None, &user("bob@example.com", "222")), Ok(()), "nothing expected: any account");
        assert_eq!(check_sign_in(None, &user("", "")), Ok(()), "as today without an expectation");
        assert_eq!(check_sign_in(Some(&ada), &user("ADA@example.com", "")), Ok(()));
        assert_eq!(check_sign_in(Some(&ada), &user("ada.new@example.com", "111")), Ok(()), "the same Google account under a new email");
        let refused = check_sign_in(Some(&ada), &user("bob@example.com", "222")).unwrap_err();
        assert_eq!(refused.message, "You signed in as bob@example.com, but your devices use ada@example.com for Google Drive sync, so nothing changed. To use another account, change it on your managing phone. If you lost it, see Managing device in Devices & sync.");
        assert_eq!(refused.log, "Google Drive not connected: a different Google account");
        let unknown = check_sign_in(Some(&ada), &user("", "111")).unwrap_err();
        assert_eq!(unknown.message, "Couldn't check which Google account you signed in with, so nothing changed. Try again.");
        for refusal in [refused, unknown] {
            assert!(!refusal.log.contains('@') && !refusal.log.contains("111"), "Activity never names an account");
            // `humanError` rewrites messages with these words into something else.
            for word in ["cancel", "timeout", "timed out", "refused", "unlock"] {
                assert!(!refusal.message.to_lowercase().contains(word), "{word}");
            }
        }
    }

    #[test]
    fn the_view_is_serialized_as_the_card_reads_it() {
        let view = View { group_email: "ada@example.com".into(), expected_email: "ada@example.com".into(), state: "differs",
            differing: vec!["Tablet".into()], manager_name: "Pixel 8".into() };
        assert_eq!(serde_json::to_value(&view).unwrap(), serde_json::json!({"groupEmail": "ada@example.com", "expectedEmail": "ada@example.com",
            "state": "differs", "differing": ["Tablet"], "managerName": "Pixel 8"}));
    }
}
