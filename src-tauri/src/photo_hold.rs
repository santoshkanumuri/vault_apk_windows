//! Rule `photo-hold-v1`, shared with Android (`PhotoHoldRules.kt`). Deleting an entry signs a delete
//! for each of its photos just before the entry's own delete. When another device edited the entry
//! meanwhile, the entry's delete becomes a conflict there, but the photo deletes used to apply at
//! once: photos have no Recently deleted, so keeping the edited version brought the entry back
//! without them, on every device.
//!
//! Now a device that receives such a photo delete holds it: the change joins the history (version
//! and tombstone) but the photo stays, until the entry's own delete decides. A delete that applies
//! removes the photos with the entry; a delete in conflict keeps them with the entry. When the
//! conflict ends with the entry kept (a choice here, or a change from another device that settles
//! it), every device that still has the entry's photos signs them again, so the devices that deleted
//! them get them back, along with any photo added on the editing device meanwhile.
//!
//! Every device writes the same version for the same photo (the current version, with the counter of
//! the device whose change kept the entry counted once more), so two devices that sign a photo again
//! never make a photo conflict. A photo signed again names the entry version it was kept with
//! ([`ENTRY_VERSION`]): a device where the entry is still deleted waits for that entry change instead
//! of dropping the photo for good.
//!
//! Compatible with the current release: both fields are extra payload fields that older apps ignore,
//! and an older device's photo deletes (without [`WITH_ENTRY`]) are recognised by the entry delete
//! that follows them in its history.

use std::collections::BTreeMap;

use serde_json::Value;

use crate::protocol::{RecordVersion, VersionRelation};

/// In a photo delete payload: true when it was signed as part of deleting its entry.
pub const WITH_ENTRY: &str = "withEntry";
/// In a photo upsert payload: the counters of the entry version the photo was kept with.
pub const ENTRY_VERSION: &str = "entryVersion";

/// What the next stored changes of the same author are, without reading their payloads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub sequence: u64,
    pub entity_type: String,
    pub entity_id: String,
    pub kind: String,
}

/// Whether a photo delete of the photo's entry `entry_id` belongs to deleting that entry. A newer
/// device says so (`with_entry`); for an older one the author's next changes decide: only more photo
/// deletes, then the entry's delete, with no gap in the chain.
pub fn deleted_with_entry(with_entry: Option<bool>, entry_id: &str, sequence: u64, following: &[Step]) -> bool {
    if let Some(with_entry) = with_entry {
        return with_entry;
    }
    let mut steps: Vec<&Step> = following.iter().collect();
    steps.sort_by_key(|step| step.sequence);
    let mut expected = sequence.saturating_add(1);
    for step in steps {
        if step.sequence < expected {
            continue;
        }
        if step.sequence != expected || step.kind != "delete" {
            return false;
        }
        match step.entity_type.as_str() {
            "entry" => return step.entity_id == entry_id,
            "photo" => expected = expected.saturating_add(1),
            _ => return false,
        }
    }
    false
}

/// The version of a photo signed again: its `current` version with `kept_by`'s counter once more.
pub fn republish_version(current: Option<&RecordVersion>, kept_by: &str) -> Option<RecordVersion> {
    let mut counters: BTreeMap<String, u64> = current.map(|version| version.counters().clone()).unwrap_or_default();
    let counter = counters.entry(kept_by.to_owned()).or_default();
    *counter = counter.checked_add(1)?;
    Some(RecordVersion::new(counters))
}

/// True when a photo signed again with `entry_version` arrives while its entry is deleted here at
/// `local_entry`: the author kept the entry with a change this device hasn't applied yet, so the
/// photo waits for it. `kept_change_stored` is whether an entry change with exactly `entry_version`
/// is already stored here (applied, or recorded as a conflict with a second delete made here). Then
/// there is nothing left to wait for: the photo is recorded as for any deleted entry, and comes back
/// signed again if that conflict keeps the entry. Waiting would hold back every later change of its
/// author for good.
pub fn awaits_entry(entry_version: Option<&RecordVersion>, local_entry: Option<&RecordVersion>, kept_change_stored: bool) -> bool {
    match (entry_version, local_entry) {
        (Some(entry_version), Some(local_entry)) if !kept_change_stored => matches!(
            entry_version.relation_to(local_entry),
            VersionRelation::After | VersionRelation::Concurrent
        ),
        _ => false,
    }
}

/// The device whose change kept the entry at `version`, which every device signing its photos again
/// counts once more: among the stored entry `upserts` (device id, version) with exactly that version,
/// the smallest device id (ids are ASCII, so every platform orders them the same way). `fallback`
/// (this device) when none is stored. Shared with Android (`PhotoHoldRules.keptBy`).
pub fn kept_by<'a>(upserts: impl IntoIterator<Item = (&'a str, &'a RecordVersion)>, version: &RecordVersion, fallback: &'a str) -> &'a str {
    upserts
        .into_iter()
        .filter(|(_, upsert)| *upsert == version)
        .map(|(device, _)| device)
        .min()
        .unwrap_or(fallback)
}

/// A photo whose current version was already signed again for this entry version or a later one is
/// left as it is: a device that applied another device's signed photo first would sign it once more.
pub fn already_signed(photo_entry_version: Option<&RecordVersion>, entry_version: &RecordVersion) -> bool {
    photo_entry_version.is_some_and(|version| {
        matches!(version.relation_to(entry_version), VersionRelation::After | VersionRelation::Equal)
    })
}

/// A held photo (its delete is recorded, the photo is still here) is signed again once its entry
/// still exists with no open conflict, after the delete of that entry which it was held for.
pub fn held_photo_kept(entry_exists: bool, open_conflict: bool, entry_delete_applied: bool) -> bool {
    entry_exists && !open_conflict && entry_delete_applied
}

/// The entry version counters as a payload object (no wrapper, as on Android).
pub fn version_json(version: &RecordVersion) -> Value {
    Value::Object(version.counters().iter().map(|(device, counter)| (device.clone(), Value::from(*counter))).collect())
}

/// Reads [`version_json`] back; `None` when absent or not a valid version, so the photo applies as before.
pub fn parse_version(value: Option<&Value>) -> Option<RecordVersion> {
    let object = value?.as_object()?;
    let mut counters = BTreeMap::new();
    for (device, counter) in object {
        counters.insert(device.clone(), counter.as_u64()?);
    }
    let version = RecordVersion::new(counters);
    version.validate().ok()?;
    Some(version)
}

/// The review line for an entry whose delete is in conflict and which has `count` photos here.
pub fn review_note(count: usize) -> Option<String> {
    match count {
        0 => None,
        1 => Some("This item's photo stays with it if you keep the edited version.".to_owned()),
        count => Some(format!("This item's {count} photos stay with it if you keep the edited version.")),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn v<const N: usize>(entries: [(&str, u64); N]) -> RecordVersion {
        RecordVersion::from_entries(entries)
    }

    fn step(sequence: u64, entity_type: &str, entity_id: &str, kind: &str) -> Step {
        Step { sequence, entity_type: entity_type.into(), entity_id: entity_id.into(), kind: kind.into() }
    }

    #[test]
    fn a_newer_device_says_whether_a_photo_delete_goes_with_its_entry() {
        assert!(deleted_with_entry(Some(true), "e", 4, &[]));
        assert!(!deleted_with_entry(Some(false), "e", 4, &[step(5, "entry", "e", "delete")]));
    }

    #[test]
    fn an_older_devices_photo_delete_is_read_from_the_changes_after_it() {
        assert!(deleted_with_entry(None, "e", 4,
            &[step(6, "entry", "e", "delete"), step(5, "photo", "p2", "delete"), step(3, "photo", "p0", "delete")]));
        assert!(!deleted_with_entry(None, "e", 4, &[]));
        assert!(!deleted_with_entry(None, "e", 4, &[step(5, "entry", "other", "delete")]));
        assert!(!deleted_with_entry(None, "e", 4, &[step(5, "entry", "e", "upsert")]));
        assert!(!deleted_with_entry(None, "e", 4, &[step(6, "entry", "e", "delete")]));
        assert!(!deleted_with_entry(None, "e", 4, &[step(5, "group", "g", "delete"), step(6, "entry", "e", "delete")]));
        assert!(!deleted_with_entry(None, "e", 4, &[step(5, "photo", "p2", "upsert"), step(6, "entry", "e", "delete")]));
    }

    #[test]
    fn a_photo_signed_again_counts_the_keeping_device_once() {
        assert_eq!(republish_version(Some(&v([("A", 2)])), "B"), Some(v([("A", 2), ("B", 1)])));
        assert_eq!(republish_version(Some(&v([("A", 2)])), "A"), Some(v([("A", 3)])));
        assert_eq!(republish_version(None, "B"), Some(v([("B", 1)])));
        assert_eq!(republish_version(Some(&v([("A", u64::MAX)])), "A"), None);
        assert_eq!(republish_version(Some(&v([("A", 2)])), "B").unwrap().relation_to(&v([("A", 2)])), VersionRelation::After);
    }

    #[test]
    fn a_photo_signed_again_waits_only_for_an_entry_change_not_applied_yet() {
        let (delete, kept) = (v([("A", 2)]), v([("A", 2), ("B", 2)]));
        assert!(awaits_entry(Some(&kept), Some(&delete), false));
        assert!(!awaits_entry(Some(&kept), Some(&kept), true));
        assert!(!awaits_entry(Some(&kept), Some(&v([("A", 3), ("B", 2)])), true));
        assert!(!awaits_entry(None, Some(&delete), false));
        assert!(!awaits_entry(Some(&kept), None, false));
        // Deleted here a second time, concurrently: the kept change is stored as a conflict. Nothing to wait for.
        let second_delete = v([("A", 1), ("C", 1)]);
        assert!(awaits_entry(Some(&kept), Some(&second_delete), false));
        assert!(!awaits_entry(Some(&kept), Some(&second_delete), true));
    }

    #[test]
    fn the_keeping_device_is_the_smallest_id_among_upserts_with_exactly_the_kept_version() {
        let (kept, other) = (v([("A", 2), ("B", 2)]), v([("A", 1)]));
        assert_eq!(kept_by([("C", &other), ("D", &kept), ("B", &kept)], &kept, "Z"), "B");
        assert_eq!(kept_by([("A", &v([("A", 2)]))], &kept, "Z"), "Z");
    }

    #[test]
    fn a_photo_already_signed_again_for_the_kept_entry_is_left_alone() {
        let kept = v([("A", 2), ("B", 2)]);
        assert!(already_signed(Some(&kept), &kept));
        assert!(already_signed(Some(&v([("A", 2), ("B", 3)])), &kept));
        assert!(!already_signed(None, &kept));
        assert!(!already_signed(Some(&v([("A", 2)])), &kept));
    }

    #[test]
    fn held_photos_are_signed_again_only_once_their_entry_was_kept() {
        assert!(held_photo_kept(true, false, true));
        assert!(!held_photo_kept(true, true, true));
        assert!(!held_photo_kept(true, false, false));
        assert!(!held_photo_kept(false, false, true));
    }

    #[test]
    fn the_entry_version_travels_as_counters_and_bad_values_are_ignored() {
        let version = v([("A", 2), ("B", 7)]);
        assert_eq!(version_json(&version), json!({"A": 2, "B": 7}));
        assert_eq!(parse_version(Some(&version_json(&version))), Some(version));
        assert_eq!(parse_version(None), None);
        assert_eq!(parse_version(Some(&json!({}))), None);
        assert_eq!(parse_version(Some(&json!({"A": 0}))), None);
        assert_eq!(parse_version(Some(&json!({"A": "x"}))), None);
        assert_eq!(parse_version(Some(&json!([1]))), None);
    }

    #[test]
    fn the_review_says_the_photos_stay_with_the_item() {
        assert_eq!(review_note(0), None);
        assert_eq!(review_note(1).as_deref(), Some("This item's photo stays with it if you keep the edited version."));
        assert_eq!(review_note(3).as_deref(), Some("This item's 3 photos stay with it if you keep the edited version."));
    }
}
