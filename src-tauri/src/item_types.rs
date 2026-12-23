//! Item types (an entry's `type`, a folder's `folderType`) across app versions. Shared with Android
//! (`ItemTypes.kt`).
//!
//! - An item of a type this version doesn't know is set aside, never refused: it is stored as it came
//!   (`local_entries` or `local_groups`), counted as applied so its author's later changes still apply,
//!   kept in backups and pairing copies, and not shown ([`is_known`] filters every list). An update
//!   that knows the type shows it. Released builds set such a change aside as unreadable and warned.
//! - Each device announces the item types it reads beyond [`BASE`] as sync features ([`FEATURES`]). A
//!   build offers a newer type only while every other active device announced it ([`devices_without`]).

use rusqlite::Connection;

use crate::membership::VerifiedMembership;

/// This build sets aside items of an unknown type instead of refusing them.
pub const UNKNOWN_TYPES_FEATURE: &str = "unknown-types-v1";

/// The types every Nuvori version reads.
pub const BASE: [&str; 6] = ["CARD", "QUESTION", "PASSWORD", "NOTE", "AUTHENTICATOR", "AUTOFILL"];

/// Other cards (WALL-1): library, gym, loyalty and transit cards with a barcode (`src/lib/otherCards.ts`).
pub const WALLET_PASSES_FEATURE: &str = "wallet-passes-v1";

/// The item type of an other card (`src/lib/otherCards.ts`).
pub const PASS: &str = "PASS";

/// PINs (`pins.rs`, `docs/pins/pins.json`): a name, the PIN and one linked card or login.
pub const PINS_FEATURE: &str = "pins-v1";

/// The item type of a PIN. The PIN itself never enters a list (`UnlockedVault::list_entries`).
pub const PIN: &str = "PIN";

/// Why adding an other card waits, as Android and `src/lib/otherCards.ts` word it.
pub fn waiting_line(devices: &[String]) -> String {
    waiting_to_add(devices, "other cards")
}

/// Why adding a PIN waits, as Android and `src/lib/pins.ts` word it.
pub fn pins_waiting_line(devices: &[String]) -> String {
    waiting_to_add(devices, "PINs")
}

fn waiting_to_add(devices: &[String], what: &str) -> String {
    match devices {
        [one] => format!("Update Nuvori on {one} to add {what}."),
        [first, second] => format!("Update Nuvori on {first} and {second} to add {what}."),
        _ => format!("Update Nuvori on your other {} devices to add {what}.", devices.len()),
    }
}

/// Newer item types this build reads, each with the sync feature a device announces when it reads it.
pub const FEATURES: [(&str, &str); 2] = [(PASS, WALLET_PASSES_FEATURE), (PIN, PINS_FEATURE)];

/// A type this build reads and shows.
pub fn is_known(item_type: &str) -> bool {
    BASE.contains(&item_type) || FEATURES.iter().any(|(known, _)| *known == item_type)
}

/// Every type this build reads. A test that loops over these covers the next type too.
#[cfg(test)]
pub(crate) fn every_known() -> impl Iterator<Item = &'static str> {
    BASE.into_iter().chain(FEATURES.into_iter().map(|(known, _)| known))
}

/// A type name a newer version could have written: `[A-Z][A-Z0-9_]{0,31}`.
pub fn is_well_formed(item_type: &str) -> bool {
    let bytes = item_type.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 32
        && bytes[0].is_ascii_uppercase()
        && bytes.iter().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || *byte == b'_')
}

/// A well-formed type this build doesn't read: such an item is kept and not shown.
pub fn is_set_aside(item_type: &str) -> bool {
    is_well_formed(item_type) && !is_known(item_type)
}

/// A type an incoming item or a backup may carry: one this build reads, or one it sets aside.
pub fn is_accepted(item_type: &str) -> bool {
    is_known(item_type) || is_set_aside(item_type)
}

/// A folder type this build shows: a plain folder (blank) or a folder of a type it reads.
pub fn is_shown_folder(folder_type: &str) -> bool {
    folder_type.is_empty() || is_known(folder_type)
}

/// A folder type as this PC keeps it: a folder of cards is a plain group ("" here), so logins and notes fit
/// in it too, as on Android (`VaultDatabase.convertCardFoldersToGroups`). Any other type stays as it is.
pub fn stored_folder(folder_type: &str) -> &str {
    if folder_type == "CARD" { "" } else { folder_type }
}

/// Makes every folder of cards in the vault a plain group ([`stored_folder`]). On this PC only: each device
/// does the same for itself, so no change is written to sync. Returns how many there were.
pub(crate) fn convert_card_folders(db: &Connection) -> rusqlite::Result<usize> {
    db.execute("UPDATE local_groups SET folder_type = '' WHERE folder_type = 'CARD'", [])
}

/// The feature a device announces when it reads `item_type`, if it is a newer type.
fn feature_of(item_type: &str) -> Option<&'static str> {
    FEATURES.iter().find(|(known, _)| *known == item_type).map(|(_, feature)| *feature)
}

/// The other active devices (by ID) that did not announce they read `item_type`: `(device, announced)`,
/// with `None` for a device that announced nothing. Empty when every device reads it, so this device may add
/// items of that type. A [`BASE`] type is read everywhere; a type without a feature nowhere else.
pub fn devices_without<'a>(item_type: &str, others: &[(&'a str, Option<Vec<String>>)]) -> Vec<&'a str> {
    if BASE.contains(&item_type) {
        return Vec::new();
    }
    let feature = feature_of(item_type);
    others
        .iter()
        .filter(|(_, announced)| match (feature, announced) {
            (Some(feature), Some(announced)) => !announced.iter().any(|it| it == feature),
            _ => true,
        })
        .map(|(device, _)| *device)
        .collect()
}

/// "Do all my devices support `item_type`": the IDs of the other active devices of this vault's sync group
/// that don't (empty when they all do, or when this PC isn't in a group).
pub(crate) fn devices_without_in_vault(db: &Connection, membership: &VerifiedMembership, local_device: &str,
    item_type: &str) -> Vec<String> {
    let others: Vec<(&str, Option<Vec<String>>)> = membership
        .members
        .values()
        .filter(|member| member.active && member.device_id != local_device)
        .map(|member| (member.device_id.as_str(), crate::appearance::peer_features(db, &membership.vault_id, &member.device_id)))
        .collect();
    devices_without(item_type, &others).into_iter().map(str::to_owned).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_well_formed_unknown_type_is_set_aside() {
        for known in BASE {
            assert!(is_known(known) && !is_set_aside(known));
        }
        assert!(is_set_aside("FUTURE") && is_set_aside("LOYALTY_CARD2"));
        assert!(is_known("PASS"), "other cards are read here");
        assert!(is_known("PIN") && is_accepted("PIN") && !is_set_aside("PIN"), "PINs are read here");
        for invalid in ["", "pass", "Pass", "9PASS", "PASS-CARD", " PASS", &"A".repeat(33)] {
            assert!(!is_set_aside(invalid) && !is_accepted(invalid), "{invalid}");
        }
        assert!(is_well_formed(&"A".repeat(32)));
        assert!(is_shown_folder("") && is_shown_folder("CARD") && !is_shown_folder("FUTURE"));
    }

    #[test]
    fn folders_of_cards_become_plain_groups_and_others_stay() {
        for kind in ["", "PASSWORD", "NOTE", "PASS", "FUTURE"] {
            assert_eq!(stored_folder(kind), kind);
        }
        assert_eq!(stored_folder("CARD"), "");
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE local_groups (id TEXT PRIMARY KEY, name TEXT, notes TEXT, folder_type TEXT);
             INSERT INTO local_groups VALUES ('a', 'Bank', 'n', 'CARD'), ('b', 'Work', '', 'PASSWORD'), ('c', 'Gym', '', 'FUTURE');",
        ).unwrap();
        assert_eq!(convert_card_folders(&db).unwrap(), 1);
        assert_eq!(convert_card_folders(&db).unwrap(), 0, "once");
        let types: Vec<String> = db.prepare("SELECT folder_type FROM local_groups ORDER BY id").unwrap()
            .query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(types, ["", "PASSWORD", "FUTURE"]);
    }

    #[test]
    fn a_newer_type_needs_every_other_device_to_announce_it() {
        let others = vec![("phone", Some(vec!["appearance-v1".to_owned()])), ("tablet", None)];
        assert!(devices_without("PASSWORD", &others).is_empty(), "every device reads the base types");
        assert_eq!(devices_without("FUTURE", &others), vec!["phone", "tablet"], "a type with no feature is read nowhere else");
        assert!(devices_without("FUTURE", &[]).is_empty(), "alone, nothing to wait for");
        let phone = vec![("phone", Some(vec![WALLET_PASSES_FEATURE.to_owned()])), ("tablet", Some(vec!["unknown-types-v1".to_owned()]))];
        assert_eq!(devices_without("PASS", &phone), vec!["tablet"], "a device without the update keeps adding closed");
        assert!(devices_without("PASS", &phone[..1]).is_empty());
        assert_eq!(devices_without("PIN", &phone), vec!["phone", "tablet"], "reading other cards doesn't mean reading PINs");
        let both = vec![("phone", Some(vec![WALLET_PASSES_FEATURE.to_owned(), PINS_FEATURE.to_owned()]))];
        assert!(devices_without("PIN", &both).is_empty() && devices_without("PASS", &both).is_empty());
        assert_eq!(waiting_line(&["Pixel".to_owned()]), "Update Nuvori on Pixel to add other cards.");
        assert_eq!(waiting_line(&["Pixel".to_owned(), "Tablet".to_owned()]), "Update Nuvori on Pixel and Tablet to add other cards.");
        assert_eq!(waiting_line(&["a".to_owned(), "b".to_owned(), "c".to_owned()]), "Update Nuvori on your other 3 devices to add other cards.");
    }

    #[test]
    fn this_build_announces_what_it_reads() {
        assert!(crate::protocol::SYNC_FEATURES.contains(&UNKNOWN_TYPES_FEATURE));
        for (_, feature) in FEATURES {
            assert!(crate::protocol::SYNC_FEATURES.contains(&feature));
        }
    }
}
