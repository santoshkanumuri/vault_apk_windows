//! Recently deleted for passkeys, kept only on this PC like the rest of Recently deleted
//! (`local_recovery.rs`).
//!
//! A passkey is deleted on this PC (the Codes page), by a paired device (an incoming delete,
//! `incoming_apply.rs`), or by the group this PC joins, which had deleted it
//! (`snapshot_import::merge_inventory`). Each time, its stored record goes to `local_trash` first,
//! with kind [`KIND`], for [`TRASH_DAYS`](crate::local_recovery::TRASH_DAYS). The record is the
//! JSON that `local_passkeys` holds, key material included, in the same encrypted vault database,
//! so a kept passkey has the protection of a saved one. Windows never lists a kept passkey (the
//! passkey provider reads `local_passkeys` only), the app's window gets only its site, account
//! name and times, and nothing here is synced or backed up.
//!
//! Other items come back as new items with new IDs. A passkey comes back under its own credential
//! ID, because the site knows it only by that ID and its public key. The restore saves it through
//! `UnlockedVault::save_passkey`, the normal save path, so it syncs as an ordinary passkey upsert:
//! no synced format or protocol changes. That upsert counts on from the version of the delete's
//! tombstone and of any delete it holds in an open conflict ([`deleted_version`]), so its version
//! dominates the delete:
//! - a device that applied the delete applies the restore (Windows `incoming_apply`, Android
//!   `IncomingEntryChangeApplier`: the change is AFTER the stored version) and inserts the passkey;
//! - a device that gets the restore first applies it, then finds the delete older and skips it.
//!
//! The Android app has the same rules and the same 30 days.

use rusqlite::{Connection, OptionalExtension, params};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{
    passkeys::{PasskeyError, VaultPasskey},
    protocol::RecordVersion,
    vault::{UnlockedVault, VaultError},
};

/// `local_trash.kind` of a kept passkey.
pub const KIND: &str = "passkey";
/// `local_trash.item_type` of a kept passkey.
pub const ITEM_TYPE: &str = "PASSKEY";
/// The sync entity type of passkeys.
const ENTITY_TYPE: &str = "passkey";

/// Before a passkey is deleted here or by a paired device: keeps its stored record in Recently
/// deleted. Does nothing when this PC doesn't have it. Runs in the delete's transaction, so the
/// passkey is never gone without its copy.
pub fn keep(connection: &Connection, id: &str, now: i64, elsewhere: bool) -> rusqlite::Result<()> {
    let stored: Option<(String, String)> = connection
        .query_row("SELECT rp_id, data_json FROM local_passkeys WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let Some((rp_id, data)) = stored else { return Ok(()) };
    keep_record(connection, id, &rp_id, &Zeroizing::new(data), now, elsewhere)
}

/// Keeps one passkey record (its `local_passkeys` JSON). One copy per credential: a later delete
/// of the same passkey replaces the earlier copy.
pub fn keep_record(connection: &Connection, id: &str, rp_id: &str, data_json: &str, now: i64, elsewhere: bool) -> rusqlite::Result<()> {
    forget_kept(connection, id)?;
    connection.execute(
        "INSERT INTO local_trash (id, item_id, kind, item_type, title, data_json, group_ids, deleted_at, deleted_elsewhere)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, '[]', ?7, ?8)",
        params![Uuid::new_v4().to_string(), id, KIND, ITEM_TYPE, rp_id, data_json, now, elsewhere],
    )?;
    Ok(())
}

/// The kept copy of passkey `id` goes: the passkey is saved here again (restored on this PC or on
/// a paired device), so the copy has nothing left to restore.
pub fn forget_kept(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    crate::local_recovery::initialize(connection)?;
    connection.execute("DELETE FROM local_trash WHERE kind = ?1 AND item_id = ?2", params![KIND, id])?;
    Ok(())
}

/// "Leave and empty this PC": the kept passkeys go with the passkeys.
pub fn clear(connection: &Connection) -> rusqlite::Result<()> {
    crate::local_recovery::initialize(connection)?;
    connection.execute("DELETE FROM local_trash WHERE kind = ?1", [KIND])?;
    Ok(())
}

/// For `UnlockedVault::write_change`: the version that passkey `entity_id`, saved again after its
/// delete, counts on from. That is its tombstone's version joined with both sides of each open
/// conflict on it (the same passkey deleted on this PC and on a paired device before they synced),
/// so the save dominates every delete this PC knows of, as on Android
/// (`PasskeyTrashRules.restoreVersion`). `None` without a tombstone, and for every other entity
/// type: only a passkey comes back under the ID it was deleted with.
pub(crate) fn deleted_version(connection: &Connection, entity_type: &str, entity_id: &str) -> Result<Option<String>, VaultError> {
    if entity_type != ENTITY_TYPE {
        return Ok(None);
    }
    let tombstone: Option<String> = connection
        .query_row(
            "SELECT record_version_json FROM sync_tombstones WHERE entity_type = ?1 AND entity_id = ?2",
            params![entity_type, entity_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(tombstone) = tombstone else { return Ok(None) };
    let mut version: RecordVersion = serde_json::from_str(&tombstone)?;
    let open: Vec<(String, String)> = connection
        .prepare(
            "SELECT local_version_json, remote_version_json FROM sync_conflicts
             WHERE entity_type = ?1 AND entity_id = ?2 AND resolved_at_utc = ''",
        )?
        .query_map(params![entity_type, entity_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    for (local, remote) in open {
        version = version.merged(&serde_json::from_str(&local)?).merged(&serde_json::from_str(&remote)?);
    }
    Ok(Some(serde_json::to_string(&version)?))
}

/// In the transaction that saves passkey `id`: its delete no longer stands here. Its tombstone
/// goes, as when a paired device's upsert wins over it (`incoming_apply::materialize`), the open
/// conflicts on it close, since the save's version dominates both sides ([`deleted_version`]),
/// and its kept copy goes.
pub(crate) fn saved_again(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    let deleted = connection.execute("DELETE FROM sync_tombstones WHERE entity_type = ?1 AND entity_id = ?2", params![ENTITY_TYPE, id])?;
    if deleted > 0 {
        connection.execute(
            "UPDATE sync_conflicts SET resolved_at_utc = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
             WHERE entity_type = ?1 AND entity_id = ?2 AND resolved_at_utc = ''",
            params![ENTITY_TYPE, id],
        )?;
    }
    forget_kept(connection, id)
}

/// Restores kept passkey `item_id` (trash row `trash_id`) under its own credential ID through
/// `save_passkey`, which also removes the copy. A passkey that is already back here, restored
/// on another device first, only leaves Recently deleted. Returns `{kind, id, type}` like other
/// restores.
pub(crate) fn restore(vault: &mut UnlockedVault, trash_id: &str, item_id: &str, data: serde_json::Value) -> Result<serde_json::Value, VaultError> {
    let passkey: VaultPasskey = serde_json::from_value(data)?;
    if passkey.id != item_id {
        return Err(PasskeyError::InvalidRecord.into());
    }
    let id = passkey.id.clone();
    let kept = serde_json::to_value(&passkey)?;
    match vault.save_passkey(passkey) {
        Ok(()) => {}
        Err(VaultError::PasskeyAlreadyExists) => {
            let back = vault.passkey_records()?.iter().any(|saved| serde_json::to_value(saved).ok().as_ref() == Some(&kept));
            if !back {
                return Err(VaultError::PasskeyAlreadyExists);
            }
            vault.connection().execute("DELETE FROM local_trash WHERE id = ?1", [trash_id])?;
        }
        Err(error) => return Err(error),
    }
    Ok(serde_json::json!({"kind": KIND, "id": id, "type": ITEM_TYPE}))
}

#[cfg(test)]
mod tests {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use p256::{
        SecretKey,
        pkcs8::{EncodePrivateKey, EncodePublicKey},
    };
    use rusqlite::{Connection, params};
    use uuid::Uuid;

    use crate::{
        change_store::ChangeStore,
        incoming_apply::{ApplyOutcome, IncomingApply},
        local_recovery::{self, TRASH_DAYS},
        passkeys::VaultPasskey,
        protocol::{RecordVersion, VersionRelation},
        sync::{ChangeKind, ChangeRecord},
        vault::{UnlockedVault, VaultStore},
    };

    const PASSWORD: &str = "synthetic-test-password";
    const DAY: i64 = 24 * 60 * 60 * 1000;

    /// A vault in its own folder, removed when the test ends.
    struct TestVault {
        vault: Option<UnlockedVault>,
        directory: std::path::PathBuf,
    }

    impl TestVault {
        fn new(name: &str) -> Self {
            let directory = std::env::temp_dir().join(format!("nuvori-passkey-trash-{name}-{}", Uuid::new_v4()));
            let vault = VaultStore::new(&directory).create(PASSWORD).unwrap();
            Self { vault: Some(vault), directory }
        }

        fn get(&mut self) -> &mut UnlockedVault {
            self.vault.as_mut().unwrap()
        }

        /// Its vault key, which is also the content key of its changes outside a sync group.
        fn key(&mut self) -> [u8; 32] {
            *self.get().key_for_hello()
        }
    }

    impl Drop for TestVault {
        fn drop(&mut self) {
            drop(self.vault.take());
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    fn passkey(seed: u8) -> VaultPasskey {
        let secret = SecretKey::from_slice(&[seed; 32]).unwrap();
        VaultPasskey {
            id: URL_SAFE_NO_PAD.encode([seed; 32]),
            rp_id: "example.com".to_owned(),
            user_handle: URL_SAFE_NO_PAD.encode([3; 16]),
            username: "alice@example.com".to_owned(),
            display_name: "Alice".to_owned(),
            private_key: URL_SAFE_NO_PAD.encode(secret.to_pkcs8_der().unwrap().as_bytes()),
            public_key: URL_SAFE_NO_PAD.encode(secret.public_key().to_public_key_der().unwrap().as_bytes()),
            created_at: 100,
        }
    }

    fn json(passkey: &VaultPasskey) -> serde_json::Value {
        serde_json::to_value(passkey).unwrap()
    }

    fn stored(connection: &Connection, id: &str) -> Option<serde_json::Value> {
        connection
            .query_row("SELECT data_json FROM local_passkeys WHERE id = ?1", [id], |row| row.get::<_, String>(0))
            .ok()
            .map(|data| serde_json::from_str(&data).unwrap())
    }

    fn count(connection: &Connection, sql: &str, id: &str) -> i64 {
        connection.query_row(sql, [id], |row| row.get(0)).unwrap()
    }

    fn tombstones(connection: &Connection, id: &str) -> i64 {
        count(connection, "SELECT count(*) FROM sync_tombstones WHERE entity_type = 'passkey' AND entity_id = ?1", id)
    }

    /// This vault's own passkey changes, oldest first, as a paired device receives them.
    fn changes(connection: &Connection, id: &str) -> Vec<ChangeRecord> {
        let mut statement = connection
            .prepare(
                "SELECT format_version, vault_id, device_id, sequence, previous_hash, mutation_id, entity_type, entity_id,
                        kind, base_revision, record_version_json, occurred_at_utc, payload_ciphertext, payload_nonce,
                        device_signature, hash
                 FROM sync_operations WHERE entity_type = 'passkey' AND entity_id = ?1 ORDER BY sequence",
            )
            .unwrap();
        statement
            .query_map([id], |row| {
                let kind: String = row.get(8)?;
                let version: String = row.get(10)?;
                Ok(ChangeRecord {
                    format_version: row.get(0)?,
                    vault_id: row.get(1)?,
                    device_id: row.get(2)?,
                    sequence: row.get::<_, i64>(3)? as u64,
                    previous_hash: row.get(4)?,
                    mutation_id: row.get(5)?,
                    entity_type: row.get(6)?,
                    entity_id: row.get(7)?,
                    kind: if kind == "delete" { ChangeKind::Delete } else { ChangeKind::Upsert },
                    base_revision: row.get::<_, i64>(9)? as u64,
                    record_version: serde_json::from_str(&version).unwrap(),
                    occurred_at_utc: row.get(11)?,
                    payload_ciphertext: row.get(12)?,
                    payload_nonce: row.get(13)?,
                    device_signature: row.get(14)?,
                    hash: row.get(15)?,
                })
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    /// Receives `change` on a paired device and applies it, as sync does after checking the
    /// author: the change is stored first, then applied with the author's content key.
    fn receive(peer: &mut UnlockedVault, change: &ChangeRecord, content_key: &[u8; 32]) -> ApplyOutcome {
        peer.connection()
            .execute(
                "INSERT INTO sync_operations (mutation_id, format_version, vault_id, device_id, sequence, previous_hash,
                     entity_type, entity_id, kind, base_revision, record_version_json, occurred_at_utc,
                     payload_ciphertext, payload_nonce, device_signature, hash)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    change.mutation_id,
                    i64::from(change.format_version),
                    change.vault_id,
                    change.device_id,
                    change.sequence as i64,
                    change.previous_hash,
                    change.entity_type,
                    change.entity_id,
                    if change.kind == ChangeKind::Upsert { "upsert" } else { "delete" },
                    change.base_revision as i64,
                    serde_json::to_string(&change.record_version).unwrap(),
                    change.occurred_at_utc,
                    change.payload_ciphertext,
                    change.payload_nonce,
                    change.device_signature,
                    change.hash,
                ],
            )
            .unwrap();
        IncomingApply::apply(peer.connection(), change, content_key).unwrap()
    }

    fn kept_passkeys(vault: &UnlockedVault) -> Vec<local_recovery::TrashedItem> {
        vault.trashed_items().unwrap().into_iter().filter(|item| item.kind == super::KIND).collect()
    }

    /// The copy keeps the record as saved, in the encrypted database; the list shows only the
    /// site, the account name and the times.
    #[test]
    fn a_deleted_passkey_is_kept_for_30_days_with_its_key_encrypted() {
        let mut pc = TestVault::new("kept");
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        pc.get().delete_passkey(&key.id).unwrap();
        assert!(pc.get().list_passkeys().unwrap().is_empty());
        assert!(pc.get().passkey_records().unwrap().is_empty(), "Windows is no longer offered it");
        assert_eq!(tombstones(pc.get().connection(), &key.id), 1, "the delete still syncs");

        let kept = kept_passkeys(pc.get());
        assert_eq!(kept.len(), 1);
        let item = &kept[0];
        assert_eq!((item.item_id.as_str(), item.item_type.as_str(), item.title.as_str(), item.account.as_str()),
            (key.id.as_str(), "PASSKEY", "example.com", "Alice"));
        assert_eq!((item.deleted_elsewhere, item.reason.as_str()), (false, ""));
        assert_eq!(item.expires_at - item.deleted_at, TRASH_DAYS * DAY);
        let listed = serde_json::to_string(&kept).unwrap();
        assert!(!listed.contains(&key.private_key) && !listed.contains("privateKey"), "the window never gets the key");
        let (item_id, kind, data, _) = local_recovery::trashed(pc.get().connection(), &item.id).unwrap().unwrap();
        assert_eq!((item_id.as_str(), kind.as_str(), data), (key.id.as_str(), "passkey", json(&key)));

        // An account with no display name shows its user name.
        let mut unnamed = passkey(8);
        unnamed.display_name = String::new();
        pc.get().save_passkey(unnamed.clone()).unwrap();
        pc.get().delete_passkey(&unnamed.id).unwrap();
        assert!(kept_passkeys(pc.get()).iter().any(|item| item.item_id == unnamed.id && item.account == "alice@example.com"));

        drop(pc.vault.take());
        let bytes = std::fs::read(pc.directory.join("vault.db")).unwrap();
        assert!(!bytes.windows(key.private_key.len()).any(|window| window == key.private_key.as_bytes()), "no plaintext key on disk");
    }

    #[test]
    fn a_restore_saves_the_same_passkey_and_its_version_dominates_the_delete() {
        let mut pc = TestVault::new("restore");
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        pc.get().delete_passkey(&key.id).unwrap();
        let trash_id = kept_passkeys(pc.get())[0].id.clone();

        let restored = pc.get().restore_trashed(&trash_id).unwrap();
        assert_eq!(restored, serde_json::json!({"kind": "passkey", "id": key.id, "type": "PASSKEY"}));
        assert_eq!(stored(pc.get().connection(), &key.id), Some(json(&key)), "the same credential ID and key");
        assert!(kept_passkeys(pc.get()).is_empty(), "the copy is gone");
        assert_eq!(tombstones(pc.get().connection(), &key.id), 0, "the delete no longer stands here");

        let [create, delete, restore]: [ChangeRecord; 3] = changes(pc.get().connection(), &key.id).try_into().unwrap();
        assert_eq!((create.kind, delete.kind, restore.kind.clone()), (ChangeKind::Upsert, ChangeKind::Delete, ChangeKind::Upsert));
        assert_eq!(restore.record_version.relation_to(&delete.record_version), VersionRelation::After);
        assert_eq!(restore.record_version.relation_to(&create.record_version), VersionRelation::After);
        let record = ChangeStore::record(pc.get().connection(), "passkey", &key.id).unwrap().unwrap();
        assert_eq!(serde_json::from_str::<RecordVersion>(&record.record_version_json).unwrap(), restore.record_version);

        // A second delete and restore keep counting on.
        pc.get().delete_passkey(&key.id).unwrap();
        let trash_id = kept_passkeys(pc.get())[0].id.clone();
        pc.get().restore_trashed(&trash_id).unwrap();
        let all = changes(pc.get().connection(), &key.id);
        assert_eq!(all.len(), 5);
        assert_eq!(all[4].record_version.relation_to(&all[3].record_version), VersionRelation::After);
    }

    /// The other device applies the delete and the restore in either order and ends with the
    /// passkey: in order, the restore wins over the tombstone; restore first, the delete is older.
    #[test]
    fn a_paired_device_applies_delete_and_restore_in_either_order() {
        let mut pc = TestVault::new("author");
        let content_key = pc.key();
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        pc.get().delete_passkey(&key.id).unwrap();
        let trash_id = kept_passkeys(pc.get())[0].id.clone();
        pc.get().restore_trashed(&trash_id).unwrap();
        let [create, delete, restore]: [ChangeRecord; 3] = changes(pc.get().connection(), &key.id).try_into().unwrap();

        // In order: the delete removes it (the peer keeps its own copy), the restore brings it back.
        let mut peer = TestVault::new("in-order");
        assert_eq!(receive(peer.get(), &create, &content_key), ApplyOutcome::Applied);
        assert_eq!(receive(peer.get(), &delete, &content_key), ApplyOutcome::Applied);
        assert_eq!(stored(peer.get().connection(), &key.id), None);
        let kept = kept_passkeys(peer.get());
        assert_eq!((kept.len(), kept[0].deleted_elsewhere), (1, true), "deleted on another device");
        assert_eq!(receive(peer.get(), &restore, &content_key), ApplyOutcome::Applied);
        assert_eq!(stored(peer.get().connection(), &key.id), Some(json(&key)));
        assert_eq!(tombstones(peer.get().connection(), &key.id), 0);
        assert!(kept_passkeys(peer.get()).is_empty(), "back from another device: the copy here goes");
        assert_eq!(peer.get().list_passkeys().unwrap().len(), 1);

        // Restore first: it applies over the live passkey, and the delete that comes later is older.
        let mut late = TestVault::new("restore-first");
        assert_eq!(receive(late.get(), &create, &content_key), ApplyOutcome::Applied);
        assert_eq!(receive(late.get(), &restore, &content_key), ApplyOutcome::Applied);
        assert_eq!(receive(late.get(), &delete, &content_key), ApplyOutcome::Obsolete);
        assert_eq!(stored(late.get().connection(), &key.id), Some(json(&key)));
        assert_eq!(tombstones(late.get().connection(), &key.id), 0);
        assert!(kept_passkeys(late.get()).is_empty());

        // A device that never had it gets it from the restore alone, the delete then is older.
        let mut new = TestVault::new("new");
        assert_eq!(receive(new.get(), &restore, &content_key), ApplyOutcome::Applied);
        assert_eq!(receive(new.get(), &delete, &content_key), ApplyOutcome::Obsolete);
        assert_eq!(stored(new.get().connection(), &key.id), Some(json(&key)));
    }

    /// The phone deletes; this PC keeps a copy and restores it. The restore counts on from the
    /// phone's delete, so the phone (and any third device, in either order) takes it back.
    #[test]
    fn a_passkey_deleted_on_another_device_is_restored_here_and_wins_there() {
        let mut phone = TestVault::new("phone");
        let phone_key = phone.key();
        let mut pc = TestVault::new("pc");
        let pc_key = pc.key();
        // The phone needs its own device identity before it receives changes.
        phone.get().save_note(None, "Identity", "first change", None).unwrap();
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        let [create]: [ChangeRecord; 1] = changes(pc.get().connection(), &key.id).try_into().unwrap();
        assert_eq!(receive(phone.get(), &create, &pc_key), ApplyOutcome::Applied);

        phone.get().delete_passkey(&key.id).unwrap();
        let phone_delete = changes(phone.get().connection(), &key.id).into_iter().find(|change| change.kind == ChangeKind::Delete).unwrap();
        assert_eq!(phone_delete.record_version.relation_to(&create.record_version), VersionRelation::After);
        assert_eq!(receive(pc.get(), &phone_delete, &phone_key), ApplyOutcome::Applied);
        assert_eq!(stored(pc.get().connection(), &key.id), None);
        let kept = kept_passkeys(pc.get());
        assert!(kept[0].deleted_elsewhere);

        pc.get().restore_trashed(&kept[0].id).unwrap();
        let restore = changes(pc.get().connection(), &key.id).into_iter().filter(|change| change.kind == ChangeKind::Upsert).last().unwrap();
        assert_eq!(restore.device_id, create.device_id, "written by this PC");
        assert_eq!(restore.record_version.relation_to(&phone_delete.record_version), VersionRelation::After);
        assert_eq!(receive(phone.get(), &restore, &pc_key), ApplyOutcome::Applied);
        assert_eq!(stored(phone.get().connection(), &key.id), Some(json(&key)), "the phone takes it back");

        let mut third = TestVault::new("third");
        assert_eq!(receive(third.get(), &create, &pc_key), ApplyOutcome::Applied);
        assert_eq!(receive(third.get(), &restore, &pc_key), ApplyOutcome::Applied);
        assert_eq!(receive(third.get(), &phone_delete, &phone_key), ApplyOutcome::Obsolete);
        assert_eq!(stored(third.get().connection(), &key.id), Some(json(&key)));
    }

    #[test]
    fn a_passkey_already_back_only_leaves_recently_deleted() {
        let mut pc = TestVault::new("back");
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        pc.get().delete_passkey(&key.id).unwrap();
        let trash_id = kept_passkeys(pc.get())[0].id.clone();
        // As when a join or an older app puts it back without passing through save_passkey.
        pc.get().connection().execute("INSERT INTO local_passkeys (id, rp_id, data_json) VALUES (?1, ?2, ?3)",
            params![key.id, key.rp_id, serde_json::to_string(&key).unwrap()]).unwrap();
        let operations = ChangeStore::operation_count(pc.get().connection()).unwrap();
        assert_eq!(pc.get().restore_trashed(&trash_id).unwrap()["id"], key.id.as_str());
        assert!(kept_passkeys(pc.get()).is_empty());
        assert_eq!(ChangeStore::operation_count(pc.get().connection()).unwrap(), operations, "nothing new to sync");

        // A different credential under the same ID is never replaced.
        pc.get().connection().execute("DELETE FROM local_passkeys WHERE id = ?1", [&key.id]).unwrap();
        super::keep_record(pc.get().connection(), &key.id, &key.rp_id, &serde_json::to_string(&key).unwrap(), 1, false).unwrap();
        let other = VaultPasskey { private_key: passkey(9).private_key, public_key: passkey(9).public_key, ..key.clone() };
        pc.get().connection().execute("INSERT INTO local_passkeys (id, rp_id, data_json) VALUES (?1, ?2, ?3)",
            params![other.id, other.rp_id, serde_json::to_string(&other).unwrap()]).unwrap();
        let trash_id = kept_passkeys(pc.get())[0].id.clone();
        assert!(pc.get().restore_trashed(&trash_id).is_err());
        assert_eq!(kept_passkeys(pc.get()).len(), 1, "the copy stays");
    }

    #[test]
    fn delete_for_good_empty_and_the_30_day_purge_remove_kept_passkeys() {
        let mut pc = TestVault::new("purge");
        for seed in [7, 8, 9] {
            let key = passkey(seed);
            pc.get().save_passkey(key.clone()).unwrap();
            pc.get().delete_passkey(&key.id).unwrap();
        }
        let kept = kept_passkeys(pc.get());
        assert_eq!(kept.len(), 3);
        pc.get().forget_trashed(&kept[0].id).unwrap();
        assert_eq!(kept_passkeys(pc.get()).len(), 2);

        let now: i64 = pc.get().connection().query_row("SELECT max(deleted_at) FROM local_trash", [], |row| row.get(0)).unwrap();
        pc.get().connection().execute("UPDATE local_trash SET deleted_at = ?1 WHERE id = ?2", params![now - TRASH_DAYS * DAY - 1, kept[1].id]).unwrap();
        local_recovery::purge(pc.get().connection(), now).unwrap();
        let left = kept_passkeys(pc.get());
        assert_eq!(left.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), [kept[2].id.as_str()]);

        pc.get().empty_trash().unwrap();
        let rows = count(pc.get().connection(), "SELECT count(*) FROM local_trash WHERE kind = ?1", super::KIND);
        assert_eq!(rows, 0);
    }

    #[test]
    fn deleting_again_keeps_one_copy_and_clear_removes_only_passkeys() {
        let mut pc = TestVault::new("clear");
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        pc.get().delete_passkey(&key.id).unwrap();
        let trash_id = kept_passkeys(pc.get())[0].id.clone();
        pc.get().restore_trashed(&trash_id).unwrap();
        pc.get().delete_passkey(&key.id).unwrap();
        assert_eq!(kept_passkeys(pc.get()).len(), 1, "one copy per passkey");

        let note = pc.get().save_note(None, "Note", "body", None).unwrap();
        pc.get().delete_note(&note.id).unwrap();
        super::clear(pc.get().connection()).unwrap();
        let left = pc.get().trashed_items().unwrap();
        assert_eq!(left.iter().map(|item| item.kind.as_str()).collect::<Vec<_>>(), ["note"]);
    }

    /// Both devices delete the passkey before they sync: each holds the other's delete as an open
    /// conflict. The restore counts on from both deletes, so the phone takes it back and both
    /// conflicts close.
    #[test]
    fn a_restore_wins_over_a_delete_made_on_both_devices() {
        let mut phone = TestVault::new("phone-both");
        let phone_key = phone.key();
        let mut pc = TestVault::new("pc-both");
        let pc_key = pc.key();
        phone.get().save_note(None, "Identity", "first change", None).unwrap();
        let key = passkey(7);
        pc.get().save_passkey(key.clone()).unwrap();
        let [create]: [ChangeRecord; 1] = changes(pc.get().connection(), &key.id).try_into().unwrap();
        assert_eq!(receive(phone.get(), &create, &pc_key), ApplyOutcome::Applied);

        pc.get().delete_passkey(&key.id).unwrap();
        phone.get().delete_passkey(&key.id).unwrap();
        let deletes = |vault: &mut TestVault| changes(vault.get().connection(), &key.id).into_iter().find(|change| change.kind == ChangeKind::Delete).unwrap();
        let (pc_delete, phone_delete) = (deletes(&mut pc), deletes(&mut phone));
        assert_eq!(receive(pc.get(), &phone_delete, &phone_key), ApplyOutcome::Conflict);
        assert_eq!(receive(phone.get(), &pc_delete, &pc_key), ApplyOutcome::Conflict);
        let open = "SELECT count(*) FROM sync_conflicts WHERE entity_id = ?1 AND resolved_at_utc = ''";

        let kept = kept_passkeys(pc.get());
        pc.get().restore_trashed(&kept[0].id).unwrap();
        let restore = changes(pc.get().connection(), &key.id).into_iter().filter(|change| change.kind == ChangeKind::Upsert).last().unwrap();
        assert_eq!(restore.record_version.relation_to(&pc_delete.record_version), VersionRelation::After);
        assert_eq!(restore.record_version.relation_to(&phone_delete.record_version), VersionRelation::After);
        assert_eq!(count(pc.get().connection(), open, &key.id), 0, "settled here");

        assert_eq!(receive(phone.get(), &restore, &pc_key), ApplyOutcome::Applied);
        assert_eq!(stored(phone.get().connection(), &key.id), Some(json(&key)), "the phone takes it back");
        assert_eq!(count(phone.get().connection(), open, &key.id), 0, "settled there");
    }

    #[test]
    fn only_passkeys_count_on_from_a_tombstone() {
        let mut pc = TestVault::new("tombstone");
        let connection = pc.get().connection();
        connection.execute(
            "INSERT INTO sync_tombstones (tombstone_id, entity_type, entity_id, deleted_by_device_id, delete_sequence,
                 record_version_json, deleted_at_utc, change_hash) VALUES ('t1', 'entry', 'x', 'd', 1, '{\"counters\":{\"d\":3}}', '', 'h1'),
                 ('t2', 'passkey', 'x', 'd', 2, '{\"counters\":{\"d\":4}}', '', 'h2')",
            [],
        ).unwrap();
        assert_eq!(super::deleted_version(connection, "entry", "x").unwrap(), None);
        assert_eq!(super::deleted_version(connection, "passkey", "x").unwrap().as_deref(), Some("{\"counters\":{\"d\":4}}"));
        assert_eq!(super::deleted_version(connection, "passkey", "y").unwrap(), None);

        // An open conflict on it joins in, both sides; a closed one doesn't.
        connection.execute(
            "INSERT INTO sync_conflicts (conflict_id, entity_type, entity_id, local_change_hash, remote_change_hash,
                 local_version_json, remote_version_json, detected_at_utc, resolved_at_utc)
             VALUES ('c1', 'passkey', 'x', 'h2', 'h3', '{\"counters\":{\"d\":4,\"f\":1}}', '{\"counters\":{\"e\":2}}', 'now', ''),
                    ('c2', 'passkey', 'x', 'h2', 'h4', '{\"counters\":{\"d\":4}}', '{\"counters\":{\"g\":9}}', 'now', '2026-01-01T00:00:00Z')",
            [],
        ).unwrap();
        assert_eq!(super::deleted_version(connection, "passkey", "x").unwrap().as_deref(),
            Some("{\"counters\":{\"d\":4,\"e\":2,\"f\":1}}"));
    }
}
