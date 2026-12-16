//! Protocol `item-usage-v1` ([FEATURE]), shared with Android (`ItemUsageSyncRules.kt`): how often each
//! device used each saved item, so "Most used" and use counts are the same on every device.
//!
//! - One record per device: entity type [ENTITY_TYPE], entity id = the author's own device ID (a
//!   device publishes only its own uses), always an upsert. A new version replaces the old one;
//!   history compaction drops the old ones.
//! - Plaintext `{"itemUsage":{"reset":{"id":"<id>","at":<ms>},"items":{"<item id>":[score,count,lastUsedAt]}}}`,
//!   encrypted like every entity. Ids, numbers and times only: no titles, accounts, sites or values.
//! - Totals ([combine]) add the records of the active members that share the current reset.
//! - Reset ("Reset use counts"): a device starts a new [Reset] (a random id and the time). The latest
//!   reset ([newer]) wins everywhere: a device that receives a newer one clears its own uses and
//!   adopts it, and every record with an older reset counts for nothing.
//! - Written only while every other active member announced [FEATURE] (`appearance::gate_open_for`):
//!   released builds stop a writer's chain at an unknown entity type.
//!
//! The vectors in `fixtures/item-usage-v1.json` are byte-identical with Android's.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use crate::{
    change_store::{ChangeStore, StoredVaultRecord},
    identity::{DeviceIdentity, DeviceIdentityStore},
    payload,
    protocol::{RecordVersion, VersionRelation},
    sync::{ChangeKind, ChangeRecord, GENESIS_HASH},
};

pub const FEATURE: &str = "item-usage-v1";
pub const ENTITY_TYPE: &str = "item_usage";
/// The most items one record carries: the highest scores now.
pub const MAX_ITEMS: usize = 1000;
/// The most items a received record may hold.
pub const MAX_RECEIVED_ITEMS: usize = 2000;
/// A device publishes its uses at most this often, unless a reset waits. Uses are never urgent.
pub const MIN_PUBLISH_MS: i64 = 15 * 60 * 1000;
const MAX_SCORE: f64 = 10_000_000.0;
/// 2100-01-01: a later time is not a real use.
const MAX_TIME: i64 = 4_102_444_800_000;

/// A reset of every device's counts. The default (empty id, time 0) means none ever happened.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reset {
    pub id: String,
    pub at: i64,
}

/// One item's uses: a score that halves every 30 days, a plain count and the last use.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Use {
    pub score: f64,
    pub count: i64,
    pub last_used_at: i64,
}

/// One device's uses since [Record::reset].
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Record {
    pub reset: Reset,
    pub items: BTreeMap<String, Use>,
}

/// True when `a` is later than `b`: by time, then by id, so every device picks the same one.
pub fn newer(a: &Reset, b: &Reset) -> bool {
    a.at > b.at || (a.at == b.at && a.id > b.id)
}

/// The latest of `resets` and none.
pub fn current<'a>(resets: impl IntoIterator<Item = &'a Reset>) -> Reset {
    resets.into_iter().fold(Reset::default(), |best, next| if newer(next, &best) { next.clone() } else { best })
}

fn valid_reset_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

/// A whole number, written as an integer or as a float without a fraction (as Android may).
fn whole(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| value.as_f64().filter(|number| number.is_finite() && number.fract() == 0.0 && number.abs() < 9.0e15).map(|number| number as i64))
}

/// A decrypted payload, or `None` when anything is malformed. Extra keys are ignored.
pub fn parse_payload(payload: &Value) -> Option<Record> {
    let body = payload.get("itemUsage")?.as_object()?;
    let reset = body.get("reset")?.as_object()?;
    let id = reset.get("id")?.as_str()?.to_owned();
    let at = whole(reset.get("at")?)?;
    let reset_valid = if id.is_empty() { at == 0 } else { valid_reset_id(&id) && (1..=MAX_TIME).contains(&at) };
    if !reset_valid {
        return None;
    }
    let items_json = body.get("items")?.as_object()?;
    if items_json.len() > MAX_RECEIVED_ITEMS {
        return None;
    }
    let mut items = BTreeMap::new();
    for (item, value) in items_json {
        if item.trim().is_empty() || item.chars().count() > 256 || item.chars().any(char::is_control) {
            return None;
        }
        let array = value.as_array().filter(|array| array.len() == 3)?;
        let score = array[0].as_f64()?;
        let count = whole(&array[1])?;
        let last = whole(&array[2])?;
        if !score.is_finite() || !(0.0..=MAX_SCORE).contains(&score) || !(0..=i64::from(i32::MAX)).contains(&count) || !(0..=MAX_TIME).contains(&last) {
            return None;
        }
        items.insert(item.clone(), Use { score, count, last_used_at: last });
    }
    Some(Record { reset: Reset { id, at }, items })
}

pub fn payload_json(record: &Record) -> Value {
    let items: Map<String, Value> =
        record.items.iter().map(|(id, used)| (id.clone(), json!([used.score, used.count, used.last_used_at]))).collect();
    json!({ "itemUsage": { "reset": { "id": record.reset.id, "at": record.reset.at }, "items": items } })
}

/// The items a record carries: all of `uses`, or the [MAX_ITEMS] highest scores at `now`.
pub fn payload_items(uses: &BTreeMap<String, Use>, now: i64) -> BTreeMap<String, Use> {
    if uses.len() <= MAX_ITEMS {
        return uses.clone();
    }
    let mut ranked: Vec<(&String, &Use)> = uses.iter().collect();
    ranked.sort_by(|a, b| {
        let score = |used: &Use| crate::item_usage::decayed(used.score, now - used.last_used_at);
        score(b.1).total_cmp(&score(a.1)).then_with(|| a.0.cmp(b.0))
    });
    ranked.into_iter().take(MAX_ITEMS).map(|(id, used)| (id.clone(), *used)).collect()
}

/// The uses of every device together: this device's `local` record and the `peers` records of the
/// `active` members that share the current reset. Per item: the counts add up, the last use is the
/// latest, and the scores add up as they weigh at that latest use, so the total decays like one record.
pub fn combine(local: &Record, peers: &BTreeMap<String, Record>, active: &BTreeSet<String>, local_device: &str) -> BTreeMap<String, Use> {
    let counted: Vec<&Record> =
        peers.iter().filter(|(device, _)| active.contains(*device) && device.as_str() != local_device).map(|(_, record)| record).collect();
    let reset = current(counted.iter().map(|record| &record.reset).chain(std::iter::once(&local.reset)));
    let mut total: BTreeMap<String, Use> = BTreeMap::new();
    for record in std::iter::once(local).chain(counted).filter(|record| record.reset == reset) {
        for (id, used) in &record.items {
            total
                .entry(id.clone())
                .and_modify(|before| {
                    let last = before.last_used_at.max(used.last_used_at);
                    before.score = crate::item_usage::decayed(before.score, last - before.last_used_at)
                        + crate::item_usage::decayed(used.score, last - used.last_used_at);
                    before.count = (before.count + used.count).min(i64::from(i32::MAX));
                    before.last_used_at = last;
                })
                .or_insert(*used);
        }
    }
    total
}

/// Whether this device's record publishes now: something changed since the last record, and either
/// a reset waits to go out or [MIN_PUBLISH_MS] passed since the last one.
pub fn publish_due(changed_at: i64, published_change: i64, reset_id: &str, published_reset: &str, published_at: i64, now: i64) -> bool {
    changed_at != published_change && (reset_id != published_reset || now - published_at >= MIN_PUBLISH_MS || now < published_at)
}

// ---------------------------------------------------------------------------
// Storage in the vault database: this PC's reset and publish state, and the peers' records.

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS local_item_usage_state (
        id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
        reset_id TEXT NOT NULL,
        reset_at INTEGER NOT NULL,
        changed_at INTEGER NOT NULL,
        published_change INTEGER NOT NULL,
        published_at INTEGER NOT NULL,
        published_reset TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS peer_item_usage (
        device_id TEXT NOT NULL PRIMARY KEY,
        record_json TEXT NOT NULL,
        occurred_at_utc TEXT NOT NULL
    );";

/// This PC's reset and publish state.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LocalState {
    pub reset: Reset,
    pub changed_at: i64,
    pub published_change: i64,
    pub published_at: i64,
    pub published_reset: String,
}

pub fn local_state(connection: &Connection) -> rusqlite::Result<LocalState> {
    connection.execute_batch(SCHEMA)?;
    let state = connection
        .query_row(
            "SELECT reset_id, reset_at, changed_at, published_change, published_at, published_reset FROM local_item_usage_state WHERE id = 1",
            [],
            |row| {
                Ok(LocalState {
                    reset: Reset { id: row.get(0)?, at: row.get(1)? },
                    changed_at: row.get(2)?,
                    published_change: row.get(3)?,
                    published_at: row.get(4)?,
                    published_reset: row.get(5)?,
                })
            },
        )
        .optional()?;
    match state {
        Some(state) => Ok(state),
        // A PC that counted before syncing: its uses count as changed once, so they are shared.
        None => {
            let used: bool = connection
                .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_item_usage')", [], |row| row.get(0))
                .and_then(|exists: bool| if exists { connection.query_row("SELECT EXISTS(SELECT 1 FROM local_item_usage)", [], |row| row.get(0)) } else { Ok(false) })?;
            Ok(LocalState { changed_at: i64::from(used), ..LocalState::default() })
        }
    }
}

fn save_state(connection: &Connection, state: &LocalState) -> rusqlite::Result<()> {
    connection.execute_batch(SCHEMA)?;
    connection.execute(
        "INSERT INTO local_item_usage_state (id, reset_id, reset_at, changed_at, published_change, published_at, published_reset)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (id) DO UPDATE SET reset_id = ?1, reset_at = ?2, changed_at = ?3, published_change = ?4,
             published_at = ?5, published_reset = ?6",
        params![state.reset.id, state.reset.at, state.changed_at, state.published_change, state.published_at, state.published_reset],
    )?;
    Ok(())
}

/// Something changed in this PC's record at `now`: the change time always moves forward.
pub fn touch(connection: &Connection, now: i64) -> rusqlite::Result<()> {
    let mut state = local_state(connection)?;
    state.changed_at = now.max(state.changed_at + 1);
    save_state(connection, &state)
}

/// "Reset use counts": forgets this PC's uses and starts a new reset, which the other devices adopt.
pub fn reset_all(connection: &Connection, now: i64) -> rusqlite::Result<()> {
    let mut state = local_state(connection)?;
    crate::item_usage::forget_all(connection)?;
    state.reset = Reset { id: uuid::Uuid::new_v4().to_string(), at: now.max(state.reset.at + 1) };
    state.changed_at = now.max(state.changed_at + 1);
    save_state(connection, &state)
}

/// A peer's record carried a newer reset: forget this PC's uses and adopt it. True when it did.
pub fn adopt_reset(connection: &Connection, reset: &Reset, now: i64) -> rusqlite::Result<bool> {
    let mut state = local_state(connection)?;
    if !newer(reset, &state.reset) {
        return Ok(false);
    }
    crate::item_usage::forget_all(connection)?;
    state.reset = reset.clone();
    state.changed_at = now.max(state.changed_at + 1);
    save_state(connection, &state)?;
    Ok(true)
}

/// This PC's own record: its uses and its reset.
pub fn local_record(connection: &Connection) -> rusqlite::Result<Record> {
    Ok(Record { reset: local_state(connection)?.reset, items: crate::item_usage::local_uses(connection)? })
}

/// The peers' latest records, by device ID. A row that no longer reads is skipped.
pub fn peers(connection: &Connection) -> rusqlite::Result<BTreeMap<String, (Record, String)>> {
    connection.execute_batch(SCHEMA)?;
    let rows = connection
        .prepare("SELECT device_id, record_json, occurred_at_utc FROM peer_item_usage")?
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(device, json, at)| {
            let record = serde_json::from_str::<Value>(&json).ok().and_then(|value| parse_payload(&value))?;
            Some((device, (record, at)))
        })
        .collect())
}

fn save_peer(connection: &Connection, device: &str, record: &Record, occurred_at: &str) -> rusqlite::Result<()> {
    connection.execute_batch(SCHEMA)?;
    connection.execute(
        "INSERT INTO peer_item_usage (device_id, record_json, occurred_at_utc) VALUES (?1, ?2, ?3)
         ON CONFLICT (device_id) DO UPDATE SET record_json = ?2, occurred_at_utc = ?3",
        params![device, payload_json(record).to_string(), occurred_at],
    )?;
    Ok(())
}

/// The group as totals need it: this PC's device ID and the active members. `None` outside a group.
pub(crate) fn group(vault: &crate::vault::UnlockedVault) -> Option<(String, BTreeSet<String>)> {
    let local = vault.local_device_id()?;
    let events = vault.stored_membership().ok()?;
    if events.is_empty() {
        return None;
    }
    let membership = crate::membership::verify(&events).ok()?;
    let active: BTreeSet<String> = membership.members.values().filter(|member| member.active).map(|member| member.device_id.clone()).collect();
    (active.contains(&local) && active.len() >= 2).then_some((local, active))
}

/// Every device's uses together at this moment ([combine]); outside a group, this PC's own.
pub fn totals(connection: &Connection, group: Option<&(String, BTreeSet<String>)>) -> rusqlite::Result<BTreeMap<String, Use>> {
    let local = local_record(connection)?;
    let Some((local_device, active)) = group else { return Ok(local.items) };
    let peers: BTreeMap<String, Record> = peers(connection)?.into_iter().map(|(device, (record, _))| (device, record)).collect();
    Ok(combine(&local, &peers, active, local_device))
}

/// This PC's own uses when they share the current reset (for "on this PC" counts), else none.
pub fn local_counted(connection: &Connection, group: Option<&(String, BTreeSet<String>)>) -> rusqlite::Result<BTreeMap<String, Use>> {
    let local = local_record(connection)?;
    let Some((local_device, active)) = group else { return Ok(local.items) };
    let peers = peers(connection)?;
    let reset = current(
        peers.iter().filter(|(device, _)| active.contains(*device) && *device != local_device).map(|(_, (record, _))| &record.reset)
            .chain(std::iter::once(&local.reset)),
    );
    Ok(if local.reset == reset { local.items } else { BTreeMap::new() })
}

// ---------------------------------------------------------------------------
// Writing this PC's record, and applying the peers'.

/// Writes this PC's record as a signed change when it is due and the gate is open. Returns true
/// when a change was written. The vault lock must be held.
pub(crate) fn flush(vault: &mut crate::vault::UnlockedVault, identity_store: &DeviceIdentityStore) -> Result<bool, String> {
    let events = vault.stored_membership().map_err(|error| error.to_string())?;
    if events.is_empty() || !identity_store.exists() {
        return Ok(false);
    }
    let membership = crate::membership::verify(&events).map_err(|error| error.to_string())?;
    let local = identity_store.get_or_create().map_err(|error| error.to_string())?;
    let db = vault.connection();
    if !crate::appearance::gate_open_for(db, &membership, &local.device_id, FEATURE) {
        return Ok(false);
    }
    let now = crate::activity::now_millis() as i64;
    let state = local_state(db).map_err(|error| error.to_string())?;
    if !publish_due(state.changed_at, state.published_change, &state.reset.id, &state.published_reset, state.published_at, now) {
        return Ok(false);
    }
    let record = Record { reset: state.reset.clone(), items: payload_items(&crate::item_usage::local_uses(db).map_err(|error| error.to_string())?, now) };
    write_change(db, identity_store, &local, &membership.vault_id, &record).map_err(|error| error.to_string())?;
    let mut published = local_state(db).map_err(|error| error.to_string())?;
    published.published_change = state.changed_at;
    published.published_at = now;
    published.published_reset = state.reset.id;
    save_state(db, &published).map_err(|error| error.to_string())?;
    Ok(true)
}

/// [flush]; failures are only logged: the uses stay due.
pub(crate) fn flush_installed(vault: &mut crate::vault::UnlockedVault, identity_store: &DeviceIdentityStore) {
    if let Err(error) = flush(vault, identity_store) {
        crate::activity::diagnostic(crate::activity::Category::Sync, "Use counts kept for a later sync", error);
    }
}

/// Signs this PC's record as the next link of its chain, with record version = current version with
/// this device's counter + 1, in one transaction with the head and record.
fn write_change(
    db: &mut Connection,
    identity_store: &DeviceIdentityStore,
    local: &DeviceIdentity,
    vault_id: &str,
    record: &Record,
) -> Result<(), Box<dyn std::error::Error>> {
    let content_key: zeroize::Zeroizing<Vec<u8>> =
        zeroize::Zeroizing::new(db.query_row("SELECT content_key FROM sync_group_state WHERE vault_id = ?1", [vault_id], |row| row.get(0))?);
    let head: Option<(i64, String)> = db
        .query_row(
            "SELECT sequence, hash FROM sync_device_heads WHERE vault_id = ?1 AND device_id = ?2",
            params![vault_id, local.device_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (sequence, previous_hash) = head.map_or((1, GENESIS_HASH.to_owned()), |(sequence, hash)| (sequence as u64 + 1, hash));
    let entity_id = local.device_id.as_str();
    let current = ChangeStore::record(db, ENTITY_TYPE, entity_id)?;
    let base_revision = current.as_ref().map_or(0, |record| record.revision);
    let mut counters = current
        .as_ref()
        .map(|record| serde_json::from_str::<RecordVersion>(&record.record_version_json))
        .transpose()?
        .unwrap_or_default()
        .counters()
        .clone();
    *counters.entry(local.device_id.clone()).or_default() += 1;
    let version = RecordVersion::new(counters);
    let mutation_id = uuid::Uuid::new_v4().to_string();
    let encrypted =
        payload::encrypt_in(db, &content_key, ENTITY_TYPE, vault_id, &mutation_id, entity_id, &serde_json::to_vec(&payload_json(record))?)?;
    let occurred_at = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339)?;
    let operation = ChangeRecord::create_signed_with(
        vault_id,
        &local.device_id,
        sequence,
        previous_hash,
        mutation_id,
        ENTITY_TYPE,
        entity_id,
        ChangeKind::Upsert,
        base_revision,
        version.clone(),
        &occurred_at,
        encrypted.ciphertext,
        encrypted.nonce,
        |message| identity_store.sign(message),
    )?;
    let stored = StoredVaultRecord {
        entity_type: ENTITY_TYPE.to_owned(),
        entity_id: entity_id.to_owned(),
        payload_ciphertext: operation.payload_ciphertext.clone(),
        revision: base_revision + 1,
        record_version_json: serde_json::to_string(&version)?,
    };
    ChangeStore::save_record_and_operation(db, &stored, &operation, local)?;
    Ok(())
}

/// How an incoming record meets the stored one of its device. Only the device itself writes it, so a
/// later version applies; a concurrent one (a device restored from an old copy) goes by the later
/// time, then the greater device. `None` stored: it applies.
pub fn incoming_applies(relation: Option<VersionRelation>, stored_at: Option<&str>, incoming_at: &str, device: &str) -> bool {
    match relation {
        None | Some(VersionRelation::After) => true,
        Some(VersionRelation::Before | VersionRelation::Equal) => false,
        Some(_) => crate::appearance::incoming_wins(
            &crate::appearance::Stamp::new(stored_at, stored_at.map(|_| device)),
            &crate::appearance::Stamp::new(Some(incoming_at), Some(device)),
        ),
    }
}

/// Stores a verified incoming record inside the apply transaction, and adopts a newer reset. True
/// when it applied. `relation` is the change's relation to the stored record version, if any.
pub(crate) fn store_received(
    connection: &Connection,
    operation: &ChangeRecord,
    record: &Record,
    relation: Option<VersionRelation>,
) -> rusqlite::Result<bool> {
    let stored_at = peers(connection)?.remove(&operation.device_id).map(|(_, at)| at);
    if !incoming_applies(relation, stored_at.as_deref(), &operation.occurred_at_utc, &operation.device_id) {
        return Ok(false);
    }
    save_peer(connection, &operation.device_id, record, &operation.occurred_at_utc)?;
    adopt_reset(connection, &record.reset, crate::activity::now_millis() as i64)?;
    Ok(true)
}

/// The newest record of each device in a joining snapshot: of its readable changes that no other
/// change includes, the last writer. A record under another device's id is never taken.
pub(crate) fn snapshot_choices<'a>(operations: &[&'a ChangeRecord], content_key: &[u8]) -> Vec<(&'a ChangeRecord, Record)> {
    let mut by_device: BTreeMap<&str, Vec<(&ChangeRecord, Record)>> = BTreeMap::new();
    for operation in operations {
        if operation.entity_type != ENTITY_TYPE || operation.kind != ChangeKind::Upsert || operation.entity_id != operation.device_id {
            continue;
        }
        let Ok(plaintext) = payload::decrypt(content_key, operation) else { continue };
        let Some(record) = serde_json::from_slice::<Value>(&plaintext).ok().and_then(|value| parse_payload(&value)) else { continue };
        by_device.entry(operation.device_id.as_str()).or_default().push((operation, record));
    }
    by_device
        .into_values()
        .filter_map(|candidates| {
            let latest: Vec<&(&ChangeRecord, Record)> = candidates
                .iter()
                .filter(|(operation, _)| {
                    candidates.iter().all(|(other, _)| operation.record_version.relation_to(&other.record_version) != VersionRelation::Before)
                })
                .collect();
            latest
                .into_iter()
                .reduce(|best, next| {
                    let wins = crate::appearance::incoming_wins(
                        &crate::appearance::Stamp::new(Some(&best.0.occurred_at_utc), Some(&best.0.device_id)),
                        &crate::appearance::Stamp::new(Some(&next.0.occurred_at_utc), Some(&next.0.device_id)),
                    );
                    if wins { next } else { best }
                })
                .cloned()
        })
        .collect()
}

/// After a join: keep each device's newest record and adopt the latest reset. Best effort.
pub(crate) fn adopt_from_snapshot(connection: &Connection, choices: &[(&ChangeRecord, Record)]) -> rusqlite::Result<()> {
    let now = crate::activity::now_millis() as i64;
    for (operation, record) in choices {
        save_peer(connection, &operation.device_id, record, &operation.occurred_at_utc)?;
        adopt_reset(connection, &record.reset, now)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../fixtures/item-usage-v1.json")).unwrap()
    }

    fn reset(value: &Value) -> Reset {
        Reset { id: value["id"].as_str().unwrap().to_owned(), at: value["at"].as_i64().unwrap() }
    }

    fn items(value: &Value) -> BTreeMap<String, Use> {
        value
            .as_object()
            .unwrap()
            .iter()
            .map(|(id, array)| {
                (id.clone(), Use { score: array[0].as_f64().unwrap(), count: array[1].as_i64().unwrap(), last_used_at: array[2].as_i64().unwrap() })
            })
            .collect()
    }

    fn record(value: &Value) -> Record {
        Record { reset: reset(&value["reset"]), items: items(&value["items"]) }
    }

    #[test]
    fn constants_match_the_vectors() {
        let vectors = vectors();
        assert_eq!(vectors["feature"], FEATURE);
        assert_eq!(vectors["entityType"], ENTITY_TYPE);
        assert_eq!(vectors["halfLifeMs"].as_f64().unwrap(), crate::item_usage::HALF_LIFE_MS);
        assert_eq!(vectors["minPublishMs"].as_i64().unwrap(), MIN_PUBLISH_MS);
        assert_eq!(vectors["maxItems"].as_u64().unwrap() as usize, MAX_ITEMS);
        assert!(crate::protocol::SYNC_FEATURES.contains(&FEATURE));
    }

    #[test]
    fn parses_the_vector_payloads() {
        for case in vectors()["parse"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let plaintext: Value = serde_json::from_str(case["plaintext"].as_str().unwrap()).unwrap();
            let parsed = parse_payload(&plaintext);
            if case["valid"].as_bool().unwrap() {
                let parsed = parsed.unwrap_or_else(|| panic!("{name}"));
                assert_eq!(parsed, record(&case["expected"]), "{name}");
                assert_eq!(parse_payload(&payload_json(&parsed)), Some(parsed), "{name} reads back");
            } else {
                assert_eq!(parsed, None, "{name}");
            }
        }
    }

    #[test]
    fn picks_the_latest_reset() {
        for case in vectors()["newer"].as_array().unwrap() {
            assert_eq!(newer(&reset(&case["a"]), &reset(&case["b"])), case["expected"].as_bool().unwrap(), "{}", case["name"]);
        }
    }

    #[test]
    fn adds_up_the_devices_that_share_the_current_reset() {
        for case in vectors()["combine"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let peers: BTreeMap<String, Record> = case["peers"].as_object().unwrap().iter().map(|(device, value)| (device.clone(), record(value))).collect();
            let active: BTreeSet<String> = case["active"].as_array().unwrap().iter().map(|id| id.as_str().unwrap().to_owned()).collect();
            let total = combine(&record(&case["local"]), &peers, &active, case["localDeviceId"].as_str().unwrap());
            let expected = items(&case["expected"]);
            assert_eq!(total.keys().collect::<Vec<_>>(), expected.keys().collect::<Vec<_>>(), "{name}");
            for (id, used) in expected {
                let got = total[&id];
                assert!((got.score - used.score).abs() < 1e-9, "{name} {id} score {} != {}", got.score, used.score);
                assert_eq!((got.count, got.last_used_at), (used.count, used.last_used_at), "{name} {id}");
            }
        }
    }

    #[test]
    fn publishes_when_due() {
        for case in vectors()["publishDue"].as_array().unwrap() {
            let due = publish_due(
                case["changedAt"].as_i64().unwrap(),
                case["publishedChange"].as_i64().unwrap(),
                case["resetId"].as_str().unwrap(),
                case["publishedReset"].as_str().unwrap(),
                case["publishedAt"].as_i64().unwrap(),
                case["now"].as_i64().unwrap(),
            );
            assert_eq!(due, case["expected"].as_bool().unwrap(), "{}", case["name"]);
        }
    }

    #[test]
    fn a_record_carries_the_highest_scores_only() {
        let now = 1_790_000_000_000;
        let uses: BTreeMap<String, Use> =
            (1..=MAX_ITEMS + 5).map(|n| (format!("id-{n}"), Use { score: n as f64, count: 1, last_used_at: now })).collect();
        let carried = payload_items(&uses, now);
        assert_eq!(carried.len(), MAX_ITEMS);
        assert!(!carried.contains_key("id-1"));
        assert!(carried.contains_key(&format!("id-{}", MAX_ITEMS + 5)));
    }

    #[test]
    fn a_reset_clears_this_pc_and_a_newer_one_is_adopted_once() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE local_entries (id TEXT PRIMARY KEY, type TEXT NOT NULL, data_json TEXT NOT NULL);
                INSERT INTO local_entries VALUES ('mail', 'PASSWORD', '{}');")
            .unwrap();
        crate::item_usage::record(&connection, "mail", 1_000).unwrap();
        assert_eq!(local_state(&connection).unwrap().changed_at, 1_000);
        reset_all(&connection, 2_000).unwrap();
        let state = local_state(&connection).unwrap();
        assert!(local_record(&connection).unwrap().items.is_empty());
        assert_eq!(state.reset.at, 2_000);
        // An older reset from a peer changes nothing; a newer one clears again.
        crate::item_usage::record(&connection, "mail", 3_000).unwrap();
        assert!(!adopt_reset(&connection, &Reset { id: "old".into(), at: 1_500 }, 4_000).unwrap());
        assert_eq!(local_record(&connection).unwrap().items.len(), 1);
        assert!(adopt_reset(&connection, &Reset { id: "new".into(), at: 5_000 }, 6_000).unwrap());
        assert!(local_record(&connection).unwrap().items.is_empty());
        assert_eq!(local_state(&connection).unwrap().reset, Reset { id: "new".into(), at: 5_000 });
    }

    #[test]
    fn the_flame_uses_every_device() {
        // USPS: 9 uses on the phone, 2 on this PC. This PC alone has fewer than 3 (MIN_USES).
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(r#"CREATE TABLE local_entries (id TEXT PRIMARY KEY, type TEXT NOT NULL, data_json TEXT NOT NULL);
                INSERT INTO local_entries VALUES ('usps', 'PASSWORD', '{"title":"USPS","tertiaryValue":"https://reg.usps.com"}');"#)
            .unwrap();
        let now = 1_790_000_000_000;
        crate::item_usage::record(&connection, "usps", now).unwrap();
        crate::item_usage::record(&connection, "usps", now).unwrap();
        assert!(crate::item_usage::most_used(&connection, now, None).unwrap().is_empty());
        let phone = Record { reset: Reset::default(), items: BTreeMap::from([("usps".to_owned(), Use { score: 9.0, count: 9, last_used_at: now })]) };
        save_peer(&connection, "phone", &phone, "2026-12-10T10:00:00Z").unwrap();
        let group = ("pc".to_owned(), BTreeSet::from(["pc".to_owned(), "phone".to_owned()]));
        assert_eq!(crate::item_usage::most_used(&connection, now, Some(&group)).unwrap(), BTreeSet::from(["usps".to_owned()]));
        assert_eq!(totals(&connection, Some(&group)).unwrap()["usps"].count, 11);
        assert_eq!(local_counted(&connection, Some(&group)).unwrap()["usps"].count, 2);
        // A removed phone no longer counts.
        let alone = ("pc".to_owned(), BTreeSet::from(["pc".to_owned(), "laptop".to_owned()]));
        assert_eq!(totals(&connection, Some(&alone)).unwrap()["usps"].count, 2);
    }
}
