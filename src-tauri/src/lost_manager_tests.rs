//! The managing phone is lost and this PC is all that is left: what leaving the group keeps and
//! opens up, and what happens when this PC joins a new group that holds the same items. The Help
//! answers and the dialogs that say so (`src/text/lost.ts`) rest on these tests.

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};
use zeroize::Zeroizing;

use super::tests::{Synthetic, login_entry, phone_op, stage, synthetic_vault};
use crate::{
    drive_account, drive_account_rules,
    identity::DeviceIdentity,
    join_match::JoinSummary,
    membership::{VerifiedMember, VerifiedMembership},
    merge_join::{Lineage, LineageRecord},
    migration_inventory,
    portable_backup::{PhotoMetadata, PortableBackup, PortablePhoto},
    protocol::RecordVersion,
    snapshot::{SnapshotHead, SnapshotRecordState, SnapshotTombstone, VerifiedSnapshotMetadata},
    snapshot_import::commit_for_test,
    sync::GENESIS_HASH,
    vault::{UnlockedVault, VaultError, VaultStore},
};

const PASSWORD: &str = "synthetic-test-password";

fn png(text: &str) -> String {
    STANDARD.encode([b"\x89PNG\r\n\x1a\n", text.as_bytes()].concat())
}

fn login(title: &str, password: &str) -> Value {
    json!({"type": "PASSWORD", "title": title, "primaryValue": format!("{title}@example.com"), "secondaryValue": password,
        "tertiaryValue": format!("https://{title}.example"), "tags": "home, bank", "favorite": true})
}

fn id(entry: &Value) -> String {
    entry["id"].as_str().unwrap().to_owned()
}

/// Every row that holds something of the person's, as stored.
fn contents(vault: &mut UnlockedVault) -> BTreeMap<&'static str, Vec<String>> {
    let db = vault.connection();
    [
        ("entries", "SELECT id || type || data_json || updated_at FROM local_entries ORDER BY id"),
        ("notes", "SELECT id || title || body || created_at || updated_at FROM local_notes ORDER BY id"),
        ("note details", "SELECT id || data_json FROM local_note_details ORDER BY id"),
        ("groups", "SELECT id || name || notes || folder_type FROM local_groups ORDER BY id"),
        ("links", "SELECT entry_id || group_id FROM entry_groups ORDER BY entry_id, group_id"),
        ("photos", "SELECT id || entry_id || mime_type || hex(data) || is_cover || added_at FROM local_entry_photos ORDER BY id"),
        ("passkeys", "SELECT id || rp_id || data_json FROM local_passkeys ORDER BY id"),
        ("recently deleted", "SELECT id || title || data_json FROM local_trash ORDER BY id"),
    ]
    .into_iter()
    .map(|(name, sql)| {
        let rows = db.prepare(sql).unwrap().query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        (name, rows)
    })
    .collect()
}

fn passkey() -> crate::passkeys::VaultPasskey {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use p256::{SecretKey, pkcs8::{EncodePrivateKey, EncodePublicKey}};
    let secret = SecretKey::from_slice(&[9; 32]).unwrap();
    crate::passkeys::VaultPasskey {
        id: URL_SAFE_NO_PAD.encode([7; 32]),
        rp_id: "example.com".to_owned(),
        user_handle: URL_SAFE_NO_PAD.encode([3; 16]),
        username: "alice".to_owned(),
        display_name: "Alice".to_owned(),
        private_key: URL_SAFE_NO_PAD.encode(secret.to_pkcs8_der().unwrap().as_bytes()),
        public_key: URL_SAFE_NO_PAD.encode(secret.public_key().to_public_key_der().unwrap().as_bytes()),
        created_at: 100,
    }
}

/// One of everything a vault holds, with tags, a group, photos and a chosen cover. Returns the
/// login with the photos and its cover.
fn fill(vault: &mut UnlockedVault) -> (String, String) {
    crate::appearance::record_peer_features(vault.connection(), "vault-a", "phone", &[crate::item_types::PINS_FEATURE.to_owned()]).unwrap();
    let group = vault.save_group(None, "Family", "Shared things", "").unwrap();
    let mut card = login("mail", "one");
    card["groupIds"] = json!([group.id]);
    let mail = id(&vault.save_entry(card).unwrap());
    vault.save_entry(json!({"type": "CARD", "title": "Bank card", "primaryValue": "4111111111111111", "tags": "bank"})).unwrap();
    vault.save_entry(json!({"type": "QUESTION", "title": "First pet", "primaryValue": "First pet?", "secondaryValue": "Rex"})).unwrap();
    vault.save_pin_entry(json!({"type": "PIN", "title": "Door", "secondaryValue": "4071"})).unwrap();
    vault.save_note(None, "Wi-Fi", "Behind the router", Some(vec![group.id])).unwrap();
    vault.save_passkey(passkey()).unwrap();
    vault.add_entry_photo(&mail, "image/png", &png("front")).unwrap();
    vault.add_entry_photo(&mail, "image/png", &png("back")).unwrap();
    let cover = vault.list_entry_photos(&mail).unwrap()[1].id.clone();
    vault.set_cover_photo(&cover).unwrap();
    crate::local_recovery::initialize(vault.connection()).unwrap();
    (mail, cover)
}

/// The phone's claim to its Google account, as its `device_name` change carries it.
fn phone_uses_google(synthetic: &Synthetic) {
    stage(synthetic, &[phone_op(1, GENESIS_HASH, "device_name", "phone", RecordVersion::from_entries([("phone", 1)]), 0,
        json!({"name": "Old phone", "driveAccount": {"email": "phone@example.com", "id": "11", "since": "2026-01-01T00:00:00Z"}}))]);
}

#[test]
fn a_pc_whose_managing_phone_is_lost_leaves_offline_with_everything_and_is_in_charge() {
    let synthetic = synthetic_vault(0);
    phone_uses_google(&synthetic);
    let mut app = synthetic.state.lock().unwrap();
    let store = VaultStore::new(&synthetic.directory);
    let vault = app.unlocked.as_mut().unwrap();
    let (mail, cover) = fill(vault);
    let before = contents(vault);
    assert!(before.iter().all(|(name, rows)| *name == "recently deleted" || !rows.is_empty()), "the vault holds one of everything");

    // Marking the phone as lost changes nothing about what this PC may do.
    vault.mark_manager_lost().unwrap();
    assert!(vault.manager_lost().unwrap());
    assert!(vault.shares_with_other_devices().unwrap(), "the master password is still the phone's to change");
    let mine = drive_account_rules::Account { email: "me@example.com".into(), id: "22".into(), since: String::new() };
    let expected = drive_account::connect_plan(vault).expected.unwrap();
    assert_eq!(expected.email, "phone@example.com", "Google Drive still takes the phone's account only");

    // No device answers and nothing is sent: leaving is local.
    vault.leave_group(true).unwrap();
    assert!(!vault.is_enrolled().unwrap() && !vault.manager_lost().unwrap());
    assert_eq!(contents(vault), before, "every item, note, group, tag, photo, PIN and passkey is as it was");
    let photos = vault.list_entry_photos(&mail).unwrap();
    assert_eq!((photos.len(), photos[0].id.as_str(), photos[0].is_cover), (2, cover.as_str(), true));
    // The items are in the new history too, so the next device this PC pairs with gets them.
    assert_eq!(vault.local_change_count().unwrap(), 7);

    // The master password is this PC's own now, and so is the Google account.
    assert!(!vault.shares_with_other_devices().unwrap());
    let key = Zeroizing::new(*vault.key_for_hello());
    store.change_password(&key, PASSWORD, "a-new-password-of-my-own").unwrap();
    assert_eq!(drive_account::connect_plan(vault).expected, None, "any Google account is accepted");
    super::cloud::save_account(vault.connection(), &mine.email, &mine.id, "token").unwrap();
    assert!(drive_account::view(vault).is_none(), "no group account to compare with");

    app.unlocked = None;
    assert!(matches!(store.unlock(PASSWORD), Err(VaultError::WrongPasswordOrCorruptKey)));
    let mut vault = store.unlock("a-new-password-of-my-own").unwrap();
    assert_eq!(contents(&mut vault), before);
    vault.save_entry(json!({"id": mail, "secondaryValue": "edited after leaving"})).unwrap();
}

/// A photo whose image only the lost phone had can never arrive, and an item that waits for a
/// folder may not apply either. Neither keeps this PC in the group.
#[test]
fn what_only_the_lost_phone_had_never_blocks_leaving() {
    let synthetic = synthetic_vault(1);
    let version = || RecordVersion::from_entries([("phone", 1)]);
    let applies = phone_op(1, GENESIS_HASH, "entry", "entry-a", version(), 0, json!({"entry": login_entry("entry-a", "Applies"), "groupIds": []}));
    let waits = phone_op(2, &applies.hash, "entry", "entry-w", version(), 0,
        json!({"entry": login_entry("entry-w", "Waits for its folder"), "groupIds": ["missing-folder"]}));
    let photo = phone_op(3, &waits.hash, "photo", "photo-w", version(), 0,
        json!({"photo": {"id": "photo-w", "entryId": "entry-a", "isCover": true, "addedAt": 5, "blobHash": "a".repeat(64), "blobSize": 100}}));
    stage(&synthetic, &[applies, waits, photo]);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    vault.mark_manager_lost().unwrap();
    assert_eq!(vault.photos_waiting_for_data().unwrap(), 1, "what the leave dialog says is given up");

    vault.leave_group(true).unwrap();

    assert!(!vault.is_enrolled().unwrap());
    assert_eq!(vault.photos_waiting_for_data().unwrap(), 0);
    assert!(vault.list_entries().unwrap().iter().any(|entry| entry["title"] == "Applies"), "what this PC received and could use is an item");
    let trash = vault.trashed_items().unwrap();
    assert_eq!(trash.iter().map(|item| item.title.as_str()).collect::<Vec<_>>(), ["Waits for its folder"], "the rest is in Recently deleted");
    assert!(vault.membership_status().unwrap().removed_notice.is_none(), "this PC left by itself");
}

/// Two versions of an item where the other one is of a type this version can't show: Conflicts lists nothing, so
/// nobody could settle it here. With the managing phone lost, it doesn't hold this PC in the group.
#[test]
fn a_conflict_nobody_can_review_here_holds_this_pc_only_while_the_phone_is_there() {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    let mail = id(&vault.save_entry(login("mail", "one")).unwrap());
    let other = id(&vault.save_entry(login("other", "two")).unwrap());
    vault.connection().execute(
        "INSERT INTO sync_conflicts (conflict_id, entity_type, entity_id, local_change_hash, remote_change_hash,
         local_version_json, remote_version_json, detected_at_utc) VALUES ('hidden', 'entry', ?1, 'gone', 'gone', ?2, ?2, 'now')",
        [&other, &serde_json::to_string(&RecordVersion::from_entries([("phone", 9)])).unwrap()]).unwrap();
    assert!(vault.list_conflicts().unwrap().is_empty());
    assert!(matches!(vault.leave_group(true), Err(VaultError::PendingConflicts)), "another device may still settle it");
    assert!(vault.is_enrolled().unwrap());

    // One they can review here still comes first, so no version goes without a look.
    drop(app);
    let theirs = phone_op(1, GENESIS_HASH, "entry", &mail, RecordVersion::from_entries([("phone", 1)]), 0,
        json!({"entry": login_entry(&mail, "mail"), "groupIds": []}));
    stage(&synthetic, &[theirs.clone()]);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    crate::incoming_apply::IncomingApply::apply_with_blobs(vault.connection(), &theirs, &[4; 32], None).unwrap();
    vault.mark_manager_lost().unwrap();
    let shown = vault.list_conflicts().unwrap();
    assert_eq!(shown.len(), 1);
    assert!(matches!(vault.leave_group(true), Err(VaultError::PendingConflicts)));
    assert!(vault.pending_leave().unwrap().is_none(), "a refused leave asks for nothing");
    vault.resolve_conflict(&shown[0].id, false).unwrap();
    vault.leave_group(true).unwrap();
    assert_eq!(password_of(vault, &mail), ["one"]);
}

/// Pairing with a new managing phone right after Mark as lost, without leaving first: the join drops the old group's
/// changes and conflicts, so what never applied and the version not shown here are kept in Recently deleted.
#[test]
fn joining_from_a_lost_group_keeps_what_waits_and_the_other_side_of_a_conflict() {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    let mail = id(&vault.save_entry(login("mail", "mine")).unwrap());
    drop(app);
    let version = || RecordVersion::from_entries([("phone", 1)]);
    let theirs = phone_op(1, GENESIS_HASH, "entry", &mail, version(), 0, json!({"entry": login_entry(&mail, "mail on the phone"), "groupIds": []}));
    let waits = phone_op(2, &theirs.hash, "entry", "entry-w", version(), 0,
        json!({"entry": login_entry("entry-w", "Waits for its folder"), "groupIds": ["missing-folder"]}));
    stage(&synthetic, &[theirs, waits]);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    let kept = |vault: &UnlockedVault| {
        let mut titles: Vec<String> = vault.trashed_items().unwrap().into_iter().map(|item| item.title).collect();
        titles.sort();
        titles
    };

    vault.keep_unapplied_before_joining();
    assert!(vault.list_conflicts().unwrap().is_empty() && kept(vault).is_empty(), "only after Mark as lost");
    vault.mark_manager_lost().unwrap();
    vault.keep_unapplied_before_joining();
    assert_eq!(vault.list_conflicts().unwrap().len(), 1);
    assert_eq!(kept(vault), ["Waits for its folder", "mail on the phone"]);
    vault.keep_unapplied_before_joining();
    assert_eq!(kept(vault).len(), 2, "a second try to pair adds no copies");

    let host_directory = synthetic.directory.with_file_name(format!("{}-new", synthetic.directory.file_name().unwrap().to_string_lossy()));
    let host_store = VaultStore::new(&host_directory);
    let mut host = host_store.create(PASSWORD).unwrap();
    host_store.identity_store().get_or_create().unwrap();
    let store = VaultStore::new(&synthetic.directory);
    let (metadata, backup) = group_of(&mut host, &store.identity_store().get_or_create().unwrap(), false);
    commit_for_test(metadata, backup, vault.connection(), &store.identity_store()).unwrap();
    assert_eq!(password_of(vault, &mail), ["mine"]);
    assert_eq!(kept(vault), ["Waits for its folder", "mail on the phone"], "both are still there after the join");
    drop(host);
    std::fs::remove_dir_all(host_directory).ok();
}

/// This PC learns that it was removed while a conflict is open: the version it doesn't show isn't lost with the group.
#[test]
fn a_removal_keeps_the_other_side_of_an_open_conflict() {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let mail = id(&app.unlocked.as_mut().unwrap().save_entry(login("mail", "mine")).unwrap());
    drop(app);
    stage(&synthetic, &[phone_op(1, GENESIS_HASH, "entry", &mail, RecordVersion::from_entries([("phone", 1)]), 0,
        json!({"entry": login_entry(&mail, "mail on the phone"), "groupIds": []}))]);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    assert_eq!(vault.leave_after_removal("Pixel 8", 1_000).unwrap().kept_entries, 1);
    assert_eq!(password_of(vault, &mail), ["mine"]);
    assert_eq!(vault.trashed_items().unwrap()[0].title, "mail on the phone");
}

/// A lost phone on an older version is never updated, so it doesn't keep new kinds of items off this PC.
#[test]
fn an_older_lost_phone_does_not_hold_back_new_item_types() {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    assert_eq!(vault.devices_without_item_type("PIN").unwrap().len(), 1);
    vault.mark_manager_lost().unwrap();
    assert!(vault.devices_without_item_type("PIN").unwrap().is_empty());
    vault.undo_manager_lost().unwrap();
    assert_eq!(vault.devices_without_item_type("PIN").unwrap().len(), 1);
}

/// The group a new managing phone would send, read from `host` (another vault that holds the
/// person's items). `pc` is this PC's identity, which the group just added.
fn group_of(host: &mut UnlockedVault, pc: &DeviceIdentity, lineage: bool) -> (VerifiedSnapshotMetadata, PortableBackup) {
    let key = Zeroizing::new(*host.key_for_hello());
    let device = host.local_device_id().unwrap();
    let db = host.connection();
    let vault_id: String = db.query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0)).unwrap();
    let inventory = migration_inventory::read(db).unwrap();
    let records: Vec<SnapshotRecordState> = db.prepare("SELECT entity_type, entity_id, revision, record_version_json FROM vault_records").unwrap()
        .query_map([], |row| Ok(SnapshotRecordState { entity_type: row.get(0)?, entity_id: row.get(1)?, revision: row.get::<_, i64>(2)? as u64,
            record_version_json: row.get(3)? })).unwrap().collect::<Result<_, _>>().unwrap();
    let tombstones: Vec<SnapshotTombstone> = db.prepare("SELECT tombstone_id, entity_type, entity_id, deleted_by_device_id, delete_sequence,
            record_version_json, deleted_at_utc, change_hash FROM sync_tombstones").unwrap()
        .query_map([], |row| Ok(SnapshotTombstone { tombstone_id: row.get(0)?, entity_type: row.get(1)?, entity_id: row.get(2)?,
            deleted_by_device_id: row.get(3)?, delete_sequence: row.get::<_, i64>(4)? as u64, record_version_json: row.get(5)?,
            deleted_at_utc: row.get(6)?, change_hash: row.get(7)? })).unwrap().collect::<Result<_, _>>().unwrap();
    let mut operations = Vec::new();
    for (kind, entity) in records.iter().map(|r| (&r.entity_type, &r.entity_id)).chain(tombstones.iter().map(|t| (&t.entity_type, &t.entity_id))) {
        operations.extend(crate::conflicts::operations_for(db, kind, entity).unwrap());
    }
    operations.sort_by_key(|operation| operation.sequence);
    let heads = db.prepare("SELECT vault_id, device_id, sequence, hash FROM sync_device_heads").unwrap()
        .query_map([], |row| Ok(SnapshotHead { vault_id: row.get(0)?, device_id: row.get(1)?, sequence: row.get::<_, i64>(2)? as u64, hash: row.get(3)? }))
        .unwrap().collect::<Result<_, _>>().unwrap();
    let lineage = crate::merge_join::saved_lineage(db).unwrap().filter(|_| lineage).map(|(from_vault_id, rows)| Lineage {
        from_vault_id,
        records: rows.iter().filter(|row| ["entry", "group", "passkey"].contains(&row.0.as_str())).map(|row| LineageRecord { entity_type: row.0.clone(), entity_id: row.1.clone(), record_version_json: row.2.clone() }).collect(),
        tombstones: vec![],
    });
    let photos = inventory.photos.iter().map(|photo| {
        let (is_cover, added_at) = db.query_row("SELECT is_cover, added_at FROM local_entry_photos WHERE id = ?1", [&photo.id],
            |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        PortablePhoto { metadata: PhotoMetadata { id: photo.id.clone(), entry_id: photo.entry_id.clone(), is_cover, added_at }, bytes: photo.data.clone() }
    }).collect();
    let member = |device_id: &str, public_key: [u8; 32], sequence: u64| (device_id.to_owned(), VerifiedMember { device_id: device_id.to_owned(),
        public_key, active: true, added_by_device_id: device.clone(), membership_sequence: sequence, key_epoch: 1, removal_cutoff: None });
    let backup = PortableBackup {
        vault_id: vault_id.clone(),
        entries: inventory.notes.iter().map(|note| note.details.clone().unwrap())
            .chain(inventory.entries.iter().cloned()).collect(),
        groups: inventory.groups.iter().map(|group| json!({"id": group.id, "name": group.name, "notes": group.notes, "folderType": group.folder_type})).collect(),
        links: inventory.links.iter().map(|link| json!({"entryId": link.entry_id, "groupId": link.group_id})).collect(),
        passkeys: inventory.passkeys.clone(),
        photos,
    };
    let metadata = VerifiedSnapshotMetadata {
        vault_id: vault_id.clone(),
        content_key: key,
        transport_secret: Zeroizing::new([8; 32]),
        membership: VerifiedMembership { vault_id, manager_device_id: device.clone(), key_epoch: 1, head: String::new(),
            members: [member(&device, [1; 32], 1), member(&pc.device_id, pc.public_key, 2)].into_iter().collect(),
            pending_transfer: None, transfer_accepted: false },
        members: vec![], membership_events: vec![], heads, records, operations, tombstones, conflicts: vec![], checkpoint: None, lineage,
        epoch_keys: vec![],
    };
    (metadata, backup)
}

fn copy_vault(from: &Path, name: &str) -> std::path::PathBuf {
    let to = from.with_file_name(format!("{}-{name}", from.file_name().unwrap().to_string_lossy()));
    std::fs::create_dir_all(&to).unwrap();
    for file in std::fs::read_dir(from).unwrap().flatten().filter(|file| file.path().is_file()) {
        std::fs::copy(file.path(), to.join(file.file_name())).unwrap();
    }
    to
}

/// What a joining PC and the group each had, and what both must still find afterwards.
struct Items {
    same: String,
    pc_edit: String,
    host_edit: String,
    both: String,
    host_deleted: String,
}

fn password_of(vault: &UnlockedVault, id: &str) -> Vec<String> {
    vault.list_entries().unwrap().iter().filter(|entry| entry["id"] == id).map(|entry| entry["secondaryValue"].as_str().unwrap().to_owned()).collect()
}

/// This PC leaves a lost phone's group and joins a new one. `took_over`: its managing device was in the old
/// group too and started the new one from it. Otherwise it is a new phone that restored a backup. Without
/// `leaves`, this PC only marked the phone as lost and pairs from there.
fn leave_edit_and_join(took_over: bool, leaves: bool) {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    let (with_photos, cover) = fill(vault);
    let mut make = |title: &str| id(&vault.save_entry(login(title, "start")).unwrap());
    let items = Items { same: make("same"), pc_edit: make("pc-edit"), host_edit: make("host-edit"), both: make("both"), host_deleted: make("host-deleted") };

    // The other device holds the same items under the same IDs.
    app.unlocked = None;
    let host_directory = copy_vault(&synthetic.directory, "host");
    let mut host = VaultStore::new(&host_directory).unlock(PASSWORD).unwrap();
    host.leave_group(true).unwrap(); // A new group from the old one, as "Make this the managing device" starts.
    let store = VaultStore::new(&synthetic.directory);
    app.unlocked = Some(store.unlock(PASSWORD).unwrap());
    let vault = app.unlocked.as_mut().unwrap();
    vault.mark_manager_lost().unwrap();
    if leaves {
        vault.leave_group(true).unwrap();
    }

    // Life goes on in both.
    vault.save_entry(json!({"id": items.pc_edit, "secondaryValue": "pc"})).unwrap();
    vault.save_entry(json!({"id": items.both, "secondaryValue": "pc"})).unwrap();
    let pc_only = id(&vault.save_entry(login("pc-only", "pc")).unwrap());
    vault.add_entry_photo(&items.host_edit, "image/png", &png("added on the PC")).unwrap();
    vault.add_entry_photo(&items.same, "image/png", &png("also added on the PC")).unwrap();
    vault.add_entry_photo(&pc_only, "image/png", &png("first")).unwrap();
    vault.add_entry_photo(&pc_only, "image/png", &png("chosen")).unwrap();
    let chosen = vault.list_entry_photos(&pc_only).unwrap()[1].clone();
    vault.set_cover_photo(&chosen.id).unwrap();
    host.save_entry(json!({"id": items.host_edit, "secondaryValue": "host"})).unwrap();
    host.save_entry(json!({"id": items.both, "secondaryValue": "host"})).unwrap();
    let host_only = id(&host.save_entry(login("host-only", "host")).unwrap());
    host.delete_entry(&items.host_deleted).unwrap();
    let (groups, passkeys, notes) = (vault.list_groups().unwrap().len(), vault.list_passkeys().unwrap().len(), vault.list_notes().unwrap().len());

    let identity = store.identity_store().get_or_create().unwrap();
    let (metadata, backup) = group_of(&mut host, &identity, took_over);
    let summary = commit_for_test(metadata, backup, vault.connection(), &store.identity_store()).unwrap();
    vault.publish_unsynced_photos().unwrap();

    // No duplicates: one item per ID and per name, one group, one note, one passkey.
    let entries = vault.list_entries().unwrap();
    let mut titles: Vec<&str> = entries.iter().map(|entry| entry["title"].as_str().unwrap()).collect();
    titles.sort_unstable();
    let mut once = titles.clone();
    once.dedup();
    assert_eq!(titles, once);
    assert_eq!(vault.list_groups().unwrap().len(), groups);
    assert_eq!(vault.list_passkeys().unwrap().len(), passkeys);
    assert_eq!(vault.list_notes().unwrap().len(), notes);
    for item in [&items.same, &items.pc_edit, &items.host_edit, &items.both, &pc_only, &host_only, &with_photos] {
        assert_eq!(entries.iter().filter(|entry| entry["id"] == item.as_str()).count(), 1);
    }

    // Nothing lost: an edit on one side is there, and what differs waits for review with both sides.
    assert_eq!(password_of(vault, &items.same), ["start"]);
    let review: BTreeMap<String, String> = vault.list_conflicts().unwrap().into_iter().map(|conflict| (conflict.entity_id, conflict.id)).collect();
    let both_sides = |vault: &mut UnlockedVault, item: &str, pc: &str, host: &str| {
        assert_eq!(password_of(vault, item), [pc], "this PC shows its own until the person chooses");
        vault.resolve_conflict(&review[item], true).unwrap();
        assert_eq!(password_of(vault, item), [host], "the group's copy is there to choose");
    };
    both_sides(vault, &items.both, "pc", "host");
    both_sides(vault, &items.pc_edit, "pc", "start");
    if took_over {
        assert_eq!(password_of(vault, &items.host_edit), ["host"], "the group had this PC's copy and moved on");
        assert_eq!(review.len(), 2);
    } else {
        both_sides(vault, &items.host_edit, "start", "host");
        assert_eq!(review.len(), 3, "with no shared past, every item that differs is asked about");
    }
    assert_eq!(password_of(vault, &items.host_deleted), [""; 0]);
    assert_eq!(vault.trashed_items().unwrap().iter().map(|item| item.title.as_str()).collect::<Vec<_>>(), ["host-deleted"],
        "deleted in the group: this PC's copy is in Recently deleted");
    assert_eq!(summary.added, 1);

    // Photos: the ones both had once, the ones added on the PC since, and the chosen covers.
    let photos = |item: &str| vault.list_entry_photos(item).unwrap();
    assert_eq!((photos(&with_photos).len(), photos(&with_photos)[0].id.clone()), (2, cover));
    assert_eq!(photos(&items.same).len(), 1);
    assert_eq!(photos(&items.host_edit).len(), 1, "a photo added here stays, also on an item the group changed");
    let joined = photos(&pc_only);
    assert_eq!((joined.len(), joined[0].id.clone(), joined[0].is_cover, joined[0].added_at), (2, chosen.id, true, chosen.added_at));
    let unpublished: i64 = vault.connection().query_row("SELECT count(*) FROM local_entry_photos p
        WHERE NOT EXISTS (SELECT 1 FROM sync_operations o WHERE o.entity_type = 'photo' AND o.entity_id = p.id)", [], |row| row.get(0)).unwrap();
    assert_eq!(unpublished, 0);
    drop(host);
    std::fs::remove_dir_all(host_directory).ok();
}

#[test]
fn a_pc_that_left_joins_the_group_another_device_took_over_without_duplicates_or_losses() {
    leave_edit_and_join(true, true);
}

#[test]
fn a_pc_that_marked_its_phone_as_lost_joins_the_new_group_without_duplicates_or_losses() {
    leave_edit_and_join(true, false);
    leave_edit_and_join(false, false);
}

#[test]
fn a_pc_that_left_joins_a_new_phone_with_the_same_items_without_duplicates_or_losses() {
    leave_edit_and_join(false, true);
}

/// An item that differs from the group's, where the group's copy has no signed version: this PC's copy goes to
/// Recently deleted, which holds no photos, so its photos stay with the group's copy.
#[test]
fn photos_stay_with_the_groups_copy_when_a_conflict_cannot_be_reviewed() {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let mail = id(&app.unlocked.as_mut().unwrap().save_entry(login("mail", "start")).unwrap());
    app.unlocked = None;
    let host_directory = copy_vault(&synthetic.directory, "host");
    let mut host = VaultStore::new(&host_directory).unlock(PASSWORD).unwrap();
    host.leave_group(true).unwrap();
    host.save_entry(json!({"id": mail, "secondaryValue": "host"})).unwrap();
    let store = VaultStore::new(&synthetic.directory);
    app.unlocked = Some(store.unlock(PASSWORD).unwrap());
    let vault = app.unlocked.as_mut().unwrap();
    vault.leave_group(true).unwrap();
    vault.save_entry(json!({"id": mail, "secondaryValue": "pc"})).unwrap();
    vault.add_entry_photo(&mail, "image/png", &png("only here")).unwrap();
    let (mut metadata, backup) = group_of(&mut host, &store.identity_store().get_or_create().unwrap(), true);
    metadata.operations.retain(|operation| operation.entity_id != mail);
    metadata.records.retain(|record| record.entity_id != mail);
    let summary = commit_for_test(metadata, backup, vault.connection(), &store.identity_store()).unwrap();
    assert_eq!((summary.needs_review, password_of(vault, &mail)), (1, vec!["host".to_owned()]));
    assert_eq!(vault.trashed_items().unwrap().len(), 1);
    assert_eq!(vault.list_entry_photos(&mail).unwrap().len(), 1, "the photo is nowhere else");
    drop(host);
    std::fs::remove_dir_all(host_directory).ok();
}

/// The usual case of a person with one PC: the new phone starts empty, and gets everything.
#[test]
fn a_pc_that_left_brings_everything_to_a_new_empty_phone() {
    let synthetic = synthetic_vault(0);
    let mut app = synthetic.state.lock().unwrap();
    let vault = app.unlocked.as_mut().unwrap();
    fill(vault);
    vault.mark_manager_lost().unwrap();
    vault.leave_group(true).unwrap();
    let before = contents(vault);
    let host_directory = synthetic.directory.with_file_name(format!("{}-new", synthetic.directory.file_name().unwrap().to_string_lossy()));
    let host_store = VaultStore::new(&host_directory);
    let mut host = host_store.create(PASSWORD).unwrap();
    host_store.identity_store().get_or_create().unwrap();
    let store = VaultStore::new(&synthetic.directory);
    let (metadata, backup) = group_of(&mut host, &store.identity_store().get_or_create().unwrap(), true);
    let summary = commit_for_test(metadata, backup, vault.connection(), &store.identity_store()).unwrap();
    assert_eq!(summary, JoinSummary { added: 6, ..Default::default() });
    assert_eq!(contents(vault), before, "nothing changed on this PC");
    drop(host);
    std::fs::remove_dir_all(host_directory).ok();
}

fn code_record(code: &str, at: u64) -> Value {
    crate::lock_code::Record::On(crate::lock_code::Code::create(code, true, at, [7; 16]).unwrap()).payload()
}

/// Whether every item here is locked, and so shows nothing of `secret` in any list.
fn all_locked(vault: &mut UnlockedVault, secret: &str) -> bool {
    let (notes, entries, pins) = (vault.list_notes().unwrap(), vault.list_entries().unwrap(), crate::pins::list(vault.connection()).unwrap());
    let shown = serde_json::to_string(&(&notes, &entries, vault.trashed_items().unwrap())).unwrap();
    notes.iter().all(|note| note.covered) && entries.iter().all(|entry| entry["covered"] == true) && pins.iter().all(|pin| pin.locked)
        && vault.trashed_items().unwrap().iter().all(|item| item.locked) && !shown.contains(secret)
}

/// `lock-code-v1`, the whole way: a PC with locked items leaves a lost phone's group (or only marks it as lost), changes its
/// code, and joins the new group, which has the same items and a code of its own.
#[test]
fn locks_hold_from_a_lost_group_to_the_next_and_the_new_groups_code_counts() {
    use crate::{lock_code::State, membership::{MembershipAction, MembershipEvent}, vault::locked_items::Tried};
    const SECRET: &str = "marker-7f3a";
    for leaves in [true, false] {
        let synthetic = synthetic_vault(0);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        crate::appearance::record_peer_features(vault.connection(), "vault-a", "phone", &[crate::item_types::PINS_FEATURE.to_owned()]).unwrap();
        let mut question = |title: &str| id(&vault.save_entry(json!({"type": "QUESTION", "title": title, "primaryValue": "First pet?", "secondaryValue": SECRET})).unwrap());
        let (same, both, theirs) = (question("Same"), question("Both"), question("Locked there"));
        let pin = id(&vault.save_pin_entry(json!({"type": "PIN", "title": "Door", "secondaryValue": "4071"})).unwrap());
        let note = vault.save_note(None, "Wi-Fi", SECRET, None).unwrap().id;
        // The new managing device has the same items, from before they were locked here.
        app.unlocked = None;
        let host_directory = copy_vault(&synthetic.directory, "host");
        let host_store = VaultStore::new(&host_directory);
        let mut host = host_store.unlock(PASSWORD).unwrap();
        host.leave_group(true).unwrap();
        let store = VaultStore::new(&synthetic.directory);
        app.unlocked = Some(store.unlock(PASSWORD).unwrap());
        drop(app);

        // The old phone's code came over before the phone was lost, but not that it reads locks.
        let record = phone_op(1, GENESIS_HASH, crate::lock_code::ENTITY_TYPE, "vault-a", RecordVersion::from_entries([("phone", 1)]), 0, code_record("4907", 50));
        stage(&synthetic, &[record.clone()]);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        crate::incoming_apply::IncomingApply::apply_with_blobs(vault.connection(), &record, &[4; 32], None).unwrap();
        vault.refresh_lock_code().unwrap();
        let mine = [same.clone(), both.clone(), pin, note];
        assert!(matches!(vault.lock_items(&mine), Err(VaultError::ItemTypeWaiting(_))), "the phone would show them open");
        vault.mark_manager_lost().unwrap();
        assert!(vault.lock_view().unwrap().waiting.is_none(), "a lost phone is never updated: nothing waits for it");
        assert_eq!(vault.lock_items(&mine).unwrap(), 4);
        let changed = if leaves {
            vault.leave_group(true).unwrap();
            assert_eq!(vault.try_lock_code("4907").unwrap(), Tried::Right, "the code stays with this PC");
            vault.set_lock_code("6071").unwrap();
            "6071"
        } else {
            assert!(matches!(vault.set_lock_code("6071"), Err(VaultError::LockCodeManaged)), "still the phone's to set");
            "4907"
        };
        assert_eq!(vault.lock_view().unwrap().locked_items, 4);
        let ticket = vault.lock_gate().ticket();
        vault.open_item(&both, Some(ticket)).unwrap().unwrap();
        vault.save_entry(json!({"id": both, "secondaryValue": format!("{SECRET} changed here")})).unwrap();
        vault.lock_gate().leave(&both);

        host.save_entry(json!({"id": both, "secondaryValue": "changed there"})).unwrap();
        host.set_lock_code("5838").unwrap();
        host.lock_items(&[theirs.clone()]).unwrap();
        let pc = store.identity_store().get_or_create().unwrap();
        let (mut metadata, backup) = group_of(&mut host, &pc, false);
        // The new group's own membership and lock code, signed by its managing device.
        let (host_id, vault_id, signer) = (host_store.identity_store().get_or_create().unwrap(), metadata.vault_id.clone(), host_store.identity_store());
        for (action, subject) in [(MembershipAction::Genesis, &host_id), (MembershipAction::Add, &pc)] {
            use base64::engine::general_purpose::URL_SAFE_NO_PAD;
            use sha2::{Digest, Sha256};
            let previous = metadata.membership_events.last();
            let mut event = MembershipEvent {
                vault_id: vault_id.clone(), sequence: previous.map_or(1, |event| event.sequence + 1), format_version: 1,
                previous_hash: previous.map_or(GENESIS_HASH.to_owned(), |event| event.hash.clone()), action, issuer_device_id: host_id.device_id.clone(),
                subject_device_id: subject.device_id.clone(), subject_public_key: URL_SAFE_NO_PAD.encode(subject.public_key), key_epoch: 1,
                signature: String::new(), hash: String::new(),
            };
            let bytes = event.signing_bytes().unwrap();
            event.signature = URL_SAFE_NO_PAD.encode(signer.sign(&bytes).unwrap());
            event.hash = hex::encode(Sha256::new().chain_update(&bytes).chain_update(event.signature.as_bytes()).finalize());
            metadata.membership_events.push(event);
        }
        let (sequence, head) = metadata.heads.iter().find(|head| head.device_id == host_id.device_id).map(|head| (head.sequence, head.hash.clone())).unwrap();
        let sealed = crate::payload::encrypt(&metadata.content_key[..], crate::lock_code::ENTITY_TYPE, &vault_id, "the-code", &vault_id,
            &serde_json::to_vec(&code_record("5838", 60)).unwrap()).unwrap();
        let code = crate::sync::ChangeRecord::create_signed_with(&vault_id, &host_id.device_id, sequence + 1, &head, "the-code".to_owned(),
            crate::lock_code::ENTITY_TYPE, &vault_id, crate::sync::ChangeKind::Upsert, 0, RecordVersion::from_entries([(host_id.device_id.as_str(), 1)]),
            "2026-12-16T12:00:00Z", sealed.ciphertext, sealed.nonce, |bytes| signer.sign(bytes)).unwrap();
        metadata.heads.retain(|head| head.device_id != host_id.device_id);
        metadata.heads.push(SnapshotHead { vault_id: vault_id.clone(), device_id: host_id.device_id.clone(), sequence: code.sequence, hash: code.hash.clone() });
        metadata.operations.push(code);

        vault.keep_unapplied_before_joining();
        let summary = commit_for_test(metadata, backup, vault.connection(), &store.identity_store()).unwrap();
        crate::appearance::record_peer_features(vault.connection(), &vault_id, &host_id.device_id,
            &[crate::item_types::PINS_FEATURE.to_owned(), crate::lock_code::FEATURE.to_owned()]).unwrap();
        vault.refresh_lock_code().unwrap();

        let case = format!("leaves {leaves}: {summary:?}");
        assert!(all_locked(vault, SECRET), "{case}");
        assert_eq!((vault.list_entries().unwrap().len(), vault.list_notes().unwrap().len(), crate::pins::list(vault.connection()).unwrap().len()), (3, 1, 1),
            "no duplicates, {case}");
        assert_eq!((summary.conflicts, summary.added, vault.trashed_items().unwrap().len()), (1, 0, 0), "{case}");
        assert_eq!(vault.lock_state().unwrap(), State::On);
        assert!(matches!(vault.try_lock_code(changed).unwrap(), Tried::Wrong { .. }), "this PC's code is gone, {case}");
        assert_eq!(vault.try_lock_code("5838").unwrap(), Tried::Right, "the group's counts, {case}");
        let view = vault.lock_view().unwrap();
        assert!(view.shared && !view.manages && view.waiting.is_none() && view.locked_items == 5, "{view:?}");

        // The item both changed: it takes the code to choose, and stays locked whichever side is chosen.
        let conflict = vault.list_conflicts().unwrap().remove(0);
        assert!(matches!(vault.resolve_conflict(&conflict.id, true), Err(crate::conflicts::ConflictError::Locked)), "{case}");
        let ticket = vault.lock_gate().ticket();
        vault.open_item(&both, Some(ticket)).unwrap().unwrap();
        vault.resolve_conflict(&conflict.id, true).unwrap();
        assert_eq!(vault.read_locked_item(&both).unwrap().entry.unwrap()["secondaryValue"], "changed there");
        vault.lock_gate().close();
        assert!(all_locked(vault, SECRET), "{case}");
        drop(host);
        std::fs::remove_dir_all(host_directory).ok();
    }
}

/// What a leave puts in Recently deleted is locked when the item is, whichever version the lock is on.
#[test]
fn a_leave_keeps_the_lock_on_what_it_puts_in_recently_deleted() {
    const SECRET: &str = "marker-7f3a";
    for locked_here in [true, false] {
        let synthetic = synthetic_vault(0);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        let question = id(&vault.save_entry(json!({"type": "QUESTION", "title": "Bank", "primaryValue": "First pet?", "secondaryValue": SECRET})).unwrap());
        drop(app);
        let mut other = login_entry(&question, "Bank");
        other["type"] = "QUESTION".into();
        other["secondaryValue"] = format!("{SECRET} there").into();
        other["network"] = if locked_here { "" } else { crate::lock_code::MARK }.into();
        let theirs = phone_op(1, GENESIS_HASH, "entry", &question, RecordVersion::from_entries([("phone", 1)]), 0, json!({"entry": other, "groupIds": []}));
        stage(&synthetic, &[theirs]);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        if locked_here {
            crate::vault::locked_items::lock_row(vault.connection(), &question).unwrap();
        }
        vault.leave_after_removal("Pixel 8", 1_000).unwrap();
        let trash = vault.trashed_items().unwrap();
        assert!(trash.len() == 1 && trash[0].locked, "locked here {locked_here}");
        assert!(all_locked(vault, SECRET), "locked here {locked_here}");
    }
}
