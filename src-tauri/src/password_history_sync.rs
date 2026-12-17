//! Synced previous passwords (protocol `password-history-v1`, shared with Android `PasswordHistorySyncRules.kt`).
//!
//! `local_recovery.rs` keeps the earlier passwords of each login. This module shares them with the
//! sync group, so Previous passwords shows the same list on every device.
//!
//! - Sync entity [ENTITY_TYPE], one per login. The entity id is an HMAC of the login's id under the
//!   group's content key ([entity_id]), because entity ids travel in plain text.
//! - Upsert plaintext `{"passwordHistory":{"entryId","clearedAt","passwords":[{"password","replacedAt"}]}}`.
//!   There is no delete. The receiver checks every field ([parse_payload]) and recomputes the id. An
//!   unreadable change (a delete too) is kept in its author's chain and ignored, so it never holds back
//!   that device's later changes.
//! - Never a conflict to review. Two values always merge the same way on every device ([merge]): the
//!   later clear wins, the lists are joined, a password replaced at or before the clear is dropped, each
//!   password stays once with its latest time, and the 10 newest stay.
//! - Clear on a device keeps the time of the clear (`clearedAt`), so a cleared password never comes back
//!   from a device that had not seen the clear yet.
//! - Clocks (SPEC-password-history-fixes.md): a replaced password is stamped [stamp_replaced], a clear
//!   [stamp_clear]; a received value goes through [received] first.
//! - A device writes a change only for something done on it: a password replaced here, a clear here, a
//!   restore from Recently deleted, a login deleted for good, or the list it had before this version
//!   (written once). A change that arrives is merged into the local list and never sent back.
//!   `local_password_history_sync` keeps each login's clear time and whether its list waits to be
//!   written (`dirty`). Nothing is written for a login in Recently deleted. A login deleted for good
//!   keeps only its clear, which [flush] writes with an empty list so the other devices drop its
//!   passwords too, then forgets. This PC keeps no list of a login it does not have.
//! - Released builds stop a writer's chain at an unknown entity type, so changes are written only while
//!   every other active member announced [FEATURE] ([crate::appearance::gate_open_for]). Until then they
//!   wait, and [flush] writes them later.
//!
//! Shared test vectors: `fixtures/password-history-v1.json` (Android `scripts/sync-vectors/password_history.py`).

use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::{
    appearance::Stamp,
    change_store::{ChangeStore, StoredVaultRecord},
    identity::{DeviceIdentity, DeviceIdentityStore},
    local_recovery::PreviousPassword,
    membership, payload,
    protocol::{RecordVersion, VersionRelation},
    sync::{ChangeKind, ChangeRecord, GENESIS_HASH},
    vault::UnlockedVault,
};

pub const FEATURE: &str = crate::protocol::PASSWORD_HISTORY_FEATURE;
pub const ENTITY_TYPE: &str = "password_history";
pub const ID_PREFIX: &str = "nuvori-sync-password-history-id-v1:";
/// Previous passwords per login, as on this PC ([crate::local_recovery::HISTORY_LIMIT]).
pub const LIMIT: usize = 10;
pub const MAX_PASSWORD_CHARS: usize = 4096;
pub const MAX_ENTRY_ID_CHARS: usize = 128;
/// Times are Unix milliseconds that every platform holds exactly: 0 to 2^53 - 1.
pub const MAX_TIME: i64 = (1 << 53) - 1;
/// How far ahead of this PC's clock a received time may be: one day.
pub const MAX_AHEAD: i64 = 86_400_000;
/// Most changes one flush writes, so one sync session stays small. The rest go next time.
const FLUSH_LIMIT: usize = 50;

/// The earlier passwords of one login, and the time of its last clear (0: never cleared).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct History {
    pub cleared_at: i64,
    pub passwords: Vec<PreviousPassword>,
}

/// The entity id of a login's history: the first 32 hex digits of
/// HMAC-SHA256(content key, [ID_PREFIX] + entry id).
pub fn entity_id(content_key: &[u8], entry_id: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(content_key).expect("any HMAC key length");
    mac.update(ID_PREFIX.as_bytes());
    mac.update(entry_id.as_bytes());
    hex::encode(mac.finalize().into_bytes())[..32].to_owned()
}

/// 1 to [MAX_ENTRY_ID_CHARS] characters, none of them a control character.
pub fn valid_entry_id(entry_id: &str) -> bool {
    let count = entry_id.chars().count();
    (1..=MAX_ENTRY_ID_CHARS).contains(&count) && !entry_id.chars().any(char::is_control)
}

/// The value every device settles on: passwords replaced at or before the clear go, each password stays
/// once with its latest time, newest first (then by the password's UTF-8 bytes), the [LIMIT] newest.
pub fn normalize(cleared_at: i64, passwords: impl IntoIterator<Item = PreviousPassword>) -> History {
    let mut latest: BTreeMap<String, i64> = BTreeMap::new();
    for item in passwords {
        if item.replaced_at <= cleared_at {
            continue;
        }
        let at = latest.entry(item.password).or_insert(item.replaced_at);
        *at = (*at).max(item.replaced_at);
    }
    let mut passwords: Vec<PreviousPassword> =
        latest.into_iter().map(|(password, replaced_at)| PreviousPassword { password, replaced_at }).collect();
    // Rust orders strings by their UTF-8 bytes, as the spec does.
    passwords.sort_by(|a, b| b.replaced_at.cmp(&a.replaced_at).then_with(|| a.password.cmp(&b.password)));
    passwords.truncate(LIMIT);
    History { cleared_at, passwords }
}

/// The merge of two values of one login: the later clear, then [normalize] of both lists. The order of
/// the two does not matter, and merging a value again changes nothing.
pub fn merge(a: &History, b: &History) -> History {
    let cleared_at = a.cleared_at.max(b.cleared_at);
    normalize(cleared_at, a.passwords.iter().chain(&b.passwords).cloned())
}

/// The latest time a received value may hold at this PC's clock `now`.
pub fn limit(now: i64) -> i64 {
    if now >= MAX_TIME - MAX_AHEAD { MAX_TIME } else { now.max(0) + MAX_AHEAD }
}

/// What this PC takes from a received value at its clock `now`: the value's own clear applies first,
/// then a clear at or after [limit] is ignored and a password replaced after it is left out. So a device
/// whose clock is far ahead can neither wipe nor flood the other devices' lists.
pub fn received(history: &History, now: i64) -> History {
    let limit = limit(now);
    let own = normalize(history.cleared_at, history.passwords.iter().cloned());
    let cleared_at = if own.cleared_at < limit { own.cleared_at } else { 0 };
    normalize(cleared_at, own.passwords.into_iter().filter(|item| item.replaced_at <= limit))
}

/// Whether a password a received entry change replaced at `at` stays here ([received]'s rule, and
/// after the clear).
pub fn keeps_received(at: i64, cleared_at: i64, now: i64) -> bool {
    at > cleared_at && (0..=limit(now)).contains(&at)
}

/// When a password replaced on this PC at `now` counts as replaced: after this login's clear, even one
/// stamped ahead of this clock. So a clear never removes a password replaced on a device that had
/// already received it.
pub fn stamp_replaced(now: i64, cleared_at: i64) -> i64 {
    now.max(cleared_at.saturating_add(1)).clamp(0, MAX_TIME)
}

/// When a clear of `passwords` counts: at the newest of them, never the clock. So it removes exactly
/// what this PC shows, and no password replaced later on another device.
pub fn stamp_clear(cleared_at: i64, passwords: &[PreviousPassword]) -> i64 {
    passwords.iter().map(|item| item.replaced_at).fold(cleared_at, i64::max).clamp(0, MAX_TIME)
}

/// What this PC writes of its list: only passwords and times every receiver reads ([parse_history]),
/// the [LIMIT] newest.
pub fn writable(history: &History) -> History {
    normalize(
        history.cleared_at.clamp(0, MAX_TIME),
        history.passwords.iter().filter(|item| {
            (1..=MAX_PASSWORD_CHARS).contains(&item.password.chars().count()) && (0..=MAX_TIME).contains(&item.replaced_at)
        }).cloned(),
    )
}

/// This PC's clock, Unix milliseconds.
pub(crate) fn now_millis() -> i64 {
    (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

/// The plaintext of one upsert.
pub fn payload_json(entry_id: &str, history: &History) -> Value {
    let passwords: Vec<Value> =
        history.passwords.iter().map(|item| json!({"password": item.password, "replacedAt": item.replaced_at})).collect();
    json!({"passwordHistory": {"entryId": entry_id, "clearedAt": history.cleared_at, "passwords": passwords}})
}

fn time(value: Option<&Value>) -> Option<i64> {
    // Integers only: a string or a fraction is refused.
    value.filter(|value| value.is_i64() || value.is_u64()).and_then(Value::as_i64).filter(|at| (0..=MAX_TIME).contains(at))
}

/// The login id and history of a decrypted upsert, as written (not merged), or `None` when a field is
/// missing, of the wrong JSON type or out of range. Extra keys are ignored. Duplicates are allowed.
pub fn parse_history(payload: &Value) -> Option<(String, History)> {
    let body = payload.get("passwordHistory")?.as_object()?;
    let entry_id = body.get("entryId")?.as_str()?;
    if !valid_entry_id(entry_id) {
        return None;
    }
    let cleared_at = time(body.get("clearedAt"))?;
    let list = body.get("passwords")?.as_array()?;
    if list.len() > LIMIT {
        return None;
    }
    let passwords = list
        .iter()
        .map(|item| {
            let password = item.get("password")?.as_str()?;
            (1..=MAX_PASSWORD_CHARS).contains(&password.chars().count()).then_some(())?;
            Some(PreviousPassword { password: password.to_owned(), replaced_at: time(item.get("replacedAt"))? })
        })
        .collect::<Option<Vec<_>>>()?;
    Some((entry_id.to_owned(), History { cleared_at, passwords }))
}

/// [parse_history], and the entity id must be the one of the login.
pub fn parse_payload(payload: &Value, entity_id_of_change: &str, content_key: &[u8]) -> Option<(String, History)> {
    parse_history(payload).filter(|(entry_id, _)| entity_id(content_key, entry_id) == entity_id_of_change)
}

/// Unix milliseconds of an RFC 3339 instant.
pub(crate) fn millis(at: &str) -> Option<i64> {
    OffsetDateTime::parse(at, &Rfc3339).ok().map(|time| (time.unix_timestamp_nanos() / 1_000_000) as i64)
}

fn now_utc() -> Result<String, String> {
    OffsetDateTime::now_utc().format(&Rfc3339).map_err(|_| "The system clock is unavailable".to_owned())
}

// --- This PC's lists (`local_password_history` and `local_password_history_sync`) ---

/// This PC's list of a login, as stored.
pub(crate) fn local(db: &Connection, entry_id: &str) -> rusqlite::Result<History> {
    crate::local_recovery::initialize(db)?;
    let cleared_at: i64 = db
        .query_row("SELECT cleared_at FROM local_password_history_sync WHERE entry_id = ?1", [entry_id], |row| row.get(0))
        .optional()?
        .unwrap_or(0);
    let passwords = crate::local_recovery::previous_passwords(db, entry_id)?;
    Ok(History { cleared_at, passwords })
}

/// Stores `history` (normalized) as this PC's list of a login. `dirty`: `Some` sets whether the list
/// waits to be written; `None` keeps what was noted (a new row does not wait).
pub(crate) fn store_local(db: &Connection, entry_id: &str, history: &History, dirty: Option<bool>) -> rusqlite::Result<()> {
    crate::local_recovery::initialize(db)?;
    let history = normalize(history.cleared_at, history.passwords.iter().cloned());
    db.execute("DELETE FROM local_password_history WHERE entry_id = ?1", [entry_id])?;
    for item in &history.passwords {
        db.execute(
            "INSERT INTO local_password_history (entry_id, password, replaced_at) VALUES (?1, ?2, ?3)",
            params![entry_id, item.password, item.replaced_at],
        )?;
    }
    db.execute(
        "INSERT INTO local_password_history_sync (entry_id, cleared_at, dirty) VALUES (?1, ?2, COALESCE(?3, 0))
         ON CONFLICT(entry_id) DO UPDATE SET cleared_at = excluded.cleared_at,
             dirty = COALESCE(?3, local_password_history_sync.dirty)",
        params![entry_id, history.cleared_at, dirty],
    )?;
    Ok(())
}

/// Notes that this PC's list of a login changed here, so [flush] writes it.
pub(crate) fn mark_dirty(db: &Connection, entry_id: &str) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO local_password_history_sync (entry_id, cleared_at, dirty) VALUES (?1, 0, 1)
         ON CONFLICT(entry_id) DO UPDATE SET dirty = 1",
        [entry_id],
    )?;
    Ok(())
}

/// Whether a login is on this PC, in the vault or in Recently deleted.
pub(crate) fn login_here(db: &Connection, entry_id: &str) -> rusqlite::Result<bool> {
    crate::local_recovery::initialize(db)?;
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_entries WHERE id = ?1) OR EXISTS(SELECT 1 FROM local_trash WHERE item_id = ?1)",
        [entry_id],
        |row| row.get(0),
    )
}

/// A merge of a received value ([received] at `now`) into this PC's list. Returns true when the list
/// changed. Whether the list waits to be written stays as it was: a received value is never sent back.
/// A login this PC doesn't have (deleted for good, or never here) keeps nothing.
pub(crate) fn store_received(db: &Connection, entry_id: &str, incoming: &History, now: i64) -> rusqlite::Result<bool> {
    if !login_here(db, entry_id)? {
        return Ok(false);
    }
    let own = local(db, entry_id)?;
    let merged = merge(&own, &received(incoming, now));
    if merged == own {
        return Ok(false);
    }
    store_local(db, entry_id, &merged, None)?;
    Ok(true)
}

/// One list [flush] writes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Waiting {
    pub entry_id: String,
    pub entity_id: String,
    pub history: History,
    /// The login was deleted for good: `history` is its clear with an empty list, and the row goes
    /// once it is written.
    pub gone: bool,
}

/// Notes that a list was written: it stops waiting, and a login deleted for good is forgotten.
fn written(db: &Connection, entry_id: &str, gone: bool) -> rusqlite::Result<()> {
    if gone {
        db.execute("DELETE FROM local_password_history WHERE entry_id = ?1", [entry_id])?;
        db.execute("DELETE FROM local_password_history_sync WHERE entry_id = ?1", [entry_id])?;
    } else {
        db.execute("UPDATE local_password_history_sync SET dirty = 0 WHERE entry_id = ?1", [entry_id])?;
    }
    Ok(())
}

/// The lists to write, at most `limit`, each as every receiver reads it ([writable]). A login in
/// Recently deleted waits: it is written if it comes back, or cleared if it is deleted for good. A list
/// with nothing in it and no clear, which the group never had, needs no change: it stops waiting here.
/// So does the list of an id the protocol cannot carry, and the clear of a login the group never had.
pub(crate) fn waiting(db: &Connection, content_key: &[u8], limit: usize) -> rusqlite::Result<Vec<Waiting>> {
    crate::local_recovery::initialize(db)?;
    let ids: Vec<String> = db
        .prepare(
            "SELECT entry_id FROM local_password_history_sync WHERE dirty = 1
                 AND entry_id NOT IN (SELECT item_id FROM local_trash) ORDER BY entry_id",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::new();
    for entry_id in ids {
        if out.len() >= limit {
            break;
        }
        let gone = !login_here(db, &entry_id)?;
        let own = writable(&local(db, &entry_id)?);
        let history = if gone { History { cleared_at: own.cleared_at, passwords: Vec::new() } } else { own };
        let entity_id = entity_id(content_key, &entry_id);
        let empty = history.passwords.is_empty() && history.cleared_at == 0;
        let known = ChangeStore::record(db, ENTITY_TYPE, &entity_id).ok().flatten().is_some();
        if !valid_entry_id(&entry_id) || ((empty || gone) && !known) || (gone && history.cleared_at == 0) {
            written(db, &entry_id, gone)?;
            continue;
        }
        out.push(Waiting { entry_id, entity_id, history, gone });
    }
    Ok(out)
}

/// Writes a signed change for each [waiting] list when the gate is open. Returns how many it wrote.
/// The vault lock must be held.
pub(crate) fn flush(vault: &mut UnlockedVault, identity_store: &DeviceIdentityStore) -> Result<usize, String> {
    let events = vault.stored_membership().map_err(|error| error.to_string())?;
    flush_with(vault.connection(), &events, identity_store, FLUSH_LIMIT)
}

/// [flush], with failures only logged: the lists wait for the next sync.
pub(crate) fn flush_installed(vault: &mut UnlockedVault, identity_store: &DeviceIdentityStore) {
    if let Err(error) = flush(vault, identity_store) {
        crate::activity::diagnostic(crate::activity::Category::Sync, "Previous passwords kept for a later sync", error);
    }
}

pub(crate) fn flush_with(
    db: &mut Connection,
    events: &[membership::MembershipEvent],
    identity_store: &DeviceIdentityStore,
    limit: usize,
) -> Result<usize, String> {
    if events.is_empty() || !identity_store.exists() {
        // Outside a sync group no device holds the passwords of a login deleted for good: its clear goes.
        crate::local_recovery::initialize(db).map_err(|error| error.to_string())?;
        db.execute(
            "DELETE FROM local_password_history_sync WHERE entry_id NOT IN (SELECT id FROM local_entries)
                 AND entry_id NOT IN (SELECT item_id FROM local_trash)",
            [],
        )
        .map_err(|error| error.to_string())?;
        return Ok(0);
    }
    let membership = membership::verify(events).map_err(|error| error.to_string())?;
    let local = identity_store.get_or_create().map_err(|error| error.to_string())?;
    if !crate::appearance::gate_open_for(db, &membership, &local.device_id, FEATURE) {
        return Ok(0);
    }
    write_waiting(db, identity_store, &local, &membership.vault_id, limit)
}

/// Writes the [waiting] lists as this device's next links. The caller checked the gate.
pub(crate) fn write_waiting(
    db: &mut Connection,
    identity_store: &DeviceIdentityStore,
    local: &DeviceIdentity,
    vault_id: &str,
    limit: usize,
) -> Result<usize, String> {
    let content_key: zeroize::Zeroizing<Vec<u8>> = zeroize::Zeroizing::new(
        db.query_row("SELECT content_key FROM sync_group_state WHERE vault_id = ?1", [vault_id], |row| row.get(0))
            .map_err(|error| error.to_string())?,
    );
    let waiting = waiting(db, &content_key, limit).map_err(|error| error.to_string())?;
    let mut count = 0;
    for change in waiting {
        let at = now_utc()?;
        write_change(db, identity_store, local, vault_id, &content_key, &change, &at).map_err(|error| error.to_string())?;
        written(db, &change.entry_id, change.gone).map_err(|error| error.to_string())?;
        count += 1;
    }
    Ok(count)
}

/// Signs one upsert as the next link of this device's chain. The version is the record's current one
/// with this device's counter + 1, so it includes every value this PC merged.
fn write_change(
    db: &mut Connection,
    identity_store: &DeviceIdentityStore,
    local: &DeviceIdentity,
    vault_id: &str,
    content_key: &[u8],
    change: &Waiting,
    occurred_at: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let head: Option<(i64, String)> = db
        .query_row(
            "SELECT sequence, hash FROM sync_device_heads WHERE vault_id = ?1 AND device_id = ?2",
            params![vault_id, local.device_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (sequence, previous_hash) =
        head.map_or((1, GENESIS_HASH.to_owned()), |(sequence, hash)| (sequence as u64 + 1, hash));
    let current = ChangeStore::record(db, ENTITY_TYPE, &change.entity_id)?;
    let base_revision = current.as_ref().map_or(0, |record| record.revision);
    let mut counters: BTreeMap<String, u64> = current
        .as_ref()
        .map(|record| serde_json::from_str::<RecordVersion>(&record.record_version_json))
        .transpose()?
        .unwrap_or_default()
        .counters()
        .clone();
    *counters.entry(local.device_id.clone()).or_default() += 1;
    let version = RecordVersion::new(counters);
    let mutation_id = uuid::Uuid::new_v4().to_string();
    let plaintext = zeroize::Zeroizing::new(serde_json::to_vec(&payload_json(&change.entry_id, &change.history))?);
    let encrypted = payload::encrypt_in(db, content_key, ENTITY_TYPE, vault_id, &mutation_id, &change.entity_id, &plaintext)?;
    let operation = ChangeRecord::create_signed_with(
        vault_id,
        &local.device_id,
        sequence,
        previous_hash,
        mutation_id,
        ENTITY_TYPE,
        &change.entity_id,
        ChangeKind::Upsert,
        base_revision,
        version.clone(),
        occurred_at,
        encrypted.ciphertext,
        encrypted.nonce,
        |message| identity_store.sign(message),
    )?;
    let record = StoredVaultRecord {
        entity_type: ENTITY_TYPE.to_owned(),
        entity_id: change.entity_id.clone(),
        payload_ciphertext: operation.payload_ciphertext.clone(),
        revision: base_revision + 1,
        record_version_json: serde_json::to_string(&version)?,
    };
    ChangeStore::save_record_and_operation_with(db, &record, &operation, local, |_| Ok(()))?;
    Ok(())
}

/// What one history entity of a snapshot settles on.
pub(crate) struct SnapshotChoice<'a> {
    pub entity_id: String,
    /// The latest writer of the changes no other change of the entity includes: the record keeps it.
    pub operation: &'a ChangeRecord,
    pub entry_id: String,
    /// The merge of every readable upsert of the entity.
    pub history: History,
}

/// Of the readable upserts of each entity: their merge (each read as [received] at `now`), with the
/// latest writer's change of those no other change includes. Merging older values too changes nothing:
/// a later value already holds them.
pub(crate) fn snapshot_choices<'a>(operations: &[&'a ChangeRecord], content_key: &[u8], now: i64) -> Vec<SnapshotChoice<'a>> {
    let readable: Vec<(&ChangeRecord, String, History)> = operations
        .iter()
        .filter(|operation| operation.entity_type == ENTITY_TYPE && operation.kind == ChangeKind::Upsert)
        .filter_map(|operation| {
            let plaintext = zeroize::Zeroizing::new(payload::decrypt(content_key, operation).ok()?);
            let value: Value = serde_json::from_slice(&plaintext).ok()?;
            let (entry_id, history) = parse_payload(&value, &operation.entity_id, content_key)?;
            Some((*operation, entry_id, received(&history, now)))
        })
        .collect();
    let mut by_entity: BTreeMap<&str, Vec<&(&ChangeRecord, String, History)>> = BTreeMap::new();
    for change in &readable {
        by_entity.entry(&change.0.entity_id).or_default().push(change);
    }
    let stamp = |operation: &ChangeRecord| Stamp::new(Some(&operation.occurred_at_utc), Some(&operation.device_id));
    let mut chosen = Vec::new();
    for (entity_id, group) in by_entity {
        let latest = group
            .iter()
            .filter(|(operation, ..)| {
                !group.iter().any(|(other, ..)| {
                    other.hash != operation.hash && operation.record_version.relation_to(&other.record_version) == VersionRelation::Before
                })
            })
            .max_by_key(|(operation, ..)| stamp(operation));
        let Some((operation, entry_id, _)) = latest else { continue };
        let history = group.iter().fold(History::default(), |merged, (_, _, history)| merge(&merged, history));
        chosen.push(SnapshotChoice { entity_id: entity_id.to_owned(), operation, entry_id: entry_id.clone(), history });
    }
    chosen
}

/// After a snapshot import: this PC merges the group's lists into its own, for the logins it has. A
/// list of its own that adds something to the group's (or that the group does not have: the group's
/// key is new) waits to be written; a list equal to the group's does not.
pub(crate) fn adopt_from_snapshot(db: &Connection, choices: &[SnapshotChoice<'_>]) -> rusqlite::Result<()> {
    crate::local_recovery::initialize(db)?;
    db.execute_batch(
        "INSERT OR IGNORE INTO local_password_history_sync (entry_id, cleared_at, dirty)
             SELECT DISTINCT entry_id, 0, 1 FROM local_password_history WHERE entry_id IN (SELECT id FROM local_entries);
         UPDATE local_password_history_sync SET dirty = 1 WHERE entry_id IN (SELECT id FROM local_entries);",
    )?;
    for choice in choices {
        // The history of a login this PC doesn't have stays out.
        if !login_here(db, &choice.entry_id)? {
            continue;
        }
        let merged = merge(&local(db, &choice.entry_id)?, &choice.history);
        let group = normalize(choice.history.cleared_at, choice.history.passwords.iter().cloned());
        store_local(db, &choice.entry_id, &merged, Some(merged != group))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../fixtures/password-history-v1.json")).unwrap()
    }

    fn history_of(value: &Value) -> History {
        History {
            cleared_at: value["clearedAt"].as_i64().unwrap(),
            passwords: value["passwords"]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| PreviousPassword {
                    password: item["password"].as_str().unwrap().to_owned(),
                    replaced_at: item["replacedAt"].as_i64().unwrap(),
                })
                .collect(),
        }
    }

    #[test]
    fn the_vector_file_describes_this_protocol() {
        let vectors = vectors();
        assert_eq!(vectors["feature"], FEATURE);
        assert_eq!(vectors["entityType"], ENTITY_TYPE);
        assert_eq!(vectors["idPrefix"], ID_PREFIX);
        assert_eq!(vectors["limit"], LIMIT);
        assert_eq!(vectors["limit"], crate::local_recovery::HISTORY_LIMIT);
        assert_eq!(vectors["maxPasswordCodePoints"], MAX_PASSWORD_CHARS);
        assert_eq!(vectors["maxEntryIdChars"], MAX_ENTRY_ID_CHARS);
        assert_eq!(vectors["maxTime"], MAX_TIME);
        assert!(crate::protocol::SYNC_FEATURES.contains(&FEATURE));
        let key = hex::decode(vectors["contentKeyHex"].as_str().unwrap()).unwrap();
        for case in vectors["entityIds"].as_array().unwrap() {
            assert_eq!(entity_id(&key, case["entryId"].as_str().unwrap()), case["entityId"].as_str().unwrap());
        }
    }

    #[test]
    fn every_payload_case_decrypts_and_parses_or_is_refused() {
        let vectors = vectors();
        let key = hex::decode(vectors["contentKeyHex"].as_str().unwrap()).unwrap();
        let vault_id = vectors["vaultId"].as_str().unwrap();
        let mutation_id = vectors["mutationId"].as_str().unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 23);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let entity = case["entityId"].as_str().unwrap();
            let kind = if case["kind"] == "delete" { ChangeKind::Delete } else { ChangeKind::Upsert };
            let change = ChangeRecord::create(
                vault_id, "device-a", 1, GENESIS_HASH, mutation_id, ENTITY_TYPE, entity, kind.clone(), 0,
                RecordVersion::from_entries([("device-a", 1)]), "2026-12-16T10:00:00Z",
                case["payloadCiphertext"].as_str().unwrap(), case["payloadNonce"].as_str().unwrap(), "unsigned",
            );
            let plaintext = payload::decrypt(&key, &change).unwrap_or_else(|error| panic!("{name}: {error}"));
            assert_eq!(plaintext, case["plaintext"].as_str().unwrap().as_bytes(), "{name}");
            let value: Value = serde_json::from_slice(&plaintext).unwrap();
            let valid = case["valid"].as_bool().unwrap();
            let parsed = if kind == ChangeKind::Delete { None } else { parse_payload(&value, entity, &key) };
            if valid {
                let expected = &case["expected"];
                assert_eq!(parsed, Some((expected["entryId"].as_str().unwrap().to_owned(), history_of(expected))), "{name}");
            } else {
                assert!(parsed.is_none(), "{name}");
            }
        }
    }

    #[test]
    fn merges_match_the_vectors_in_either_order_and_the_story_converges() {
        let vectors = vectors();
        for case in vectors["merges"].as_array().unwrap() {
            let (current, incoming) = (history_of(&case["current"]), history_of(&case["incoming"]));
            let merged = history_of(&case["merged"]);
            assert_eq!(merge(&current, &incoming), merged, "{}", case["name"]);
            assert_eq!(merge(&incoming, &current), merged, "{}", case["name"]);
            assert_eq!(merge(&merged, &incoming), merged, "{}: merging again changes nothing", case["name"]);
        }
        let story = &vectors["story"];
        let changes = story["changes"].as_array().unwrap();
        let converged = history_of(&story["converged"]);
        // Each device merges the changes in its own order; all of them end in the same place.
        for order in [vec![0, 1, 2, 3], vec![3, 0, 1, 2], vec![0, 3, 2, 1], vec![2, 3, 1, 0]] {
            let value = order.iter().fold(History::default(), |merged, &index| merge(&merged, &history_of(&changes[index]["value"])));
            assert_eq!(value, converged, "{order:?}");
        }
    }

    #[test]
    fn the_writer_payload_round_trips_and_ids_belong_to_the_key() {
        let key = [7u8; 32];
        let history = normalize(5, [
            PreviousPassword { password: "b".into(), replaced_at: 9 },
            PreviousPassword { password: "a".into(), replaced_at: 9 },
            PreviousPassword { password: "b".into(), replaced_at: 7 },
            PreviousPassword { password: "gone".into(), replaced_at: 5 },
        ]);
        assert_eq!(history.passwords.iter().map(|item| item.password.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        let id = entity_id(&key, "login-1");
        assert_eq!(parse_payload(&payload_json("login-1", &history), &id, &key), Some(("login-1".to_owned(), history.clone())));
        assert!(parse_payload(&payload_json("login-1", &history), &entity_id(&[8u8; 32], "login-1"), &key).is_none());
        assert!(!valid_entry_id(""));
        assert!(!valid_entry_id("a\u{85}b"));
        assert!(valid_entry_id("5a0c1e2d-7b3f-4c9a-8d61-2e4f9b7a0c13"));
    }

    #[test]
    fn the_clock_rules_match_the_vectors() {
        let vectors = vectors();
        assert_eq!(vectors["maxAheadMillis"], MAX_AHEAD);
        for case in vectors["received"].as_array().unwrap() {
            let now = case["now"].as_i64().unwrap();
            assert_eq!(received(&history_of(&case["value"]), now), history_of(&case["result"]), "{}", case["name"]);
        }
        for case in vectors["stamps"]["replaced"].as_array().unwrap() {
            let (now, cleared_at) = (case["now"].as_i64().unwrap(), case["clearedAt"].as_i64().unwrap());
            assert_eq!(stamp_replaced(now, cleared_at), case["result"].as_i64().unwrap(), "{}", case["name"]);
        }
        for case in vectors["stamps"]["clear"].as_array().unwrap() {
            let shown: Vec<PreviousPassword> =
                case["replacedAt"].as_array().unwrap().iter().map(|at| item("p", at.as_i64().unwrap())).collect();
            assert_eq!(stamp_clear(case["clearedAt"].as_i64().unwrap(), &shown), case["result"].as_i64().unwrap(), "{}", case["name"]);
        }
        for case in vectors["writable"].as_array().unwrap() {
            assert_eq!(writable(&history_of(&case["value"])), history_of(&case["result"]), "{}", case["name"]);
        }
        let now = 1_700_000_000_000;
        assert!(keeps_received(now + MAX_AHEAD, 0, now));
        assert!(!keeps_received(now + MAX_AHEAD + 1, 0, now), "too far ahead");
        assert!(!keeps_received(500, 500, now), "not after the clear");
        assert!(!keeps_received(-1, -5, now));
        assert_eq!(limit(MAX_TIME - 1), MAX_TIME);
    }

    #[test]
    fn a_device_far_ahead_can_neither_wipe_nor_flood_this_list() {
        let db = database();
        login(&db, "a", "one");
        change_password(&db, "a", "two", 100, true);
        let now = now_millis();
        let ahead = now + 10 * MAX_AHEAD;
        let wipe = History { cleared_at: ahead, passwords: vec![] };
        assert!(!store_received(&db, "a", &wipe, now).unwrap(), "a clear ahead of every clock is ignored");
        assert_eq!(passwords(&db, "a"), ["one"]);
        let flood = History { cleared_at: 0, passwords: vec![item("future", ahead), item("fine", now)] };
        assert!(store_received(&db, "a", &flood, now).unwrap());
        assert_eq!(passwords(&db, "a"), ["fine", "one"]);
        // A paired device's entry change far ahead keeps no password here either.
        change_password(&db, "a", "three", ahead, false);
        assert_eq!(passwords(&db, "a"), ["fine", "one"]);
    }

    #[test]
    fn a_login_not_here_keeps_no_list_and_one_in_recently_deleted_waits() {
        let db = database();
        let incoming = History { cleared_at: 0, passwords: vec![item("x", 5)] };
        assert!(!store_received(&db, "nowhere", &incoming, now_millis()).unwrap());
        assert!(passwords(&db, "nowhere").is_empty());
        login(&db, "a", "one");
        change_password(&db, "a", "two", 100, true);
        crate::local_recovery::keep_deleted(&db, "a", 1_000, false).unwrap();
        db.execute("DELETE FROM local_entries WHERE id = 'a'", []).unwrap();
        assert!(waiting_ids(&db).is_empty(), "a login in Recently deleted is not written");
        assert!(store_received(&db, "a", &incoming, now_millis()).unwrap(), "but it keeps what arrives");
    }

    #[test]
    fn a_login_deleted_for_good_writes_a_clear_once_and_is_forgotten() {
        let db = database();
        login(&db, "a", "one");
        change_password(&db, "a", "two", 100, true);
        change_password(&db, "a", "three", 300, true);
        sent(&db);
        // The group has the list.
        let entity = entity_id(&KEY, "a");
        db.execute(
            "INSERT INTO vault_records (entity_type, entity_id, payload_ciphertext, revision, record_version_json) VALUES (?1, ?2, 'x', 1, '{}')",
            params![ENTITY_TYPE, entity],
        )
        .unwrap();
        crate::local_recovery::keep_deleted(&db, "a", 1_000, false).unwrap();
        db.execute("DELETE FROM local_entries WHERE id = 'a'", []).unwrap();
        let trash_id: String = db.query_row("SELECT id FROM local_trash WHERE item_id = 'a'", [], |row| row.get(0)).unwrap();
        assert!(crate::local_recovery::forget(&db, &trash_id).unwrap());
        assert!(passwords(&db, "a").is_empty());
        let waiting = waiting(&db, &KEY, 50).unwrap();
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].history, History { cleared_at: 300, passwords: vec![] }, "cleared at the newest it had");
        assert!(waiting[0].gone);
        written(&db, "a", true).unwrap();
        assert!(waiting_ids(&db).is_empty());
        let rows: i64 = db.query_row("SELECT COUNT(*) FROM local_password_history_sync", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0, "then the login is forgotten");

        // A login the group never had a list of: nothing to write.
        login(&db, "b", "one");
        change_password(&db, "b", "two", 100, true);
        db.execute("DELETE FROM local_entries WHERE id = 'b'", []).unwrap();
        crate::local_recovery::empty(&db).unwrap();
        assert!(waiting_ids(&db).is_empty());
        let rows: i64 = db.query_row("SELECT COUNT(*) FROM local_password_history_sync", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0);
    }

    const KEY: [u8; 32] = [5; 32];

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        ChangeStore::initialize(&db).unwrap();
        db.execute_batch(
            "CREATE TABLE local_entries (id TEXT PRIMARY KEY NOT NULL, type TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE entry_groups (entry_id TEXT NOT NULL, group_id TEXT NOT NULL);
             CREATE TABLE sync_group_state (vault_id TEXT NOT NULL PRIMARY KEY, content_key BLOB NOT NULL, transport_secret BLOB NOT NULL);
             INSERT INTO sync_group_state VALUES ('vault-a', x'0505050505050505050505050505050505050505050505050505050505050505', x'00');",
        )
        .unwrap();
        crate::local_recovery::initialize(&db).unwrap();
        db
    }

    fn login(db: &Connection, id: &str, password: &str) {
        db.execute(
            "INSERT INTO local_entries (id, type, data_json, updated_at) VALUES (?1, 'PASSWORD', ?2, 0)
             ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json",
            params![id, json!({"type": "PASSWORD", "secondaryValue": password}).to_string()],
        )
        .unwrap();
    }

    fn change_password(db: &Connection, id: &str, password: &str, now: i64, here: bool) {
        let entry = json!({"type": "PASSWORD", "secondaryValue": password});
        if here {
            crate::local_recovery::note_local_entry_write(db, id, &entry, now).unwrap();
        } else {
            crate::local_recovery::note_entry_write(db, id, &entry, now).unwrap();
        }
        login(db, id, password);
    }

    fn passwords(db: &Connection, id: &str) -> Vec<String> {
        crate::local_recovery::previous_passwords(db, id).unwrap().into_iter().map(|item| item.password).collect()
    }

    fn waiting_ids(db: &Connection) -> Vec<String> {
        waiting(db, &KEY, 50).unwrap().into_iter().map(|change| change.entry_id).collect()
    }

    fn sent(db: &Connection) {
        db.execute("UPDATE local_password_history_sync SET dirty = 0", []).unwrap();
    }

    #[test]
    fn only_changes_made_here_wait_and_a_received_list_is_never_sent_back() {
        let db = database();
        login(&db, "a", "one");
        change_password(&db, "a", "two", 100, true);
        assert_eq!(waiting_ids(&db), ["a"], "a password replaced here");
        sent(&db);
        // A change from a paired device replaces the password again: this PC keeps the old one, quietly.
        change_password(&db, "a", "three", 200, false);
        assert_eq!(passwords(&db, "a"), ["two", "one"]);
        assert!(waiting_ids(&db).is_empty());
        // The paired device's list arrives: merged, not sent back.
        let incoming = History { cleared_at: 0, passwords: vec![
            PreviousPassword { password: "two".into(), replaced_at: 201 },
            PreviousPassword { password: "zero".into(), replaced_at: 50 },
        ] };
        assert!(store_received(&db, "a", &incoming, now_millis()).unwrap());
        assert_eq!(passwords(&db, "a"), ["two", "one", "zero"]);
        assert!(waiting_ids(&db).is_empty());
        assert!(!store_received(&db, "a", &incoming, now_millis()).unwrap(), "the same list again changes nothing");
    }

    #[test]
    fn a_clear_here_waits_and_keeps_older_passwords_from_coming_back() {
        let db = database();
        login(&db, "a", "one");
        change_password(&db, "a", "two", 100, true);
        sent(&db);
        crate::local_recovery::clear_previous_passwords(&db, "a").unwrap();
        assert!(passwords(&db, "a").is_empty());
        let waiting = waiting(&db, &KEY, 50).unwrap();
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].history, History { cleared_at: 100, passwords: vec![] }, "at the newest password it showed");
        // A device that had not seen the clear sends its older list: nothing comes back.
        let stale = History { cleared_at: 0, passwords: vec![PreviousPassword { password: "one".into(), replaced_at: 100 }] };
        assert!(!store_received(&db, "a", &stale, now_millis()).unwrap());
        assert!(passwords(&db, "a").is_empty());
        // A password replaced after the clear stays.
        let later = History { cleared_at: 0, passwords: vec![PreviousPassword { password: "later".into(), replaced_at: 101 }] };
        assert!(store_received(&db, "a", &later, now_millis()).unwrap());
        assert_eq!(passwords(&db, "a"), ["later"]);
        // A password replaced here after the clear counts after it, even with this clock behind.
        change_password(&db, "a", "three", 50, true);
        let kept = crate::local_recovery::previous_passwords(&db, "a").unwrap();
        assert!(kept.contains(&item("two", 101)), "{kept:?}");
    }

    #[test]
    fn lists_from_before_this_version_wait_once_and_a_restore_moves_the_list() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE local_entries (id TEXT PRIMARY KEY NOT NULL, type TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE local_password_history (entry_id TEXT NOT NULL, password TEXT NOT NULL, replaced_at INTEGER NOT NULL);
             INSERT INTO local_entries VALUES ('old', 'PASSWORD', '{}', 0), ('other', 'PASSWORD', '{}', 0), ('new', 'PASSWORD', '{}', 0);
             INSERT INTO local_password_history VALUES ('old', 'x', 1), ('old', 'y', 2), ('other', 'z', 3), ('deleted', 'w', 4);",
        )
        .unwrap();
        crate::local_recovery::initialize(&db).unwrap();
        assert_eq!(waiting_ids(&db), ["old", "other"], "an update writes the lists of logins this PC has");
        sent(&db);
        crate::local_recovery::initialize(&db).unwrap();
        assert!(waiting_ids(&db).is_empty(), "only once");
        crate::local_recovery::move_history(&db, "old", "new").unwrap();
        assert_eq!(passwords(&db, "new"), ["y", "x"]);
        assert_eq!(waiting_ids(&db), ["new"]);
        // A list with nothing to say that the group never had stops waiting.
        mark_dirty(&db, "empty").unwrap();
        assert_eq!(waiting_ids(&db), ["new"]);
    }

    #[test]
    fn the_gate_needs_every_other_member_to_announce_password_history() {
        let db = database();
        let group = crate::appearance::tests::membership(&[("pc", true), ("phone", true)]);
        let announce = |list: &[&str]| {
            let list: Vec<String> = list.iter().map(|feature| (*feature).to_owned()).collect();
            crate::appearance::record_peer_features(&db, "vault-a", "phone", &list).unwrap();
        };
        announce(&[crate::protocol::SIGN_IN_METHODS_FEATURE]);
        assert!(!crate::appearance::gate_open_for(&db, &group, "pc", FEATURE), "a 2.5.x phone: closed");
        announce(&crate::protocol::SYNC_FEATURES);
        assert!(crate::appearance::gate_open_for(&db, &group, "pc", FEATURE));
    }

    fn signed(device: &str, sequence: u64, version: RecordVersion, at: &str, entry_id: &str, history: &History) -> ChangeRecord {
        let signer = ed25519_dalek::SigningKey::from_bytes(&[9; 32]);
        let mutation = format!("m-{device}-{sequence}");
        let id = entity_id(&KEY, entry_id);
        let body = serde_json::to_vec(&payload_json(entry_id, history)).unwrap();
        let encrypted = payload::encrypt(&KEY, ENTITY_TYPE, "vault-a", &mutation, &id, &body).unwrap();
        ChangeRecord::create_signed_with("vault-a", device, sequence, GENESIS_HASH, mutation, ENTITY_TYPE, &id,
            ChangeKind::Upsert, 0, version, at, encrypted.ciphertext, encrypted.nonce,
            |bytes| Ok::<_, ()>(ed25519_dalek::Signer::sign(&signer, bytes).to_bytes()))
            .unwrap()
    }

    fn item(password: &str, replaced_at: i64) -> PreviousPassword {
        PreviousPassword { password: password.into(), replaced_at }
    }

    #[test]
    fn a_snapshot_merges_every_value_and_adoption_keeps_what_this_pc_adds() {
        let phone = History { cleared_at: 0, passwords: vec![item("p1", 1000)] };
        let phone_later = History { cleared_at: 2500, passwords: vec![] };
        let pc = History { cleared_at: 0, passwords: vec![item("p3", 3000), item("p1", 1000)] };
        let one = signed("phone", 1, RecordVersion::from_entries([("phone", 1)]), "2026-12-16T10:00:00Z", "a", &phone);
        let two = signed("phone", 2, RecordVersion::from_entries([("phone", 2)]), "2026-12-16T10:05:00Z", "a", &phone_later);
        let three = signed("laptop", 1, RecordVersion::from_entries([("phone", 1), ("laptop", 1)]), "2026-12-16T10:06:00Z", "a", &pc);
        let same = signed("phone", 3, RecordVersion::from_entries([("phone", 3)]), "2026-12-16T10:07:00Z", "b",
            &History { cleared_at: 0, passwords: vec![item("q", 5)] });
        let chosen = snapshot_choices(&[&one, &two, &three, &same], &KEY, now_millis());
        assert_eq!(chosen.len(), 2);
        let a = chosen.iter().find(|choice| choice.entry_id == "a").unwrap();
        assert_eq!(a.history, History { cleared_at: 2500, passwords: vec![item("p3", 3000)] });
        assert_eq!(a.operation.hash, three.hash, "the latest writer of the maximal changes");

        let db = database();
        // Adoption keeps the history of logins this PC has only.
        db.execute_batch("INSERT INTO local_entries (id, type, data_json, updated_at) VALUES
            ('a', 'PASSWORD', '{}', 0), ('b', 'PASSWORD', '{}', 0), ('c', 'PASSWORD', '{}', 0);").unwrap();
        store_local(&db, "a", &History { cleared_at: 0, passwords: vec![item("mine", 4000), item("p1", 1000)] }, Some(false)).unwrap();
        store_local(&db, "b", &History { cleared_at: 0, passwords: vec![item("q", 5)] }, Some(false)).unwrap();
        store_local(&db, "c", &History { cleared_at: 0, passwords: vec![item("only here", 6)] }, Some(false)).unwrap();
        adopt_from_snapshot(&db, &chosen).unwrap();
        assert_eq!(passwords(&db, "a"), ["mine", "p3"], "p1 was cleared on the phone");
        assert_eq!(waiting_ids(&db), ["a", "c"], "b equals the group's list");
    }
}
