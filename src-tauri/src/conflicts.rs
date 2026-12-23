//! Conflict review and resolution, mirroring Android `SyncConflictResolver`.
//!
//! A choice becomes a normal signed change by this device. Its record version merges both
//! conflicting versions (per-device maximum) and then counts this device once more, so every
//! peer sees it as newer than both sides and closes its own copy of the conflict, whatever order
//! the three changes arrive in.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;
use thiserror::Error;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use zeroize::Zeroizing;

use crate::{
    incoming_apply::{self, ApplyError},
    payload,
    photo_blobs::PhotoBlobs,
    protocol::{RecordVersion, VersionRelation},
    snapshot::SnapshotMember,
    sync::{ChangeKind, ChangeRecord, GENESIS_HASH},
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflict {
    pub id: String,
    /// entry | note | folder | passkey | photo
    pub entity_type: &'static str,
    pub entity_id: String,
    /// The item the choice changes, which has to be open when it is locked: the entry itself, or the one with the photo.
    pub item_id: Option<String>,
    /// Shown in the app only. Never log it.
    pub title: String,
    /// Unix milliseconds of the change Windows currently shows.
    pub local_updated_at: i64,
    /// Unix milliseconds of the other device's change.
    pub remote_updated_at: i64,
    pub remote_device: String,
    /// Which fields differ (labels only, never values), or which side deleted.
    pub summary: String,
    /// When one side deleted an item that has photos here: they stay with it if it is kept
    /// (photo-hold-v1, `photo_hold::review_note`).
    pub photo_note: Option<String>,
}

#[derive(Debug, Error)]
pub enum ConflictError {
    #[error("This conflict has already been resolved.")]
    NotFound,
    #[error("An incoming passkey cannot replace a different credential with the same ID. Keep this device's passkey.")]
    PasskeyReplace,
    #[error("The other version needs its photo first. Sync again, then choose.")]
    PhotoPending,
    #[error("The other version refers to a folder or code that has not arrived yet. Sync again, then choose.")]
    DependencyPending,
    #[error("This item is locked. Open it with your lock code first.")]
    Locked,
    #[error("The conflict history is incomplete.")]
    MissingHistory,
    #[error("The conflict could not be resolved.")]
    Storage(#[from] rusqlite::Error),
    #[error("The conflict could not be resolved.")]
    Apply(ApplyError),
    #[error("The conflict could not be resolved.")]
    Data,
}

impl From<ApplyError> for ConflictError {
    fn from(error: ApplyError) -> Self {
        match error {
            ApplyError::MissingPhotoBlob => Self::PhotoPending,
            ApplyError::MissingPhotoDependency
            | ApplyError::MissingEntryDependency
            | ApplyError::MissingGroupDependency => Self::DependencyPending,
            other => Self::Apply(other),
        }
    }
}

struct OpenConflict {
    id: String,
    entity_type: String,
    entity_id: String,
    remote_hash: String,
    remote_version: RecordVersion,
}

const OPERATION_COLUMNS: &str = "format_version, vault_id, device_id, sequence, previous_hash, mutation_id, entity_type, entity_id, kind, base_revision, record_version_json, occurred_at_utc, payload_ciphertext, payload_nonce, device_signature, hash";

pub(crate) fn operations_for(db: &Connection, entity_type: &str, entity_id: &str) -> Result<Vec<ChangeRecord>, ConflictError> {
    let mut statement = db.prepare(&format!(
        "SELECT {OPERATION_COLUMNS} FROM sync_operations WHERE entity_type = ?1 AND entity_id = ?2 ORDER BY device_id, sequence"
    ))?;
    let rows = statement.query_map(params![entity_type, entity_id], |row| {
        let kind: String = row.get(8)?;
        let version: String = row.get(10)?;
        let sequence: i64 = row.get(3)?;
        let base: i64 = row.get(9)?;
        Ok((
            ChangeRecord {
                format_version: row.get(0)?,
                vault_id: row.get(1)?,
                device_id: row.get(2)?,
                sequence: sequence as u64,
                previous_hash: row.get(4)?,
                mutation_id: row.get(5)?,
                entity_type: row.get(6)?,
                entity_id: row.get(7)?,
                kind: if kind == "delete" { ChangeKind::Delete } else { ChangeKind::Upsert },
                base_revision: base as u64,
                record_version: RecordVersion::default(),
                occurred_at_utc: row.get(11)?,
                payload_ciphertext: row.get(12)?,
                payload_nonce: row.get(13)?,
                device_signature: row.get(14)?,
                hash: row.get(15)?,
            },
            version,
        ))
    })?;
    rows.map(|row| {
        let (mut operation, version) = row?;
        operation.record_version = serde_json::from_str(&version).map_err(|_| ConflictError::Data)?;
        Ok(operation)
    })
    .collect()
}

fn open_conflicts(db: &Connection, id: Option<&str>) -> Result<Vec<OpenConflict>, ConflictError> {
    let mut statement = db.prepare(
        "SELECT conflict_id, entity_type, entity_id, remote_change_hash, remote_version_json
         FROM sync_conflicts WHERE resolved_at_utc = '' AND (?1 IS NULL OR conflict_id = ?1)
         ORDER BY detected_at_utc, conflict_id",
    )?;
    let rows = statement.query_map([id], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get::<_, String>(4)?))
    })?;
    rows.map(|row| {
        let (id, entity_type, entity_id, remote_hash, version) = row?;
        Ok(OpenConflict {
            id,
            entity_type,
            entity_id,
            remote_hash,
            remote_version: serde_json::from_str(&version).map_err(|_| ConflictError::Data)?,
        })
    })
    .collect()
}

/// For each item in an open conflict, the other version: the change this PC doesn't show. For a PC that goes to
/// another group with the conflict still open. One that can't be read any more is left out.
pub(crate) fn unchosen_versions(db: &Connection) -> Result<Vec<ChangeRecord>, ConflictError> {
    let mut found = Vec::new();
    for conflict in open_conflicts(db, None)?.into_iter().filter(|conflict| conflict.entity_type == "entry") {
        let Ok(sides) = sides(db, &conflict) else { continue };
        if sides.remote.kind == ChangeKind::Upsert {
            found.push(sides.remote);
        }
    }
    Ok(found)
}

/// The version and revision Windows currently holds for a record (live or deleted).
fn current_state(db: &Connection, entity_type: &str, entity_id: &str) -> Result<(RecordVersion, Option<u64>), ConflictError> {
    let record: Option<(String, i64)> = db
        .query_row(
            "SELECT record_version_json, revision FROM vault_records WHERE entity_type = ?1 AND entity_id = ?2",
            params![entity_type, entity_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((version, revision)) = record {
        return Ok((serde_json::from_str(&version).map_err(|_| ConflictError::Data)?, Some(revision as u64)));
    }
    let tombstone: Option<String> = db
        .query_row(
            "SELECT record_version_json FROM sync_tombstones WHERE entity_type = ?1 AND entity_id = ?2",
            params![entity_type, entity_id],
            |row| row.get(0),
        )
        .optional()?;
    let version = tombstone.ok_or(ConflictError::MissingHistory)?;
    Ok((serde_json::from_str(&version).map_err(|_| ConflictError::Data)?, None))
}

struct Sides {
    local: ChangeRecord,
    remote: ChangeRecord,
    local_version: RecordVersion,
    revision: u64,
}

fn sides(db: &Connection, conflict: &OpenConflict) -> Result<Sides, ConflictError> {
    let operations = operations_for(db, &conflict.entity_type, &conflict.entity_id)?;
    let (local_version, revision) = current_state(db, &conflict.entity_type, &conflict.entity_id)?;
    let local = operations
        .iter()
        .rev()
        .find(|operation| operation.record_version == local_version)
        .cloned()
        .ok_or(ConflictError::MissingHistory)?;
    let remote = operations
        .iter()
        .find(|operation| operation.hash == conflict.remote_hash)
        .cloned()
        .ok_or(ConflictError::MissingHistory)?;
    // A deleted record has no revision row; its delete change was based on the last revision.
    let revision = revision.unwrap_or(local.base_revision + 1);
    Ok(Sides { local, remote, local_version, revision })
}

fn decrypt(content_key: &[u8], operation: &ChangeRecord) -> Result<Value, ConflictError> {
    let plaintext = Zeroizing::new(payload::decrypt(content_key, operation).map_err(|_| ConflictError::Data)?);
    serde_json::from_slice(&plaintext).map_err(|_| ConflictError::Data)
}

fn millis(rfc3339: &str) -> i64 {
    OffsetDateTime::parse(rfc3339, &Rfc3339)
        .map(|time| (time.unix_timestamp_nanos() / 1_000_000) as i64)
        .unwrap_or(0)
}

fn device_label(db: &Connection, device_id: &str) -> String {
    let short: String = device_id.chars().take(8).collect();
    let member: Option<String> = db
        .query_row("SELECT member_json FROM sync_memberships WHERE device_id = ?1", [device_id], |row| row.get(0))
        .optional()
        .ok()
        .flatten();
    member
        .and_then(|json| serde_json::from_str::<SnapshotMember>(&json).ok())
        .map(|member| member.display_name)
        .filter(|name| !name.trim().is_empty())
        .map_or(short.clone(), |name| format!("{name} · {short}"))
}

const ENTRY_LABELS: [(&str, &str); 20] = [
    ("title", "Title"), ("primaryValue", "Primary value"), ("secondaryValue", "Secret value"),
    ("tertiaryValue", "Third value"), ("fourthValue", "Fourth value"), ("notes", "Notes"),
    ("tags", "Tags"), ("favorite", "Favorite"), ("sortOrder", "Order"), ("color", "Color"),
    ("network", "Network"), ("linkedAuthenticatorId", "Linked authenticator"),
    ("linkedApps", "Linked apps"), ("autofillSignatures", "Autofill signatures"),
    ("autofillOrigins", "Autofill origins"), ("cardKind", "Card kind"),
    ("totpAlgorithm", "Code algorithm"), ("totpDigits", "Code digits"),
    ("totpPeriod", "Code period"), ("type", "Type"),
];

/// Field labels that differ. Values are never included.
fn summary(entity_type: &str, local: Option<&Value>, remote: Option<&Value>) -> String {
    let (Some(local), Some(remote)) = (local, remote) else {
        return if local.is_none() { "Deleted on this PC, edited on the other device" } else { "Edited on this PC, deleted on the other device" }.to_owned();
    };
    let mut different: Vec<&str> = Vec::new();
    match entity_type {
        "entry" => {
            let entry_type = local["entry"]["type"].as_str().unwrap_or_default();
            for (field, label) in ENTRY_LABELS {
                if local["entry"][field] != remote["entry"][field] {
                    different.push(match (field, entry_type) {
                        ("primaryValue", "CARD") => "Card number",
                        ("primaryValue", "PASSWORD") => "Username",
                        ("secondaryValue", "PASSWORD") => "Password",
                        ("secondaryValue", "QUESTION") => "Answer",
                        ("secondaryValue", "AUTHENTICATOR") => "Code setup key",
                        ("fourthValue", "NOTE") => "Formatting",
                        ("notes", "NOTE") => "Note text",
                        ("title", "PIN") => "Name",
                        ("secondaryValue", "PIN") => "PIN",
                        ("tertiaryValue", "PIN") => "Linked item",
                        (crate::lock_code::MARK_FIELD, kind) if crate::lock_code::is_lockable(kind) => "Lock",
                        _ => label,
                    });
                }
            }
            if local["groupIds"] != remote["groupIds"] {
                different.push("Folders");
            }
        }
        "group" => {
            for (field, label) in [("name", "Name"), ("notes", "Notes")] {
                if local["group"][field] != remote["group"][field] {
                    different.push(label);
                }
            }
            // A folder of cards is a plain group here, whatever an older device wrote.
            let folder = |value: &Value| value["group"]["folderType"].as_str().map(|kind| crate::item_types::stored_folder(kind).to_owned());
            if folder(local) != folder(remote) {
                different.push("Folder type");
            }
        }
        "photo" => different.push("Image version"),
        "photo_cover" => different.push("Cover photo"),
        "passkey" => different.push("Passkey"),
        _ => {}
    }
    if different.is_empty() {
        "Edited on both devices".to_owned()
    } else {
        format!("Different: {}", different.join(", "))
    }
}

/// A locked item goes by the name it has in the lists (`locked_items::covered_title`): a question saved without a name is
/// called after its own text.
fn title_of(entity_type: &str, value: &Value, locked: bool) -> String {
    if locked && entity_type == "entry" {
        return crate::vault::locked_items::covered_title(value["entry"]["type"].as_str().unwrap_or_default(), &value["entry"]);
    }
    match entity_type {
        "entry" => value["entry"]["title"].as_str(),
        "group" => value["group"]["name"].as_str(),
        "passkey" => value["passkey"]["rpId"].as_str(),
        _ => None,
    }
    .unwrap_or("Photo")
    .to_owned()
}

/// The note for an item whose delete is in conflict, counting the photos this PC holds for it.
fn photo_note(db: &Connection, entity_type: &str, entity_id: &str, deleted: bool) -> Result<Option<String>, ConflictError> {
    if entity_type != "entry" || !deleted {
        return Ok(None);
    }
    let count: i64 =
        db.query_row("SELECT COUNT(*) FROM local_entry_photos WHERE entry_id = ?1", [entity_id], |row| row.get(0))?;
    Ok(crate::photo_hold::review_note(usize::try_from(count).unwrap_or_default()))
}

/// The item that change `id` of `entity_type` belongs to, or `None` for a folder, a passkey or a photo that isn't here.
pub(crate) fn item_of(db: &Connection, entity_type: &str, id: &str) -> rusqlite::Result<Option<String>> {
    match entity_type {
        "entry" | "photo_cover" => Ok(Some(id.to_owned())),
        "photo" => db.query_row("SELECT entry_id FROM local_entry_photos WHERE id = ?1", [id], |row| row.get(0)).optional(),
        _ => Ok(None),
    }
}

pub fn list(db: &Connection, content_key: &[u8]) -> Result<Vec<SyncConflict>, ConflictError> {
    let mut result = Vec::new();
    for conflict in open_conflicts(db, None)? {
        let Ok(sides) = sides(db, &conflict) else { continue };
        let local = (sides.local.kind == ChangeKind::Upsert).then(|| decrypt(content_key, &sides.local)).transpose()?;
        let remote = (sides.remote.kind == ChangeKind::Upsert).then(|| decrypt(content_key, &sides.remote)).transpose()?;
        let shown = local.as_ref().or(remote.as_ref());
        // unknown-types-v1: an item or folder of a type this version doesn't read isn't shown, so it isn't offered for
        // review here; a device that reads it, or this PC after an update, settles it.
        if [local.as_ref(), remote.as_ref()].into_iter().flatten().any(|value| {
            value["entry"]["type"].as_str().is_some_and(crate::item_types::is_set_aside)
                || value["group"]["folderType"].as_str().is_some_and(crate::item_types::is_set_aside)
        }) {
            continue;
        }
        let locked = [local.as_ref(), remote.as_ref()].into_iter().flatten().any(|value| crate::lock_code::is_locked(&value["entry"]));
        let entity_type = match conflict.entity_type.as_str() {
            "entry" if shown.is_some_and(|value| value["entry"]["type"] == "NOTE") => "note",
            "entry" => "entry",
            "group" => "folder",
            "passkey" => "passkey",
            _ => "photo",
        };
        result.push(SyncConflict {
            id: conflict.id.clone(),
            entity_type,
            entity_id: conflict.entity_id.clone(),
            item_id: item_of(db, &conflict.entity_type, &conflict.entity_id)?,
            title: shown.map_or_else(|| "Deleted item".to_owned(), |value| title_of(&conflict.entity_type, value, locked)),
            local_updated_at: millis(&sides.local.occurred_at_utc),
            remote_updated_at: millis(&sides.remote.occurred_at_utc),
            remote_device: device_label(db, &sides.remote.device_id),
            summary: summary(&conflict.entity_type, local.as_ref(), remote.as_ref()),
            photo_note: photo_note(db, &conflict.entity_type, &conflict.entity_id, local.is_none() || remote.is_none())?,
        });
    }
    Ok(result)
}

/// Records the chosen side as a signed change by `device_id` and applies it locally.
pub fn resolve<E>(
    db: &mut Connection,
    id: &str,
    keep_remote: bool,
    content_key: &[u8],
    device_id: &str,
    blobs: Option<&PhotoBlobs>,
    sign: impl FnOnce(&[u8]) -> Result<[u8; 64], E>,
) -> Result<ChangeRecord, ConflictError> {
    let conflict = open_conflicts(db, Some(id))?.into_iter().next().ok_or(ConflictError::NotFound)?;
    if keep_remote && conflict.entity_type == "passkey" {
        return Err(ConflictError::PasskeyReplace);
    }
    let sides = sides(db, &conflict)?;
    let selected = if keep_remote { &sides.remote } else { &sides.local };
    let mut counters = sides.local_version.merged(&conflict.remote_version).counters().clone();
    let own = counters.entry(device_id.to_owned()).or_default();
    *own = own.checked_add(1).ok_or(ConflictError::Data)?;
    let mut plaintext = Zeroizing::new(payload::decrypt(content_key, selected).map_err(|_| ConflictError::Data)?);
    // An item stays locked when either version is: a choice between two texts must not take a lock off.
    let locked = conflict.entity_type == "entry"
        && [&sides.local, &sides.remote].into_iter().filter(|side| side.kind == ChangeKind::Upsert)
            .any(|side| decrypt(content_key, side).is_ok_and(|payload| crate::lock_code::is_locked(&payload["entry"])));
    if locked && selected.kind == ChangeKind::Upsert {
        let mut payload: Value = serde_json::from_slice(&plaintext).map_err(|_| ConflictError::Data)?;
        if payload["entry"]["type"].as_str().is_some_and(crate::lock_code::is_lockable) && !crate::lock_code::is_locked(&payload["entry"]) {
            payload["entry"][crate::lock_code::MARK_FIELD] = crate::lock_code::MARK.into();
            plaintext = Zeroizing::new(serde_json::to_vec(&payload).map_err(|_| ConflictError::Data)?);
        }
    }
    // The PIN the other device saved. Taking that side keeps this PC's own (`note_local_entry_write`).
    let lost = (!keep_remote && conflict.entity_type == "entry" && sides.remote.kind == ChangeKind::Upsert)
        .then(|| decrypt(content_key, &sides.remote))
        .transpose()?
        .map(|mut payload| payload["entry"].take())
        .filter(|entry| entry["type"] == crate::item_types::PIN)
        .map(|mut entry| {
            if locked {
                entry[crate::lock_code::MARK_FIELD] = crate::lock_code::MARK.into();
            }
            entry
        });
    write_change(db, &conflict.id, selected, selected.kind.clone(), RecordVersion::new(counters), sides.revision,
        &plaintext, content_key, device_id, blobs, lost, sign)
}

/// The per-device minimum of two versions, zero counters dropped: the version of the change both
/// sides of a conflict started from (Android `ConflictVersions.meet`).
pub(crate) fn meet(local: &RecordVersion, remote: &RecordVersion) -> RecordVersion {
    RecordVersion::new(
        local
            .counters()
            .iter()
            .filter_map(|(device, counter)| {
                let lower = (*counter).min(remote.counters().get(device).copied().unwrap_or_default());
                (lower > 0).then(|| (device.clone(), lower))
            })
            .collect(),
    )
}

/// M2, rule `entry-merge-v1` (Android `SyncConflictResolver.autoMerge`): closes each open
/// conflict of a login or folder whose two sides changed different fields, with a signed change
/// that holds both edits ([`crate::entry_merge`]). Its version is the per-device maximum of the
/// two sides with no extra count, so every device, older versions included, sees it as newer than
/// both sides and closes its copy, and a peer that merged the same pair wrote an equal change.
/// A conflict that can't merge yet (it waits for a folder or a photo, or a side can't be read)
/// stays for review and is tried again after the next sync. Returns how many closed.
pub fn auto_merge<E>(
    db: &mut Connection,
    content_key: &[u8],
    device_id: &str,
    blobs: Option<&PhotoBlobs>,
    sign: impl Fn(&[u8]) -> Result<[u8; 64], E>,
) -> Result<usize, ConflictError> {
    let mut merged = 0;
    for conflict in open_conflicts(db, None)? {
        if !crate::entry_merge::ENTITY_TYPES.contains(&conflict.entity_type.as_str()) {
            continue;
        }
        match merge_one(db, &conflict, content_key, device_id, blobs, &sign) {
            Ok(true) => merged += 1,
            Ok(false) => {}
            Err(ConflictError::Storage(error)) => return Err(ConflictError::Storage(error)),
            Err(_) => {}
        }
    }
    Ok(merged)
}

fn merge_one<E>(
    db: &mut Connection,
    conflict: &OpenConflict,
    content_key: &[u8],
    device_id: &str,
    blobs: Option<&PhotoBlobs>,
    sign: &impl Fn(&[u8]) -> Result<[u8; 64], E>,
) -> Result<bool, ConflictError> {
    let sides = sides(db, conflict)?;
    if sides.local_version.relation_to(&conflict.remote_version) != VersionRelation::Concurrent {
        return Ok(false);
    }
    let base_version = meet(&sides.local_version, &conflict.remote_version);
    let operations = operations_for(db, &conflict.entity_type, &conflict.entity_id)?;
    // The first by author and sequence, as on Android.
    let base = operations
        .iter()
        .find(|operation| operation.kind == ChangeKind::Upsert && !base_version.counters().is_empty() && operation.record_version == base_version)
        .map(|operation| decrypt(content_key, operation))
        .transpose()?;
    let side = |operation: &ChangeRecord| match operation.kind {
        ChangeKind::Delete => Ok(serde_json::json!({"deleted": true})),
        ChangeKind::Upsert => decrypt(content_key, operation),
    };
    let (local, remote) = (side(&sides.local)?, side(&sides.remote)?);
    let Some(merged) = crate::entry_merge::merge(&conflict.entity_type, base.as_ref(), &local, &remote) else {
        return Ok(false);
    };
    let kind = if crate::entry_merge::is_delete(&merged) { ChangeKind::Delete } else { ChangeKind::Upsert };
    let plaintext = Zeroizing::new(serde_json::to_vec(&merged).map_err(|_| ConflictError::Data)?);
    write_change(db, &conflict.id, &sides.local, kind, sides.local_version.merged(&conflict.remote_version),
        sides.revision, &plaintext, content_key, device_id, blobs, None, |bytes| sign(bytes))?;
    Ok(true)
}

/// Signs `plaintext` as this device's next change of `record`'s entity and applies it, in one
/// transaction that only commits when conflict `conflict_id` closed. `lost`: the PIN that wasn't chosen, which
/// stays in Recently deleted (`local_recovery::keep_lost_pin`).
#[allow(clippy::too_many_arguments)]
fn write_change<E>(
    db: &mut Connection,
    conflict_id: &str,
    record: &ChangeRecord,
    kind: ChangeKind,
    version: RecordVersion,
    revision: u64,
    plaintext: &[u8],
    content_key: &[u8],
    device_id: &str,
    blobs: Option<&PhotoBlobs>,
    lost: Option<Value>,
    sign: impl FnOnce(&[u8]) -> Result<[u8; 64], E>,
) -> Result<ChangeRecord, ConflictError> {
    let payload_json: Value = serde_json::from_slice(plaintext).map_err(|_| ConflictError::Data)?;
    let mutation_id = uuid::Uuid::new_v4().to_string();
    let encrypted = payload::encrypt_in(db, content_key, &record.entity_type, &record.vault_id, &mutation_id, &record.entity_id, plaintext)
        .map_err(|_| ConflictError::Data)?;
    let head: Option<(i64, String)> = db
        .query_row(
            "SELECT sequence, hash FROM sync_device_heads WHERE vault_id = ?1 AND device_id = ?2",
            params![record.vault_id, device_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (sequence, previous) = head.map_or((1, GENESIS_HASH.to_owned()), |(sequence, hash)| (sequence as u64 + 1, hash));
    let occurred = OffsetDateTime::now_utc().format(&Rfc3339).map_err(|_| ConflictError::Data)?;
    let operation = ChangeRecord::create_signed_with(
        &record.vault_id, device_id, sequence, previous, mutation_id, &record.entity_type,
        &record.entity_id, kind, revision, version,
        occurred, encrypted.ciphertext, encrypted.nonce, sign,
    )
    .map_err(|_| ConflictError::Data)?;
    let transaction = db.transaction()?;
    transaction.execute(
        "INSERT INTO sync_operations (mutation_id, format_version, vault_id, device_id, sequence, previous_hash,
             entity_type, entity_id, kind, base_revision, record_version_json, occurred_at_utc,
             payload_ciphertext, payload_nonce, device_signature, hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            operation.mutation_id, i64::from(operation.format_version), operation.vault_id, operation.device_id,
            operation.sequence as i64, operation.previous_hash, operation.entity_type, operation.entity_id,
            if operation.kind == ChangeKind::Upsert { "upsert" } else { "delete" },
            operation.base_revision as i64,
            serde_json::to_string(&operation.record_version).map_err(|_| ConflictError::Data)?,
            operation.occurred_at_utc, operation.payload_ciphertext, operation.payload_nonce,
            operation.device_signature, operation.hash,
        ],
    )?;
    transaction.execute(
        "INSERT INTO sync_device_heads (vault_id, device_id, sequence, hash) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(vault_id, device_id) DO UPDATE SET sequence = excluded.sequence, hash = excluded.hash",
        params![operation.vault_id, operation.device_id, operation.sequence as i64, operation.hash],
    )?;
    let payload_json = incoming_apply::resolve_links(&transaction, &operation, &payload_json)?;
    // Signed here: a password the chosen side replaces joins this PC's previous passwords and syncs.
    incoming_apply::materialize_checked_by(&transaction, &operation, &payload_json, content_key, blobs, true)?;
    if let Some(lost) = lost {
        let kept = payload_json["entry"]["secondaryValue"].as_str();
        crate::local_recovery::keep_lost_pin(&transaction, &operation.entity_id, lost, kept, crate::password_history_sync::now_millis())?;
    }
    let open: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sync_conflicts WHERE conflict_id = ?1 AND resolved_at_utc = '')",
        [conflict_id],
        |row| row.get(0),
    )?;
    if open {
        return Err(ConflictError::Data);
    }
    transaction.commit()?;
    Ok(operation)
}

#[cfg(test)]
mod tests {
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;

    use super::*;
    use crate::{change_store::ChangeStore, incoming_apply::{ApplyOutcome, IncomingApply}};

    const KEY: [u8; 32] = [4; 32];

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        ChangeStore::initialize(&db).unwrap();
        db.execute_batch(
            "CREATE TABLE local_entries (id TEXT PRIMARY KEY, type TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE local_notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE local_note_details (id TEXT PRIMARY KEY, data_json TEXT NOT NULL);
             CREATE TABLE local_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, notes TEXT NOT NULL, folder_type TEXT NOT NULL);
             CREATE TABLE entry_groups (entry_id TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY (entry_id, group_id));
             CREATE TABLE local_passkeys (id TEXT PRIMARY KEY, rp_id TEXT NOT NULL, data_json TEXT NOT NULL);
             CREATE TABLE local_entry_photos (id TEXT PRIMARY KEY, entry_id TEXT NOT NULL, mime_type TEXT NOT NULL,
                 data BLOB NOT NULL, is_cover INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE sync_memberships (vault_id TEXT NOT NULL, device_id TEXT NOT NULL, member_json TEXT NOT NULL, PRIMARY KEY (vault_id, device_id));",
        )
        .unwrap();
        db
    }

    fn entry(title: &str, password: &str) -> Value {
        json!({"entry": {
            "id": "entry-a", "type": "PASSWORD", "title": title, "primaryValue": "user",
            "secondaryValue": password, "tertiaryValue": "", "fourthValue": "", "cardKind": "CREDIT",
            "network": "", "totpAlgorithm": "SHA1", "totpDigits": 6, "totpPeriod": 30, "linkedApps": "",
            "autofillSignatures": "", "autofillOrigins": "", "linkedAuthenticatorId": "", "notes": "",
            "color": 1, "tags": "", "favorite": false, "lastOpenedAt": 0, "sortOrder": 1,
            "createdAt": 1, "updatedAt": 2
        }, "groupIds": []})
    }

    #[test]
    fn a_folder_of_cards_and_the_plain_group_it_became_are_no_difference() {
        let group = |name: &str, folder: &str| json!({"group": {"id": "g", "name": name, "notes": "", "folderType": folder}});
        assert_eq!(summary("group", Some(&group("Bank", "")), Some(&group("Banks", "CARD"))), "Different: Name");
        assert_eq!(summary("group", Some(&group("Bank", "")), Some(&group("Bank", "PASSWORD"))), "Different: Folder type");
    }

    #[allow(clippy::too_many_arguments)]
    fn change(seed: u8, device: &str, sequence: u64, previous: &str, version: RecordVersion, base: u64, body: Value, at: &str) -> ChangeRecord {
        let mutation = format!("{device}-{sequence}");
        let encrypted = payload::encrypt(&KEY, "entry", "vault-a", &mutation, "entry-a", &serde_json::to_vec(&body).unwrap()).unwrap();
        let signer = SigningKey::from_bytes(&[seed; 32]);
        ChangeRecord::create_signed_with("vault-a", device, sequence, previous, mutation, "entry", "entry-a",
            ChangeKind::Upsert, base, version, at, encrypted.ciphertext, encrypted.nonce,
            |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes()))
        .unwrap()
    }

    fn receive(db: &mut Connection, operation: &ChangeRecord) -> ApplyOutcome {
        persist(db, operation);
        IncomingApply::apply(db, operation, &KEY).unwrap()
    }

    fn persist(db: &Connection, operation: &ChangeRecord) {
        db.execute(
            "INSERT INTO sync_operations (mutation_id, format_version, vault_id, device_id, sequence, previous_hash,
                 entity_type, entity_id, kind, base_revision, record_version_json, occurred_at_utc,
                 payload_ciphertext, payload_nonce, device_signature, hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![operation.mutation_id, i64::from(operation.format_version), operation.vault_id, operation.device_id,
                operation.sequence as i64, operation.previous_hash, operation.entity_type, operation.entity_id,
                if operation.kind == ChangeKind::Upsert { "upsert" } else { "delete" },
                operation.base_revision as i64, serde_json::to_string(&operation.record_version).unwrap(),
                operation.occurred_at_utc, operation.payload_ciphertext, operation.payload_nonce,
                operation.device_signature, operation.hash],
        )
        .unwrap();
        db.execute(
            "INSERT INTO sync_device_heads (vault_id, device_id, sequence, hash) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(vault_id, device_id) DO UPDATE SET sequence = excluded.sequence, hash = excluded.hash",
            params![operation.vault_id, operation.device_id, operation.sequence as i64, operation.hash],
        )
        .unwrap();
    }

    #[allow(clippy::too_many_arguments)]
    fn record_change(seed: u8, device: &str, sequence: u64, previous: &str, entity_type: &str, entity_id: &str,
        kind: ChangeKind, version: RecordVersion, body: Value) -> ChangeRecord {
        let mutation = format!("{device}-{sequence}");
        let encrypted = payload::encrypt(&KEY, entity_type, "vault-a", &mutation, entity_id, &serde_json::to_vec(&body).unwrap()).unwrap();
        let signer = SigningKey::from_bytes(&[seed; 32]);
        ChangeRecord::create_signed_with("vault-a", device, sequence, previous, mutation, entity_type, entity_id,
            kind, 1, version, "2026-10-01T13:00:00Z", encrypted.ciphertext, encrypted.nonce,
            |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes()))
        .unwrap()
    }

    /// A photo of entry-a that arrived from the phone earlier, at `version`.
    fn photo_here(db: &Connection, id: &str, version: &RecordVersion) {
        db.execute(
            "INSERT INTO local_entry_photos (id, entry_id, mime_type, data, is_cover, added_at) VALUES (?1, 'entry-a', 'image/png', x'00', 0, 1)",
            [id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO vault_records (entity_type, entity_id, payload_ciphertext, revision, record_version_json)
             VALUES ('photo', ?1, 'sealed', 1, ?2)",
            params![id, serde_json::to_string(version).unwrap()],
        )
        .unwrap();
    }

    fn photos(db: &Connection) -> i64 {
        db.query_row("SELECT count(*) FROM local_entry_photos WHERE entry_id = 'entry-a'", [], |row| row.get(0)).unwrap()
    }

    fn title(db: &Connection) -> String {
        let json: String = db.query_row("SELECT data_json FROM local_entries WHERE id = 'entry-a'", [], |row| row.get(0)).unwrap();
        serde_json::from_str::<Value>(&json).unwrap()["title"].as_str().unwrap().to_owned()
    }

    fn password(db: &Connection) -> String {
        let json: String = db.query_row("SELECT data_json FROM local_entries WHERE id = 'entry-a'", [], |row| row.get(0)).unwrap();
        serde_json::from_str::<Value>(&json).unwrap()["secondaryValue"].as_str().unwrap().to_owned()
    }

    fn merge_by(db: &mut Connection, device: &str, seed: u8) -> usize {
        let signer = SigningKey::from_bytes(&[seed; 32]);
        auto_merge(db, &KEY, device, None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap()
    }

    fn last_change_by(db: &Connection, device: &str) -> ChangeRecord {
        operations_for(db, "entry", "entry-a").unwrap().into_iter().filter(|operation| operation.device_id == device).last().unwrap()
    }

    fn open_count(db: &Connection) -> i64 {
        db.query_row("SELECT count(*) FROM sync_conflicts WHERE resolved_at_utc = ''", [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn resolution_converges_whatever_order_changes_arrive_in() {
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, entry("Windows name", "two"), "2026-10-01T11:00:00Z");
        let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, entry("Phone name", "three"), "2026-10-01T12:00:00Z");

        // Windows: its own edit is current when the phone's edit arrives.
        let mut pc = database();
        receive(&mut pc, &base);
        receive(&mut pc, &windows);
        assert_eq!(receive(&mut pc, &phone), ApplyOutcome::Conflict);
        let listed = list(&pc, &KEY).unwrap();
        assert_eq!(listed.len(), 1);
        let conflict = &listed[0];
        assert_eq!((conflict.entity_type, conflict.title.as_str()), ("entry", "Windows name"));
        assert_eq!(conflict.summary, "Different: Title, Password");
        assert!(!conflict.summary.contains("three") && !conflict.summary.contains("two"));
        assert_eq!(conflict.remote_device, "phone");
        assert_eq!(conflict.remote_updated_at - conflict.local_updated_at, 3_600_000);
        let signer = SigningKey::from_bytes(&[41; 32]);
        let resolution = resolve(&mut pc, &conflict.id, true, &KEY, "windows", None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap();
        assert_eq!(resolution.record_version, RecordVersion::from_entries([("phone", 2), ("windows", 2)]));
        assert_eq!((title(&pc), open_count(&pc)), ("Phone name".to_owned(), 0));
        assert!(matches!(resolve(&mut pc, &conflict.id, true, &KEY, "windows", None, |_| Ok::<_, ()>([0; 64])), Err(ConflictError::NotFound)));

        // Phone and two other devices receive the same three changes in different orders.
        for order in [[&base, &phone, &windows, &resolution], [&base, &windows, &phone, &resolution], [&base, &windows, &resolution, &phone]] {
            let mut device = database();
            for operation in order {
                receive(&mut device, operation);
            }
            assert_eq!((title(&device), open_count(&device)), ("Phone name".to_owned(), 0));
        }
    }

    /// `lock-code-v1`: a choice between two versions never takes a lock off, and the review shows no content of a
    /// question that is named after itself.
    #[test]
    fn a_choice_keeps_the_lock_when_either_version_has_it() {
        let question = |text: &str, answer: &str, mark: &str| {
            let mut body = entry(text, answer);
            body["entry"]["type"] = "QUESTION".into();
            body["entry"]["primaryValue"] = text.into();
            body["entry"]["network"] = mark.into();
            body
        };
        for (here, there, keep_remote) in [("LOCKED", "", true), ("", "LOCKED", false), ("LOCKED", "", false), ("", "LOCKED", true), ("", "", true)] {
            let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, question("First pet?", "one", ""), "2026-10-01T10:00:00Z");
            let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, question("First pet?", "two", here), "2026-10-01T11:00:00Z");
            let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, question("First pet?", "three", there), "2026-10-01T12:00:00Z");
            let mut pc = database();
            for operation in [&base, &windows, &phone] {
                receive(&mut pc, operation);
            }
            let listed = list(&pc, &KEY).unwrap();
            let locked = !(here.is_empty() && there.is_empty());
            assert_eq!(listed[0].title, if locked { "Security question" } else { "First pet?" });
            assert_eq!(listed[0].summary, if locked { "Different: Answer, Lock" } else { "Different: Answer" });
            let signer = SigningKey::from_bytes(&[41; 32]);
            resolve(&mut pc, &listed[0].id, keep_remote, &KEY, "windows", None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap();
            let stored: String = pc.query_row("SELECT data_json FROM local_entries WHERE id = 'entry-a'", [], |row| row.get(0)).unwrap();
            let stored: Value = serde_json::from_str(&stored).unwrap();
            assert_eq!(stored["network"], if locked { "LOCKED" } else { "" }, "{here:?} here, {there:?} there, keep the other: {keep_remote}");
            assert_eq!(stored["secondaryValue"], if keep_remote { "three" } else { "two" });
        }
    }

    /// M2: Windows renamed the login while the phone changed its password. Both edits stay, on
    /// every device and whatever order the changes arrive in, with no conflict to review.
    #[test]
    fn edits_to_different_fields_merge_everywhere() {
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, entry("Windows name", "one"), "2026-10-01T11:00:00Z");
        let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, entry("Base", "three"), "2026-10-01T12:00:00Z");

        let mut pc = database();
        for operation in [&base, &windows, &phone] {
            receive(&mut pc, operation);
        }
        assert_eq!(open_count(&pc), 1);
        assert_eq!(merge_by(&mut pc, "windows", 41), 1);
        assert_eq!((title(&pc), password(&pc), open_count(&pc)), ("Windows name".to_owned(), "three".to_owned(), 0));
        let merge = last_change_by(&pc, "windows");
        // Both versions, with no extra count: an older app sees it as newer than both sides.
        assert_eq!(merge.record_version, RecordVersion::from_entries([("phone", 2), ("windows", 1)]));
        assert_eq!(merge_by(&mut pc, "windows", 41), 0);

        for order in [[&base, &phone, &windows, &merge], [&base, &windows, &phone, &merge], [&base, &windows, &merge, &phone], [&base, &phone, &merge, &windows]] {
            let mut device = database();
            for operation in order {
                receive(&mut device, operation);
            }
            assert_eq!((title(&device), password(&device), open_count(&device)), ("Windows name".to_owned(), "three".to_owned(), 0));
        }

        // The phone merges the same pair before the PC's merge arrives. The two merges are equal, so
        // each device sets the other's aside and no new conflict starts.
        let mut phone_db = database();
        for operation in [&base, &phone, &windows] {
            receive(&mut phone_db, operation);
        }
        assert_eq!(merge_by(&mut phone_db, "phone", 42), 1);
        let phone_merge = last_change_by(&phone_db, "phone");
        assert_eq!(phone_merge.record_version, merge.record_version);
        assert_eq!(receive(&mut phone_db, &merge), ApplyOutcome::Obsolete);
        assert_eq!(receive(&mut pc, &phone_merge), ApplyOutcome::Obsolete);
        for device in [&phone_db, &pc] {
            assert_eq!((title(device), password(device), open_count(device)), ("Windows name".to_owned(), "three".to_owned(), 0));
        }
    }

    #[test]
    fn the_same_field_changed_on_both_sides_stays_for_review() {
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, entry("Windows name", "two"), "2026-10-01T11:00:00Z");
        let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, entry("Phone name", "three"), "2026-10-01T12:00:00Z");
        let mut pc = database();
        for operation in [&base, &windows, &phone] {
            receive(&mut pc, operation);
        }
        assert_eq!(merge_by(&mut pc, "windows", 41), 0);
        assert_eq!((title(&pc), open_count(&pc)), ("Windows name".to_owned(), 1));
        assert_eq!(last_change_by(&pc, "windows").sequence, 1);
    }

    /// photo-hold-v1: the phone deleted the login with its two photos while Windows edited it. The
    /// photo deletes are held, so keeping the edited version keeps the photos, and the PC then signs
    /// them again for the phone. Both a newer phone (which marks its photo deletes) and one on the
    /// current release (recognised by the entry delete that follows) are held.
    #[test]
    fn an_item_deleted_on_the_phone_while_edited_here_keeps_its_photos() {
        for marked in [true, false] {
            let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
            let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, entry("Windows name", "one"), "2026-10-01T11:00:00Z");
            let mut pc = database();
            receive(&mut pc, &base);
            photo_here(&pc, "photo-1", &RecordVersion::from_entries([("phone", 1)]));
            photo_here(&pc, "photo-2", &RecordVersion::from_entries([("phone", 1)]));
            receive(&mut pc, &windows);

            let body = if marked { json!({"deleted": true, "withEntry": true}) } else { json!({"deleted": true}) };
            let deleted = RecordVersion::from_entries([("phone", 2)]);
            let first = record_change(42, "phone", 2, &base.hash, "photo", "photo-1", ChangeKind::Delete, deleted.clone(), body.clone());
            let second = record_change(42, "phone", 3, &first.hash, "photo", "photo-2", ChangeKind::Delete, deleted.clone(), body);
            let gone = record_change(42, "phone", 4, &second.hash, "entry", "entry-a", ChangeKind::Delete, deleted, json!({"deleted": true}));
            for operation in [&first, &second, &gone] {
                persist(&pc, operation);
            }
            assert_eq!(IncomingApply::apply(&mut pc, &first, &KEY).unwrap(), ApplyOutcome::Applied);
            assert_eq!(IncomingApply::apply(&mut pc, &second, &KEY).unwrap(), ApplyOutcome::Applied);
            assert_eq!(photos(&pc), 2, "held until the item's own delete decides");
            assert_eq!(IncomingApply::apply(&mut pc, &gone, &KEY).unwrap(), ApplyOutcome::Conflict);
            assert_eq!(photos(&pc), 2);
            let tombstones: i64 = pc
                .query_row("SELECT count(*) FROM sync_tombstones WHERE entity_type = 'photo'", [], |row| row.get(0))
                .unwrap();
            assert_eq!(tombstones, 2, "the deletes are part of the history");

            let listed = list(&pc, &KEY).unwrap();
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].photo_note.as_deref(), Some("This item's 2 photos stay with it if you keep the edited version."));
            assert!(incoming_apply::photo_republish_targets(&pc).unwrap().is_empty(), "nothing is signed again while it waits for review");

            let signer = SigningKey::from_bytes(&[41; 32]);
            let kept = resolve(&mut pc, &listed[0].id, false, &KEY, "windows", None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap();
            assert_eq!((title(&pc), open_count(&pc), photos(&pc)), ("Windows name".to_owned(), 0, 2));
            assert_eq!(incoming_apply::photo_republish_targets(&pc).unwrap(), ["entry-a"]);

            // The phone gets the choice: the login is back there, and it is told to expect its photos.
            let mut phone = database();
            for operation in [&base, &first, &second, &gone, &windows, &kept] {
                receive(&mut phone, operation);
            }
            assert_eq!((title(&phone), open_count(&phone)), ("Windows name".to_owned(), 0));
        }
    }

    /// A PIN's own words, and never a value (`docs/pins/pins.json`).
    #[test]
    fn a_pins_differences_are_named_without_its_values() {
        let side = |title: &str, pin: &str, linked: &str| {
            let mut side = entry(title, pin);
            side["entry"]["type"] = "PIN".into();
            side["entry"]["tertiaryValue"] = linked.into();
            side
        };
        let line = summary("entry", Some(&side("Gym", "4821", "card-a")), Some(&side("Locker", "5520", "card-b")));
        for word in ["Name", "PIN", "Linked item"] {
            assert!(line.contains(word), "{line}");
        }
        for value in ["Gym", "Locker", "4821", "5520", "card-a", "card-b", "Secret value"] {
            assert!(!line.contains(value), "{line}");
        }
    }

    /// The PINs in Recently deleted, as (name, PIN).
    fn old_pins(db: &Connection) -> Vec<(String, String)> {
        crate::local_recovery::initialize(db).unwrap();
        db.prepare("SELECT title, json_extract(data_json, '$.secondaryValue') FROM local_trash ORDER BY rowid").unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap()
            .collect::<rusqlite::Result<_>>().unwrap()
    }

    /// The review shows no values, so the person chooses a PIN blind: the other one stays in this PC's Recently
    /// deleted, once, whichever side was chosen.
    #[test]
    fn the_pin_that_was_not_chosen_stays_in_recently_deleted() {
        let pin = |title: &str, value: &str| {
            let mut pin = entry(title, value);
            pin["entry"]["type"] = "PIN".into();
            pin
        };
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, pin("Gym", "1111"), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, pin("Gym", "2222"), "2026-10-01T11:00:00Z");
        let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, pin("Gym locker", "3333"), "2026-10-01T12:00:00Z");
        let settle = |changes: &[&ChangeRecord], keep_remote: bool| {
            let mut pc = database();
            for operation in changes {
                receive(&mut pc, operation);
            }
            assert!(old_pins(&pc).is_empty());
            let id = list(&pc, &KEY).unwrap()[0].id.clone();
            let signer = SigningKey::from_bytes(&[41; 32]);
            resolve(&mut pc, &id, keep_remote, &KEY, "windows", None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap();
            assert_eq!(open_count(&pc), 0);
            pc
        };
        let pc = settle(&[&base, &windows, &phone], false);
        assert_eq!((password(&pc), old_pins(&pc)), ("2222".to_owned(), vec![("Gym locker (old)".to_owned(), "3333".to_owned())]));
        let pc = settle(&[&base, &windows, &phone], true);
        assert_eq!((password(&pc), old_pins(&pc)), ("3333".to_owned(), vec![("Gym (old)".to_owned(), "2222".to_owned())]));

        // Only the names differ: no PIN was lost.
        let renamed = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, pin("Sports", "3333"), "2026-10-01T11:00:00Z");
        for keep_remote in [false, true] {
            assert!(old_pins(&settle(&[&base, &renamed, &phone], keep_remote)).is_empty());
        }
    }

    #[test]
    fn choosing_this_pcs_delete_keeps_the_pin_the_phone_changed() {
        let mut pin = entry("Gym", "1111")["entry"].take();
        pin["type"] = "PIN".into();
        let db = database();
        let keep = |kept: Option<&str>| crate::local_recovery::keep_lost_pin(&db, "entry-a", pin.clone(), kept, 5).unwrap();
        keep(Some("1111"));
        assert!(old_pins(&db).is_empty());
        keep(None);
        keep(None);
        assert_eq!(old_pins(&db), [("Gym (old)".to_owned(), "1111".to_owned())], "the copy that is here is enough");
        // A login has its previous passwords instead.
        pin["type"] = "PASSWORD".into();
        crate::local_recovery::keep_lost_pin(&db, "entry-a", pin.clone(), Some("2222"), 5).unwrap();
        assert_eq!(old_pins(&db).len(), 1);
    }

    /// The other way round: choosing the delete removes the held photos with the item.
    #[test]
    fn choosing_the_delete_removes_the_held_photos_too() {
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, entry("Windows name", "one"), "2026-10-01T11:00:00Z");
        let mut pc = database();
        receive(&mut pc, &base);
        photo_here(&pc, "photo-1", &RecordVersion::from_entries([("phone", 1)]));
        receive(&mut pc, &windows);
        let deleted = RecordVersion::from_entries([("phone", 2)]);
        let photo = record_change(42, "phone", 2, &base.hash, "photo", "photo-1", ChangeKind::Delete, deleted.clone(), json!({"deleted": true, "withEntry": true}));
        let gone = record_change(42, "phone", 3, &photo.hash, "entry", "entry-a", ChangeKind::Delete, deleted, json!({"deleted": true}));
        receive(&mut pc, &photo);
        assert_eq!(receive(&mut pc, &gone), ApplyOutcome::Conflict);
        assert_eq!(list(&pc, &KEY).unwrap()[0].photo_note.as_deref(), Some("This item's photo stays with it if you keep the edited version."));
        let id = list(&pc, &KEY).unwrap()[0].id.clone();
        let signer = SigningKey::from_bytes(&[41; 32]);
        resolve(&mut pc, &id, true, &KEY, "windows", None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap();
        assert_eq!((photos(&pc), open_count(&pc)), (0, 0));
        assert!(incoming_apply::photo_republish_targets(&pc).unwrap().is_empty());
    }

    /// A photo deleted on its own, or an item deleted with no edit here, applies at once as before.
    #[test]
    fn a_photo_delete_on_its_own_or_an_undisputed_item_delete_applies_at_once() {
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
        let mut pc = database();
        receive(&mut pc, &base);
        photo_here(&pc, "photo-1", &RecordVersion::from_entries([("phone", 1)]));
        photo_here(&pc, "photo-2", &RecordVersion::from_entries([("phone", 1)]));
        let deleted = RecordVersion::from_entries([("phone", 2)]);
        // From the current release: no mark, and no entry delete after it.
        let alone = record_change(42, "phone", 2, &base.hash, "photo", "photo-1", ChangeKind::Delete, deleted.clone(), json!({"deleted": true}));
        assert_eq!(receive(&mut pc, &alone), ApplyOutcome::Applied);
        assert_eq!(photos(&pc), 1);
        // Marked as deleted on its own by a newer phone, even with an entry delete after it.
        let marked = record_change(42, "phone", 3, &alone.hash, "photo", "photo-2", ChangeKind::Delete, deleted.clone(), json!({"deleted": true, "withEntry": false}));
        let gone = record_change(42, "phone", 4, &marked.hash, "entry", "entry-a", ChangeKind::Delete, deleted.clone(), json!({"deleted": true}));
        persist(&pc, &marked);
        persist(&pc, &gone);
        assert_eq!(IncomingApply::apply(&mut pc, &marked, &KEY).unwrap(), ApplyOutcome::Applied);
        assert_eq!(photos(&pc), 0);
        assert_eq!(IncomingApply::apply(&mut pc, &gone, &KEY).unwrap(), ApplyOutcome::Applied);

        // An item deleted with its photos and no edit here: held for a moment, then gone with the item.
        let mut other = database();
        receive(&mut other, &base);
        photo_here(&other, "photo-1", &RecordVersion::from_entries([("phone", 1)]));
        let photo = record_change(42, "phone", 2, &base.hash, "photo", "photo-1", ChangeKind::Delete, deleted.clone(), json!({"deleted": true, "withEntry": true}));
        let gone = record_change(42, "phone", 3, &photo.hash, "entry", "entry-a", ChangeKind::Delete, deleted, json!({"deleted": true}));
        assert_eq!(receive(&mut other, &photo), ApplyOutcome::Applied);
        assert_eq!(photos(&other), 1);
        assert_eq!(receive(&mut other, &gone), ApplyOutcome::Applied);
        assert_eq!(photos(&other), 0);
        assert!(incoming_apply::photo_republish_targets(&other).unwrap().is_empty());
    }

    #[test]
    fn keeping_this_side_also_wins_everywhere() {
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, entry("Base", "one"), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, entry("Windows name", "two"), "2026-10-01T11:00:00Z");
        let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, entry("Phone name", "three"), "2026-10-01T12:00:00Z");
        let mut pc = database();
        for operation in [&base, &windows, &phone] {
            receive(&mut pc, operation);
        }
        let id = list(&pc, &KEY).unwrap()[0].id.clone();
        let signer = SigningKey::from_bytes(&[41; 32]);
        let resolution = resolve(&mut pc, &id, false, &KEY, "windows", None, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap();
        assert_eq!(title(&pc), "Windows name");
        let mut phone_db = database();
        for operation in [&base, &phone, &windows, &resolution] {
            receive(&mut phone_db, operation);
        }
        assert_eq!((title(&phone_db), open_count(&phone_db)), ("Windows name".to_owned(), 0));
    }

    /// `lock-code-v1`: the phone locked the item while this PC changed the same field. It is closed here at once, not when
    /// someone gets to the review.
    #[test]
    fn an_open_conflict_with_a_locked_version_locks_the_item_here() {
        let question = |answer: &str, mark: &str| {
            let mut body = entry("First pet?", answer);
            body["entry"]["type"] = "QUESTION".into();
            body["entry"]["primaryValue"] = "First pet?".into();
            body["entry"]["network"] = mark.into();
            body
        };
        let base = change(42, "phone", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1)]), 0, question("one", ""), "2026-10-01T10:00:00Z");
        let windows = change(41, "windows", 1, GENESIS_HASH, RecordVersion::from_entries([("phone", 1), ("windows", 1)]), 1, question("two", ""), "2026-10-01T11:00:00Z");
        for (mark, locked) in [("LOCKED", true), ("", false)] {
            let phone = change(42, "phone", 2, &base.hash, RecordVersion::from_entries([("phone", 2)]), 1, question("three", mark), "2026-10-01T12:00:00Z");
            let mut pc = database();
            for operation in [&base, &windows, &phone] {
                receive(&mut pc, operation);
            }
            assert_eq!(list(&pc, &KEY).unwrap().len(), 1);
            let stored: String = pc.query_row("SELECT data_json FROM local_entries WHERE id = 'entry-a'", [], |row| row.get(0)).unwrap();
            let stored: Value = serde_json::from_str(&stored).unwrap();
            assert_eq!((crate::lock_code::is_locked(&stored), &stored["secondaryValue"]), (locked, &Value::from("two")));
        }
    }
}
