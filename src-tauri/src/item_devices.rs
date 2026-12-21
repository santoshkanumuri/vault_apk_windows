//! "On your devices" under an item (rule `item-devices-v1`, Android `ItemDevicesRules`): the facts
//! `src/lib/itemDevices.ts` reads the line from, taken from what sync already stores. The item's
//! record state and held changes (history compaction always keeps the change that equals the state,
//! `checkpoint::keep_set` rule 2), the group's members, and each active peer's verified progress
//! (`sync_peer_progress`, from a Wi-Fi exchange or a signed Drive report). Display only: nothing is
//! written or sent. Shared vectors: `fixtures/item-devices-v1.json`.

use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use crate::{membership::VerifiedMembership, progress::SyncProgress, protocol::RecordVersion};

const ENTITY_TYPE: &str = "entry";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub device_id: String,
    /// Empty when the device has no name here; the page says "Paired device".
    pub name: String,
    pub active: bool,
}

/// One held change of the item, without its payload. `version` is its record version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Held {
    pub device_id: String,
    pub sequence: u64,
    pub delete: bool,
    pub version: BTreeMap<String, u64>,
    /// When the author made it (its clock), Unix ms; 0 when unreadable.
    pub at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDeviceFacts {
    pub local_id: String,
    pub members: Vec<Member>,
    /// The item's record version here; `None` when it has none or it can't be read.
    pub state: Option<BTreeMap<String, u64>>,
    pub changes: Vec<Held>,
    /// Per active peer that reported verified progress: the head it applied of each author.
    pub applied: BTreeMap<String, BTreeMap<String, u64>>,
}

fn counters(json: &str) -> Option<BTreeMap<String, u64>> {
    serde_json::from_str::<RecordVersion>(json).ok().map(|version| version.counters().clone())
}

/// The facts for item `entity_id` of the group `membership`, as seen by `local_id`. `names` maps a device
/// ID to its name here.
pub fn facts(db: &Connection, membership: &VerifiedMembership, local_id: &str, names: &BTreeMap<String, String>,
    entity_id: &str) -> rusqlite::Result<ItemDeviceFacts> {
    let vault_id = &membership.vault_id;
    let members: Vec<Member> = membership.members.values().map(|member| Member {
        device_id: member.device_id.clone(),
        name: names.get(&member.device_id).cloned().unwrap_or_default(),
        active: member.active,
    }).collect();
    let state = db
        .query_row("SELECT record_version_json FROM vault_records WHERE entity_type = ?1 AND entity_id = ?2",
            params![ENTITY_TYPE, entity_id], |row| row.get::<_, String>(0))
        .optional()?
        .and_then(|json| counters(&json));
    let changes = db
        .prepare("SELECT device_id, sequence, kind, record_version_json, occurred_at_utc FROM sync_operations
                  WHERE vault_id = ?1 AND entity_type = ?2 AND entity_id = ?3 ORDER BY device_id, sequence")?
        .query_map(params![vault_id, ENTITY_TYPE, entity_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?,
                row.get::<_, String>(4)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        // A change whose version can't be read explains nothing.
        .filter_map(|(device_id, sequence, kind, version, at)| Some(Held {
            device_id,
            sequence: sequence.max(0) as u64,
            delete: kind == "delete",
            version: counters(&version)?,
            at: OffsetDateTime::parse(&at, &Rfc3339).map(|at| (at.unix_timestamp_nanos() / 1_000_000) as i64).unwrap_or(0),
        }))
        .collect();
    // Only active members' reports count (a removed device may report anything); this PC's own isn't a peer's.
    let mut applied = BTreeMap::new();
    let reports: Vec<(String, String)> = db
        .prepare("SELECT peer_device_id, progress_json FROM sync_peer_progress WHERE vault_id = ?1")?
        .query_map([vault_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (peer, json) in reports {
        let active = membership.members.get(&peer).is_some_and(|member| member.active);
        if !active || peer == local_id {
            continue;
        }
        if let Ok(progress) = SyncProgress::parse(json.as_bytes()) {
            applied.insert(peer, progress.applied.into_iter().map(|(author, (sequence, _))| (author, sequence)).collect());
        }
    }
    Ok(ItemDeviceFacts { local_id: local_id.to_owned(), members, state, changes, applied })
}

#[cfg(test)]
mod tests {
    use rusqlite::params;

    use super::*;
    use crate::{membership::VerifiedMember, vault::VaultStore};

    /// The witness as `itemDevices.ts` picks it: the held upsert whose version equals the state, the
    /// largest device ID (UTF-8 order) and then sequence on a tie.
    fn witness(facts: &ItemDeviceFacts) -> Option<(String, u64)> {
        let state = facts.state.as_ref()?;
        let equal = |version: &BTreeMap<String, u64>| {
            version.keys().chain(state.keys()).all(|key| version.get(key).copied().unwrap_or(0) == state.get(key).copied().unwrap_or(0))
        };
        facts.changes.iter().filter(|change| !change.delete && equal(&change.version))
            .max_by(|left, right| (left.device_id.as_bytes(), left.sequence).cmp(&(right.device_id.as_bytes(), right.sequence)))
            .map(|change| (change.device_id.clone(), change.sequence))
    }

    fn member(device: &str, key: [u8; 32], active: bool) -> VerifiedMember {
        VerifiedMember {
            device_id: device.to_owned(),
            public_key: key,
            active,
            added_by_device_id: device.to_owned(),
            membership_sequence: 1,
            key_epoch: 1,
            removal_cutoff: None,
        }
    }

    /// RC: history cleanup keeps each item's witness, so the line reads the same before and after it, and
    /// a removed device's report or a device that never reported never counts as having the change.
    #[test]
    fn history_cleanup_keeps_what_the_line_reads() {
        let directory = std::env::temp_dir().join(format!("nuvori-item-devices-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let local = store.identity_store().get_or_create().unwrap();
        let db = vault.connection();
        db.execute("UPDATE local_sync_settings SET vault_id = 'vault-a' WHERE id = 1", []).unwrap();
        db.execute("INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES ('vault-a', ?1, ?2)",
            params![&[4u8; 32], &[5u8; 32]]).unwrap();
        let first = vault.save_note(None, "First", "1", Some(vec![])).unwrap();
        for index in 2..=5 {
            vault.save_note(Some(&first.id), "First", &index.to_string(), None).unwrap();
        }
        let second = vault.save_note(None, "Second", "1", Some(vec![])).unwrap();
        vault.save_note(Some(&second.id), "Second", "2", None).unwrap();
        let membership = VerifiedMembership {
            vault_id: "vault-a".to_owned(),
            manager_device_id: "phone".to_owned(),
            key_epoch: 1,
            head: "0".repeat(64),
            members: BTreeMap::from([
                (local.device_id.clone(), member(&local.device_id, local.public_key, true)),
                ("phone".to_owned(), member("phone", [9; 32], true)),
                ("tablet".to_owned(), member("tablet", [7; 32], true)),
                ("old".to_owned(), member("old", [8; 32], false)),
            ]),
            pending_transfer: None,
            transfer_accepted: false,
        };
        let names = BTreeMap::from([("phone".to_owned(), "Pixel 8".to_owned())]);
        let db = vault.connection();
        // Nobody reported yet: no peer counts as having anything.
        let before = facts(db, &membership, &local.device_id, &names, &first.id).unwrap();
        assert!(before.applied.is_empty());
        assert_eq!(witness(&before), Some((local.device_id.clone(), 5)));
        assert_eq!(before.members.iter().find(|m| m.device_id == "phone").map(|m| m.name.as_str()), Some("Pixel 8"));
        // The phone and the removed device report everything; the tablet still never reports.
        let report = String::from_utf8(crate::lan_sync::progress(db, "vault-a").unwrap().encode().unwrap()).unwrap();
        for peer in ["phone", "old"] {
            db.execute("INSERT INTO sync_peer_progress (vault_id, peer_device_id, progress_json) VALUES ('vault-a', ?1, ?2)",
                params![peer, &report]).unwrap();
        }
        let reported = facts(db, &membership, &local.device_id, &names, &first.id).unwrap();
        assert_eq!(reported.applied.keys().collect::<Vec<_>>(), vec!["phone"], "a removed device's report doesn't count");
        assert_eq!(reported.applied["phone"][&local.device_id], 7);
        // The tablet never reported, so it pins the floor and nothing is cleaned up; with it gone, cleanup runs.
        assert_eq!(crate::compaction::run(db, "vault-a", &local.device_id, &membership, true).unwrap(), 0);
        let without_tablet = VerifiedMembership {
            vault_id: membership.vault_id.clone(),
            manager_device_id: membership.manager_device_id.clone(),
            key_epoch: membership.key_epoch,
            head: membership.head.clone(),
            members: membership.members.iter().filter(|(id, _)| id.as_str() != "tablet")
                .map(|(id, member)| (id.clone(), member.clone())).collect(),
            pending_transfer: None,
            transfer_accepted: false,
        };
        let deleted = crate::compaction::run(db, "vault-a", &local.device_id, &without_tablet, true).unwrap();
        assert!(deleted > 0, "history cleanup removed older changes");
        for (note, kept) in [(&first.id, 5), (&second.id, 7)] {
            let after = facts(db, &without_tablet, &local.device_id, &names, note).unwrap();
            assert_eq!(witness(&after), Some((local.device_id.clone(), kept)), "each item's witness stays");
            assert!(after.changes.len() < 5);
        }
        let after = facts(db, &membership, &local.device_id, &names, &first.id).unwrap();
        assert_eq!(witness(&after), witness(&reported));
        assert_eq!(after.applied, reported.applied);
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn an_item_without_a_record_has_no_state() {
        let db = Connection::open_in_memory().unwrap();
        crate::change_store::ChangeStore::initialize(&db).unwrap();
        let membership = VerifiedMembership {
            vault_id: "v".to_owned(),
            manager_device_id: "phone".to_owned(),
            key_epoch: 1,
            head: "0".repeat(64),
            members: BTreeMap::new(),
            pending_transfer: None,
            transfer_accepted: false,
        };
        let read = facts(&db, &membership, "pc", &BTreeMap::new(), "missing").unwrap();
        assert_eq!(read.state, None);
        assert!(read.changes.is_empty());
    }
}
