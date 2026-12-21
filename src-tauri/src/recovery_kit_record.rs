//! This PC's Recovery Kit record on disk (Recovery Kit spec 3): `vault-recovery-v1.bin` next to
//! the vault key file, read, written and checked here. The record and the kit's cryptography are
//! in `recovery_kit.rs`; the screens and commands are in `recovery_kit_commands.rs`.
//!
//! - Nothing is written unless the user makes or adds a kit (3.4). A write is a synced temporary
//!   file and a rename, as `write_new_bootstrap` writes the key file, so an interruption leaves the
//!   old record or the new one, never part of one.
//! - At every unlock the record's MAC is checked with the vault key (3.5, [`check`]). A record that
//!   fails, or isn't a record at all, is deleted, and a one-time notice says so. A record a newer
//!   Nuvori wrote is kept and never used.
//! - Before a backup key gets a recovery slot, the record is read and checked again with the open
//!   vault key ([`current`]); no copy from the lock screen is ever used for that (3.5).
//!
//! The record holds the kit ID, when the kit was made, the kit's public key, the vault key sealed to
//! the kit and the MAC. None of it is the kit's key or text, and none of it is logged.

use std::{
    fs,
    io::{self, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

use crate::{
    activity::{self, Category, Level},
    pvault::KitSlot,
    recovery_kit::{FILE_NAME, KIT_ID_BYTES, Record, RecordError},
};

/// The record file as it is on disk, read without the vault key (spec 3.3).
pub(crate) enum Stored {
    /// No kit on this PC.
    None,
    /// A version 1 record. Its MAC is checked only with the vault key.
    Kit(Record),
    /// A record from a newer Nuvori: kept, never used.
    Unsupported,
    /// Not a record, or cut short.
    Invalid,
}

pub(crate) fn read(directory: &Path) -> io::Result<Stored> {
    match fs::read(directory.join(FILE_NAME)) {
        Ok(bytes) => Ok(match Record::parse(&bytes) {
            Ok(record) => Stored::Kit(record),
            Err(RecordError::Unsupported) => Stored::Unsupported,
            Err(_) => Stored::Invalid,
        }),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Stored::None),
        Err(error) => Err(error),
    }
}

/// Writes `record` over any record there, in one step (spec 3.2 and 3.4).
pub(crate) fn write(directory: &Path, record: &Record) -> io::Result<()> {
    let temporary = directory.join(format!("{FILE_NAME}.tmp"));
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).open(&temporary)?;
        file.write_all(record.bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, directory.join(FILE_NAME))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// When "Check my kit" last opened this vault with kit `kit_id` (its printed ID) on this PC, Unix ms; 0 when it
/// never did, or the kit has changed since. A small file next to the record, local only and never synced; it
/// holds the public kit ID and a time (Ways back in).
pub(crate) const CHECKED_FILE: &str = "vault-recovery-checked.json";

pub(crate) fn checked_at(directory: &Path, kit_id: &str) -> u64 {
    let Ok(text) = fs::read_to_string(directory.join(CHECKED_FILE)) else { return 0 };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { return 0 };
    if value["kitId"].as_str() == Some(kit_id) { value["at"].as_u64().unwrap_or(0) } else { 0 }
}

pub(crate) fn mark_checked(directory: &Path, kit_id: &str, at: u64) -> io::Result<()> {
    fs::write(directory.join(CHECKED_FILE), serde_json::json!({ "kitId": kit_id, "at": at }).to_string())
}

/// Deletes the record. No record is not an error.
pub(crate) fn remove(directory: &Path) -> io::Result<()> {
    match fs::remove_file(directory.join(FILE_NAME)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// This PC's kit as the open vault sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kit {
    None,
    /// A version 1 record whose MAC checked out with the open vault key.
    Verified { slot: KitSlot, created_at: u64 },
    /// A record from a newer Nuvori, kept and never used (spec 3.5).
    Unsupported,
}

impl Kit {
    /// The kit a new backup key gets a recovery slot for (spec 4.7).
    pub(crate) fn slot(&self) -> Option<&KitSlot> {
        match self {
            Self::Verified { slot, .. } => Some(slot),
            _ => None,
        }
    }

    pub(crate) fn id(&self) -> Option<[u8; KIT_ID_BYTES]> {
        self.slot().map(|slot| slot.id)
    }
}

fn verified(record: &Record, vault_key: &[u8; 32]) -> Option<Kit> {
    record.verify(vault_key).then(|| Kit::Verified {
        slot: KitSlot { id: record.kit_id(), public: record.kit_public() },
        created_at: record.created_at(),
    })
}

/// The kit right now, read and checked with the open vault key, without changing anything: what a
/// backup key is made with (spec 3.5, last point). A record that doesn't check out counts as none.
pub(crate) fn current(directory: &Path, vault_key: &[u8; 32]) -> Kit {
    match read(directory) {
        Ok(Stored::Kit(record)) => verified(&record, vault_key).unwrap_or(Kit::None),
        Ok(Stored::Unsupported) => Kit::Unsupported,
        Ok(Stored::None | Stored::Invalid) => Kit::None,
        Err(error) => {
            activity::diagnostic(Category::Security, "Could not read the Recovery Kit data", error);
            Kit::None
        }
    }
}

/// Set when [`check`] removed a record, until the screen shows its one-time notice.
static REMOVED: AtomicBool = AtomicBool::new(false);

/// Whether a record was removed since the last call: the notice shows once (spec 3.5).
pub(crate) fn take_removed_notice() -> bool {
    REMOVED.swap(false, Ordering::SeqCst)
}

/// Spec 3.5, at every unlock, as soon as the vault key is in hand: a version 1 record whose MAC
/// fails, or a file that isn't a record, is deleted, with a fixed log line and a one-time notice.
/// This also clears a record that an earlier vault on this PC left. Never fails an unlock.
pub(crate) fn check(directory: &Path, vault_key: &[u8; 32]) -> Kit {
    let stored = match read(directory) {
        Ok(stored) => stored,
        Err(error) => {
            activity::diagnostic(Category::Security, "Could not read the Recovery Kit data", error);
            return Kit::None;
        }
    };
    match stored {
        Stored::None => Kit::None,
        Stored::Unsupported => Kit::Unsupported,
        Stored::Kit(record) => match verified(&record, vault_key) {
            Some(kit) => kit,
            None => remove_unmatched(directory),
        },
        Stored::Invalid => remove_unmatched(directory),
    }
}

fn remove_unmatched(directory: &Path) -> Kit {
    match remove(directory) {
        Ok(()) => {
            activity::log(Level::Warning, Category::Security, "Recovery Kit data didn't match the vault and was removed");
            REMOVED.store(true, Ordering::SeqCst);
        }
        Err(error) => activity::diagnostic(Category::Security, "Could not remove Recovery Kit data that didn't match the vault", error),
    }
    Kit::None
}

/// The kit match rule (spec 4.7): a stored Drive key is used only when the kit ID in its header
/// (`None` for a v1 or v2 header) is this PC's kit now (`None` with no kit). A kit from a newer
/// Nuvori matches any key, so a key that newer app made keeps working.
pub(crate) fn kit_matches(header_kit: Option<[u8; KIT_ID_BYTES]>, kit: &Kit) -> bool {
    match kit {
        Kit::Unsupported => true,
        Kit::None => header_kit.is_none(),
        Kit::Verified { slot, .. } => header_kit == Some(slot.id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recovery_kit::{RECORD_BYTES, build_record, derive};

    const VAULT_KEY: [u8; 32] = [0x11; 32];
    const KEY: [u8; 16] = [0x42; 16];

    fn directory(name: &str) -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!("nuvori-kit-record-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn a_written_record_reads_back_and_checks_out_with_its_vault_key() {
        let directory = directory("write");
        assert!(matches!(read(&directory).unwrap(), Stored::None));
        assert_eq!(current(&directory, &VAULT_KEY), Kit::None);
        let record = build_record(&KEY, &VAULT_KEY, 1_800_000_000_000).unwrap();
        write(&directory, &record).unwrap();
        assert_eq!(fs::read(directory.join(FILE_NAME)).unwrap().len(), RECORD_BYTES);
        assert!(!directory.join(format!("{FILE_NAME}.tmp")).exists(), "no temporary file is left");
        let kit = derive(&KEY);
        let expected = Kit::Verified { slot: KitSlot { id: kit.id, public: kit.public }, created_at: 1_800_000_000_000 };
        assert_eq!(current(&directory, &VAULT_KEY), expected);
        assert_eq!(check(&directory, &VAULT_KEY), expected);
        assert!(directory.join(FILE_NAME).exists());

        // Replace writes over the old record in one write; remove deletes it, twice is fine.
        let replacement = build_record(&[0x43; 16], &VAULT_KEY, 1_800_000_000_001).unwrap();
        write(&directory, &replacement).unwrap();
        assert_eq!(current(&directory, &VAULT_KEY).id(), Some(derive(&[0x43; 16]).id));
        remove(&directory).unwrap();
        remove(&directory).unwrap();
        assert_eq!(current(&directory, &VAULT_KEY), Kit::None);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn the_unlock_check_removes_a_record_of_another_vault_or_a_damaged_one_once() {
        let directory = directory("check");
        let _ = take_removed_notice();
        // An earlier vault's record: its MAC fails with this vault's key.
        write(&directory, &build_record(&KEY, &[0x22; 32], 1).unwrap()).unwrap();
        assert_eq!(current(&directory, &VAULT_KEY), Kit::None, "a key is never made with it");
        assert!(directory.join(FILE_NAME).exists(), "current changes nothing");
        assert_eq!(check(&directory, &VAULT_KEY), Kit::None);
        assert!(!directory.join(FILE_NAME).exists());
        assert!(take_removed_notice());
        assert!(!take_removed_notice(), "the notice shows once");

        // Bad magic or length.
        for bytes in [b"NVRK\x01short".to_vec(), b"something else entirely".to_vec(), Vec::new()] {
            fs::write(directory.join(FILE_NAME), bytes).unwrap();
            assert_eq!(check(&directory, &VAULT_KEY), Kit::None);
            assert!(!directory.join(FILE_NAME).exists());
            assert!(take_removed_notice());
        }

        // A changed byte anywhere fails the MAC.
        let mut changed = *build_record(&KEY, &VAULT_KEY, 1).unwrap().bytes();
        changed[12] ^= 1;
        fs::write(directory.join(FILE_NAME), changed).unwrap();
        assert_eq!(check(&directory, &VAULT_KEY), Kit::None);
        assert!(take_removed_notice());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn the_check_date_belongs_to_one_kit() {
        let directory = directory("checked");
        assert_eq!(checked_at(&directory, "ABCD-EFGH"), 0, "never checked");
        mark_checked(&directory, "ABCD-EFGH", 1_790_000_000_000).unwrap();
        assert_eq!(checked_at(&directory, "ABCD-EFGH"), 1_790_000_000_000);
        assert_eq!(checked_at(&directory, "WXYZ-2345"), 0, "a new kit starts unchecked");
        fs::write(directory.join(CHECKED_FILE), "not json").unwrap();
        assert_eq!(checked_at(&directory, "ABCD-EFGH"), 0);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn a_record_from_a_newer_nuvori_is_kept_and_never_used() {
        let directory = directory("newer");
        let mut newer = build_record(&KEY, &VAULT_KEY, 1).unwrap().bytes().to_vec();
        newer[4] = 2;
        newer.extend_from_slice(b"more fields");
        fs::write(directory.join(FILE_NAME), &newer).unwrap();
        assert_eq!(check(&directory, &VAULT_KEY), Kit::Unsupported);
        assert_eq!(current(&directory, &VAULT_KEY), Kit::Unsupported);
        assert_eq!(fs::read(directory.join(FILE_NAME)).unwrap(), newer);
        assert!(Kit::Unsupported.slot().is_none(), "no backup gets a slot for it");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn a_drive_key_is_used_only_with_the_kit_it_was_made_for() {
        let kit = derive(&KEY);
        let verified = Kit::Verified { slot: KitSlot { id: kit.id, public: kit.public }, created_at: 1 };
        let other = derive(&[0x43; 16]).id;
        assert!(kit_matches(None, &Kit::None));
        assert!(!kit_matches(Some(kit.id), &Kit::None), "a removed kit gets no more backups");
        assert!(!kit_matches(None, &verified), "a new kit needs a new key");
        assert!(kit_matches(Some(kit.id), &verified));
        assert!(!kit_matches(Some(other), &verified), "a replaced kit gets no more backups");
        for header in [None, Some(kit.id), Some(other)] {
            assert!(kit_matches(header, &Kit::Unsupported), "a newer app's key keeps working");
        }
    }
}
