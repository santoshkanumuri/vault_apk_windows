use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

use crate::{
    browser, profile_merge,
    change_store::{ChangeStore, StoreError, StoredVaultRecord},
    hello,
    identity::{DeviceIdentity, DeviceIdentityStore, IdentityError},
    passkeys::{PasskeyError, VaultPasskey},
    payload::{self, PayloadError},
    photo_blobs::PhotoBlobs,
    protocol::RecordVersion,
    sync::{ChangeKind, ChangeRecord, GENESIS_HASH},
};

/// Items behind the lock code: covered copies, what may be written, the kept record (`lock_code.rs`).
#[path = "locked_items.rs"]
pub(crate) mod locked_items;

/// What a forced leave kept of the received changes that had not applied (see
/// `UnlockedVault::leave_after_removal`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct RemovalKept {
    /// Entries and notes kept in Recently deleted.
    pub kept_entries: usize,
    /// Folder, passkey and photo changes that could not be kept on this PC.
    pub other_changes: usize,
}

impl RemovalKept {
    /// The sentence for the person, or `None` when nothing was waiting. Same words as Android.
    pub(crate) fn message(&self) -> Option<String> {
        let kept = match self.kept_entries {
            0 => String::new(),
            1 => "1 item that had not finished syncing is in Recently deleted. Restore it there within 30 days.".to_owned(),
            count => format!("{count} items that had not finished syncing are in Recently deleted. Restore them there within 30 days."),
        };
        let other = match self.other_changes {
            0 => String::new(),
            1 => "1 other change (folders, passkeys or photos) could not be kept here. The devices that made them still have them.".to_owned(),
            count => format!("{count} other changes (folders, passkeys or photos) could not be kept here. The devices that made them still have them."),
        };
        let text = [kept, other].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ");
        (!text.is_empty()).then_some(text)
    }
}

/// Format 2 stores the Argon2id settings in the file. Format 1 (Windows 2.2.9 and earlier) always used
/// [`KdfParams::LEGACY`]; the next unlock with the master password saves it again in format 2.
const BOOTSTRAP_VERSION: u16 = 2;
const LEGACY_BOOTSTRAP_VERSION: u16 = 1;
const MIN_PASSWORD_LENGTH: usize = 12;
const BOOTSTRAP_FILE: &str = "vault-key-v1.json";
const DATABASE_FILE: &str = "vault.db";
const HELLO_FILE: &str = "hello-unlock-v1.bin";
const PHOTO_BLOB_DIRECTORY: &str = "photo-blobs";

pub struct VaultStore {
    directory: PathBuf,
}

pub struct UnlockedVault {
    connection: Connection,
    key: [u8; 32],
    identity_store: DeviceIdentityStore,
    blobs: PhotoBlobs,
    /// This instance's claim on the in-memory keys of rotated epochs (`epoch_keys::KeyringOwner`).
    keyring: crate::epoch_keys::KeyringOwner,
    /// The managing phone's master password check that this PC still has to switch to, as last read
    /// by [UnlockedVault::refresh_master_password]. While it is set, sync waits.
    master_password_switch: Option<crate::master_password::PendingSwitch>,
    /// Which locked item is open now (`lock_gate.rs`). It goes with this vault.
    lock_gate: std::sync::Arc<crate::lock_gate::LockGate>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalNote {
    pub id: String,
    pub title: String,
    pub body: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub group_ids: Vec<String>,
    /// Rich note formatting (docs/RICH-NOTES-PLAN.md), kept in the entry's `fourthValue`; empty for plain notes.
    #[serde(default)]
    pub rich: String,
    /// Pinned: the entry's existing `favorite` field, which notes call Pin.
    #[serde(default)]
    pub favorite: bool,
    /// The entry's existing `tags` field: tags as written, separated by commas.
    #[serde(default)]
    pub tags: String,
    /// It carries the lock (`lock_code.rs`), also while the lock code is off.
    #[serde(default)]
    pub locked: bool,
    /// This is a copy without its content: the note has to be opened first (`locked_items.rs`).
    #[serde(default)]
    pub covered: bool,
    /// How many photos it has; told of a covered copy only, whose photos can't be listed.
    #[serde(default)]
    pub photo_count: u32,
}

/// Where a saved item comes from, for what its save may leave out or keep.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SaveKind {
    Edit,
    /// "Duplicate": the copy starts without its secret.
    Copy,
    /// From Recently deleted: it keeps the setup key it had.
    Restored,
}

/// What a note save changes besides its text: `None` keeps what the note has.
#[derive(Clone, Debug, Default)]
pub struct NoteMarks {
    pub favorite: Option<bool>,
    pub tags: Option<String>,
    /// A copy of a locked note, or one back from Recently deleted, starts locked. No window sets this.
    pub(crate) locked: bool,
}

/// Tags are short labels; this keeps one note's from filling a sync payload.
const MAX_NOTE_TAGS_BYTES: usize = 2_000;
/// Folders and groups one item can be in.
const MAX_ITEM_GROUPS: usize = 100;

/// Rich note JSON is at most 512 KiB, and with the text it must fit one sync payload.
const MAX_RICH_NOTE_BYTES: usize = 512 * 1024;
const MAX_NOTE_PAYLOAD_BYTES: usize = 1_000_000;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGroup {
    pub id: String,
    pub name: String,
    pub notes: String,
    pub folder_type: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasskeySummary {
    pub id: String,
    pub rp_id: String,
    pub username: String,
    pub display_name: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryPhoto {
    pub id: String,
    pub mime_type: String,
    pub data_url: String,
    /// Android's cover flag (`VaultPhoto.isCover`).
    pub is_cover: bool,
    /// Unix milliseconds (`VaultPhoto.addedAt`); 0 for photos saved before schema version 1.
    pub added_at: i64,
    /// A cover from before covers in lists that lists on this PC don't show until the owner chooses
    /// it again with Show in lists (cover_thumbs.rs). False for every other photo.
    pub cover_waits: bool,
}

impl VaultStore {
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self {
            directory: directory.into(),
        }
    }

    pub(crate) fn identity_store(&self) -> DeviceIdentityStore {
        DeviceIdentityStore::new(self.directory.join("device-identity-v1.json"))
    }

    /// The encrypted photo files, which a locked PC still serves to paired devices.
    pub(crate) fn photo_blobs(&self) -> PhotoBlobs {
        PhotoBlobs::new(self.directory.join(PHOTO_BLOB_DIRECTORY))
    }

    pub fn is_initialized(&self) -> bool {
        self.directory.join(BOOTSTRAP_FILE).exists()
    }

    pub fn hello_enabled(&self) -> bool {
        self.is_initialized() && self.directory.join(HELLO_FILE).exists()
    }

    /// The saved Windows Hello unlock, as `hello::seal` made it (or a legacy DPAPI-only file).
    /// Wrong master passwords in a row on the unlock screen (`unlock_throttle.rs`).
    pub fn unlock_throttle(&self) -> crate::unlock_throttle::UnlockThrottle {
        crate::unlock_throttle::UnlockThrottle::new(&self.directory)
    }

    pub fn hello_file(&self) -> Result<Vec<u8>, VaultError> {
        Ok(fs::read(self.directory.join(HELLO_FILE))?)
    }

    /// Saves a Windows Hello unlock made by `hello::seal`.
    pub fn enable_hello(&self, sealed: &[u8]) -> Result<(), VaultError> {
        if hello::is_legacy(sealed) {
            return Err(VaultError::Hello(
                "Windows Hello could not protect the vault key".to_owned(),
            ));
        }
        fs::write(self.directory.join(HELLO_FILE), sealed)?;
        Ok(())
    }

    pub fn disable_hello(&self) -> Result<(), VaultError> {
        let path = self.directory.join(HELLO_FILE);
        if path.exists() {
            fs::remove_file(path)?;
        }
        crate::hello_window::remove_hint(&self.directory)?;
        Ok(())
    }

    /// Opens the vault with a key that `hello::unseal` (or the legacy reader) returned, while the
    /// Windows Hello window is open (`hello_window.rs`). The window is read from the encrypted
    /// database before anything else runs; once it has closed, only the master password opens the
    /// vault.
    pub fn unlock_hello(&self, key: &[u8; 32]) -> Result<UnlockedVault, VaultError> {
        let now = now_millis()?;
        let window = {
            let connection = open_database(&self.directory.join(DATABASE_FILE), key, false)?;
            crate::hello_window::read(&connection)?
        };
        if !crate::hello_window::allows(&window, now) {
            let _ = crate::hello_window::remove_hint(&self.directory);
            return Err(VaultError::Hello(crate::hello_window::refusal(window.interval_ms).to_owned()));
        }
        let vault = self.open_with_key(key)?;
        if let Err(error) = crate::hello_window::record_hello(&vault.connection, now) {
            crate::activity::diagnostic(crate::activity::Category::Security, "Could not save the Windows Hello unlock time", error);
        }
        Ok(vault)
    }

    /// The vault directory, where this PC's Recovery Kit record lives (`recovery_kit_record.rs`).
    pub(crate) fn directory(&self) -> &Path {
        &self.directory
    }

    /// Opens the vault with the key that this PC's Recovery Kit record released (Recovery Kit spec
    /// 5.1, step 5), the way a Windows Hello unlock opens it, but without its window: a kit unlock
    /// never starts, ends or extends a Windows Hello window. A key that doesn't fit the database
    /// (a record left by an earlier vault) is [`VaultError::WrongPasswordOrCorruptKey`].
    pub fn unlock_with_recovery_key(&self, key: &[u8; 32]) -> Result<UnlockedVault, VaultError> {
        match open_database(&self.directory.join(DATABASE_FILE), key, false) {
            Ok(connection) => drop(connection),
            Err(VaultError::Sqlite(rusqlite::Error::SqliteFailure(failure, _))) if failure.code == rusqlite::ErrorCode::NotADatabase => {
                return Err(VaultError::WrongPasswordOrCorruptKey);
            }
            Err(other) => return Err(other),
        }
        self.open_with_key(key)
    }

    /// What the lock screen does about Windows Hello now: `off`, `ready` (offer it), `password`
    /// (the master password first, then Hello works again) or `everyUnlock`. Only for the screen:
    /// [VaultStore::unlock_hello] checks the window in the database.
    pub fn hello_lock_screen(&self) -> &'static str {
        if !self.hello_enabled() {
            return "off";
        }
        match now_millis().map(|now| crate::hello_window::read_hint(&self.directory, now)) {
            Ok(crate::hello_window::Hint::Open) => "ready",
            Ok(crate::hello_window::Hint::EveryUnlock) => "everyUnlock",
            _ => "password",
        }
    }

    /// The master password was just typed for `vault` (`enable_hello` checked it): Windows Hello
    /// may open the vault again for the chosen time.
    pub fn note_master_password(&self, vault: &UnlockedVault) {
        self.start_hello_window(&vault.connection);
    }

    /// Starts a new Windows Hello window (`hello_window.rs`). A failure only means Windows Hello
    /// asks for the master password sooner, so it never stops an unlock.
    fn start_hello_window(&self, connection: &Connection) {
        let started = now_millis().and_then(|now| Ok(crate::hello_window::record_password(connection, now)?));
        let saved = started.and_then(|window| Ok(crate::hello_window::write_hint(&self.directory, &window)?));
        if let Err(error) = saved {
            crate::activity::diagnostic(crate::activity::Category::Security, "Could not save the master password time", error);
        }
    }

    /// How often the master password is asked for again, in milliseconds; 0 is every unlock.
    pub fn master_password_interval(&self, vault: &UnlockedVault) -> i64 {
        crate::hello_window::read(&vault.connection).map_or(crate::hello_window::DEFAULT_INTERVAL_MS, |window| crate::hello_window::cap(window.interval_ms))
    }

    /// Android's "Require the master password again": one of `hello_window::INTERVALS`. A new
    /// choice ends the current Windows Hello window, so the next unlock asks for the master password.
    pub fn set_master_password_interval(&self, vault: &UnlockedVault, interval_ms: i64) -> Result<bool, VaultError> {
        if !crate::hello_window::INTERVALS.contains(&interval_ms) {
            return Err(VaultError::InvalidEntry);
        }
        let changed = crate::hello_window::set_interval(&vault.connection, interval_ms)?;
        if changed {
            crate::hello_window::write_hint(&self.directory, &crate::hello_window::read(&vault.connection)?)?;
        }
        Ok(changed)
    }

    /// Checks the master password without opening a second `UnlockedVault`: one more instance would
    /// run unlock side effects and, before the keyring had owners, its drop emptied the keyring of
    /// the vault that stays unlocked (C1 of the key-rotation review).
    pub fn verify_password(&self, password: &str) -> Result<(), VaultError> {
        let (key, ..) = self.unwrap_key(password)?;
        let connection = open_database(&self.directory.join(DATABASE_FILE), &key, false)?;
        connection.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0))?;
        Ok(())
    }

    /// Android `VaultKeyFile.changePassword`: the same vault key, wrapped again under `replacement`
    /// with a fresh salt and nonce and Argon2id settings timed on this PC. The database, its key,
    /// Windows Hello, the device identity and the sync keys stay as they are; backup files saved
    /// earlier keep the password they were made with.
    ///
    /// `unlocked_key` is the key of the vault that is open, so a key file swapped underneath is
    /// refused. The new key file is proven to open with `replacement` before it is saved, and it
    /// replaces the old one in one step (`write_new_bootstrap`: a synced temporary file, then a
    /// rename), so an interruption leaves either the old file or the new one, never neither.
    pub fn change_password(&self, unlocked_key: &[u8; 32], current: &str, replacement: &str) -> Result<(), VaultError> {
        if replacement.chars().count() < MIN_PASSWORD_LENGTH {
            return Err(VaultError::PasswordTooShort);
        }
        let bootstrap_path = self.directory.join(BOOTSTRAP_FILE);
        let (key, _, elapsed, params) = self.unwrap_key(current)?;
        if *key != *unlocked_key {
            return Err(VaultError::WrongPasswordOrCorruptKey);
        }
        // The unwrap above timed this PC, as an unlock does, so no extra benchmark runs.
        let replacement_file = wrap_vault_key(&key, replacement, KdfParams::for_measured(elapsed, params.iterations))?;
        if *unwrap_bootstrap(&replacement_file, replacement)? != *key {
            return Err(VaultError::KeyWrappingFailed);
        }
        write_new_bootstrap(&bootstrap_path, &replacement_file)
    }

    /// Protocol `master-password-v1`: the same vault key, wrapped again under the managing phone's
    /// new master password, without this PC's current one. Only for a `replacement` that the
    /// caller tested against the phone's password check (`PendingSwitch::matches`), or that the
    /// pairing handshake proved to be the phone's. Like [VaultStore::change_password], the key file
    /// keeps its Argon2id settings (a format 1 file is timed again), is proven to open with
    /// `replacement` before it is saved and replaces the old file in one step. The database, its
    /// key, Windows Hello, the device identity and the sync keys stay as they are.
    pub fn adopt_password(&self, unlocked_key: &[u8; 32], replacement: &str) -> Result<(), VaultError> {
        if replacement.is_empty() {
            return Err(VaultError::PasswordTooShort);
        }
        let bootstrap_path = self.directory.join(BOOTSTRAP_FILE);
        let current: VaultBootstrap = serde_json::from_slice(&fs::read(&bootstrap_path)?)?;
        let kdf = match current.kdf_params()? {
            params if current.kdf.is_some() => params,
            _ => KdfParams::calibrated()?,
        };
        let replacement_file = wrap_vault_key(unlocked_key, replacement, kdf)?;
        if *unwrap_bootstrap(&replacement_file, replacement)? != *unlocked_key {
            return Err(VaultError::KeyWrappingFailed);
        }
        write_new_bootstrap(&bootstrap_path, &replacement_file)
    }

    /// When the vault was last changed, in Unix milliseconds: the newest write time of its
    /// database and key files. Reads file times only, never the files.
    pub fn last_used_millis(&self) -> Option<i64> {
        [DATABASE_FILE, "vault.db-wal", BOOTSTRAP_FILE]
            .into_iter()
            .filter_map(|name| fs::metadata(self.directory.join(name)).and_then(|metadata| metadata.modified()).ok())
            .map(crate::install_marker::millis)
            .max()
    }

    /// The Argon2id settings of the vault key file, timed on this PC. An encrypted backup made here
    /// uses them too, as Android's export uses its vault's (`vaultKdf`), so a guess at the backup
    /// costs as much as a guess at the vault.
    pub fn backup_kdf(&self) -> Result<crate::pvault::Kdf, VaultError> {
        let bootstrap: VaultBootstrap = serde_json::from_slice(&fs::read(self.directory.join(BOOTSTRAP_FILE))?)?;
        let kdf = bootstrap.kdf_params()?;
        Ok(crate::pvault::Kdf { memory_kib: kdf.memory_kib, iterations: kdf.iterations, parallelism: kdf.parallelism })
    }

    /// The salt of the vault key file. It is not secret: it sits beside the vault, and only the
    /// master password turns it into a key. Every write of the file makes a fresh salt
    /// (`wrap_key`), so a salt that differs from the one a saved secret was made with means the
    /// master password changed. Google Drive backup uses it to notice that (`drive_backup.rs`).
    pub fn password_salt(&self) -> Result<String, VaultError> {
        let bootstrap: VaultBootstrap = serde_json::from_slice(&fs::read(self.directory.join(BOOTSTRAP_FILE))?)?;
        Ok(bootstrap.salt)
    }

    /// "Start fresh on this PC": deletes the same files as the password-checked reset, without the
    /// password. Only for a locked vault: the caller makes sure this process has it closed, and
    /// this refuses when any other process still has the database open. Nothing is read from
    /// the vault and nothing is sent to other devices.
    pub fn start_fresh(&self) -> Result<(), VaultError> {
        self.ensure_database_closed()?;
        self.reset_files()
    }

    /// Opens the database files with no sharing, which Windows refuses while any other handle to
    /// them is open (SQLite never shares delete access). Opens them for reading and reads nothing.
    fn ensure_database_closed(&self) -> Result<(), VaultError> {
        use std::os::windows::fs::OpenOptionsExt;
        const ERROR_SHARING_VIOLATION: i32 = 32;
        const ERROR_LOCK_VIOLATION: i32 = 33;
        for name in [DATABASE_FILE, "vault.db-wal"] {
            match fs::OpenOptions::new().read(true).share_mode(0).open(self.directory.join(name)) {
                Ok(file) => drop(file),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) if matches!(error.raw_os_error(), Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)) => {
                    return Err(VaultError::InUse);
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }

    pub fn reset_files(&self) -> Result<(), VaultError> {
        for name in [
            DATABASE_FILE,
            "vault.db-wal",
            "vault.db-shm",
            "vault.db-journal",
            "device-identity-v1.json",
            HELLO_FILE,
            BOOTSTRAP_FILE,
            crate::unlock_throttle::FILE_NAME,
            crate::recovery_kit::FILE_NAME,
            crate::recovery_kit_record::CHECKED_FILE,
        ].into_iter().map(str::to_owned).chain(crate::locked_sync::all_files()) {
            let path = self.directory.join(name);
            if path.exists() {
                fs::remove_file(path)?;
            }
        }
        crate::hello_window::remove_hint(&self.directory)?;
        {
            let blobs = self.directory.join(PHOTO_BLOB_DIRECTORY);
            if blobs.exists() {
                fs::remove_dir_all(blobs)?;
            }
        }
        Ok(())
    }

    pub fn create(&self, password: &str) -> Result<UnlockedVault, VaultError> {
        if password.chars().count() < MIN_PASSWORD_LENGTH {
            return Err(VaultError::PasswordTooShort);
        }
        fs::create_dir_all(&self.directory)?;
        let bootstrap_path = self.directory.join(BOOTSTRAP_FILE);
        let database_path = self.directory.join(DATABASE_FILE);
        if bootstrap_path.exists() || database_path.exists() {
            return Err(VaultError::AlreadyInitialized);
        }
        // A Recovery Kit record left by an earlier vault (an older app's "start fresh" keeps it)
        // belongs to that vault's key, never to the new one.
        let recovery_record = self.directory.join(crate::recovery_kit::FILE_NAME);
        if recovery_record.exists() {
            fs::remove_file(recovery_record)?;
        }

        let vault_key = Zeroizing::new(random_array()?);
        let bootstrap = wrap_vault_key(&vault_key, password, KdfParams::calibrated()?)?;

        let connection = match open_database(&database_path, &vault_key, true) {
            Ok(connection) => connection,
            Err(error) => {
                let _ = fs::remove_file(&database_path);
                return Err(error);
            }
        };
        if let Err(error) = ChangeStore::initialize(&connection) {
            drop(connection);
            let _ = fs::remove_file(&database_path);
            return Err(error.into());
        }
        if let Err(error) = initialize_notes(&connection) {
            drop(connection);
            let _ = fs::remove_file(&database_path);
            return Err(error);
        }
        if let Err(error) = initialize_local_sync_settings(&connection) {
            drop(connection);
            let _ = fs::remove_file(&database_path);
            return Err(error);
        }
        if let Err(error) = write_new_bootstrap(&bootstrap_path, &bootstrap) {
            drop(connection);
            let _ = fs::remove_file(&database_path);
            return Err(error);
        }
        self.start_hello_window(&connection);
        Ok(UnlockedVault {
            connection,
            key: *vault_key,
            identity_store: DeviceIdentityStore::new(
                self.directory.join("device-identity-v1.json"),
            ),
            blobs: PhotoBlobs::new(self.directory.join(PHOTO_BLOB_DIRECTORY)),
            keyring: crate::epoch_keys::KeyringOwner::new(),
            master_password_switch: None,
            lock_gate: crate::lock_gate::LockGate::for_vault(),
        })
    }

    pub fn unlock(&self, password: &str) -> Result<UnlockedVault, VaultError> {
        let (key, bootstrap, elapsed, params) = self.unwrap_key(password)?;
        let bootstrap_path = self.directory.join(BOOTSTRAP_FILE);
        let vault = self.open_with_key(&key)?;
        if bootstrap.format_version == LEGACY_BOOTSTRAP_VERSION {
            // The key opened the database, so save it again with settings timed on this PC. The
            // Argon2id run above already measured this PC, so no extra benchmark runs. A failure
            // keeps the old file, and the vault still opens.
            let upgraded = wrap_vault_key(&key, password, KdfParams::for_measured(elapsed, params.iterations))
                .and_then(|bootstrap| write_new_bootstrap(&bootstrap_path, &bootstrap));
            if let Err(error) = upgraded {
                crate::activity::diagnostic(crate::activity::Category::Vault, "Could not strengthen the vault key file", error);
            }
        }
        self.start_hello_window(&vault.connection);
        Ok(vault)
    }

    /// The vault key the master password unwraps, with what `unlock` needs to upgrade the key file.
    #[allow(clippy::type_complexity)]
    fn unwrap_key(&self, password: &str) -> Result<(Zeroizing<[u8; 32]>, VaultBootstrap, std::time::Duration, KdfParams), VaultError> {
        let bootstrap_path = self.directory.join(BOOTSTRAP_FILE);
        let bootstrap: VaultBootstrap = serde_json::from_slice(&fs::read(&bootstrap_path)?)?;
        let params = bootstrap.kdf_params()?;
        let salt: [u8; 16] = decode_array(&bootstrap.salt)?;
        let nonce: [u8; 12] = decode_array(&bootstrap.nonce)?;
        let wrapped = URL_SAFE_NO_PAD.decode(&bootstrap.wrapped_key)?;
        let started = std::time::Instant::now();
        let wrapping_key = Zeroizing::new(derive(password, &salt, params)?);
        let elapsed = started.elapsed();
        let unwrapped = Aes256Gcm::new_from_slice(&*wrapping_key)
            .expect("32-byte key")
            .decrypt(Nonce::from_slice(&nonce), wrapped.as_ref())
            .map_err(|_| VaultError::WrongPasswordOrCorruptKey);
        let mut unwrapped = unwrapped?;
        let key: Zeroizing<[u8; 32]> = match unwrapped.as_slice().try_into() {
            Ok(key) => Zeroizing::new(key),
            Err(_) => {
                unwrapped.zeroize();
                return Err(VaultError::InvalidVaultKey);
            }
        };
        unwrapped.zeroize();
        Ok((key, bootstrap, elapsed, params))
    }

    fn open_with_key(&self, key: &[u8; 32]) -> Result<UnlockedVault, VaultError> {
        let connection = open_database(&self.directory.join(DATABASE_FILE), key, false)?;
        // Vaults created by older builds lack sync tables added since; every statement here is
        // CREATE IF NOT EXISTS, so running it on each unlock only fills those gaps.
        ChangeStore::initialize(&connection)?;
        initialize_notes(&connection)?;
        initialize_local_sync_settings(&connection)?;
        let mut vault = UnlockedVault {
            connection,
            key: *key,
            identity_store: DeviceIdentityStore::new(
                self.directory.join("device-identity-v1.json"),
            ),
            blobs: PhotoBlobs::new(self.directory.join(PHOTO_BLOB_DIRECTORY)),
            keyring: crate::epoch_keys::KeyringOwner::new(),
            master_password_switch: None,
            lock_gate: crate::lock_gate::LockGate::for_vault(),
        };
        vault.replace_retired_identity()?;
        vault.backfill_independent_history()?;
        // Keys of rotated epochs into memory while unlocked, for reading changes (`epoch_keys.rs`);
        // this vault's drop releases its claim. Without them the vault does not open.
        crate::epoch_keys::load(&vault.connection, &vault.keyring)?;
        // Folders of cards from older versions become plain groups, as on the phone; like the housekeeping below it
        // never blocks unlocking.
        let _ = vault.card_folders_to_groups();
        // Local housekeeping only; a failure here must not block unlocking.
        let _ = now_millis().map(|now| crate::local_recovery::purge(&vault.connection, now));
        let _ = crate::site_icons::purge(&vault.connection, crate::site_icons::enabled());
        let _ = vault.sweep_orphan_photos();
        let _ = vault.publish_unsynced_photos();
        // Whether sync waits for the phone's new master password (`master_password.rs`).
        if let Err(error) = vault.refresh_master_password() {
            crate::activity::diagnostic(crate::activity::Category::Sync, "Could not read the master password state", &error);
        }
        // The lock code in force (`locked_items.rs`). On a failure the one kept before stays.
        if let Err(error) = vault.refresh_lock_code() {
            crate::activity::diagnostic(crate::activity::Category::Sync, "Could not read the lock code state", &error);
        }
        Ok(vault)
    }
}

impl UnlockedVault {
    /// This PC's device ID, when it has an identity (never creates one).
    pub(crate) fn local_device_id(&self) -> Option<String> {
        self.identity_store.exists().then(|| self.identity_store.get_or_create().ok()).flatten().map(|identity| identity.device_id)
    }

    pub fn key_for_hello(&self) -> &[u8; 32] {
        &self.key
    }

    pub fn connection(&mut self) -> &mut Connection {
        &mut self.connection
    }

    pub fn note_count(&self) -> Result<u32, VaultError> {
        Ok(self
            .connection
            .query_row("SELECT count(*) FROM local_notes", [], |row| row.get(0))?)
    }

    pub fn is_enrolled(&self) -> Result<bool, VaultError> {
        Ok(self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_group_state)",
            [],
            |row| row.get(0),
        )?)
    }

    pub fn stop_sharing(&mut self) -> Result<(), VaultError> {
        self.leave_locally(true)
    }

    /// Leaves the group on this PC only: keeps every item, drops sync state, and starts an
    /// independent history under a new vault ID. `require_resolved` keeps open conflicts from
    /// being discarded by a user's own leave; a verified removal leaves regardless.
    fn leave_locally(&mut self, require_resolved: bool) -> Result<(), VaultError> {
        if !self.is_enrolled()? {
            return Err(VaultError::NotSharing);
        }
        if require_resolved && self.conflicts_hold_leaving()? {
            return Err(VaultError::PendingConflicts);
        }
        // The group's lock code stays with this PC: read once more before its record goes with the history.
        if let Err(error) = self.refresh_lock_code() {
            crate::activity::diagnostic(crate::activity::Category::Sync, "Could not read the lock code before leaving", &error);
        }
        let transaction = self.connection.transaction()?;
        // What this PC keeps of the group: each item's version, for a later merge join (`merge_join.rs`).
        let old_vault: String = transaction.query_row("SELECT vault_id FROM sync_group_state", [], |row| row.get(0))?;
        let versions = crate::merge_join::current_versions(&transaction)?;
        let digests = crate::migration_inventory::read(&transaction).map(|inventory| crate::snapshot_import::inventory_digests(&inventory))
            .unwrap_or_default();
        crate::merge_join::save_lineage(&transaction, &old_vault, &versions, &digests)?;
        crate::merge_join::clear_lost(&transaction)?;
        // The keys of the group's rotated epochs go with it (`epoch_keys.rs`).
        transaction.execute_batch(crate::epoch_keys::SCHEMA)?;
        transaction.execute_batch("DELETE FROM sync_epoch_keys; DELETE FROM sync_key_packages; DELETE FROM sync_key_statements;")?;
        crate::epoch_keys::forget(&old_vault);
        for table in [
            "sync_received_operations",
            "sync_applied_operations",
            "sync_exchange_state",
            "sync_peer_endpoints",
            "sync_peer_acknowledgements",
            "sync_peer_progress",
            "sync_conflicts",
            "sync_attachment_manifests",
            "sync_tombstones",
            "sync_device_heads",
            "sync_operations",
            "vault_records",
            "sync_memberships",
            "sync_membership_events",
            "sync_group_state",
        ] {
            transaction.execute(&format!("DELETE FROM {table}"), [])?;
        }
        transaction.execute(
            "UPDATE local_sync_settings SET vault_id = ?1 WHERE id = 1",
            [Uuid::new_v4().to_string()],
        )?;
        // The group keeps this identity as a member (or as removed) forever, and a device ID or
        // key that was ever in a group can't be added to it again. So this PC gets a new identity
        // (below) and can pair again later as a new device.
        if self.identity_store.exists() {
            let device_id = self.identity_store.get_or_create()?.device_id;
            crate::membership_exit::retire_identity(&transaction, &device_id, now_millis()?)?;
        }
        transaction.commit()?;
        // Shared photo blobs are encrypted with the group's content key, which is gone now.
        let _ = self.blobs.remove_all();
        // Nothing waits for the group's master password any more.
        self.master_password_switch = None;
        // Before the independent history is signed, so it is signed by the new identity.
        self.replace_retired_identity()?;
        self.backfill_independent_history()
    }

    /// Open conflicts keep this PC in the group until the person chose. Once the managing phone is marked as lost,
    /// only the ones they can review here do: one that waits for another device to settle it (its other side isn't
    /// here, or is of a type this version can't show) would wait forever.
    fn conflicts_hold_leaving(&self) -> Result<bool, VaultError> {
        let open: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_conflicts WHERE resolved_at_utc = '')",
            [],
            |row| row.get(0),
        )?;
        Ok(open && (!self.manager_lost()? || self.list_conflicts().is_ok_and(|shown| !shown.is_empty())))
    }

    /// Replaces this PC's identity when a leave retired it (`membership_exit::retire_identity`).
    /// Runs right after the leave and again on unlock, in case the app stopped in between.
    fn replace_retired_identity(&mut self) -> Result<(), VaultError> {
        if !self.identity_store.exists() || self.is_enrolled()? {
            return Ok(());
        }
        let device_id = self.identity_store.get_or_create()?.device_id;
        if crate::membership_exit::is_retired(&self.connection, &device_id)? {
            self.identity_store.rotate()?;
        }
        Ok(())
    }

    pub fn paired_device_count(&self) -> Result<u32, VaultError> {
        if !self.is_enrolled()? || !self.identity_store.exists() {
            return Ok(0);
        }
        let local_device = self.identity_store.get_or_create()?.device_id;
        let mut statement = self.connection.prepare(
            "SELECT member_json FROM sync_memberships
             WHERE vault_id = (SELECT vault_id FROM local_sync_settings WHERE id = 1)",
        )?;
        let members = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut count = 0_u32;
        for member in members {
            let value: serde_json::Value = serde_json::from_str(&member?)?;
            if value["status"] == "ACTIVE" && value["deviceId"] != local_device {
                count = count.saturating_add(1);
            }
        }
        Ok(count)
    }

    /// A number that changes when a change is stored or applied or the membership grows. The sync
    /// loop reads it every 2 seconds with the vault locked for other callers, so it reads the largest
    /// rowid of each table (one index step) instead of counting rows (a full scan: about 48 ms with
    /// 44,000 changes in a debug build). These tables only ever lose every row at once.
    pub fn change_revision(&self) -> Result<u64, VaultError> {
        let revision: i64 = self.connection.query_row(
            "SELECT (SELECT ifnull(max(rowid), 0) FROM sync_operations) + (SELECT ifnull(max(rowid), 0) FROM sync_applied_operations)
                  + (SELECT ifnull(max(rowid), 0) FROM sync_membership_events)",
            [],
            |row| row.get(0),
        )?;
        // A lock code that went on, off or changed here is a change of the lists too.
        Ok((revision + locked_items::revision(&self.connection)) as u64)
    }

    pub fn local_change_count(&self) -> Result<u32, VaultError> {
        if !self.identity_store.exists() {
            return Ok(0);
        }
        let device_id = self.identity_store.get_or_create()?.device_id;
        // This device's newest sequence: the number of changes it wrote, also after history
        // compaction deleted older ones (a count of rows would shrink).
        let count: i64 = self.connection.query_row(
            "SELECT ifnull(max(sequence), 0) FROM sync_operations
             WHERE vault_id = (SELECT vault_id FROM local_sync_settings WHERE id = 1)
               AND device_id = ?1",
            [&device_id],
            |row| row.get(0),
        )?;
        Ok((count as u64).min(u32::MAX as u64) as u32)
    }

    pub fn entry_counts(&self) -> Result<BTreeMap<String, u32>, VaultError> {
        let mut statement = self
            .connection
            .prepare("SELECT type, count(*) FROM local_entries GROUP BY type")?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
        })?;
        let counts = rows.collect::<Result<BTreeMap<_, _>, _>>()?;
        // Items of a type this version doesn't read are kept, not shown (`item_types.rs`).
        Ok(counts.into_iter().filter(|(kind, _)| crate::item_types::is_known(kind)).collect())
    }

    /// The notes as every window gets them: a locked one without its content (`locked_items.rs`).
    pub fn list_notes(&self) -> Result<Vec<LocalNote>, VaultError> {
        self.stored_notes(None)?.into_iter().map(|note| self.covered_note(note)).collect()
    }

    fn stored_note(&self, id: &str) -> Result<Option<LocalNote>, VaultError> {
        Ok(self.stored_notes(Some(id))?.pop())
    }

    /// Every note whole, or only `id`: for this PC's history, and for a note that is open. Never for a list.
    fn stored_notes(&self, id: Option<&str>) -> Result<Vec<LocalNote>, VaultError> {
        let mut statement = self.connection.prepare(
            "SELECT n.id, n.title, n.body, n.created_at, n.updated_at, d.data_json
             FROM local_notes n LEFT JOIN local_note_details d ON d.id = n.id
             WHERE ?1 IS NULL OR n.id = ?1
             ORDER BY n.updated_at DESC, n.id",
        )?;
        let notes = statement.query_map([id], |row| {
            Ok(LocalNote {
                id: row.get(0)?,
                title: row.get(1)?,
                body: row.get(2)?,
                created_at: row.get(3)?,
                updated_at: row.get(4)?,
                group_ids: Vec::new(),
                rich: String::new(),
                ..LocalNote::default()
            }
            .with_details(row.get::<_, Option<String>>(5)?.as_deref()))
        })?;
        let mut notes = notes.collect::<Result<Vec<_>, _>>()?;
        for note in &mut notes {
            note.group_ids = self.group_ids(&note.id)?;
        }
        Ok(notes)
    }

    pub fn save_note(
        &mut self,
        id: Option<&str>,
        title: &str,
        body: &str,
        group_ids: Option<Vec<String>>,
    ) -> Result<LocalNote, VaultError> {
        self.save_rich_note(id, title, body, None, group_ids)
    }

    /// Saves a note. `rich` is its formatting JSON ("" for a plain note); `None` keeps what the note had,
    /// and readers fall back to the text when it no longer matches.
    pub fn save_rich_note(
        &mut self,
        id: Option<&str>,
        title: &str,
        body: &str,
        rich: Option<&str>,
        group_ids: Option<Vec<String>>,
    ) -> Result<LocalNote, VaultError> {
        self.save_marked_note(id, title, body, rich, group_ids, NoteMarks::default())
    }

    /// [Self::save_rich_note] that can also pin the note or change its tags ([NoteMarks]).
    pub fn save_marked_note(
        &mut self,
        id: Option<&str>,
        title: &str,
        body: &str,
        rich: Option<&str>,
        group_ids: Option<Vec<String>>,
        marks: NoteMarks,
    ) -> Result<LocalNote, VaultError> {
        let title = title.trim();
        let body = body.trim();
        if title.is_empty() || body.is_empty() || title.len() > crate::item_copy::MAX_KEPT_NAME_BYTES || body.len() > 1_048_576 {
            return Err(VaultError::InvalidNote);
        }
        if let Some(id) = id {
            self.require_open(id)?;
        }
        let stored = match id {
            Some(id) => {
                let details: Option<String> = self
                    .connection
                    .query_row("SELECT data_json FROM local_note_details WHERE id = ?1", [id], |row| row.get(0))
                    .optional()?;
                LocalNote::default().with_details(details.as_deref())
            }
            None => LocalNote::default(),
        };
        let rich = rich.map(str::to_owned).unwrap_or(stored.rich);
        let favorite = marks.favorite.unwrap_or(stored.favorite);
        // A saved note keeps its lock, whatever was sent.
        let locked = stored.locked || marks.locked;
        // Only new tags are checked: tags another device wrote are kept as they are, so a note whose
        // tags came from the phone can still be edited here.
        let tags = match marks.tags {
            Some(tags) => {
                let tags = tags.trim().to_owned();
                if tags.len() > MAX_NOTE_TAGS_BYTES || tags.chars().any(char::is_control) {
                    return Err(VaultError::InvalidNote);
                }
                tags
            }
            None => stored.tags,
        };
        if rich.len() > MAX_RICH_NOTE_BYTES
            || body.len() + rich.len() > MAX_NOTE_PAYLOAD_BYTES
            || !(rich.is_empty() || serde_json::from_str::<serde_json::Value>(&rich).is_ok_and(|value| value.is_object()))
        {
            return Err(VaultError::InvalidNote);
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| VaultError::Clock)?
            .as_millis() as i64;
        let group_ids = match (id, group_ids) {
            (_, Some(group_ids)) => group_ids,
            (Some(id), None) => self.group_ids(id)?,
            (None, None) => Vec::new(),
        };
        if group_ids.len() > MAX_ITEM_GROUPS
            || group_ids.iter().collect::<BTreeSet<_>>().len() != group_ids.len()
        {
            return Err(VaultError::InvalidNote);
        }
        for group_id in &group_ids {
            let folder_type: Option<String> = self
                .connection
                .query_row(
                    "SELECT folder_type FROM local_groups WHERE id = ?1",
                    [group_id],
                    |row| row.get(0),
                )
                .optional()?;
            if !folder_type
                .is_some_and(|folder_type| folder_type.is_empty() || folder_type == "NOTE")
            {
                return Err(VaultError::InvalidNote);
            }
        }
        let note = if let Some(id) = id {
            let created_at = self
                .connection
                .query_row(
                    "SELECT created_at FROM local_notes WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(VaultError::NoteNotFound)?;
            LocalNote {
                id: id.to_owned(),
                title: title.to_owned(),
                body: body.to_owned(),
                created_at,
                updated_at: now,
                group_ids: group_ids.clone(),
                rich: rich.clone(),
                favorite,
                tags: tags.clone(),
                locked,
                ..LocalNote::default()
            }
        } else {
            LocalNote {
                id: Uuid::new_v4().to_string(),
                title: title.to_owned(),
                body: body.to_owned(),
                created_at: now,
                updated_at: now,
                group_ids: group_ids.clone(),
                rich: rich.clone(),
                favorite,
                tags: tags.clone(),
                locked,
                ..LocalNote::default()
            }
        };
        self.write_note_change(&note, ChangeKind::Upsert, |transaction| {
            transaction.execute(
                "INSERT INTO local_notes (id, title, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, updated_at = excluded.updated_at",
                params![note.id, note.title, note.body, note.created_at, note.updated_at],
            )?;
            transaction.execute("DELETE FROM entry_groups WHERE entry_id = ?1", [&note.id])?;
            for group_id in &group_ids {
                transaction.execute("INSERT INTO entry_groups (entry_id, group_id) VALUES (?1, ?2)",
                    params![note.id, group_id])?;
            }
            Ok(())
        })?;
        self.covered_note(note)
    }

    pub fn delete_note(&mut self, id: &str) -> Result<(), VaultError> {
        self.require_open(id)?;
        let note = self
            .connection
            .query_row(
                "SELECT id, title, body, created_at, updated_at FROM local_notes WHERE id = ?1",
                [id],
                |row| {
                    Ok(LocalNote {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        body: row.get(2)?,
                        created_at: row.get(3)?,
                        updated_at: row.get(4)?,
                        group_ids: Vec::new(),
                        ..LocalNote::default()
                    })
                },
            )
            .optional()?
            .ok_or(VaultError::NoteNotFound)?;
        // A note's photos go with it, as an item's do (`delete_entry`): published ones get their own deletes.
        let published: Vec<String> = self
            .connection
            .prepare(
                "SELECT p.id FROM local_entry_photos p JOIN vault_records r
                   ON r.entity_type = 'photo' AND r.entity_id = p.id WHERE p.entry_id = ?1 ORDER BY p.id",
            )?
            .query_map([id], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for photo_id in published {
            self.delete_photo(&photo_id, true)?;
        }
        self.write_note_change(&note, ChangeKind::Delete, |transaction| {
            crate::local_recovery::keep_deleted(transaction, id, now_millis().unwrap_or_default(), false)?;
            transaction.execute("DELETE FROM local_notes WHERE id = ?1", [id])?;
            transaction.execute("DELETE FROM entry_groups WHERE entry_id = ?1", [id])?;
            transaction.execute("DELETE FROM local_entry_photos WHERE entry_id = ?1", [id])?;
            transaction.execute("DELETE FROM sync_attachment_manifests WHERE owner_entity_id = ?1", [id])?;
            Ok(())
        })?;
        self.lock_gate.leave(id);
        Ok(())
    }

    /// Saves a copy of item `id` as a new item (`item_copy::entry_copy`): the same details and
    /// folders without the item's secrets. An authenticator is refused (`InvalidEntry`).
    /// A copy of a locked question is locked too, and is made only while the question is open.
    pub fn duplicate_entry(&mut self, id: &str) -> Result<serde_json::Value, VaultError> {
        self.require_open(id)?;
        let stored: String = self
            .connection
            .query_row("SELECT data_json FROM local_entries WHERE id = ?1", [id], |row| row.get(0))
            .optional()?
            .ok_or(VaultError::EntryNotFound)?;
        let stored: serde_json::Value = serde_json::from_str(&stored)?;
        let group_ids = self.group_ids(id)?;
        let draft = crate::item_copy::entry_copy(&stored, &group_ids, now_millis()?).ok_or(VaultError::InvalidEntry)?;
        // A new item only: entry_copy drops the id, so this can't blank an existing item's secret.
        let copy = self.save_entry_checked(draft, SaveKind::Copy)?;
        self.covered_entry(copy)
    }

    /// Saves a copy of note `id` as a new note: "<title> copy", with the same text, formatting,
    /// folders and tags, not pinned.
    /// A copy of a locked note is locked too, and is made only while the note is open.
    pub fn duplicate_note(&mut self, id: &str) -> Result<LocalNote, VaultError> {
        self.require_open(id)?;
        let (title, body): (String, String) = self
            .connection
            .query_row("SELECT title, body FROM local_notes WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?
            .ok_or(VaultError::NoteNotFound)?;
        let details: Option<String> = self
            .connection
            .query_row("SELECT data_json FROM local_note_details WHERE id = ?1", [id], |row| row.get(0))
            .optional()?;
        // The same tags as the note; the copy isn't pinned, as a copied item isn't a favorite (item_copy).
        let stored = LocalNote::default().with_details(details.as_deref());
        let group_ids = self.group_ids(id)?;
        self.save_marked_note(None, &crate::item_copy::copy_title(&title), &body, Some(&stored.rich), Some(group_ids),
            NoteMarks { favorite: Some(false), tags: Some(stored.tags), locked: stored.locked })
    }

    /// The items every screen, search, export, import, auto-type and the browser extension work from. A PIN is
    /// never among them, so none of those can hold one: `pins.rs` lists PINs without their values. What keeps
    /// the whole vault (backups, joining a group, this PC's history) reads the database itself.
    pub fn list_entries(&self) -> Result<Vec<serde_json::Value>, VaultError> {
        let mut entries = self.stored_entries("SELECT data_json FROM local_entries WHERE type != 'PIN' ORDER BY updated_at DESC, id")?;
        entries.retain(|entry| entry["type"] != crate::item_types::PIN);
        // A locked question goes without its content (`locked_items.rs`).
        entries.into_iter().map(|entry| self.covered_entry(entry)).collect()
    }

    /// Item `id` whole, with its folders: for one that is open. Never for a list.
    fn stored_entry(&self, id: &str) -> Result<Option<serde_json::Value>, VaultError> {
        Ok(self.stored_entries_of("SELECT data_json FROM local_entries WHERE id = ?1", [id])?.pop())
    }

    /// The stored items `sql` selects (their `data_json`), each with its folders.
    fn stored_entries(&self, sql: &str) -> Result<Vec<serde_json::Value>, VaultError> {
        self.stored_entries_of(sql, [])
    }

    fn stored_entries_of(&self, sql: &str, params: impl rusqlite::Params) -> Result<Vec<serde_json::Value>, VaultError> {
        let mut statement = self.connection.prepare(sql)?;
        let entries = statement.query_map(params, |row| row.get::<_, String>(0))?;
        entries
            .map(|entry| {
                let entry = entry?;
                let value: serde_json::Value = serde_json::from_str(&entry)?;
                Ok::<_, VaultError>(value)
            })
            // unknown-types-v1: items of a type this version doesn't read are kept (backups and sync carry
            // them) but never listed, so no screen, search, export or the browser extension sees them.
            .filter(|entry| entry.as_ref().map_or(true, |value| value["type"].as_str().is_some_and(crate::item_types::is_known)))
            .map(|entry| {
                let mut value = entry?;
                value["groupIds"] = serde_json::to_value(
                    self.group_ids(value["id"].as_str().ok_or(VaultError::InvalidEntry)?)?,
                )?;
                Ok(value)
            })
            .collect()
    }

    pub fn list_entry_photos(&self, entry_id: &str) -> Result<Vec<EntryPhoto>, VaultError> {
        self.require_entry(entry_id)?;
        self.require_open(entry_id)?;
        let mut statement = self.connection.prepare(&format!(
            "SELECT id, mime_type, data, is_cover, added_at, {} FROM local_entry_photos p
             WHERE entry_id = ?1 ORDER BY is_cover DESC, added_at, id",
            crate::cover_thumbs::waits_sql("p")
        ))?;
        let rows = statement.query_map([entry_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
                row.get::<_, bool>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, bool>(5)?,
            ))
        })?;
        rows.map(|row| {
            let (id, mime_type, data, is_cover, added_at, cover_waits) = row?;
            Ok(EntryPhoto {
                id,
                data_url: format!(
                    "data:{mime_type};base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(data)
                ),
                mime_type,
                is_cover,
                added_at,
                cover_waits,
            })
        })
        .collect()
    }

    pub fn add_entry_photo(
        &mut self,
        entry_id: &str,
        mime_type: &str,
        encoded: &str,
    ) -> Result<(), VaultError> {
        self.add_entry_photo_with_id(entry_id, mime_type, encoded, None).map(|_| ())
    }

    /// Adds a photo to an item or a note. `photo_id` is the id a note's editor already placed in the
    /// note's text (note-photo-block.md): a new UUID no photo record, change or tombstone uses.
    /// Returns the photo's id.
    pub fn add_entry_photo_with_id(
        &mut self,
        entry_id: &str,
        mime_type: &str,
        encoded: &str,
        photo_id: Option<&str>,
    ) -> Result<String, VaultError> {
        self.require_entry(entry_id)?;
        self.require_open(entry_id)?;
        let data = decode_photo(mime_type, encoded)?;
        let photo_id = match photo_id {
            Some(id) => {
                let id = Uuid::parse_str(id).map_err(|_| VaultError::InvalidPhoto)?.hyphenated().to_string();
                let used: bool = self.connection.query_row(
                    "SELECT EXISTS(SELECT 1 FROM local_entry_photos WHERE id = ?1)
                         OR EXISTS(SELECT 1 FROM vault_records WHERE entity_type = 'photo' AND entity_id = ?1)
                         OR EXISTS(SELECT 1 FROM sync_operations WHERE entity_type = 'photo' AND entity_id = ?1)
                         OR EXISTS(SELECT 1 FROM sync_tombstones WHERE entity_type = 'photo' AND entity_id = ?1)",
                    [&id],
                    |row| row.get(0),
                )?;
                if used {
                    return Err(VaultError::InvalidPhoto);
                }
                id
            }
            None => Uuid::new_v4().to_string(),
        };
        let count: u32 = self.connection.query_row(
            "SELECT count(*) FROM local_entry_photos WHERE entry_id = ?1",
            [entry_id],
            |row| row.get(0),
        )?;
        if count >= 20 {
            return Err(VaultError::InvalidPhoto);
        }
        // A new photo is never the cover by itself, as on Android: the owner picks one with Set as
        // cover, so a passport photo never turns up in a list (covers in lists) unless chosen.
        let is_cover = false;
        let added_at = now_millis()?;
        if !self.is_enrolled()? {
            self.connection.execute(
                "INSERT INTO local_entry_photos (id, entry_id, mime_type, data, is_cover, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![photo_id, entry_id, mime_type, data, is_cover, added_at],
            )?;
            return Ok(photo_id);
        }
        // In a sync group a photo travels like Android's: a signed change plus a shared blob.
        let (hash, size, epoch) = self.create_photo_blob(&photo_id, &data)?;
        let payload = photo_payload(&photo_id, entry_id, is_cover, added_at, &hash, size, epoch);
        let (entry_id, mime_type, id) = (entry_id.to_owned(), mime_type.to_owned(), photo_id.clone());
        self.write_change("photo", &photo_id.clone(), ChangeKind::Upsert, payload, move |transaction| {
            transaction.execute(
                "INSERT INTO local_entry_photos (id, entry_id, mime_type, data, is_cover, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, entry_id, mime_type, data, is_cover, added_at],
            )?;
            insert_manifest(transaction, &id, &entry_id, &hash, size)?;
            Ok(())
        })?;
        Ok(photo_id)
    }

    /// Rotate and crop: the same photo with a new image, as Android's `transformPhoto` writes it (an
    /// ordinary `photo` upsert with the same id and a new blob). The cover mark and date stay.
    pub fn replace_entry_photo(&mut self, photo_id: &str, mime_type: &str, encoded: &str) -> Result<(), VaultError> {
        let data = decode_photo(mime_type, encoded)?;
        let (entry_id, is_cover, added_at): (String, bool, i64) = self
            .connection
            .query_row(
                "SELECT entry_id, is_cover, added_at FROM local_entry_photos WHERE id = ?1",
                [photo_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?
            .ok_or(VaultError::PhotoNotFound)?;
        self.require_entry(&entry_id)?;
        self.require_open(&entry_id)?;
        let replace = "UPDATE local_entry_photos SET mime_type = ?2, data = ?3 WHERE id = ?1";
        // A photo the group has never seen is published later with its new image (publish_unsynced_photos).
        if !self.is_enrolled()? || ChangeStore::record(&self.connection, "photo", photo_id)?.is_none() {
            self.connection.execute(replace, params![photo_id, mime_type, data])?;
            return Ok(());
        }
        let (hash, size, epoch) = self.create_photo_blob(photo_id, &data)?;
        let added_at = if added_at > 0 { added_at } else { now_millis()? };
        let payload = photo_payload(photo_id, &entry_id, is_cover, added_at, &hash, size, epoch);
        let (id, mime_type) = (photo_id.to_owned(), mime_type.to_owned());
        self.write_change("photo", photo_id, ChangeKind::Upsert, payload, move |transaction| {
            transaction.execute(replace, params![id, mime_type, data])?;
            insert_manifest(transaction, &id, &entry_id, &hash, size)
        })
    }

    pub fn delete_entry_photo(&mut self, photo_id: &str) -> Result<(), VaultError> {
        self.require_photo_open(photo_id)?;
        self.delete_photo(photo_id, false)
    }

    /// `with_entry`: signed as part of deleting its entry, so a device where the entry was edited
    /// meanwhile keeps the photo with the entry (photo-hold-v1, `photo_hold.rs`).
    fn delete_photo(&mut self, photo_id: &str, with_entry: bool) -> Result<(), VaultError> {
        let exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM local_entry_photos WHERE id = ?1)",
            [photo_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(VaultError::PhotoNotFound);
        }
        if ChangeStore::record(&self.connection, "photo", photo_id)?.is_some() {
            let id = photo_id.to_owned();
            let payload = serde_json::json!({"deleted": true, crate::photo_hold::WITH_ENTRY: with_entry});
            return self.write_change("photo", photo_id, ChangeKind::Delete, payload, move |transaction| {
                transaction.execute("DELETE FROM local_entry_photos WHERE id = ?1", [&id])?;
                transaction.execute("DELETE FROM sync_attachment_manifests WHERE attachment_id = ?1", [&id])?;
                Ok(())
            });
        }
        self.connection
            .execute("DELETE FROM local_entry_photos WHERE id = ?1", [photo_id])?;
        Ok(())
    }

    /// Marks one of an item's photos as its cover, the one lists and the item's page show first.
    /// In a sync group this is Android's `photo_cover` change (`LocalPhotoChangeWriter.setCover`):
    /// one record for the item, naming the photo, which this app already applies when it arrives
    /// from a phone. A photo the group has never seen is marked here only.
    pub fn set_cover_photo(&mut self, photo_id: &str) -> Result<(), VaultError> {
        let entry_id: Option<String> = self
            .connection
            .query_row("SELECT entry_id FROM local_entry_photos WHERE id = ?1", [photo_id], |row| row.get(0))
            .optional()?;
        let entry_id = entry_id.ok_or(VaultError::PhotoNotFound)?;
        self.require_open(&entry_id)?;
        let mark = "UPDATE local_entry_photos SET is_cover = (id = ?2) WHERE entry_id = ?1";
        if ChangeStore::record(&self.connection, "photo", photo_id)?.is_none() {
            self.connection.execute(mark, params![entry_id, photo_id])?;
        } else {
            let (entry, photo) = (entry_id.clone(), photo_id.to_owned());
            self.write_change(
                "photo_cover",
                &entry_id,
                ChangeKind::Upsert,
                serde_json::json!({"coverPhotoId": photo_id}),
                move |transaction| {
                    transaction.execute(mark, params![entry, photo])?;
                    Ok(())
                },
            )?;
        }
        // Chosen here: lists on this PC may show it, however old the photo (cover_thumbs.rs).
        crate::cover_thumbs::mark_chosen(&self.connection, photo_id)
    }

    fn membership_events(&self) -> Result<Vec<crate::membership::MembershipEvent>, VaultError> {
        let rows: Vec<String> = self
            .connection
            .prepare(
                "SELECT event_json FROM sync_membership_events
                 WHERE vault_id = (SELECT vault_id FROM local_sync_settings WHERE id = 1) ORDER BY sequence",
            )?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        rows.iter().map(|json| Ok(serde_json::from_str(json)?)).collect()
    }

    fn member_name(&self, device_id: &str) -> Option<String> {
        let json: Option<String> = self
            .connection
            .query_row("SELECT member_json FROM sync_memberships WHERE device_id = ?1", [device_id], |row| row.get(0))
            .optional()
            .ok()
            .flatten();
        json.and_then(|json| serde_json::from_str::<crate::snapshot::SnapshotMember>(&json).ok())
            .map(|member| member.display_name)
            .filter(|name| !name.trim().is_empty())
    }

    /// Android `activeMembershipCount(vaultId) > 1`: true while this PC shares its vault with
    /// another active device. Every device in a sync group keeps the managing device's master
    /// password, so the password can't change here until this PC is the only active member. A
    /// membership that doesn't verify counts as shared, so an unreadable group never unlocks the change.
    pub fn shares_with_other_devices(&self) -> Result<bool, VaultError> {
        if !self.is_enrolled()? {
            return Ok(false);
        }
        Ok(match crate::membership::verify(&self.membership_events()?) {
            Ok(verified) => verified.members.values().filter(|member| member.active).count() > 1,
            Err(_) => true,
        })
    }

    /// Android `LocalDeviceNameChangeWriter`: this PC names itself in the sync group. The name goes
    /// out as a signed `device_name` change, `{"name": ..., "driveAccount": ...}` under this PC's own
    /// device ID, that each paired device applies to its device list; the verified device ID stays
    /// the same. `driveAccount` is this PC's Google account for Drive sync (`drive_account.rs`), so a
    /// rename never erases it. Only an active member renames itself. Returns false when the name is
    /// already the saved one.
    pub fn rename_this_device(&mut self, name: &str) -> Result<bool, VaultError> {
        let name = name.trim();
        if !valid_device_name(name) {
            return Err(VaultError::InvalidDeviceName);
        }
        if !self.is_enrolled()? {
            return Err(VaultError::NotSharing);
        }
        let verified = crate::membership::verify(&self.membership_events()?).map_err(|_| VaultError::NotSharing)?;
        let local = self.identity_store.get_or_create()?;
        let member = verified
            .members
            .get(&local.device_id)
            .filter(|member| member.active)
            .ok_or(VaultError::NotSharing)?;
        if self.member_name(&local.device_id).as_deref() == Some(name) {
            return Ok(false);
        }
        let row = crate::snapshot::SnapshotMember {
            vault_id: verified.vault_id.clone(),
            device_id: member.device_id.clone(),
            display_name: name.to_owned(),
            identity_public_key: URL_SAFE_NO_PAD.encode(member.public_key),
            status: "ACTIVE".to_owned(),
            added_by_device_id: member.added_by_device_id.clone(),
            membership_sequence: member.membership_sequence,
            key_epoch: member.key_epoch,
        };
        self.write_device_name(row)?;
        Ok(true)
    }

    /// One Google account for Drive sync (`drive_account.rs` decides when): writes this PC's own
    /// `device_name` change again, with its saved name and its current `driveAccount`. Returns false,
    /// writing nothing, when this PC is not an active member or has no valid saved name (a change with
    /// an invalid name would be set aside on every device).
    pub(crate) fn publish_drive_account(&mut self) -> Result<bool, VaultError> {
        if !self.is_enrolled()? {
            return Ok(false);
        }
        let Ok(verified) = crate::membership::verify(&self.membership_events()?) else {
            return Ok(false);
        };
        let local = self.identity_store.get_or_create()?;
        let Some(member) = verified.members.get(&local.device_id).filter(|member| member.active) else {
            return Ok(false);
        };
        let Some(name) = self.member_name(&local.device_id).filter(|name| valid_device_name(name)) else {
            return Ok(false);
        };
        let row = crate::snapshot::SnapshotMember {
            vault_id: verified.vault_id.clone(),
            device_id: member.device_id.clone(),
            display_name: name,
            identity_public_key: URL_SAFE_NO_PAD.encode(member.public_key),
            status: "ACTIVE".to_owned(),
            added_by_device_id: member.added_by_device_id.clone(),
            membership_sequence: member.membership_sequence,
            key_epoch: member.key_epoch,
        };
        self.write_device_name(row)?;
        Ok(true)
    }

    /// Every `device_name` change this PC writes: its name and its Google account for Drive sync.
    /// The same row the incoming change would update on a paired device (`incoming_apply.rs`) is
    /// written in the change's own transaction; a missing row is made from the verified member.
    fn write_device_name(&mut self, row: crate::snapshot::SnapshotMember) -> Result<(), VaultError> {
        let vault_id = row.vault_id.clone();
        let device_id = row.device_id.clone();
        let mut payload = serde_json::json!({ "name": row.display_name });
        payload[crate::drive_account_rules::KEY] = crate::drive_account::desired_json(&self.connection);
        self.write_change(
            "device_name",
            &device_id,
            ChangeKind::Upsert,
            payload,
            |transaction| {
                let saved: Option<String> = transaction
                    .query_row(
                        "SELECT member_json FROM sync_memberships WHERE vault_id = ?1 AND device_id = ?2",
                        params![vault_id, device_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let member_json = match saved.and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok()) {
                    Some(mut saved) => {
                        saved["displayName"] = serde_json::Value::String(row.display_name.clone());
                        saved.to_string()
                    }
                    None => serde_json::to_string(&row)?,
                };
                transaction.execute(
                    "INSERT INTO sync_memberships (vault_id, device_id, member_json) VALUES (?1, ?2, ?3)
                     ON CONFLICT(vault_id, device_id) DO UPDATE SET member_json = excluded.member_json",
                    params![vault_id, device_id, member_json],
                )?;
                Ok(())
            },
        )
    }

    /// "Mark as lost": the managing phone is gone. This PC keeps the group's membership as it is and
    /// takes no new changes from that phone. It keeps syncing with the other devices, and it may
    /// pair with a new managing phone, keeping its items (`merge_join.rs`). Local only.
    pub fn mark_manager_lost(&mut self) -> Result<(), VaultError> {
        if !self.is_enrolled()? {
            return Err(VaultError::NotSharing);
        }
        let events = self.membership_events()?;
        let verified = crate::membership::verify(&events).map_err(|_| VaultError::NotSharing)?;
        let local = self.identity_store.get_or_create()?;
        if verified.manager_device_id == local.device_id {
            return Err(VaultError::ManagingDevice);
        }
        crate::merge_join::mark_lost(&self.connection, &verified.vault_id, &local.device_id, &events, now_millis()?)
            .map_err(|_| VaultError::NotSharing)?;
        Ok(())
    }

    /// The managing phone was not lost after all: the freeze ends. Nothing else changed.
    pub fn undo_manager_lost(&mut self) -> Result<(), VaultError> {
        crate::merge_join::clear_lost(&self.connection)?;
        Ok(())
    }

    /// True after "Mark as lost" for the current group: pairing with a new managing phone is allowed.
    pub fn manager_lost(&self) -> Result<bool, VaultError> {
        let vault_id: String = self
            .connection
            .query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0))
            .optional()?
            .unwrap_or_default();
        Ok(crate::merge_join::lost_freeze(&self.connection, &vault_id)?.is_some())
    }

    /// SPEC3 `membership_status`. Display names only; no keys or secrets.
    pub fn membership_status(&self) -> Result<crate::membership_exit::MembershipStatus, VaultError> {
        use crate::membership_exit::{self as exit, MemberRow, MembershipStatus};
        let local_device_id = if self.identity_store.exists() {
            self.identity_store.get_or_create()?.device_id
        } else {
            String::new()
        };
        let mut status = MembershipStatus {
            local_device_id: local_device_id.clone(),
            removed_notice: exit::removed_notice(&self.connection)?,
            pending_leave: exit::pending_leave(&self.connection, now_millis()?)?.is_some(),
            ..Default::default()
        };
        if !self.is_enrolled()? {
            return Ok(status);
        }
        let Ok(verified) = crate::membership::verify(&self.membership_events()?) else {
            return Ok(status);
        };
        status.manager_name = self.member_name(&verified.manager_device_id).unwrap_or_else(|| "Managing device".to_owned());
        status.manager_lost = crate::merge_join::lost_freeze(&self.connection, &verified.vault_id)?
            .is_some_and(|freeze| freeze.device_id == verified.manager_device_id);
        let names: std::collections::BTreeMap<String, String> = verified.members.keys()
            .filter_map(|id| self.member_name(id).map(|name| (id.clone(), name))).collect();
        status.cleanup_hint = crate::compaction::cleanup_suggestion(&self.connection, &verified.vault_id, &local_device_id,
            &verified, &names, now_millis()?).ok().flatten();
        status.manager_device_id = verified.manager_device_id.clone();
        status.leave_address = self.leave_addresses(&verified)?.into_iter().next().unwrap_or_default();
        status.pending_transfer_to = verified.pending_transfer.clone().unwrap_or_default();
        status.transfer_accepted = verified.transfer_accepted;
        let local_progress = crate::lan_sync::progress(&self.connection, &verified.vault_id).ok();
        let reported: std::collections::BTreeMap<String, crate::progress::SyncProgress> = self
            .connection
            .prepare("SELECT peer_device_id, progress_json FROM sync_peer_progress WHERE vault_id = ?1")
            .and_then(|mut query| {
                query
                    .query_map([&verified.vault_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                    .collect::<Result<Vec<_>, _>>()
            })
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(peer, json)| Some((peer, crate::progress::SyncProgress::parse(json.as_bytes()).ok()?)))
            .collect();
        // H1: only active devices' reports count (a removed device may report anything).
        let active_reports: Vec<&crate::progress::SyncProgress> = verified.members.values()
            .filter(|member| member.active && member.device_id != local_device_id)
            .filter_map(|member| reported.get(&member.device_id)).collect();
        for member in verified.members.values() {
            let is_this_device = member.device_id == local_device_id;
            let is_manager = member.device_id == verified.manager_device_id;
            let name = self.member_name(&member.device_id).unwrap_or_else(|| {
                if is_this_device { "This PC".to_owned() } else { "Paired device".to_owned() }
            });
            let platform = if is_this_device || name.starts_with("Windows") {
                "windows"
            } else if is_manager || name.starts_with("Android") {
                "android"
            } else {
                "unknown"
            };
            status.devices.push(MemberRow {
                device_id: member.device_id.clone(),
                name,
                platform,
                status: if member.active { "active" } else { "removed" },
                is_manager,
                is_this_device,
                last_seen: if is_this_device { 0 } else { exit::peer_seen(&self.connection, &member.device_id)? },
                counts: match (&local_progress, is_this_device || !member.active) {
                    (Some(local), false) => exit::PeerCounts {
                        missing_here: exit::missing_here(&member.device_id, local, active_reports.iter().copied()),
                        ..exit::peer_counts(&local_device_id, &member.device_id, local, reported.get(&member.device_id))
                    },
                    _ => exit::PeerCounts::default(),
                },
            });
        }
        Ok(status)
    }

    /// "On your devices" for one item (`item_devices.rs`); `None` outside a sync group.
    pub fn item_devices(&self, id: &str) -> Result<Option<crate::item_devices::ItemDeviceFacts>, VaultError> {
        if !self.identity_store.exists() || !self.is_enrolled()? {
            return Ok(None);
        }
        let Ok(verified) = crate::membership::verify(&self.membership_events()?) else {
            return Ok(None);
        };
        let local = self.identity_store.get_or_create()?.device_id;
        let names = verified.members.keys().filter_map(|device| self.member_name(device).map(|name| (device.clone(), name))).collect();
        Ok(Some(crate::item_devices::facts(&self.connection, &verified, &local, &names, id)?))
    }

    /// Leaves now and queues a signed `leave1` request for the managing phone (SPEC3 B).
    /// The request is signed with this device's identity before the local vault ID changes.
    pub fn leave_group(&mut self, keep_items: bool) -> Result<(), VaultError> {
        self.leave_group_checked(keep_items, true)
    }

    /// What a restore from a backup does to this PC's sync group (backup_restore.rs).
    pub fn restore_role(&self) -> Result<crate::backup_restore::SyncRole, VaultError> {
        use crate::backup_restore::SyncRole;
        if !self.is_enrolled()? {
            return Ok(SyncRole::None);
        }
        let verified = crate::membership::verify(&self.membership_events()?).map_err(|_| VaultError::NotSharing)?;
        let identity = self.identity_store.get_or_create()?;
        Ok(if verified.manager_device_id == identity.device_id { SyncRole::Manager } else { SyncRole::Member })
    }

    /// Before a restore: leaves the sync group as "Leave" does, with a signed leave request for
    /// the managing phone, so the items the restore replaces can't sync back. The items stay until
    /// the restore replaces them, so a restore that fails afterward loses nothing. Open conflicts
    /// don't stop it, as on Android: the restore replaces both sides. Returns whether this PC left.
    pub fn leave_group_before_restore(&mut self) -> Result<bool, VaultError> {
        if !self.is_enrolled()? {
            return Ok(false);
        }
        self.leave_group_checked(true, false)?;
        Ok(true)
    }

    fn leave_group_checked(&mut self, keep_items: bool, require_resolved: bool) -> Result<(), VaultError> {
        use crate::membership_exit::{self as exit, LeaveRequest, PendingLeave};
        if !self.is_enrolled()? {
            return Err(VaultError::NotSharing);
        }
        let verified = crate::membership::verify(&self.membership_events()?).map_err(|_| VaultError::NotSharing)?;
        let identity = self.identity_store.get_or_create()?;
        if verified.manager_device_id == identity.device_id {
            return Err(VaultError::ManagingDevice);
        }
        if require_resolved {
            if self.conflicts_hold_leaving()? {
                return Err(VaultError::PendingConflicts);
            }
            if keep_items {
                self.keep_unapplied_before_leaving();
            }
        }
        let secret: Vec<u8> = self.connection.query_row(
            "SELECT transport_secret FROM sync_group_state WHERE vault_id = ?1",
            [&verified.vault_id],
            |row| row.get(0),
        )?;
        // Read before the local leave deletes the saved routes.
        let address = self.leave_addresses(&verified)?.join(",");
        // The leave proof uses the transport secret of the current key epoch.
        let random = crate::epoch_keys::random_secrets_in(&self.connection, &verified.vault_id)?;
        let secret = crate::membership_exit::transport_epoch_secret(&secret, &verified.vault_id, verified.key_epoch, &random)
            .ok_or(VaultError::InvalidVaultKey)?
            .to_vec();
        let request = LeaveRequest {
            vault_id: verified.vault_id.clone(),
            device_id: identity.device_id.clone(),
            membership_head: verified.head.clone(),
            key_epoch: verified.key_epoch,
            created_at: now_millis()?,
        };
        let signature = self.identity_store.sign(&request.signing_bytes())?;
        // With Google Drive connected, the request also goes to Drive, sealed with the group's
        // cloud key while this PC still holds it. The managing phone finds it from anywhere.
        let root: Vec<u8> = self.connection.query_row(
            "SELECT transport_secret FROM sync_group_state WHERE vault_id = ?1", [&verified.vault_id], |row| row.get(0))?;
        let _ = crate::lan_sync::cloud::save_pending_leave(&self.connection, &Zeroizing::new(root), &verified.vault_id,
            &request, &signature);
        // Saved before the local leave, so a stop right after it still sends the request later.
        // A leave that fails withdraws it.
        exit::store_pending_leave(&self.connection, &PendingLeave {
            request,
            signature,
            transport_secret: Zeroizing::new(secret),
            address,
        })?;
        if let Err(error) = self.leave_locally(require_resolved) {
            let _ = exit::clear_pending_leave(&self.connection);
            crate::lan_sync::cloud::finish_pending_leave(&self.connection);
            return Err(error);
        }
        if !keep_items {
            self.clear_local_items()?;
        }
        Ok(())
    }

    /// This PC is about to join another group from one whose managing phone it marked as lost. The join drops that
    /// group's changes and conflicts, so what never applied, and the other version of an open conflict, is kept
    /// first, as when leaving. Does nothing on a PC that is in no group.
    pub(crate) fn keep_unapplied_before_joining(&mut self) {
        if self.is_enrolled().unwrap_or(false) && self.manager_lost().unwrap_or(false) {
            self.keep_unapplied_before_leaving();
        }
    }

    /// The person leaves and keeps this PC's items: received changes that never applied become items where they
    /// can, and otherwise wait in Recently deleted, as after a removal ([`Self::keep_unapplied`]). The device that
    /// sent them may be lost. It never stops the leave: a photo whose image never came can't be kept by anyone.
    fn keep_unapplied_before_leaving(&mut self) {
        let lost = self.manager_lost().unwrap_or(false);
        let kept = now_millis().and_then(|now| self.keep_unapplied(now));
        match kept {
            Ok(kept) => {
                if let Some(message) = kept.message() {
                    let message = if lost { message.replace(" The devices that made them still have them.", "") } else { message };
                    crate::activity::log(crate::activity::Level::Warning, crate::activity::Category::Sync, message);
                }
            }
            Err(error) => crate::activity::diagnostic(crate::activity::Category::Sync, "Could not keep changes that had not finished syncing", &error),
        }
    }

    /// Empties this vault after leaving so it can join another group with nothing to merge.
    /// The master password, Windows Hello and pending leave notice stay. The device identity is
    /// already a new one (`leave_locally`).
    /// Only for a vault that is no longer enrolled: other devices never see these deletions.
    fn clear_local_items(&mut self) -> Result<(), VaultError> {
        if self.is_enrolled()? {
            return Err(VaultError::InvalidEntry);
        }
        let transaction = self.connection.transaction()?;
        for table in [
            "entry_groups",
            "local_entry_photos",
            "local_entries",
            "local_note_details",
            "local_notes",
            "local_groups",
            "local_passkeys",
            "sync_conflicts",
            "sync_attachment_manifests",
            "sync_tombstones",
            "sync_device_heads",
            "sync_operations",
            "vault_records",
        ] {
            transaction.execute(&format!("DELETE FROM {table}"), [])?;
        }
        crate::passkey_trash::clear(&transaction)?;
        locked_items::clear(&transaction)?;
        transaction.commit()?;
        self.lock_gate.close();
        let _ = self.blobs.remove_all();
        Ok(())
    }

    /// Replaces every item with what a backup holds (backup_restore.rs), as Android's restore does
    /// (`replaceAll`): items, notes, folders, photos and passkeys, Recently deleted, previous
    /// passwords and the independent change history all go, in one transaction, so a failure
    /// changes nothing. The restored items keep their IDs; the vault gets a new vault ID and a new
    /// history. Only for a vault outside a sync group (`leave_group_before_restore`): other devices
    /// never see this. The master password, Windows Hello, sign-in methods, website icons and
    /// what this PC kept of an earlier group (`sync_lineage`) stay.
    ///
    /// Returns false when the items were replaced but the new history couldn't be written yet;
    /// the next unlock writes it, so the caller locks the vault.
    pub(crate) fn replace_with_backup(&mut self, plan: &crate::backup_restore::Plan) -> Result<bool, VaultError> {
        if self.is_enrolled()? {
            return Err(VaultError::StillSharing);
        }
        let transaction = self.connection.transaction()?;
        for table in [
            "entry_groups",
            "local_entry_photos",
            "local_entries",
            "local_note_details",
            "local_notes",
            "local_groups",
            "local_passkeys",
            "local_trash",
            "local_password_history",
            "sync_conflicts",
            "sync_attachment_manifests",
            "sync_tombstones",
            "sync_device_heads",
            "sync_operations",
            "vault_records",
        ] {
            transaction.execute(&format!("DELETE FROM {table}"), [])?;
        }
        transaction.execute("UPDATE local_sync_settings SET vault_id = ?1 WHERE id = 1", [Uuid::new_v4().to_string()])?;
        plan.insert(&transaction)?;
        // A backup from an older version can hold folders of cards: plain groups here, before the history is written.
        crate::item_types::convert_card_folders(&transaction)?;
        transaction.commit()?;
        // Other items under the same IDs: whatever was open closes.
        self.lock_gate.close();
        let _ = self.blobs.remove_all();
        Ok(self
            .backfill_independent_history()
            .map_err(|error| crate::activity::diagnostic(crate::activity::Category::Vault, "History after a restore failed", &error))
            .is_ok())
    }

    /// Applies a verified removal notice: leave locally even with open conflicts, keep items,
    /// and remember who removed this PC.
    ///
    /// Received changes that have not applied yet would be lost with the group's key, so first
    /// they are applied where possible, and the newest unapplied version of each entry or note goes
    /// to Recently deleted, as does the other version of an item in conflict (`keep_unapplied`). When that can't be saved, this returns the error and
    /// the PC stays in the group; the next removal notice tries again.
    pub(crate) fn leave_after_removal(&mut self, by: &str, at: i64) -> Result<RemovalKept, VaultError> {
        let kept = self.keep_unapplied(at)?;
        self.leave_locally(false)?;
        crate::membership_exit::record_removed(&self.connection, by, at)?;
        crate::membership_exit::clear_pending_leave(&self.connection)?;
        if let Some(message) = kept.message() {
            crate::activity::log(crate::activity::Level::Warning, crate::activity::Category::Sync, message);
        }
        Ok(kept)
    }

    /// Received changes stored here but not applied, in each author's chain order.
    fn unapplied_received(&self) -> Result<Vec<ChangeRecord>, VaultError> {
        let mut query = self.connection.prepare(
            "SELECT o.format_version, o.vault_id, o.device_id, o.sequence, o.previous_hash, o.mutation_id, o.entity_type,
                    o.entity_id, o.kind, o.base_revision, o.record_version_json, o.occurred_at_utc, o.payload_ciphertext,
                    o.payload_nonce, o.device_signature, o.hash
             FROM sync_received_operations r CROSS JOIN sync_operations o ON o.mutation_id = r.mutation_id
             WHERE NOT EXISTS (SELECT 1 FROM sync_applied_operations a WHERE a.mutation_id = r.mutation_id)
               AND o.vault_id = (SELECT vault_id FROM local_sync_settings WHERE id = 1)
             ORDER BY o.device_id, o.sequence",
        )?;
        let rows = query.query_map([], |row| {
            let number = |index: usize| -> rusqlite::Result<u64> {
                let value: i64 = row.get(index)?;
                u64::try_from(value).map_err(|error| rusqlite::Error::FromSqlConversionFailure(
                    index, rusqlite::types::Type::Integer, Box::new(error)))
            };
            let kind: String = row.get(8)?;
            let version: String = row.get(10)?;
            Ok((ChangeRecord {
                format_version: row.get(0)?,
                vault_id: row.get(1)?,
                device_id: row.get(2)?,
                sequence: number(3)?,
                previous_hash: row.get(4)?,
                mutation_id: row.get(5)?,
                entity_type: row.get(6)?,
                entity_id: row.get(7)?,
                kind: if kind == "upsert" { ChangeKind::Upsert } else { ChangeKind::Delete },
                base_revision: number(9)?,
                record_version: RecordVersion::default(),
                occurred_at_utc: row.get(11)?,
                payload_ciphertext: row.get(12)?,
                payload_nonce: row.get(13)?,
                device_signature: row.get(14)?,
                hash: row.get(15)?,
            }, version))
        })?;
        let mut operations = Vec::new();
        for row in rows {
            let (mut operation, version) = row?;
            operation.record_version = serde_json::from_str(&version)?;
            operations.push(operation);
        }
        Ok(operations)
    }

    /// Before a forced leave (the Android counterpart is `LockedSyncStore.archiveUnapplied`):
    /// applies what it can, then keeps the newest unapplied version of each entry or note in
    /// Recently deleted, unless this PC already holds the same content. Other unapplied changes
    /// with data (folders, passkeys, photos) can't be kept there; they are counted. Their authors
    /// still hold them, and deletes need nothing.
    fn keep_unapplied(&mut self, now: i64) -> Result<RemovalKept, VaultError> {
        let Some(key) = self.sync_content_key()? else {
            return Ok(RemovalKept::default());
        };
        // Apply what can apply now. Each change applies in its own transaction; one that fails
        // (it waits for something, or can't be read) is left for the archive below.
        let blobs = self.blobs.clone();
        loop {
            let mut advanced = false;
            for operation in self.unapplied_received()? {
                if crate::incoming_apply::IncomingApply::apply_with_blobs(&mut self.connection, &operation, &*key, Some(&blobs)).is_ok() {
                    advanced = true;
                }
            }
            if !advanced {
                break;
            }
        }
        let remaining = self.unapplied_received()?;
        let other_changes = remaining.iter()
            .filter(|operation| operation.kind == ChangeKind::Upsert
                && matches!(operation.entity_type.as_str(), "group" | "passkey" | "photo" | "photo_cover"))
            .count();
        // The newest version of each entry, by change time, then author and sequence.
        let mut newest: BTreeMap<String, &ChangeRecord> = BTreeMap::new();
        for operation in remaining.iter().filter(|o| o.entity_type == "entry" && o.kind == ChangeKind::Upsert) {
            let order = |o: &ChangeRecord| (o.occurred_at_utc.clone(), o.device_id.clone(), o.sequence);
            if newest.get(&operation.entity_id).map_or(true, |known| order(operation) > order(known)) {
                newest.insert(operation.entity_id.clone(), operation);
            }
        }
        let mut copies: Vec<(String, String, &str, String, String, serde_json::Value, Vec<String>)> = Vec::new();
        // The version of an item in an open conflict that isn't the one shown here: the conflict ends with the group.
        let unchosen = crate::conflicts::unchosen_versions(&self.connection).unwrap_or_default();
        for operation in newest.values().copied().chain(&unchosen) {
            let Ok(plaintext) = payload::decrypt(&*key, operation) else { continue };
            let plaintext = Zeroizing::new(plaintext);
            let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(&plaintext) else { continue };
            // Locked here or in this version: locked in both.
            if value["entry"]["type"].as_str().is_some_and(crate::lock_code::is_lockable) {
                if crate::lock_code::is_locked(&value["entry"]) {
                    locked_items::lock_row(&self.connection, &operation.entity_id)?;
                } else if self.is_marked(&operation.entity_id)? {
                    value["entry"][crate::lock_code::MARK_FIELD] = crate::lock_code::MARK.into();
                }
            }
            let entry = &value["entry"];
            let (Some(item_type), Some(title)) = (entry["type"].as_str(), entry["title"].as_str()) else { continue };
            let group_ids: Vec<String> = value["groupIds"].as_array().map(|ids| {
                ids.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect()
            }).unwrap_or_default();
            let (kind, data) = if item_type == "NOTE" {
                ("note", locked_items::trashed_note(title, entry["notes"].as_str().unwrap_or_default(), entry[crate::lock_code::MARK_FIELD].as_str()))
            } else {
                ("entry", entry.clone())
            };
            if self.holds_same(&operation.entity_id, kind, &data)? || copies.iter().any(|copy| copy.0 == format!("unapplied-{}", operation.hash)) {
                continue;
            }
            copies.push((format!("unapplied-{}", operation.hash), operation.entity_id.clone(), kind, item_type.to_owned(),
                title.to_owned(), data, group_ids));
        }
        let transaction = self.connection.transaction()?;
        for (trash_id, item_id, kind, item_type, title, data, group_ids) in &copies {
            crate::local_recovery::keep_removal_copy(&transaction, trash_id, item_id, kind, item_type, title, data,
                group_ids, now)?;
        }
        transaction.commit()?;
        Ok(RemovalKept { kept_entries: copies.len(), other_changes })
    }

    /// True when this PC holds the item `id` with exactly this content.
    fn holds_same(&self, id: &str, kind: &str, data: &serde_json::Value) -> Result<bool, VaultError> {
        if kind == "note" {
            // Its lock too: a version that was locked meanwhile is kept, and stays locked.
            return Ok(self.stored_note(id)?.is_some_and(|note| {
                locked_items::trashed_note(&note.title, &note.body, note.locked.then_some(crate::lock_code::MARK)) == *data
            }));
        }
        let stored: Option<String> = self.connection
            .query_row("SELECT data_json FROM local_entries WHERE id = ?1", [id], |row| row.get(0))
            .optional()?;
        Ok(stored.and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok()).as_ref() == Some(data))
    }

    pub(crate) fn stored_membership(&self) -> Result<Vec<crate::membership::MembershipEvent>, VaultError> {
        self.membership_events()
    }

    pub(crate) fn display_name_of(&self, device_id: &str) -> Option<String> {
        self.member_name(device_id)
    }

    pub fn dismiss_removed_notice(&self) -> Result<(), VaultError> {
        crate::membership_exit::dismiss_removed(&self.connection)?;
        Ok(())
    }

    /// Where a leave request goes, in order: the typed phone address, the managing device's last
    /// confirmed route, then the other paired devices' routes (a device that is not the manager
    /// answers `notmanager1`). Android retries on discovered and saved addresses the same way.
    fn leave_addresses(&self, verified: &crate::membership::VerifiedMembership) -> Result<Vec<String>, VaultError> {
        let typed: String = self
            .connection
            .query_row("SELECT phone_address FROM sync_exchange_state WHERE vault_id = ?1", [&verified.vault_id], |row| row.get(0))
            .optional()?
            .unwrap_or_default();
        let saved: Vec<(String, String)> = self
            .connection
            .prepare("SELECT peer_device_id, address FROM sync_peer_endpoints WHERE vault_id = ?1 ORDER BY peer_device_id")?
            .query_map([&verified.vault_id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let mut addresses: Vec<String> = Vec::new();
        let manager = saved.iter().filter(|(peer, _)| *peer == verified.manager_device_id);
        let others = saved.iter().filter(|(peer, _)| *peer != verified.manager_device_id);
        for address in std::iter::once(&typed).chain(manager.chain(others).map(|(_, address)| address)) {
            let address = address.trim();
            if !address.is_empty() && !address.contains(',') && !addresses.iter().any(|known| known == address) {
                addresses.push(address.to_owned());
            }
        }
        addresses.truncate(8);
        Ok(addresses)
    }

    pub(crate) fn pending_leave(&self) -> Result<Option<crate::membership_exit::PendingLeave>, VaultError> {
        Ok(crate::membership_exit::pending_leave(&self.connection, now_millis()?)?)
    }

    pub(crate) fn claim_leave_attempt(&self, min_gap_millis: i64) -> Result<bool, VaultError> {
        Ok(crate::membership_exit::claim_leave_attempt(&self.connection, now_millis()?, min_gap_millis)?)
    }

    pub(crate) fn record_peer_seen(&self, device_id: &str) -> Result<(), VaultError> {
        crate::membership_exit::record_peer_seen(&self.connection, device_id, now_millis()?)?;
        Ok(())
    }

    pub(crate) fn finish_pending_leave(&self) -> Result<(), VaultError> {
        crate::membership_exit::clear_pending_leave(&self.connection)?;
        Ok(())
    }

    /// After a join: drops a pending leave request (Wi-Fi and Google Drive copy) that the joined
    /// identity signed itself, so the manager can't remove this PC again when it arrives. A request
    /// from an earlier, retired identity stays and removes that old entry.
    pub(crate) fn forget_own_pending_leave(&self) -> Result<bool, VaultError> {
        if !self.identity_store.exists() {
            return Ok(false);
        }
        let device_id = self.identity_store.get_or_create()?.device_id;
        let cleared = crate::membership_exit::clear_pending_leave_of(&self.connection, &device_id, now_millis()?)?;
        if cleared {
            crate::lan_sync::cloud::finish_pending_leave(&self.connection);
        }
        Ok(cleared)
    }

    pub fn list_conflicts(&self) -> Result<Vec<crate::conflicts::SyncConflict>, crate::conflicts::ConflictError> {
        let Some(key) = self.sync_content_key().map_err(|_| crate::conflicts::ConflictError::Data)? else {
            return Ok(Vec::new());
        };
        crate::conflicts::list(&self.connection, &*key)
    }

    /// The item an open conflict is about: `None` for a folder or a passkey, and for one that is no longer open.
    fn conflict_item(&self, id: &str) -> Result<Option<String>, VaultError> {
        let conflict: Option<(String, String)> = self
            .connection
            .query_row("SELECT entity_type, entity_id FROM sync_conflicts WHERE conflict_id = ?1 AND resolved_at_utc = ''", [id],
                |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        Ok(match conflict {
            Some((kind, id)) => crate::conflicts::item_of(&self.connection, &kind, &id)?,
            None => None,
        })
    }

    /// Records the chosen side as a signed change by this device (see `conflicts.rs`).
    pub fn resolve_conflict(&mut self, id: &str, keep_remote: bool) -> Result<(), crate::conflicts::ConflictError> {
        use crate::conflicts::ConflictError;
        // A choice replaces what the item holds, so a locked one has to be open, as for any other change.
        if let Some(item) = self.conflict_item(id).map_err(|_| ConflictError::Data)? {
            self.require_open(&item).map_err(|error| match error {
                VaultError::ItemLocked => ConflictError::Locked,
                _ => ConflictError::Data,
            })?;
        }
        let key = self.sync_content_key().map_err(|_| ConflictError::Data)?.ok_or(ConflictError::NotFound)?;
        let device = self.identity_store.get_or_create().map_err(|_| ConflictError::Data)?;
        let identity = &self.identity_store;
        crate::conflicts::resolve(&mut self.connection, id, keep_remote, &*key, &device.device_id,
            Some(&self.blobs), |bytes| identity.sign(bytes))?;
        // An item kept against a delete: its photos are signed again now (photo-hold-v1). The
        // choice is saved either way; a failure here is tried again on the next sync.
        if let Err(error) = self.republish_kept_photos() {
            crate::activity::diagnostic(crate::activity::Category::Sync, "Photos of a kept item could not be shared again", &error);
        }
        Ok(())
    }

    /// M2: closes each open conflict of a login or folder whose two sides changed different
    /// fields, with one change that holds both edits (`conflicts::auto_merge`). Only an active
    /// member writes it, since the other devices refuse a change by a device that left the group.
    /// Returns how many closed.
    pub(crate) fn merge_conflicts(&mut self) -> Result<usize, crate::conflicts::ConflictError> {
        use crate::conflicts::ConflictError;
        let open: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_conflicts WHERE resolved_at_utc = '' AND entity_type IN ('entry', 'group'))",
            [],
            |row| row.get(0),
        )?;
        if !open || !self.identity_store.exists() {
            return Ok(0);
        }
        let Some(key) = self.sync_content_key().map_err(|_| ConflictError::Data)? else { return Ok(0) };
        let device = self.identity_store.get_or_create().map_err(|_| ConflictError::Data)?;
        let events = self.membership_events().map_err(|_| ConflictError::Data)?;
        let active = crate::membership::verify(&events)
            .ok()
            .and_then(|membership| membership.members.get(&device.device_id).map(|member| member.active))
            .unwrap_or(false);
        if !active {
            return Ok(0);
        }
        let identity = &self.identity_store;
        crate::conflicts::auto_merge(&mut self.connection, &*key, &device.device_id, Some(&self.blobs), |bytes| identity.sign(bytes))
    }

    /// Photo uploads received from another device whose blob has not arrived yet.
    pub fn photos_waiting_for_data(&self) -> Result<usize, VaultError> {
        Ok(self.waiting_photo_blobs()?.into_iter().filter(|(hash, size)| !self.blobs.has(hash, *size)).count())
    }

    pub(crate) fn photo_blobs(&self) -> PhotoBlobs {
        self.blobs.clone()
    }

    /// The shared content key when this vault is in a sync group.
    pub(crate) fn sync_content_key(&self) -> Result<Option<Zeroizing<[u8; 32]>>, VaultError> {
        let key: Option<Vec<u8>> = self
            .connection
            .query_row("SELECT content_key FROM sync_group_state", [], |row| row.get(0))
            .optional()?;
        key.map(|key| key.try_into().map(Zeroizing::new).map_err(|_| VaultError::InvalidVaultKey))
            .transpose()
    }

    /// The blob is sealed with the newest content key (`epoch_keys.rs`); its payload names that epoch.
    fn create_photo_blob(&self, photo_id: &str, data: &[u8]) -> Result<(String, u64, u64), VaultError> {
        let key = self.sync_content_key()?.ok_or(VaultError::NotSharing)?;
        let vault_id: String =
            self.connection
                .query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0))?;
        let (epoch, key) = match crate::epoch_keys::write_key_in(&self.connection, &vault_id)? {
            Some((epoch, newer)) => (epoch, newer),
            None => (1, key),
        };
        let (hash, size) = self.blobs
            .create(&*key, &vault_id, photo_id, data)
            .map_err(|_| VaultError::InvalidPhoto)?;
        Ok((hash, size, epoch))
    }

    /// Publishes photos that have never been part of the signed history (added before pairing or
    /// migrated into the group). Photos that came from another device already have operations.
    pub(crate) fn publish_unsynced_photos(&mut self) -> Result<usize, VaultError> {
        if !self.is_enrolled()? {
            return Ok(0);
        }
        let photos: Vec<(String, String, bool, i64)> = self
            .connection
            .prepare(
                "SELECT p.id, p.entry_id, p.is_cover, p.added_at FROM local_entry_photos p
                 WHERE (EXISTS (SELECT 1 FROM local_entries e WHERE e.id = p.entry_id)
                        OR EXISTS (SELECT 1 FROM local_notes n WHERE n.id = p.entry_id))
                   AND NOT EXISTS (SELECT 1 FROM vault_records r WHERE r.entity_type = 'photo' AND r.entity_id = p.id)
                   AND NOT EXISTS (SELECT 1 FROM sync_operations o WHERE o.entity_type = 'photo' AND o.entity_id = p.id)
                   AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE t.entity_type = 'photo' AND t.entity_id = p.id)
                 ORDER BY p.added_at, p.id",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?
            .collect::<Result<_, _>>()?;
        let mut published = 0;
        for (photo_id, entry_id, is_cover, added_at) in photos {
            let data: Zeroizing<Vec<u8>> = Zeroizing::new(self.connection.query_row(
                "SELECT data FROM local_entry_photos WHERE id = ?1",
                [&photo_id],
                |row| row.get(0),
            )?);
            let (hash, size, epoch) = self.create_photo_blob(&photo_id, &data)?;
            let added_at = if added_at > 0 { added_at } else { now_millis()? };
            let payload = photo_payload(&photo_id, &entry_id, is_cover, added_at, &hash, size, epoch);
            let (id, owner) = (photo_id.clone(), entry_id.clone());
            self.write_change("photo", &photo_id, ChangeKind::Upsert, payload, move |transaction| {
                transaction.execute("UPDATE local_entry_photos SET added_at = ?2 WHERE id = ?1", params![id, added_at])?;
                insert_manifest(transaction, &id, &owner, &hash, size)
            })?;
            published += 1;
        }
        Ok(published)
    }

    /// photo-hold-v1 (`photo_hold.rs`): once an entry is kept against a delete (marked by
    /// `incoming_apply`, or a held photo whose entry's delete has been decided), this PC signs the
    /// entry's photos again, so devices that deleted them get them back. Every device that does
    /// this writes the same version, so two of them never make a photo conflict. Returns how many.
    pub(crate) fn republish_kept_photos(&mut self) -> Result<usize, VaultError> {
        if !self.is_enrolled()? || !self.identity_store.exists() {
            return Ok(0);
        }
        let targets = crate::incoming_apply::photo_republish_targets(&self.connection)?;
        let Some(key) = self.sync_content_key()? else { return Ok(0) };
        let device = self.identity_store.get_or_create()?;
        let mut signed = 0;
        for entry_id in targets {
            let open: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM sync_conflicts WHERE entity_type = 'entry' AND entity_id = ?1 AND resolved_at_utc = '')",
                [&entry_id],
                |row| row.get(0),
            )?;
            if open {
                continue; // Decided later; the mark stays.
            }
            let entry_version: Option<String> = self
                .connection
                .query_row(
                    "SELECT record_version_json FROM vault_records WHERE entity_type = 'entry' AND entity_id = ?1",
                    [&entry_id],
                    |row| row.get(0),
                )
                .optional()?;
            let present: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM local_entries WHERE id = ?1) OR EXISTS(SELECT 1 FROM local_notes WHERE id = ?1)",
                [&entry_id],
                |row| row.get(0),
            )?;
            if let (Some(entry_version), true) = (entry_version, present) {
                let entry_version: RecordVersion = serde_json::from_str(&entry_version)?;
                // The device whose change kept the entry: every device that signs the photos again
                // counts it once more, so they all write the same version.
                let operations = crate::conflicts::operations_for(&self.connection, "entry", &entry_id)
                    .map_err(|_| VaultError::InvalidPhoto)?;
                let kept_by = crate::photo_hold::kept_by(
                    operations
                        .iter()
                        .filter(|operation| operation.kind == ChangeKind::Upsert)
                        .map(|operation| (operation.device_id.as_str(), &operation.record_version)),
                    &entry_version,
                    &device.device_id,
                )
                .to_owned();
                signed += self.republish_photos_of(&entry_id, &entry_version, &kept_by, &*key)?;
            }
            self.connection.execute("DELETE FROM sync_photo_republish WHERE entry_id = ?1", [&entry_id])?;
        }
        Ok(signed)
    }

    fn republish_photos_of(&mut self, entry_id: &str, entry_version: &RecordVersion, kept_by: &str, key: &[u8]) -> Result<usize, VaultError> {
        let photos: Vec<(String, bool, i64)> = self
            .connection
            .prepare("SELECT id, is_cover, added_at FROM local_entry_photos WHERE entry_id = ?1 ORDER BY id")?
            .query_map([entry_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<_, _>>()?;
        let mut signed = 0;
        for (photo_id, is_cover, added_at) in photos {
            let current: Option<String> = self
                .connection
                .query_row(
                    "SELECT record_version_json FROM vault_records WHERE entity_type = 'photo' AND entity_id = ?1
                     UNION ALL SELECT record_version_json FROM sync_tombstones WHERE entity_type = 'photo' AND entity_id = ?1
                     LIMIT 1",
                    [&photo_id],
                    |row| row.get(0),
                )
                .optional()?;
            let current: Option<RecordVersion> = current.map(|json| serde_json::from_str(&json)).transpose()?;
            // A photo already signed with this entry version (by this PC or one whose change applied here) is done.
            let signed_with = current.as_ref().and_then(|version| {
                crate::conflicts::operations_for(&self.connection, "photo", &photo_id)
                    .ok()?
                    .into_iter()
                    .find(|operation| operation.kind == ChangeKind::Upsert && &operation.record_version == version)
                    .and_then(|operation| crate::payload::decrypt(key, &operation).ok())
                    .map(Zeroizing::new)
                    .and_then(|plain| serde_json::from_slice::<serde_json::Value>(&plain).ok())
                    .and_then(|payload| crate::photo_hold::parse_version(payload["photo"].get(crate::photo_hold::ENTRY_VERSION)))
            });
            if crate::photo_hold::already_signed(signed_with.as_ref(), entry_version) {
                continue;
            }
            let version = crate::photo_hold::republish_version(current.as_ref(), kept_by).ok_or(VaultError::InvalidPhoto)?;
            let data: Zeroizing<Vec<u8>> = Zeroizing::new(self.connection.query_row(
                "SELECT data FROM local_entry_photos WHERE id = ?1",
                [&photo_id],
                |row| row.get(0),
            )?);
            let (hash, size, epoch) = self.create_photo_blob(&photo_id, &data)?;
            let mut payload = photo_payload(&photo_id, entry_id, is_cover, added_at, &hash, size, epoch);
            payload["photo"][crate::photo_hold::ENTRY_VERSION] = crate::photo_hold::version_json(entry_version);
            let (id, owner) = (photo_id.clone(), entry_id.to_owned());
            self.write_change_at("photo", &photo_id, ChangeKind::Upsert, payload, Some(version), move |transaction| {
                transaction.execute("DELETE FROM sync_tombstones WHERE entity_type = 'photo' AND entity_id = ?1", [&id])?;
                insert_manifest(transaction, &id, &owner, &hash, size)
            })?;
            signed += 1;
        }
        Ok(signed)
    }

    /// Blob references of received photo uploads that are not applied yet.
    pub(crate) fn waiting_photo_blobs(&self) -> Result<Vec<(String, u64)>, VaultError> {
        let Some(key) = self.sync_content_key()? else {
            return Ok(Vec::new());
        };
        let rows: Vec<(String, String, String, String, String, String)> = self
            .connection
            .prepare(
                "SELECT o.vault_id, o.mutation_id, o.entity_id, o.payload_ciphertext, o.payload_nonce, o.hash
                 FROM sync_operations o
                 JOIN sync_received_operations r ON r.mutation_id = o.mutation_id
                 LEFT JOIN sync_applied_operations a ON a.mutation_id = o.mutation_id
                 WHERE a.mutation_id IS NULL AND o.entity_type = 'photo' AND o.kind = 'upsert'
                 ORDER BY o.device_id, o.sequence",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)))?
            .collect::<Result<_, _>>()?;
        let mut refs = Vec::new();
        for (vault_id, mutation_id, entity_id, ciphertext, nonce, hash) in rows {
            let operation = ChangeRecord::create(
                vault_id, "", 1, GENESIS_HASH, mutation_id, "photo", entity_id, ChangeKind::Upsert, 0,
                RecordVersion::default(), "", ciphertext, nonce, "",
            );
            let _ = hash;
            let Ok(plaintext) = payload::decrypt(&*key, &operation) else { continue };
            let plaintext = Zeroizing::new(plaintext);
            let Ok(value) = serde_json::from_slice::<serde_json::Value>(&plaintext) else { continue };
            let (Some(blob), Some(size)) = (value["photo"]["blobHash"].as_str(), value["photo"]["blobSize"].as_u64()) else { continue };
            // The image of a photo whose entry is deleted is never shown here; do not ask for it.
            if crate::incoming_apply::entry_deleted(&self.connection, value["photo"]["entryId"].as_str().unwrap_or_default())? {
                continue;
            }
            if crate::photo_blobs::valid_hash(blob) && crate::photo_blobs::valid_size(size)
                && !refs.iter().any(|(known, _)| known == blob)
            {
                refs.push((blob.to_owned(), size));
            }
        }
        Ok(refs)
    }

    /// Removes photos whose entry is gone, but never while a change for that entry still waits,
    /// then drops manifests and blob files nothing refers to. Local work only.
    pub(crate) fn sweep_orphan_photos(&mut self) -> Result<usize, VaultError> {
        let removed = self.connection.execute(
            "DELETE FROM local_entry_photos
             WHERE NOT EXISTS (SELECT 1 FROM local_entries e WHERE e.id = local_entry_photos.entry_id)
               AND NOT EXISTS (SELECT 1 FROM local_notes n WHERE n.id = local_entry_photos.entry_id)
               AND NOT EXISTS (
                   SELECT 1 FROM sync_operations o
                   JOIN sync_received_operations r ON r.mutation_id = o.mutation_id
                   LEFT JOIN sync_applied_operations a ON a.mutation_id = o.mutation_id
                   WHERE a.mutation_id IS NULL AND o.entity_type = 'entry'
                     AND o.entity_id = local_entry_photos.entry_id)",
            [],
        )?;
        self.connection.execute(
            "DELETE FROM sync_attachment_manifests
             WHERE NOT EXISTS (SELECT 1 FROM local_entry_photos p WHERE p.id = sync_attachment_manifests.attachment_id)",
            [],
        )?;
        let keep: std::collections::HashSet<String> = self
            .connection
            .prepare("SELECT ciphertext_hash FROM sync_attachment_manifests")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        let pending: std::collections::HashSet<String> =
            self.waiting_photo_blobs()?.into_iter().map(|(hash, _)| hash).collect();
        let _ = self.blobs.prune(&keep, &pending);
        Ok(removed)
    }

    /// The owner of a photo: an item or a note (notes keep photos too, as on Android).
    fn require_entry(&self, entry_id: &str) -> Result<(), VaultError> {
        self.connection
            .query_row(
                // A PIN has no photos.
                "SELECT 1 FROM local_entries WHERE id = ?1 AND type != 'PIN' UNION ALL SELECT 1 FROM local_notes WHERE id = ?1 LIMIT 1",
                [entry_id],
                |_| Ok(()),
            )
            .optional()?
            .ok_or(VaultError::EntryNotFound)?;
        Ok(())
    }

    fn group_ids(&self, entry_id: &str) -> Result<Vec<String>, VaultError> {
        let mut statement = self
            .connection
            .prepare("SELECT group_id FROM entry_groups WHERE entry_id = ?1 ORDER BY group_id")?;
        Ok(statement
            .query_map([entry_id], |row| row.get(0))?
            .collect::<Result<_, _>>()?)
    }

    pub fn list_groups(&self) -> Result<Vec<LocalGroup>, VaultError> {
        let mut statement = self
            .connection
            .prepare("SELECT id, name, notes, folder_type FROM local_groups ORDER BY name, id")?;
        let groups: Vec<LocalGroup> = statement
            .query_map([], |row| {
                Ok(LocalGroup {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    notes: row.get(2)?,
                    folder_type: row.get(3)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        // A folder of a newer item type is kept, not shown (`item_types.rs`).
        Ok(groups.into_iter().filter(|group| crate::item_types::is_shown_folder(&group.folder_type)).collect())
    }

    pub fn save_group(
        &mut self,
        id: Option<&str>,
        name: &str,
        notes: &str,
        folder_type: &str,
    ) -> Result<LocalGroup, VaultError> {
        let name = name.trim();
        let notes = notes.trim();
        if name.is_empty()
            || name.len() > 500
            || notes.len() > 1_048_576
            || !matches!(
                folder_type,
                "" | "CARD" | "PASSWORD" | "QUESTION" | "NOTE" | "AUTHENTICATOR" | "AUTOFILL"
            )
        {
            return Err(VaultError::InvalidGroup);
        }
        // A folder of cards is a plain group, here and for every other device.
        let folder_type = crate::item_types::stored_folder(folder_type);
        let id = if let Some(id) = id {
            if self
                .connection
                .query_row("SELECT 1 FROM local_groups WHERE id = ?1", [id], |_| Ok(()))
                .optional()?
                .is_none()
            {
                return Err(VaultError::GroupNotFound);
            }
            if !folder_type.is_empty() {
                let mismatched: i64 = self.connection.query_row(
                    "SELECT count(*) FROM entry_groups links LEFT JOIN local_entries entries ON entries.id = links.entry_id
                     WHERE links.group_id = ?1 AND COALESCE(entries.type, 'NOTE') != ?2",
                    params![id, folder_type], |row| row.get(0)
                )?;
                if mismatched > 0 {
                    return Err(VaultError::InvalidGroup);
                }
            }
            id.to_owned()
        } else {
            Uuid::new_v4().to_string()
        };
        let group = LocalGroup {
            id: id.clone(),
            name: name.to_owned(),
            notes: notes.to_owned(),
            folder_type: folder_type.to_owned(),
        };
        let payload = serde_json::json!({"group": group});
        self.write_change("group", &id, ChangeKind::Upsert, payload, |transaction| {
            transaction.execute("INSERT INTO local_groups (id, name, notes, folder_type) VALUES (?1, ?2, ?3, ?4)
                ON CONFLICT(id) DO UPDATE SET name = excluded.name, notes = excluded.notes, folder_type = excluded.folder_type",
                params![id, name, notes, folder_type])?;
            Ok(())
        })?;
        Ok(group)
    }

    /// Puts the items `add` in group `group_id` and takes the items `remove` out of it (an ID in both goes out).
    /// The group must be a plain one. Each item whose groups really change is written once more exactly as it is
    /// stored, with its new groups, as a normal signed change; nothing of it goes through the window. Its edit
    /// time stays: being in a group is no edit, lists sort by it and notes show it. Every change goes in together
    /// or none does. IDs that aren't here, PINs and items of a type this version doesn't read are left alone. Returns
    /// how many items changed.
    pub fn set_group_items(&mut self, group_id: &str, add: &[String], remove: &[String]) -> Result<usize, VaultError> {
        let folder_type: String = self
            .connection
            .query_row("SELECT folder_type FROM local_groups WHERE id = ?1", [group_id], |row| row.get(0))
            .optional()?
            .ok_or(VaultError::GroupNotFound)?;
        if !crate::item_types::stored_folder(&folder_type).is_empty() {
            return Err(VaultError::InvalidGroup);
        }
        let wanted: BTreeMap<&str, bool> = add
            .iter()
            .map(|id| (id.as_str(), true))
            .chain(remove.iter().map(|id| (id.as_str(), false)))
            .collect();
        let transaction = self.connection.unchecked_transaction()?;
        let mut changed = 0;
        for (id, member) in wanted {
            let mut group_ids = self.group_ids(id)?;
            if group_ids.iter().any(|group| group == group_id) == member {
                continue;
            }
            let Some(entry) = self.stored_item(id)? else { continue };
            if member {
                group_ids.push(group_id.to_owned());
                group_ids.sort();
                if group_ids.len() > MAX_ITEM_GROUPS {
                    return Err(VaultError::TooManyGroups);
                }
            } else {
                group_ids.retain(|group| group != group_id);
            }
            let payload = serde_json::json!({"entry": entry, "groupIds": group_ids});
            let prepared = self.prepare_change("entry", id, ChangeKind::Upsert, payload, None)?;
            ChangeStore::save_record_and_operation_in(&transaction, &prepared.record()?, &prepared.operation, &prepared.identity, |transaction| {
                transaction.execute(
                    if member {
                        "INSERT INTO entry_groups (entry_id, group_id) VALUES (?1, ?2)"
                    } else {
                        "DELETE FROM entry_groups WHERE entry_id = ?1 AND group_id = ?2"
                    },
                    params![id, group_id],
                )?;
                Ok(())
            })?;
            changed += 1;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// Item or note `id` as its change carries it, every stored field included, for a change of its groups. `None`
    /// when it isn't here, is of a type this version keeps aside, or is a PIN (a PIN is in no group, `pins.rs`).
    fn stored_item(&self, id: &str) -> Result<Option<serde_json::Value>, VaultError> {
        Ok(self.stored_item_with_pins(id)?.filter(|entry| entry["type"] != crate::item_types::PIN))
    }

    /// [Self::stored_item], a PIN too: a lock goes on one like on a note (`locked_items.rs`).
    fn stored_item_with_pins(&self, id: &str) -> Result<Option<serde_json::Value>, VaultError> {
        let entry: Option<(String, String)> = self
            .connection
            .query_row("SELECT type, data_json FROM local_entries WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some((entry_type, json)) = entry {
            let json = Zeroizing::new(json);
            return Ok(if crate::item_types::is_known(&entry_type) { Some(serde_json::from_str(&json)?) } else { None });
        }
        let note = self
            .connection
            .query_row(
                "SELECT n.title, n.body, n.created_at, n.updated_at, d.data_json
                 FROM local_notes n LEFT JOIN local_note_details d ON d.id = n.id WHERE n.id = ?1",
                [id],
                |row| {
                    Ok((
                        LocalNote {
                            id: id.to_owned(),
                            title: row.get(0)?,
                            body: row.get(1)?,
                            created_at: row.get(2)?,
                            updated_at: row.get(3)?,
                            ..LocalNote::default()
                        },
                        row.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .optional()?;
        let Some((note, details)) = note else { return Ok(None) };
        // A note without details is one from before they were kept: its text and dates are all it has.
        Ok(Some(match details {
            Some(json) => serde_json::from_str(&Zeroizing::new(json))?,
            None => note_sync_json(&note),
        }))
    }

    /// Makes folders of cards plain groups ([`crate::item_types::convert_card_folders`]) and puts back the items an
    /// older version left out of them: it kept only cards in such a folder, so a login the phone had put there
    /// arrived without it, and the next edit here would have taken it out on the phone too. What each item belongs
    /// to is read from its own newest change. On this PC only; nothing is written to sync.
    fn card_folders_to_groups(&mut self) -> Result<(), VaultError> {
        let transaction = self.connection.unchecked_transaction()?;
        let folders: BTreeSet<String> = transaction
            .prepare("SELECT id FROM local_groups WHERE folder_type = 'CARD'")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        if folders.is_empty() {
            return Ok(());
        }
        crate::item_types::convert_card_folders(&transaction)?;
        let items: Vec<String> = transaction
            .prepare("SELECT id FROM local_entries UNION SELECT id FROM local_notes")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for id in items {
            let Some(record) = ChangeStore::record(&transaction, "entry", &id)? else { continue };
            let Ok(changes) = crate::conflicts::operations_for(&transaction, "entry", &id) else { continue };
            let Some(change) = changes.iter().find(|change| {
                change.kind == ChangeKind::Upsert && change.payload_ciphertext == record.payload_ciphertext
            }) else { continue };
            // A change this PC holds no key for stays as it is.
            let Ok(plaintext) = payload::decrypt(&self.key, change).map(Zeroizing::new) else { continue };
            let payload: serde_json::Value = serde_json::from_slice(&plaintext)?;
            for group in payload["groupIds"].as_array().into_iter().flatten().filter_map(serde_json::Value::as_str) {
                if folders.contains(group) {
                    transaction.execute("INSERT OR IGNORE INTO entry_groups (entry_id, group_id) VALUES (?1, ?2)", params![id, group])?;
                }
            }
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn delete_group(&mut self, id: &str) -> Result<(), VaultError> {
        if self
            .connection
            .query_row("SELECT 1 FROM local_groups WHERE id = ?1", [id], |_| Ok(()))
            .optional()?
            .is_none()
        {
            return Err(VaultError::GroupNotFound);
        }
        self.write_change(
            "group",
            id,
            ChangeKind::Delete,
            serde_json::json!({"deleted": true}),
            |transaction| {
                transaction.execute("DELETE FROM entry_groups WHERE group_id = ?1", [id])?;
                transaction.execute("DELETE FROM local_groups WHERE id = ?1", [id])?;
                Ok(())
            },
        )
    }

    pub fn list_passkeys(&self) -> Result<Vec<PasskeySummary>, VaultError> {
        let mut statement = self
            .connection
            .prepare("SELECT data_json FROM local_passkeys ORDER BY rp_id, id")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| {
            let key: VaultPasskey = serde_json::from_str(&row?)?;
            Ok(PasskeySummary {
                id: key.id,
                rp_id: key.rp_id,
                username: key.username,
                display_name: key.display_name,
                created_at: key.created_at,
            })
        })
        .collect()
    }

    /// What an encrypted backup holds (pvault.rs): items and notes as Android's entry JSON, folders
    /// and their links, photo details and passkeys. A note is its stored sync entry with the text,
    /// formatting and times it has on this PC, as `write_note_change` writes it.
    pub(crate) fn backup_contents(&self, appearance: Option<(String, String)>) -> Result<crate::pvault::Contents, VaultError> {
        let vault_id: String = self
            .connection
            .query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0))?;
        let mut entries = Vec::new();
        {
            let mut statement = self.connection.prepare("SELECT data_json FROM local_entries ORDER BY id")?;
            for row in statement.query_map([], |row| row.get::<_, String>(0))? {
                let json = Zeroizing::new(row?);
                entries.push(serde_json::from_str::<serde_json::Value>(&json)?);
            }
        }
        {
            let mut statement = self.connection.prepare(
                "SELECT n.id, n.title, n.body, n.created_at, n.updated_at, d.data_json
                 FROM local_notes n LEFT JOIN local_note_details d ON d.id = n.id ORDER BY n.id",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((
                    LocalNote {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        body: row.get(2)?,
                        created_at: row.get(3)?,
                        updated_at: row.get(4)?,
                        group_ids: Vec::new(),
                        ..LocalNote::default()
                    },
                    row.get::<_, Option<String>>(5)?,
                ))
            })?;
            for row in rows {
                let (mut note, details) = row?;
                note.rich = rich_from_details(details.as_deref());
                let mut entry = match details {
                    Some(json) => serde_json::from_str::<serde_json::Value>(&Zeroizing::new(json))?,
                    None => note_sync_json(&note),
                };
                if !entry.is_object() {
                    return Err(VaultError::InvalidNote);
                }
                entry["id"] = note.id.clone().into();
                entry["type"] = "NOTE".into();
                entry["title"] = note.title.clone().into();
                entry["notes"] = note.body.clone().into();
                entry["fourthValue"] = note.rich.clone().into();
                entry["createdAt"] = note.created_at.into();
                entry["updatedAt"] = note.updated_at.into();
                entries.push(entry);
            }
        }
        let groups = self
            .connection
            .prepare("SELECT id, name, notes, folder_type FROM local_groups ORDER BY id")?
            .query_map([], |row| {
                Ok(crate::pvault::Group { id: row.get(0)?, name: row.get(1)?, notes: row.get(2)?, folder_type: row.get(3)? })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let links = self
            .connection
            .prepare("SELECT entry_id, group_id FROM entry_groups ORDER BY entry_id, group_id")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        let photos = self
            .connection
            .prepare("SELECT id, entry_id, is_cover, added_at FROM local_entry_photos ORDER BY entry_id, is_cover DESC, added_at, id")?
            .query_map([], |row| {
                Ok(crate::pvault::Photo { id: row.get(0)?, entry_id: row.get(1)?, is_cover: row.get(2)?, added_at: row.get(3)? })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut passkeys = Vec::new();
        {
            let mut statement = self.connection.prepare("SELECT data_json FROM local_passkeys ORDER BY rp_id, id")?;
            for row in statement.query_map([], |row| row.get::<_, String>(0))? {
                let json = Zeroizing::new(row?);
                passkeys.push(serde_json::from_str::<serde_json::Value>(&json)?);
            }
        }
        Ok(crate::pvault::Contents { vault_id, entries, groups, links, photos, passkeys, appearance })
    }

    /// One photo's image bytes, for an encrypted backup.
    pub(crate) fn backup_photo(&self, id: &str) -> Result<Zeroizing<Vec<u8>>, VaultError> {
        let bytes: Vec<u8> = self
            .connection
            .query_row("SELECT data FROM local_entry_photos WHERE id = ?1", [id], |row| row.get(0))
            .optional()?
            .ok_or(VaultError::PhotoNotFound)?;
        Ok(Zeroizing::new(bytes))
    }

    /// Every passkey with its key material, for the Windows passkey provider. Never sent to the UI.
    pub(crate) fn passkey_records(&self) -> Result<Vec<VaultPasskey>, VaultError> {
        let mut statement = self
            .connection
            .prepare("SELECT data_json FROM local_passkeys ORDER BY rp_id, id")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub fn save_passkey(&mut self, passkey: VaultPasskey) -> Result<(), VaultError> {
        passkey.validate()?;
        if self
            .connection
            .query_row(
                "SELECT 1 FROM local_passkeys WHERE id = ?1",
                [&passkey.id],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Err(VaultError::PasskeyAlreadyExists);
        }
        let id = passkey.id.clone();
        let rp_id = passkey.rp_id.clone();
        let data = serde_json::to_string(&passkey)?;
        self.write_change(
            "passkey",
            &id,
            ChangeKind::Upsert,
            serde_json::json!({"passkey": passkey}),
            |transaction| {
                transaction.execute(
                    "INSERT INTO local_passkeys (id, rp_id, data_json) VALUES (?1, ?2, ?3)",
                    params![id, rp_id, data],
                )?;
                crate::passkey_trash::saved_again(transaction, &id)?;
                Ok(())
            },
        )
    }

    pub fn delete_passkey(&mut self, id: &str) -> Result<(), VaultError> {
        self.connection
            .query_row("SELECT 1 FROM local_passkeys WHERE id = ?1", [id], |_| {
                Ok(())
            })
            .optional()?
            .ok_or(VaultError::PasskeyNotFound)?;
        self.write_change(
            "passkey",
            id,
            ChangeKind::Delete,
            serde_json::json!({"deleted": true}),
            |transaction| {
                crate::passkey_trash::keep(transaction, id, now_millis().unwrap_or_default(), false)?;
                transaction.execute("DELETE FROM local_passkeys WHERE id = ?1", [id])?;
                Ok(())
            },
        )
    }

    pub fn matching_logins(
        &self,
        origin: &str,
    ) -> Result<Vec<(String, String, String)>, VaultError> {
        if browser::canonical_https_origin(origin).is_none() {
            return Ok(Vec::new());
        }
        Ok(self
            .list_entries()?
            .into_iter()
            .filter_map(|entry| {
                // Its website, the "www." twin or a linked website (`login_match`).
                if !crate::login_match::is_exact(&entry, origin) {
                    return None;
                }
                Some((
                    entry["id"].as_str()?.to_owned(),
                    entry["title"].as_str()?.to_owned(),
                    entry["primaryValue"].as_str()?.to_owned(),
                ))
            })
            .collect())
    }

    /// Logins saved for another origin of the same site, not for this one ("same_site_logins",
    /// `login_match::LoginMatch::SameSite`). Only for the popup's labelled list and labelled
    /// update choices, never for the page's own list.
    pub fn related_logins(&self, origin: &str) -> Result<Vec<(String, String, String)>, VaultError> {
        if browser::canonical_https_origin(origin).is_none() {
            return Ok(Vec::new());
        }
        Ok(self
            .list_entries()?
            .into_iter()
            .filter_map(|entry| {
                crate::login_match::same_site_origin(&entry, origin)?;
                Some((
                    entry["id"].as_str()?.to_owned(),
                    entry["title"].as_str()?.to_owned(),
                    entry["primaryValue"].as_str()?.to_owned(),
                ))
            })
            .collect())
    }

    /// A login saved for `origin` or for another origin of its site (`related_logins`), for a
    /// login the user picked from the same-site list.
    pub fn fillable_login(&self, id: &str, origin: &str) -> Result<Option<(String, String)>, VaultError> {
        if let Some(login) = self.selected_login(id, origin)? {
            return Ok(Some(login));
        }
        let related = self.related_logins(origin)?.into_iter().any(|(related, _, _)| related == id);
        if !related {
            return Ok(None);
        }
        let stored: String = self
            .connection
            .query_row("SELECT data_json FROM local_entries WHERE id = ?1 AND type = 'PASSWORD'", [id], |row| row.get(0))?;
        let entry: serde_json::Value = serde_json::from_str(&stored)?;
        Ok(Some((
            entry["primaryValue"].as_str().unwrap_or("").to_owned(),
            entry["secondaryValue"].as_str().unwrap_or("").to_owned(),
        )))
    }

    pub fn selected_login(
        &self,
        id: &str,
        origin: &str,
    ) -> Result<Option<(String, String)>, VaultError> {
        if browser::canonical_https_origin(origin).is_none() {
            return Ok(None);
        }
        let stored: Option<String> = self
            .connection
            .query_row(
                "SELECT data_json FROM local_entries WHERE id = ?1 AND type = 'PASSWORD'",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(stored) = stored else {
            return Ok(None);
        };
        let entry: serde_json::Value = serde_json::from_str(&stored)?;
        if !crate::login_match::is_exact(&entry, origin) {
            return Ok(None);
        }
        Ok(Some((
            entry["primaryValue"].as_str().unwrap_or("").to_owned(),
            entry["secondaryValue"].as_str().unwrap_or("").to_owned(),
        )))
    }

    /// "passkey_mark": the ids of the logins that have a passkey for the same account
    /// (`browser::passkey_matches_login`). The app and the browser show a passkey mark on them.
    pub fn logins_with_passkeys(&self) -> Result<std::collections::HashSet<String>, VaultError> {
        let passkeys = self.list_passkeys()?;
        if passkeys.is_empty() {
            return Ok(std::collections::HashSet::new());
        }
        Ok(self
            .list_entries()?
            .into_iter()
            .filter_map(|entry| {
                if entry["type"] != "PASSWORD" {
                    return None;
                }
                let username = entry["primaryValue"].as_str().unwrap_or("");
                // The saved website and the origins linked on Android, one per line (as `savedLoginOrigins`).
                let websites: Vec<&str> = std::iter::once(entry["tertiaryValue"].as_str().unwrap_or(""))
                    .chain(entry["autofillOrigins"].as_str().unwrap_or("").lines())
                    .collect();
                passkeys
                    .iter()
                    .any(|passkey| websites.iter().any(|url| browser::passkey_matches_login(&passkey.rp_id, &passkey.username, url, username)))
                    .then(|| entry["id"].as_str().map(str::to_owned))
                    .flatten()
            })
            .collect())
    }

    /// The logins a passkey for `rp_id` and `username` belongs with (`browser::passkey_matches_login`), as the
    /// passkey mark reads them. A sign-in with the passkey counts as a use of each (Android `passkeyMatchesLogin`).
    pub fn logins_for_passkey(&self, rp_id: &str, username: &str) -> Result<Vec<String>, VaultError> {
        Ok(self
            .list_entries()?
            .into_iter()
            .filter(|entry| entry["type"] == "PASSWORD")
            .filter(|entry| {
                let login = entry["primaryValue"].as_str().unwrap_or("");
                std::iter::once(entry["tertiaryValue"].as_str().unwrap_or(""))
                    .chain(entry["autofillOrigins"].as_str().unwrap_or("").lines())
                    .any(|url| browser::passkey_matches_login(rp_id, username, url, login))
            })
            .filter_map(|entry| entry["id"].as_str().map(str::to_owned))
            .collect())
    }

    /// The ids of the starred logins, for the browser's order (`browser_ipc::suggestion_order`).
    pub fn favorite_logins(&self) -> Result<std::collections::BTreeSet<String>, VaultError> {
        Ok(self
            .list_entries()?
            .into_iter()
            .filter(|entry| entry["type"] == "PASSWORD" && entry["favorite"].as_bool() == Some(true))
            .filter_map(|entry| entry["id"].as_str().map(str::to_owned))
            .collect())
    }

    /// "all_logins": every login as (id, title, username, the host of its saved website or ""),
    /// by title. For the browser's "Search all logins", where the user picks one for any site.
    pub fn all_logins(&self) -> Result<Vec<(String, String, String, String)>, VaultError> {
        let mut logins: Vec<_> = self
            .list_entries()?
            .into_iter()
            .filter_map(|entry| {
                if entry["type"] != "PASSWORD" {
                    return None;
                }
                let site = entry["tertiaryValue"].as_str().map(browser::login_site_label).unwrap_or_default();
                Some((
                    entry["id"].as_str()?.to_owned(),
                    entry["title"].as_str().unwrap_or("").to_owned(),
                    entry["primaryValue"].as_str().unwrap_or("").to_owned(),
                    site,
                ))
            })
            .collect();
        logins.sort_by_cached_key(|(_, title, username, _)| (title.to_lowercase(), username.to_lowercase()));
        Ok(logins)
    }

    /// "all_logins": the username and password of a login the user chose, whatever site it is saved for.
    pub fn any_login(&self, id: &str) -> Result<Option<(String, String)>, VaultError> {
        let stored: Option<String> = self
            .connection
            .query_row("SELECT data_json FROM local_entries WHERE id = ?1 AND type = 'PASSWORD'", [id], |row| row.get(0))
            .optional()?;
        let Some(stored) = stored else { return Ok(None) };
        let entry: serde_json::Value = serde_json::from_str(&stored)?;
        Ok(Some((
            entry["primaryValue"].as_str().unwrap_or("").to_owned(),
            entry["secondaryValue"].as_str().unwrap_or("").to_owned(),
        )))
    }

    /// Saves a login captured in the browser. `username` may be empty for a password-only form.
    /// `title` follows Android `newLoginTitle`: the trimmed request, else the origin without `https://`.
    pub fn save_new_browser_login(
        &mut self,
        origin: &str,
        username: &str,
        password: &str,
        title: Option<&str>,
    ) -> Result<bool, VaultError> {
        if title.is_some_and(|title| !browser::valid_login_title(title)) {
            return Err(VaultError::InvalidEntry);
        }
        if !self.review_browser_login(origin, username, password)? { return Ok(false); }
        let title = browser::new_login_title(title, origin);
        self.save_entry(serde_json::json!({
            "type": "PASSWORD", "title": title, "primaryValue": username,
            "secondaryValue": password, "tertiaryValue": origin
        }))?;
        Ok(true)
    }

    pub fn review_browser_login(&self, origin: &str, username: &str, password: &str) -> Result<bool, VaultError> {
        if browser::canonical_https_origin(origin).as_deref() != Some(origin)
            || !browser::valid_capture_username(username)
            || password.is_empty()
            || password.len() > 4096
        {
            return Err(VaultError::InvalidEntry);
        }
        // Only logins for this origin with this username match (an e-mail address in any case,
        // `browser::same_account`); an empty username matches only saved logins whose username
        // is empty too.
        let mut conflict = false;
        for (id, _, saved_username) in self.matching_logins(origin)? {
            if browser::same_account(&saved_username, username) {
                let (_, mut saved_password) = self
                    .selected_login(&id, origin)?
                    .ok_or(VaultError::BrowserLoginConflict)?;
                let unchanged = saved_password == password;
                saved_password.zeroize();
                if unchanged {
                    return Ok(false);
                }
                conflict = true;
            }
        }
        if conflict {
            return Err(VaultError::BrowserLoginConflict);
        }
        Ok(true)
    }

    pub fn update_browser_login(&mut self, origin: &str, id: &str, username: &str, password: &str, expected_hash: &[u8; 32]) -> Result<(), VaultError> {
        use sha2::{Digest, Sha256};
        if !browser::valid_capture_username(username) || password.is_empty() || password.len() > 4096 {
            return Err(VaultError::InvalidEntry);
        }
        let (saved_username, mut saved_password) = self.selected_login(id, origin)?.ok_or(VaultError::BrowserLoginConflict)?;
        let hash: [u8; 32] = Sha256::digest(saved_password.as_bytes()).into();
        saved_password.zeroize();
        if !browser::same_account(&saved_username, username) || &hash != expected_hash { return Err(VaultError::BrowserLoginConflict); }
        let mut entry = self.list_entries()?.into_iter().find(|entry| entry["id"].as_str() == Some(id)).ok_or(VaultError::EntryNotFound)?;
        entry["secondaryValue"] = serde_json::Value::String(password.into());
        self.save_entry(entry)?;
        Ok(())
    }

    fn entry_of_type(&self, id: &str, entry_type: &str) -> Result<Option<serde_json::Value>, VaultError> {
        let stored: Option<String> = self
            .connection
            .query_row(
                "SELECT data_json FROM local_entries WHERE id = ?1 AND type = ?2",
                [id, entry_type],
                |row| row.get(0),
            )
            .optional()?;
        stored.map(|stored| serde_json::from_str(&stored).map_err(VaultError::from)).transpose()
    }

    fn entries_of_type(&self, entry_type: &str) -> Result<Vec<serde_json::Value>, VaultError> {
        Ok(self.list_entries()?.into_iter().filter(|entry| entry["type"] == entry_type).collect())
    }

    /// "cards": every card as (id, title, "Visa •••• 1111 · 12/27"). Cards are not tied to a site.
    /// (id, title, "Visa · •••• 1111 · 08/29", color). Never more of the number than its last four digits.
    pub fn browser_cards(&self) -> Result<Vec<(String, String, String, Option<u64>)>, VaultError> {
        Ok(self.entries_of_type("CARD")?.iter().filter_map(|entry| {
            let digits = browser::card_digits(entry["primaryValue"].as_str()?);
            let last4 = digits.get(digits.len().saturating_sub(4)..).unwrap_or("");
            let network = entry["network"].as_str().filter(|network| !network.trim().is_empty())
                .map(str::to_owned).unwrap_or_else(|| browser::card_network(&digits).to_owned());
            let expiry = entry["tertiaryValue"].as_str().unwrap_or("");
            let label = [if network.is_empty() { "Card".to_owned() } else { network }, format!("•••• {last4}"), expiry.to_owned()]
                .into_iter().filter(|part| !part.trim().is_empty()).collect::<Vec<_>>().join(" · ");
            Some((entry["id"].as_str()?.to_owned(), entry["title"].as_str().unwrap_or("").to_owned(), label,
                entry["color"].as_u64().filter(|color| *color <= 0xFFFF_FFFF)))
        }).collect())
    }

    /// One card's fields, including its security code (the caller decides whether to release it).
    pub fn browser_card(&self, id: &str) -> Result<Option<browser::CardDetails>, VaultError> {
        let Some(entry) = self.entry_of_type(id, "CARD")? else { return Ok(None) };
        let text = |field: &str| entry[field].as_str().unwrap_or("").to_owned();
        let number = browser::card_digits(&text("primaryValue"));
        let expiry = browser::normalize_expiry(&text("tertiaryValue")).unwrap_or_default();
        let network = Some(text("network")).filter(|network| !network.trim().is_empty())
            .unwrap_or_else(|| browser::card_network(&number).to_owned());
        Ok(Some(browser::CardDetails {
            name: text("secondaryValue"), expiry, cvv: browser::card_digits(&text("fourthValue")), network, number,
        }))
    }

    /// "profiles": every contact profile as (id, title, "Name · email").
    /// "profiles": (id, title, "name · email · city", the values) for each address.
    pub fn browser_profiles(&self) -> Result<Vec<(String, String, String, browser::ProfileDetails)>, VaultError> {
        Ok(self.entries_of_type("AUTOFILL")?.iter().filter_map(|entry| {
            let profile = profile_of(entry);
            let label = [&profile.name, &profile.email, &profile.city].into_iter()
                .filter(|part| !part.trim().is_empty()).cloned().collect::<Vec<_>>().join(" · ");
            Some((entry["id"].as_str()?.to_owned(), entry["title"].as_str().unwrap_or("").to_owned(), label, profile))
        }).collect())
    }

    pub fn browser_profile(&self, id: &str) -> Result<Option<browser::ProfileDetails>, VaultError> {
        Ok(self.entry_of_type(id, "AUTOFILL")?.map(|entry| profile_of(&entry)))
    }

    /// Codes linked to a login saved for `origin` (its `linkedAuthenticatorId`), as code id to that
    /// login's account name. A code linked from two logins keeps the first. The extension puts these
    /// first, and the one for the account used on the previous page before them all.
    pub fn browser_linked_codes(&self, origin: &str) -> Result<BTreeMap<String, String>, VaultError> {
        let logins: BTreeSet<String> = self.matching_logins(origin)?.into_iter().map(|(id, _, _)| id).collect();
        let mut linked = BTreeMap::new();
        for entry in self.entries_of_type("PASSWORD")? {
            let (Some(id), Some(code)) = (entry["id"].as_str(), entry["linkedAuthenticatorId"].as_str()) else { continue };
            if !code.is_empty() && logins.contains(id) {
                linked.entry(code.to_owned()).or_insert_with(|| entry["primaryValue"].as_str().unwrap_or("").to_owned());
            }
        }
        Ok(linked)
    }

    /// "codes": authenticator codes as (id, service, account). Without `all`, only codes linked to a
    /// login saved for the site, whose service names the site, whose site list includes it, or whose
    /// account is a login saved for it. Linked codes come first, then the other matches, either way.
    pub fn browser_codes(&self, origin: &str, all: bool) -> Result<Vec<(String, String, String)>, VaultError> {
        let label = site_label(origin);
        let linked = self.browser_linked_codes(origin)?;
        let usernames: Vec<String> = self.matching_logins(origin)?.into_iter()
            .map(|(_, _, username)| username.trim().to_lowercase()).filter(|name| !name.is_empty()).collect();
        // Rank 0: linked to this site's login; 1: another match; 2: listed only with `all`.
        let mut codes: Vec<(u8, String, String, String)> = self.entries_of_type("AUTHENTICATOR")?.iter().filter_map(|entry| {
            let title = entry["title"].as_str().unwrap_or("").to_owned();
            let account = entry["primaryValue"].as_str().unwrap_or("").to_owned();
            let service = squash(&title);
            let named = label.as_deref().is_some_and(|label| {
                (label.len() >= 3 && service.contains(label)) || (service.len() >= 4 && label.contains(&service))
            });
            let listed = entry["autofillOrigins"].as_str().unwrap_or("")
                .split([',', ' ', '\n']).any(|site| browser::stored_login_origin(site.trim()).as_deref() == Some(origin));
            let same_account = !account.trim().is_empty() && usernames.contains(&account.trim().to_lowercase());
            let id = entry["id"].as_str()?;
            let rank = if linked.contains_key(id) { 0 } else if named || listed || same_account { 1 } else { 2 };
            (rank < 2 || all).then(|| (rank, id.to_owned(), title, account))
        }).collect();
        codes.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.2.to_lowercase().cmp(&right.2.to_lowercase())));
        Ok(codes.into_iter().map(|(_, id, title, account)| (id, title, account)).collect())
    }

    /// The current code for one authenticator item, to fill.
    pub fn browser_code(&self, id: &str, unix_seconds: u64) -> Result<Option<browser::CodeValue>, VaultError> {
        self.code_value(id, |secret, algorithm, digits, period| {
            crate::totp::code_at(secret, algorithm, digits, period, unix_seconds).map(|(value, left)| (value, left, false))
        })
    }

    /// How long to wait before `browser_code` makes a code to fill, so it isn't one about to expire (`totp::millis_before_fill`).
    pub fn browser_code_wait(&self, id: &str, unix_millis: u64) -> Result<u64, VaultError> {
        let period = self.entry_of_type(id, "AUTHENTICATOR")?.map_or(0, |entry| entry["totpPeriod"].as_u64().unwrap_or(30));
        Ok(crate::totp::millis_before_fill(period, unix_millis))
    }

    /// The code to copy for one authenticator item: the next one when the current one is about to expire.
    pub fn browser_code_to_copy(&self, id: &str, unix_millis: u64) -> Result<Option<browser::CodeValue>, VaultError> {
        self.code_value(id, |secret, algorithm, digits, period| {
            crate::totp::code_to_copy(secret, algorithm, digits, period, unix_millis)
        })
    }

    fn code_value(&self, id: &str, make: impl FnOnce(&str, &str, u32, u64) -> Option<(String, u64, bool)>) -> Result<Option<browser::CodeValue>, VaultError> {
        let Some(entry) = self.entry_of_type(id, "AUTHENTICATOR")? else { return Ok(None) };
        let mut secret = Zeroizing::new(entry["secondaryValue"].as_str().unwrap_or("").to_owned());
        let digits = entry["totpDigits"].as_u64().unwrap_or(6) as u32;
        let period = entry["totpPeriod"].as_u64().unwrap_or(30);
        let algorithm = entry["totpAlgorithm"].as_str().unwrap_or("SHA1");
        let code = make(&secret, algorithm, digits, period);
        secret.zeroize();
        Ok(code.map(|(value, seconds_left, next)| browser::CodeValue { value, seconds_left, next }))
    }

    /// "save_details": true when a captured card or address is not in the vault yet. A card
    /// matches by number; an address is saved when each captured value is in some saved profile,
    /// compared as a person reads it (profile_merge.rs).
    pub fn review_browser_details(&self, pending: &browser::PendingDetails) -> Result<bool, VaultError> {
        match (pending.kind, &pending.card, &pending.profile) {
            (browser::ItemKind::Card, Some(card), None) if browser::valid_card_capture(card) => {
                Ok(!self.entries_of_type("CARD")?.iter()
                    .any(|entry| browser::card_digits(entry["primaryValue"].as_str().unwrap_or("")) == card.number))
            }
            (browser::ItemKind::Profile, None, Some(profile)) if browser::valid_profile_capture(profile) => {
                Ok(self.classify_browser_profile(profile)?.0.result != profile_merge::MergeResult::AlreadySaved)
            }
            _ => Err(VaultError::InvalidEntry),
        }
    }

    /// Every saved profile's id and values (its `primaryValue` object; another value reads as empty).
    fn saved_profiles(&self) -> Result<Vec<(String, serde_json::Map<String, serde_json::Value>)>, VaultError> {
        Ok(self.entries_of_type("AUTOFILL")?.iter().filter_map(|entry| {
            let values = serde_json::from_str::<serde_json::Value>(entry["primaryValue"].as_str().unwrap_or(""))
                .ok().and_then(|value| value.as_object().cloned()).unwrap_or_default();
            Some((entry["id"].as_str()?.to_owned(), values))
        }).collect())
    }

    /// A captured address against the saved profiles (profile_merge.rs), with the capture's values.
    fn classify_browser_profile(&self, profile: &browser::ProfileDetails)
        -> Result<(profile_merge::Classification, serde_json::Map<String, serde_json::Value>), VaultError> {
        let capture = serde_json::to_value(profile)?.as_object().cloned().unwrap_or_default();
        let saved = self.saved_profiles()?;
        Ok((profile_merge::classify(&capture, &saved), capture))
    }

    /// "profile_merge": what a captured address would do, for the extension's prompt: the profile
    /// an update applies to, its title, the parts it adds and replaces, and the replaced parts'
    /// present values.
    pub fn review_browser_profile(&self, profile: &browser::ProfileDetails) -> Result<browser::ProfileMergeAnswer, VaultError> {
        if !browser::valid_profile_capture(profile) {
            return Err(VaultError::InvalidEntry);
        }
        let (found, _) = self.classify_browser_profile(profile)?;
        let result = serde_json::to_value(found.result)?.as_str().unwrap_or("new").to_owned();
        let mut answer = browser::ProfileMergeAnswer {
            result, add: found.add.iter().map(|part| (*part).to_owned()).collect(),
            replace: found.replace.iter().map(|part| (*part).to_owned()).collect(), ..Default::default()
        };
        if let Some(id) = found.target.as_deref()
            && let Some(entry) = self.entry_of_type(id, "AUTOFILL")?
        {
            answer.target_title = Some(entry["title"].as_str().unwrap_or("").to_owned());
            let values = serde_json::from_str::<serde_json::Value>(entry["primaryValue"].as_str().unwrap_or("")).unwrap_or_default();
            for part in &found.replace {
                answer.current.insert((*part).to_owned(), values[*part].as_str().unwrap_or("").trim().to_owned());
            }
            answer.target_id = Some(id.to_owned());
        }
        Ok(answer)
    }

    /// "profile_merge": updates the saved profile `target` from a captured address: adds the parts
    /// it lacks and replaces the parts the prompt named, only when the vault's own classification
    /// of the capture is still exactly `merge` (profile_merge.rs). Saved as an ordinary edit (new
    /// modified time, a change record for sync); never clears a part, keeps the id, title and any
    /// keys this app doesn't know.
    pub fn merge_browser_profile(&mut self, profile: &browser::ProfileDetails, target: &str, merge: &browser::ProfileMergeRequest)
        -> Result<profile_merge::MergeOutcome, VaultError> {
        use profile_merge::MergeOutcome;
        if !browser::valid_profile_capture(profile) {
            return Err(VaultError::InvalidEntry);
        }
        let (found, capture) = self.classify_browser_profile(profile)?;
        if found.result == profile_merge::MergeResult::AlreadySaved {
            return Ok(MergeOutcome::AlreadySaved);
        }
        let same = found.result == merge.result && found.target.as_deref() == Some(target)
            && found.add.iter().copied().eq(merge.add.iter().map(String::as_str))
            && found.replace.iter().copied().eq(merge.replace.iter().map(String::as_str));
        let Some(entry) = self.entry_of_type(target, "AUTOFILL")?.filter(|_| same) else {
            return Ok(MergeOutcome::Changed);
        };
        let mut values = serde_json::from_str::<serde_json::Value>(entry["primaryValue"].as_str().unwrap_or(""))
            .ok().and_then(|value| value.as_object().cloned()).unwrap_or_default();
        if profile_merge::merge(&mut values, &capture, &found.add, &found.replace) {
            self.save_entry(serde_json::json!({ "id": target, "primaryValue": serde_json::to_string(&values)? }))?;
        }
        Ok(MergeOutcome::Updated)
    }

    /// Saves a captured card or address as a new item. Returns false when it is already saved.
    pub fn save_browser_details(&mut self, pending: &browser::PendingDetails, title: Option<&str>) -> Result<bool, VaultError> {
        if title.is_some_and(|title| !browser::valid_login_title(title)) {
            return Err(VaultError::InvalidEntry);
        }
        if !self.review_browser_details(pending)? {
            return Ok(false);
        }
        let requested = title.map(str::trim).filter(|title| !title.is_empty()).map(|title| title.chars().take(200).collect::<String>());
        let draft = if let Some(card) = &pending.card {
            let network = Some(card.network.clone()).filter(|network| !network.is_empty())
                .unwrap_or_else(|| browser::card_network(&card.number).to_owned());
            let last4 = &card.number[card.number.len() - 4..];
            let fallback = format!("{} •••• {last4}", if network.is_empty() { "Card" } else { network.as_str() });
            serde_json::json!({
                "type": "CARD", "title": requested.unwrap_or(fallback), "primaryValue": card.number,
                "secondaryValue": card.name.trim(), "tertiaryValue": card.expiry, "network": network,
            })
        } else if let Some(profile) = &pending.profile {
            let fallback = Some(profile.name.trim()).filter(|name| !name.is_empty()).unwrap_or("Address").to_owned();
            let body = serde_json::to_string(profile)?;
            serde_json::json!({ "type": "AUTOFILL", "title": requested.unwrap_or(fallback), "primaryValue": body })
        } else {
            return Err(VaultError::InvalidEntry);
        };
        self.save_entry(draft)?;
        Ok(true)
    }

    pub fn save_entry(
        &mut self,
        draft: serde_json::Value,
    ) -> Result<serde_json::Value, VaultError> {
        // Only `pins.rs` writes a PIN: a save from anywhere else may neither make one nor change one.
        let saved_type = match draft["id"].as_str() {
            Some(id) => self.entry_type(id)?,
            None => None,
        };
        if draft["type"] == crate::item_types::PIN || saved_type.as_deref() == Some(crate::item_types::PIN) {
            return Err(VaultError::InvalidEntry);
        }
        // A copy without its content never goes back into the vault, and a locked item only while it is open.
        if draft["covered"] == true {
            return Err(VaultError::ItemLocked);
        }
        if let Some(id) = draft["id"].as_str() {
            self.require_open(id)?;
        }
        let saved = self.save_entry_checked(draft, SaveKind::Edit)?;
        self.covered_entry(saved)
    }

    fn save_entry_checked(
        &mut self,
        draft: serde_json::Value,
        save: SaveKind,
    ) -> Result<serde_json::Value, VaultError> {
        let input = draft.as_object().ok_or(VaultError::InvalidEntry)?;
        let requested_id = match input.get("id") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(id)) if !id.is_empty() => Some(id.as_str()),
            _ => return Err(VaultError::InvalidEntry),
        };
        let now = now_millis()?;
        let mut entry: serde_json::Value = if let Some(id) = requested_id {
            let stored: String = self
                .connection
                .query_row(
                    "SELECT data_json FROM local_entries WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(VaultError::EntryNotFound)?;
            serde_json::from_str(&stored)?
        } else {
            default_entry(&Uuid::new_v4().to_string(), now)
        };
        if requested_id.is_some()
            && input
                .get("type")
                .is_some_and(|entry_type| entry_type != &entry["type"])
        {
            return Err(VaultError::InvalidEntry);
        }
        let saved_mark = entry[crate::lock_code::MARK_FIELD].clone();
        let saved_key = requested_id.and_then(|_| entry["secondaryValue"].as_str()).map(|key| Zeroizing::new(key.to_owned()));
        for field in [
            "type",
            "title",
            "primaryValue",
            "secondaryValue",
            "tertiaryValue",
            "fourthValue",
            "cardKind",
            "network",
            "totpAlgorithm",
            "totpDigits",
            "totpPeriod",
            "linkedApps",
            "autofillSignatures",
            "autofillOrigins",
            "linkedAuthenticatorId",
            "notes",
            "color",
            "tags",
            "favorite",
            "lastOpenedAt",
            "sortOrder",
        ] {
            if let Some(value) = input.get(field) {
                entry[field] = value.clone();
            }
        }
        entry["updatedAt"] = now.into();
        // An item's lock is never a save's to change: only `locked_items.rs` writes it. A copy and an item from Recently
        // deleted, whose draft this vault made, start with the lock they had.
        if entry["type"].as_str().is_some_and(crate::lock_code::is_lockable) && save == SaveKind::Edit {
            entry[crate::lock_code::MARK_FIELD] = if saved_mark.is_string() { saved_mark } else { "".into() };
        }
        // A new or changed setup key is checked and saved in the one spelling every released phone and
        // watch reads: a phone that can't read a change holds back this PC's later ones. An unchanged key
        // stays as it is, so an older code with an unusual one can still be starred, edited or restored.
        if entry["type"] == "AUTHENTICATOR" && entry["secondaryValue"].as_str() != saved_key.as_ref().map(|key| key.as_str()) {
            match entry["secondaryValue"].as_str().and_then(crate::authenticator_import::normalize_secret) {
                Some(key) => entry["secondaryValue"] = key.into(),
                None if save == SaveKind::Restored => {}
                None => return Err(VaultError::InvalidEntry),
            }
        }
        validate_entry(&entry, save == SaveKind::Copy)?;
        // WALL-1: a new other card waits until every paired device reads them, whatever screen saves it (the add row
        // says so too). A device that doesn't would keep it aside and not show it. Editing one already here goes on.
        if requested_id.is_none() && entry["type"] == crate::item_types::PASS {
            let waiting = self.devices_without_item_type(crate::item_types::PASS)?;
            if !waiting.is_empty() {
                return Err(VaultError::ItemTypeWaiting(crate::item_types::waiting_line(&waiting)));
            }
        }
        // The same for a new PIN: the editor, Undo and Recently deleted all save through here.
        if requested_id.is_none() && entry["type"] == crate::item_types::PIN {
            let waiting = self.devices_without_item_type(crate::item_types::PIN)?;
            if !waiting.is_empty() {
                return Err(VaultError::ItemTypeWaiting(crate::item_types::pins_waiting_line(&waiting)));
            }
        }
        let id = entry["id"]
            .as_str()
            .ok_or(VaultError::InvalidEntry)?
            .to_owned();
        let entry_type = entry["type"]
            .as_str()
            .ok_or(VaultError::InvalidEntry)?
            .to_owned();
        let group_ids: Vec<String> = if let Some(group_ids) = input.get("groupIds") {
            group_ids
                .as_array()
                .ok_or(VaultError::InvalidEntry)?
                .iter()
                .map(|id| {
                    id.as_str()
                        .map(str::to_owned)
                        .ok_or(VaultError::InvalidEntry)
                })
                .collect::<Result<_, _>>()?
        } else if requested_id.is_some() {
            self.group_ids(&id)?
        } else {
            Vec::new()
        };
        if group_ids.len() > MAX_ITEM_GROUPS
            || group_ids.iter().any(|id| id.is_empty())
            || group_ids.iter().collect::<BTreeSet<_>>().len() != group_ids.len()
        {
            return Err(VaultError::InvalidEntry);
        }
        for group_id in &group_ids {
            let folder_type: Option<String> = self
                .connection
                .query_row(
                    "SELECT folder_type FROM local_groups WHERE id = ?1",
                    [group_id],
                    |row| row.get(0),
                )
                .optional()?;
            if !folder_type
                .is_some_and(|folder_type| folder_type.is_empty() || folder_type == entry_type)
            {
                return Err(VaultError::InvalidEntry);
            }
        }
        // "Linked code", as on Android (`VaultDatabase.saveEntry`): only a login carries one, and it
        // has to name an authenticator this vault still holds, so a saved link is never dangling.
        let linked = entry["linkedAuthenticatorId"].as_str().unwrap_or_default();
        if !linked.is_empty()
            && !(entry_type == "PASSWORD"
                && self.connection.query_row(
                    "SELECT EXISTS(SELECT 1 FROM local_entries WHERE id = ?1 AND type = 'AUTHENTICATOR')",
                    [linked],
                    |row| row.get::<_, bool>(0),
                )?)
        {
            return Err(VaultError::LinkedCodeNotFound);
        }
        let json = serde_json::to_string(&entry)?;
        let payload = serde_json::json!({"entry": entry, "groupIds": group_ids});
        let history_entry = entry.clone();
        self.write_change("entry", &id, ChangeKind::Upsert, payload, |transaction| {
            crate::local_recovery::note_local_entry_write(transaction, &id, &history_entry, now)?;
            transaction.execute(
                "INSERT INTO local_entries (id, type, data_json, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET type = excluded.type, data_json = excluded.data_json, updated_at = excluded.updated_at",
                params![id, entry_type, json, now],
            )?;
            transaction.execute("DELETE FROM entry_groups WHERE entry_id = ?1", [&id])?;
            for group_id in &group_ids {
                transaction.execute("INSERT INTO entry_groups (entry_id, group_id) VALUES (?1, ?2)", params![id, group_id])?;
            }
            Ok(())
        })?;
        entry["groupIds"] = serde_json::to_value(group_ids)?;
        Ok(entry)
    }

    /// Writes a PIN. Only `pins.rs` calls this, which checks what was typed; [`Self::save_entry`] refuses one.
    pub(crate) fn save_pin_entry(&mut self, draft: serde_json::Value) -> Result<serde_json::Value, VaultError> {
        self.save_entry_checked(draft, SaveKind::Edit)
    }

    /// The Android entry type of a non-note item, for display-safe activity messages.
    pub fn entry_type(&self, id: &str) -> Result<Option<String>, VaultError> {
        Ok(self
            .connection
            .query_row("SELECT type FROM local_entries WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?)
    }

    /// What an authenticator import would do with each account (authenticator_import.rs).
    pub fn review_authenticator_import(
        &self,
        collected: &crate::authenticator_import::Collected,
    ) -> Result<crate::authenticator_import::Review, VaultError> {
        let saved = self.list_entries()?.iter().filter_map(crate::authenticator_import::Saved::from_entry).collect();
        Ok(crate::authenticator_import::review(collected, saved))
    }

    /// Android `importAuthenticatorAccounts`: each new account becomes a code, an ordinary change
    /// that syncs. Codes already saved with the same setup key are left alone, and an account whose
    /// name matches a saved code with another setup key is skipped as a conflict. The statuses are
    /// worked out again here, against the codes saved now.
    pub fn import_authenticators(
        &mut self,
        collected: &crate::authenticator_import::Collected,
    ) -> Result<crate::authenticator_import::Summary, VaultError> {
        use crate::authenticator_import::Status;
        let saved = self.list_entries()?.iter().filter_map(crate::authenticator_import::Saved::from_entry).collect();
        let statuses = crate::authenticator_import::statuses(saved, &collected.accounts);
        let mut summary = crate::authenticator_import::Summary { skipped: collected.skipped.len(), ..Default::default() };
        for (account, status) in collected.accounts.iter().zip(statuses) {
            match status {
                Status::New => {
                    let title = if account.issuer.trim().is_empty() { &account.account } else { &account.issuer };
                    self.save_entry(serde_json::json!({
                        "type": "AUTHENTICATOR", "title": title, "primaryValue": account.account,
                        "secondaryValue": account.secret.as_str(), "totpAlgorithm": account.algorithm,
                        "totpDigits": account.digits, "totpPeriod": account.period,
                    }))?;
                    summary.added += 1;
                }
                Status::AlreadySaved => summary.already_saved += 1,
                Status::Conflict => summary.conflicts += 1,
            }
        }
        Ok(summary)
    }

    /// Saves a KeePass import (keepass_import.rs) as ordinary new items, so they sync like items
    /// added by hand. A login that already exists with the same website, username and password is
    /// skipped, also when the file holds it twice. Returns the counts actually saved.
    pub fn import_keepass(&mut self, plan: &crate::keepass_import::Plan) -> Result<crate::keepass_import::Summary, VaultError> {
        fn site(url: &str) -> String {
            let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
            rest.split(['/', '?', '#']).next().unwrap_or_default().to_ascii_lowercase()
        }
        let mut summary = plan.summary();
        summary.logins = 0;
        summary.codes = 0;
        summary.notes = 0;
        let mut known: BTreeSet<(String, String, String)> = self.list_entries()?.iter()
            .filter(|entry| entry["type"] == "PASSWORD")
            .map(|entry| (
                site(entry["tertiaryValue"].as_str().unwrap_or_default()),
                entry["primaryValue"].as_str().unwrap_or_default().to_owned(),
                entry["secondaryValue"].as_str().unwrap_or_default().to_owned(),
            ))
            .collect();
        for login in &plan.logins {
            if login.has_password() && !known.insert((site(&login.url), login.username.clone(), login.password.clone())) {
                summary.duplicates += 1;
                continue;
            }
            let mut linked = String::new();
            if let Some(code) = &login.code {
                let usable = crate::totp::code_at(&code.secret, code.algorithm, code.digits, code.period, 0).is_some();
                let saved = usable.then(|| self.save_entry(serde_json::json!({
                    "type": "AUTHENTICATOR", "title": login.title, "primaryValue": login.username,
                    "secondaryValue": code.secret, "totpAlgorithm": code.algorithm,
                    "totpDigits": code.digits, "totpPeriod": code.period, "tags": login.tags,
                })));
                match saved {
                    Some(Ok(entry)) => {
                        linked = entry["id"].as_str().unwrap_or_default().to_owned();
                        summary.codes += 1;
                    }
                    _ => summary.codes_skipped += 1,
                }
            }
            if login.has_password() {
                self.save_entry(serde_json::json!({
                    "type": "PASSWORD", "title": login.title, "primaryValue": login.username,
                    "secondaryValue": login.password, "tertiaryValue": login.url, "notes": login.notes,
                    "tags": login.tags, "linkedAuthenticatorId": linked,
                }))?;
                summary.logins += 1;
            } else if login.code.is_none() {
                self.save_note(None, &login.title, &login.note_body(), None)?;
                summary.notes += 1;
            }
        }
        Ok(summary)
    }

    /// What a password import would do with each login and card of an export (password_import.rs).
    pub fn review_password_import(
        &self,
        rows: usize,
        export: &crate::password_import::Export,
    ) -> Result<crate::password_import::Review, VaultError> {
        crate::password_import::review_in(self, rows, export)
    }

    /// Saves a reviewed password import as Android's `importLogins` does, with the codes, cards,
    /// tags and linked websites it carries (`password_import::save`). Each item is an ordinary
    /// change that syncs. Nothing is saved when the file or the saved logins it matches changed
    /// since the review.
    pub fn import_passwords(
        &mut self,
        rows: usize,
        export: &crate::password_import::Export,
        choices: &crate::password_import::Choices,
    ) -> Result<crate::password_import::Summary, VaultError> {
        crate::password_import::save(self, rows, export, choices)
    }

    // Previous passwords (synced, password_history_sync.rs) and Recently deleted (this PC only):
    // local_recovery.rs.

    pub fn previous_passwords(&self, entry_id: &str) -> Result<Vec<crate::local_recovery::PreviousPassword>, VaultError> {
        Ok(crate::local_recovery::previous_passwords(&self.connection, entry_id)?)
    }

    pub fn clear_previous_passwords(&self, entry_id: &str) -> Result<(), VaultError> {
        Ok(crate::local_recovery::clear_previous_passwords(&self.connection, entry_id)?)
    }

    /// Sets of logins whose saved fields and folders match exactly, as on Android
    /// (`exactPasswordDuplicateGroups`). Only ids leave the vault: the review in the app draws
    /// each copy from the item list it already holds.
    pub fn exact_password_duplicates(
        &self,
    ) -> Result<Vec<crate::duplicates::DuplicateSet>, VaultError> {
        let entries = self.list_entries()?;
        Ok(crate::duplicates::duplicate_sets(
            &entries,
            &self.entries_with_photos()?,
        ))
    }

    /// Every entry with a photo, counting one whose picture has not arrived from a paired device
    /// yet, so a login with an attachment is never offered for deletion.
    fn entries_with_photos(&self) -> Result<BTreeSet<String>, VaultError> {
        let mut statement = self.connection.prepare(
            "SELECT entry_id FROM local_entry_photos
             UNION SELECT owner_entity_id FROM sync_attachment_manifests WHERE owner_entity_type = 'entry'",
        )?;
        let ids = statement.query_map([], |row| row.get::<_, String>(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// Deletes the copies the user picked. The sets are worked out again here, so a review made
    /// before an edit or a sync arrived can only delete a copy that is still an exact duplicate;
    /// anything else refuses the whole request. Each copy goes through the usual delete, so it
    /// lands in Recently deleted and the paired devices are told.
    pub fn delete_exact_password_duplicates(
        &mut self,
        ids: &[String],
    ) -> Result<usize, VaultError> {
        let chosen: BTreeSet<&String> = ids.iter().collect();
        if chosen.is_empty() {
            return Ok(0);
        }
        // Each copy that may go, with the login that stays.
        let removable: BTreeMap<String, String> = self
            .exact_password_duplicates()?
            .into_iter()
            .flat_map(|set| {
                let keep = set.keep;
                set.remove.into_iter().map(move |id| (id, keep.clone())).collect::<Vec<_>>()
            })
            .collect();
        if !chosen.iter().all(|id| removable.contains_key(*id)) {
            return Err(VaultError::DuplicatesChanged);
        }
        for id in &chosen {
            // Its PINs go on with the login that stays.
            if let Some(keep) = removable.get(*id) {
                crate::pins::move_links(self, id, keep)?;
            }
            self.delete_entry(id)?;
        }
        Ok(chosen.len())
    }

    pub fn trashed_items(&self) -> Result<Vec<crate::local_recovery::TrashedItem>, VaultError> {
        self.cover_trash(crate::local_recovery::trashed_items(&self.connection)?)
    }

    /// Restores a trashed item as a new item (new ID), which syncs like any new item. It goes back
    /// into the folders that still exist and still take its type, and keeps its previous passwords.
    /// A passkey comes back under its own credential ID instead (`passkey_trash.rs`).
    /// Returns `{kind, id, type}` of the new item.
    pub fn restore_trashed(&mut self, trash_id: &str) -> Result<serde_json::Value, VaultError> {
        let (item_id, kind, data, group_ids) = crate::local_recovery::trashed(&self.connection, trash_id)?
            .ok_or(VaultError::EntryNotFound)?;
        if kind == crate::passkey_trash::KIND {
            return crate::passkey_trash::restore(self, trash_id, &item_id, data);
        }
        let item_type = if kind == "note" { "NOTE" } else { data["type"].as_str().ok_or(VaultError::InvalidEntry)? }.to_owned();
        let folders: BTreeMap<String, String> = self.list_groups()?.into_iter().map(|group| (group.id, group.folder_type)).collect();
        let group_ids: Vec<String> = group_ids.into_iter()
            .filter(|id| folders.get(id).is_some_and(|folder_type| folder_type.is_empty() || *folder_type == item_type))
            .collect();
        let restored_id = if kind == "note" {
            let title = data["title"].as_str().ok_or(VaultError::InvalidNote)?;
            let body = data["body"].as_str().ok_or(VaultError::InvalidNote)?;
            let marks = NoteMarks { locked: data[crate::lock_code::MARK_FIELD] == crate::lock_code::MARK, ..NoteMarks::default() };
            self.save_marked_note(None, title, body, None, Some(group_ids), marks)?.id
        } else {
            let mut draft = data.as_object().cloned().ok_or(VaultError::InvalidEntry)?;
            draft.remove("id");
            draft.insert("groupIds".to_owned(), serde_json::to_value(&group_ids)?);
            let entry = self.save_entry_checked(serde_json::Value::Object(draft), SaveKind::Restored)?;
            let new_id = entry["id"].as_str().ok_or(VaultError::InvalidEntry)?.to_owned();
            crate::local_recovery::move_history(&self.connection, &item_id, &new_id)?;
            new_id
        };
        // The PINs linked to the deleted card or login follow it to its new ID, unless the item itself is still
        // here (a copy a join kept). The item is back either way: a PIN that couldn't follow stays, by its own name.
        // Before its copy in Recently deleted goes: an app that stops here can restore it once more.
        if matches!(self.entry_type(&item_id), Ok(None))
            && let Err(error) = crate::pins::move_links(self, &item_id, &restored_id)
        {
            crate::activity::diagnostic(crate::activity::Category::Items, "Could not link the PINs of a restored item", &error);
        }
        self.connection.execute("DELETE FROM local_trash WHERE id = ?1", [trash_id])?;
        Ok(serde_json::json!({"kind": kind, "id": restored_id, "type": item_type}))
    }

    pub fn forget_trashed(&self, trash_id: &str) -> Result<(), VaultError> {
        if crate::local_recovery::forget(&self.connection, trash_id)? { Ok(()) } else { Err(VaultError::EntryNotFound) }
    }

    pub fn empty_trash(&self) -> Result<(), VaultError> {
        Ok(crate::local_recovery::empty(&self.connection)?)
    }

    pub fn delete_entry(&mut self, id: &str) -> Result<(), VaultError> {
        self.connection
            .query_row(
                "SELECT 1 FROM local_entries WHERE id = ?1",
                [id],
                |_| Ok(()),
            )
            .optional()?
            .ok_or(VaultError::EntryNotFound)?;
        self.require_open(id)?;
        // Published photos get their own delete changes (tombstones), like Android's per-photo
        // delete, so a late photo upload from another device cannot bring one back.
        let published: Vec<String> = self
            .connection
            .prepare(
                "SELECT p.id FROM local_entry_photos p JOIN vault_records r
                   ON r.entity_type = 'photo' AND r.entity_id = p.id WHERE p.entry_id = ?1 ORDER BY p.id",
            )?
            .query_map([id], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for photo_id in published {
            self.delete_photo(&photo_id, true)?;
        }
        self.write_change(
            "entry",
            id,
            ChangeKind::Delete,
            serde_json::json!({"deleted": true}),
            |transaction| {
                crate::local_recovery::keep_deleted(transaction, id, now_millis().unwrap_or_default(), false)?;
                // L6: logins linked to a deleted authenticator lose the link, as on Android.
                crate::incoming_apply::clear_authenticator_links(transaction, id)?;
                transaction.execute("DELETE FROM local_entries WHERE id = ?1", [id])?;
                transaction.execute("DELETE FROM local_entry_photos WHERE entry_id = ?1", [id])?;
                transaction.execute("DELETE FROM sync_attachment_manifests WHERE owner_entity_id = ?1", [id])?;
                transaction.execute("DELETE FROM entry_groups WHERE entry_id = ?1", [id])?;
                Ok(())
            },
        )?;
        self.lock_gate.leave(id);
        Ok(())
    }

    fn backfill_independent_history(&mut self) -> Result<(), VaultError> {
        let enrolled: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_group_state)",
            [],
            |row| row.get(0),
        )?;
        if enrolled {
            return Ok(());
        }
        // The history is written from the folders as they are now.
        let _ = crate::item_types::convert_card_folders(&self.connection);
        for group in self.list_groups()? {
            if ChangeStore::record(&self.connection, "group", &group.id)?.is_none() {
                let id = group.id.clone();
                self.write_change(
                    "group",
                    &id,
                    ChangeKind::Upsert,
                    serde_json::json!({"group": group}),
                    |_| Ok(()),
                )?;
            }
        }
        // Whole, not as the lists have them: this is what the next group gets.
        for note in self.stored_notes(None)? {
            if ChangeStore::record(&self.connection, "entry", &note.id)?.is_none() {
                self.write_note_change(&note, ChangeKind::Upsert, |_| Ok(()))?;
            }
        }
        // PINs too: what isn't in this PC's history would never reach the next device it pairs with.
        for mut entry in self.stored_entries("SELECT data_json FROM local_entries ORDER BY updated_at DESC, id")? {
            let id = entry["id"]
                .as_str()
                .ok_or(VaultError::InvalidEntry)?
                .to_owned();
            if ChangeStore::record(&self.connection, "entry", &id)?.is_none() {
                let group_ids = entry
                    .as_object_mut()
                    .ok_or(VaultError::InvalidEntry)?
                    .remove("groupIds")
                    .ok_or(VaultError::InvalidEntry)?;
                self.write_change(
                    "entry",
                    &id,
                    ChangeKind::Upsert,
                    serde_json::json!({"entry": entry, "groupIds": group_ids}),
                    |_| Ok(()),
                )?;
            }
        }
        let passkeys: Vec<String> = self
            .connection
            .prepare("SELECT data_json FROM local_passkeys ORDER BY id")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for json in passkeys {
            let passkey: VaultPasskey = serde_json::from_str(&json)?;
            if ChangeStore::record(&self.connection, "passkey", &passkey.id)?.is_none() {
                let id = passkey.id.clone();
                self.write_change(
                    "passkey",
                    &id,
                    ChangeKind::Upsert,
                    serde_json::json!({"passkey": passkey}),
                    |_| Ok(()),
                )?;
            }
        }
        Ok(())
    }

    fn write_note_change(
        &mut self,
        note: &LocalNote,
        kind: ChangeKind,
        materialize: impl FnOnce(&Transaction<'_>) -> Result<(), StoreError>,
    ) -> Result<(), VaultError> {
        let payload = if kind == ChangeKind::Upsert {
            let existing: Option<String> = self
                .connection
                .query_row(
                    "SELECT data_json FROM local_note_details WHERE id = ?1",
                    [&note.id],
                    |row| row.get(0),
                )
                .optional()?;
            let mut entry: serde_json::Value = existing
                .map(|value| serde_json::from_str(&value))
                .transpose()?
                .unwrap_or_else(|| note_sync_json(note));
            entry["title"] = note.title.clone().into();
            entry["notes"] = note.body.clone().into();
            entry["fourthValue"] = note.rich.clone().into();
            entry["favorite"] = note.favorite.into();
            entry["tags"] = note.tags.clone().into();
            entry["createdAt"] = note.created_at.into();
            entry["updatedAt"] = note.updated_at.into();
            serde_json::json!({"entry": entry, "groupIds": note.group_ids})
        } else {
            serde_json::json!({"deleted": true})
        };
        let entry_json = if kind == ChangeKind::Upsert {
            Some(serde_json::to_string(&payload["entry"])?)
        } else {
            None
        };
        self.write_change("entry", &note.id, kind, payload, |transaction| {
            materialize(transaction)?;
            if let Some(entry_json) = &entry_json {
                transaction.execute(
                    "INSERT INTO local_note_details (id, data_json) VALUES (?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json",
                    params![note.id, entry_json],
                )?;
            } else {
                transaction.execute("DELETE FROM local_note_details WHERE id = ?1", [&note.id])?;
            }
            Ok(())
        })
    }

    fn write_change(
        &mut self,
        entity_type: &str,
        entity_id: &str,
        kind: ChangeKind,
        payload_json: serde_json::Value,
        materialize: impl FnOnce(&Transaction<'_>) -> Result<(), StoreError>,
    ) -> Result<(), VaultError> {
        self.write_change_at(entity_type, entity_id, kind, payload_json, None, materialize)
    }

    /// `write_change` with the record version given (`None`: the current one, counted once more here).
    fn write_change_at(
        &mut self,
        entity_type: &str,
        entity_id: &str,
        kind: ChangeKind,
        payload_json: serde_json::Value,
        version: Option<RecordVersion>,
        materialize: impl FnOnce(&Transaction<'_>) -> Result<(), StoreError>,
    ) -> Result<(), VaultError> {
        let change = self.prepare_change(entity_type, entity_id, kind, payload_json, version)?;
        if change.operation.kind == ChangeKind::Upsert {
            ChangeStore::save_record_and_operation_with(
                &mut self.connection,
                &change.record()?,
                &change.operation,
                &change.identity,
                materialize,
            )?;
        } else {
            ChangeStore::delete_record_and_operation_with(
                &mut self.connection,
                &change.operation,
                &change.identity,
                materialize,
            )?;
        }
        Ok(())
    }

    /// The next signed change of this PC, not stored yet. It follows the last one the connection sees, so inside
    /// a transaction each change has to be stored before the next is made.
    fn prepare_change(
        &self,
        entity_type: &str,
        entity_id: &str,
        kind: ChangeKind,
        payload_json: serde_json::Value,
        version: Option<RecordVersion>,
    ) -> Result<PreparedChange, VaultError> {
        if !self.identity_store.exists() && ChangeStore::operation_count(&self.connection)? > 0 {
            return Err(VaultError::MissingDeviceIdentity);
        }
        let identity = self.identity_store.get_or_create()?;
        let vault_id: String = self.connection.query_row(
            "SELECT vault_id FROM local_sync_settings WHERE id = 1",
            [],
            |row| row.get(0),
        )?;
        let enrolled_key: Option<Vec<u8>> = self
            .connection
            .query_row(
                "SELECT content_key FROM sync_group_state WHERE vault_id = ?1",
                [&vault_id],
                |row| row.get(0),
            )
            .optional()?;
        let content_key = match enrolled_key {
            Some(key) => Zeroizing::new(key.try_into().map_err(|_| VaultError::InvalidVaultKey)?),
            None => {
                let enrolled: bool = self.connection.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sync_membership_events)",
                    [],
                    |row| row.get(0),
                )?;
                if enrolled {
                    return Err(VaultError::InvalidVaultKey);
                }
                Zeroizing::new(self.key)
            }
        };
        let head: Option<(i64, String)> = self.connection.query_row(
            "SELECT sequence, hash FROM sync_device_heads WHERE vault_id = ?1 AND device_id = ?2",
            params![vault_id, identity.device_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        let (sequence, previous_hash) = head
            .map(|(sequence, hash)| (sequence as u64 + 1, hash))
            .unwrap_or((1, GENESIS_HASH.to_owned()));
        let current = ChangeStore::record(&self.connection, entity_type, entity_id)?;
        if kind == ChangeKind::Delete && current.is_none() {
            return Err(VaultError::MissingNoteChange);
        }
        let base_revision = current.as_ref().map_or(0, |record| record.revision);
        // A passkey saved again after its delete (restored from Recently deleted) counts on from
        // the tombstone's version, so the restore dominates the delete everywhere (`passkey_trash.rs`).
        let deleted = match &current {
            None if kind == ChangeKind::Upsert => crate::passkey_trash::deleted_version(&self.connection, entity_type, entity_id)?,
            _ => None,
        };
        let version = match version {
            Some(version) => version,
            None => {
                let mut counters: BTreeMap<String, u64> = current
                    .as_ref()
                    .map(|record| record.record_version_json.as_str())
                    .or(deleted.as_deref())
                    .map(serde_json::from_str::<RecordVersion>)
                    .transpose()?
                    .unwrap_or_default()
                    .counters()
                    .clone();
                *counters.entry(identity.device_id.clone()).or_default() += 1;
                RecordVersion::new(counters)
            }
        };
        let mutation_id = Uuid::new_v4().to_string();
        let plaintext = serde_json::to_vec(&payload_json)?;
        let encrypted = payload::encrypt_in(
            &self.connection,
            &*content_key,
            entity_type,
            &vault_id,
            &mutation_id,
            entity_id,
            &plaintext,
        )?;
        let occurred_at_utc = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .map_err(|_| VaultError::Clock)?;
        let operation = ChangeRecord::create_signed_with(
            &vault_id,
            &identity.device_id,
            sequence,
            previous_hash,
            mutation_id,
            entity_type,
            entity_id,
            kind,
            base_revision,
            version,
            occurred_at_utc,
            encrypted.ciphertext,
            encrypted.nonce,
            |message| self.identity_store.sign(message),
        )?;
        Ok(PreparedChange { operation, identity })
    }
}

/// A signed change of this PC and the identity that signed it (`UnlockedVault::prepare_change`).
struct PreparedChange {
    operation: ChangeRecord,
    identity: DeviceIdentity,
}

impl PreparedChange {
    /// The record an upsert leaves.
    fn record(&self) -> Result<StoredVaultRecord, VaultError> {
        Ok(StoredVaultRecord {
            entity_type: self.operation.entity_type.clone(),
            entity_id: self.operation.entity_id.clone(),
            payload_ciphertext: self.operation.payload_ciphertext.clone(),
            revision: self.operation.base_revision + 1,
            record_version_json: serde_json::to_string(&self.operation.record_version)?,
        })
    }
}

/// A photo's image from the app: an allowed type, at most 10 MB, and bytes that start like that type.
fn decode_photo(mime_type: &str, encoded: &str) -> Result<Vec<u8>, VaultError> {
    if !matches!(mime_type, "image/jpeg" | "image/png" | "image/webp" | "image/gif") || encoded.len() > 14_000_000 {
        return Err(VaultError::InvalidPhoto);
    }
    let data = URL_SAFE_NO_PAD
        .decode(encoded)
        .or_else(|_| base64::engine::general_purpose::STANDARD.decode(encoded))?;
    if data.is_empty() || data.len() > 10_000_000 {
        return Err(VaultError::InvalidPhoto);
    }
    let valid_image = match mime_type {
        "image/jpeg" => data.starts_with(&[0xff, 0xd8, 0xff]),
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
        "image/gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
        _ => false,
    };
    if !valid_image {
        return Err(VaultError::InvalidPhoto);
    }
    Ok(data)
}

/// Android `LocalPhotoChangeWriter` payload for a photo upsert.
fn photo_payload(id: &str, entry_id: &str, is_cover: bool, added_at: i64, hash: &str, size: u64, epoch: u64) -> serde_json::Value {
    let mut payload = serde_json::json!({"photo": {
        "id": id, "entryId": entry_id, "isCover": is_cover, "addedAt": added_at,
        "blobHash": hash, "blobSize": size
    }});
    // Epoch 1 photos say nothing, as before.
    if epoch > 1 {
        payload["photo"]["keyEpoch"] = epoch.into();
    }
    payload
}

fn insert_manifest(transaction: &Transaction<'_>, photo_id: &str, entry_id: &str, hash: &str, size: u64) -> Result<(), StoreError> {
    transaction.execute(
        "INSERT INTO sync_attachment_manifests (attachment_id, owner_entity_type, owner_entity_id,
             encrypted_file_name, ciphertext_hash, size_bytes, key_epoch)
         VALUES (?1, 'entry', ?2, ?3, ?3, ?4, 1)
         ON CONFLICT(attachment_id) DO UPDATE SET owner_entity_id = excluded.owner_entity_id,
             encrypted_file_name = excluded.encrypted_file_name,
             ciphertext_hash = excluded.ciphertext_hash, size_bytes = excluded.size_bytes",
        params![photo_id, entry_id, hash, size as i64],
    )?;
    Ok(())
}

impl LocalNote {
    /// The note with what its stored entry JSON holds beyond the text: formatting (`fourthValue`), Pin
    /// (`favorite`) and `tags`. A missing or unreadable value stays as it was.
    fn with_details(mut self, details: Option<&str>) -> Self {
        let Some(entry) = details.and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok()) else {
            return self;
        };
        if let Some(rich) = entry.get("fourthValue").and_then(|value| value.as_str()) {
            self.rich = rich.to_owned();
        }
        if let Some(favorite) = entry.get("favorite").and_then(|value| value.as_bool()) {
            self.favorite = favorite;
        }
        if let Some(tags) = entry.get("tags").and_then(|value| value.as_str()) {
            self.tags = tags.to_owned();
        }
        self.locked = entry.get(crate::lock_code::MARK_FIELD).and_then(|value| value.as_str()) == Some(crate::lock_code::MARK);
        self
    }
}

/// A note's formatting from its stored entry JSON (`fourthValue`), or "" when it has none.
fn rich_from_details(details: Option<&str>) -> String {
    details
        .and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok())
        .and_then(|entry| entry.get("fourthValue").and_then(|value| value.as_str()).map(str::to_owned))
        .unwrap_or_default()
}

pub(crate) fn note_sync_json(note: &LocalNote) -> serde_json::Value {
    serde_json::json!({
        "id": note.id, "type": "NOTE", "title": note.title,
        "primaryValue": "", "secondaryValue": "", "tertiaryValue": "", "fourthValue": note.rich,
        "cardKind": "CREDIT", "network": if note.locked { crate::lock_code::MARK } else { "" }, "totpAlgorithm": "SHA1", "totpDigits": 6,
        "totpPeriod": 30, "linkedApps": "", "autofillSignatures": "", "autofillOrigins": "",
        "linkedAuthenticatorId": "", "notes": note.body, "color": 0xFF08704A_u64,
        "tags": note.tags, "favorite": note.favorite, "lastOpenedAt": 0, "sortOrder": note.created_at,
        "createdAt": note.created_at, "updatedAt": note.updated_at
    })
}

/// Android's device name rule (`LocalDeviceNameChangeWriter`, `IncomingEntryChangeApplier`): not
/// blank, at most 40 UTF-16 units as Kotlin counts `String.length`, no control characters.
pub(crate) fn valid_device_name(name: &str) -> bool {
    !name.trim().is_empty() && name.encode_utf16().count() <= 40 && !name.chars().any(char::is_control)
}

fn now_millis() -> Result<i64, VaultError> {
    Ok(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| VaultError::Clock)?
        .as_millis() as i64)
}

fn default_entry(id: &str, now: i64) -> serde_json::Value {
    serde_json::json!({
        "id": id, "type": "", "title": "", "primaryValue": "", "secondaryValue": "",
        "tertiaryValue": "", "fourthValue": "", "cardKind": "CREDIT", "network": "",
        "totpAlgorithm": "SHA1", "totpDigits": 6, "totpPeriod": 30,
        "linkedApps": "", "autofillSignatures": "", "autofillOrigins": "",
        "linkedAuthenticatorId": "", "notes": "", "color": 0xFF08704A_u64,
        "tags": "", "favorite": false, "lastOpenedAt": 0, "sortOrder": now,
        "createdAt": now, "updatedAt": now
    })
}

/// `secret_may_be_blank`: a copy made with Duplicate leaves out the password, card number or
/// answer, as on Android, and the copy's secret is entered later. Every other save needs it.
fn validate_entry(entry: &serde_json::Value, secret_may_be_blank: bool) -> Result<(), VaultError> {
    let entry_type = entry["type"].as_str().ok_or(VaultError::InvalidEntry)?;
    // PASS: an other card (WALL-1). PIN: a PIN (`pins.rs`). Only a device whose whole group reads it offers adding one.
    if !matches!(
        entry_type,
        "CARD" | "PASSWORD" | "QUESTION" | "AUTHENTICATOR" | "AUTOFILL" | "PASS" | "PIN"
    ) {
        return Err(VaultError::InvalidEntry);
    }
    for field in [
        "id",
        "title",
        "primaryValue",
        "secondaryValue",
        "tertiaryValue",
        "fourthValue",
        "cardKind",
        "network",
        "totpAlgorithm",
        "linkedApps",
        "autofillSignatures",
        "autofillOrigins",
        "linkedAuthenticatorId",
        "notes",
        "tags",
    ] {
        if entry[field].as_str().is_none() {
            return Err(VaultError::InvalidEntry);
        }
    }
    let title = entry["title"].as_str().ok_or(VaultError::InvalidEntry)?;
    if title.trim().is_empty() || title.len() > crate::item_copy::MAX_KEPT_NAME_BYTES {
        return Err(VaultError::InvalidEntry);
    }
    if !matches!(entry["cardKind"].as_str(), Some("CREDIT" | "DEBIT"))
        || !matches!(
            entry["totpAlgorithm"].as_str(),
            Some("SHA1" | "SHA256" | "SHA512")
        )
        || !matches!(entry["totpDigits"].as_u64(), Some(6..=8))
        || !matches!(entry["totpPeriod"].as_u64(), Some(1..=300))
        || entry["favorite"].as_bool().is_none()
        || entry["color"].as_u64().is_none()
        || entry["lastOpenedAt"].as_i64().is_none()
        || entry["sortOrder"].as_i64().is_none()
        || entry["createdAt"].as_i64().is_none()
        || entry["updatedAt"].as_i64().is_none()
    {
        return Err(VaultError::InvalidEntry);
    }
    let primary = entry["primaryValue"]
        .as_str()
        .ok_or(VaultError::InvalidEntry)?;
    let secondary = entry["secondaryValue"]
        .as_str()
        .ok_or(VaultError::InvalidEntry)?;
    let required = match entry_type {
        "CARD" => secret_may_be_blank || !primary.trim().is_empty(),
        "PASSWORD" => secret_may_be_blank || !secondary.trim().is_empty(),
        "AUTHENTICATOR" => !secondary.trim().is_empty(),
        // An other card needs only its name; the number and barcode are optional.
        "PASS" => true,
        // What a new PIN may be is checked where one is typed (`pins::save`). One that another device or a
        // backup brought is never refused, whatever it holds: it can be renamed, linked and restored.
        "PIN" => true,
        "QUESTION" => !primary.trim().is_empty() && (secret_may_be_blank || !secondary.trim().is_empty()),
        "AUTOFILL" => serde_json::from_str::<serde_json::Value>(primary)
            .ok()
            .and_then(|profile| profile.as_object().cloned())
            .is_some_and(|profile| {
                [
                    "name",
                    "email",
                    "phone",
                    "address1",
                    "address2",
                    "unit",
                    "city",
                    "state",
                    "postalCode",
                    "country",
                    "birthDate",
                ]
                .iter()
                .any(|field| {
                    profile
                        .get(*field)
                        .and_then(serde_json::Value::as_str)
                        .is_some_and(|value| !value.trim().is_empty())
                })
            }),
        _ => false,
    };
    if !required {
        return Err(VaultError::InvalidEntry);
    }
    Ok(())
}

fn initialize_notes(connection: &Connection) -> Result<(), VaultError> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_notes (
            id TEXT NOT NULL PRIMARY KEY,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_entries (
            id TEXT NOT NULL PRIMARY KEY,
            type TEXT NOT NULL,
            data_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_note_details (
            id TEXT NOT NULL PRIMARY KEY,
            data_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_entry_photos (
            id TEXT NOT NULL PRIMARY KEY,
            entry_id TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            data BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_groups (
            id TEXT NOT NULL PRIMARY KEY,
            name TEXT NOT NULL,
            notes TEXT NOT NULL,
            folder_type TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS entry_groups (
            entry_id TEXT NOT NULL,
            group_id TEXT NOT NULL REFERENCES local_groups(id) ON DELETE CASCADE,
            PRIMARY KEY (entry_id, group_id)
        );
        CREATE TABLE IF NOT EXISTS local_passkeys (
            id TEXT NOT NULL PRIMARY KEY,
            rp_id TEXT NOT NULL,
            data_json TEXT NOT NULL
        );",
    )?;
    crate::local_recovery::initialize(connection)?;
    crate::passkey_requests::initialize(connection)?;
    crate::site_icons::initialize(connection)?;
    crate::sign_ins::initialize(connection)?;
    crate::cover_thumbs::initialize(connection)?;
    locked_items::initialize(connection)?;
    migrate_local_schema(connection)
}

/// Local schema version in SQLite's `user_version`. Version 1 adds Android's photo cover flag
/// and timestamp so pairing imports keep them. Migrations only add columns with defaults, so
/// an older vault opens unchanged and an older build still reads the tables it knows.
pub(crate) const LOCAL_SCHEMA_VERSION: i64 = 1;

fn migrate_local_schema(connection: &Connection) -> Result<(), VaultError> {
    let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version >= LOCAL_SCHEMA_VERSION {
        return Ok(());
    }
    let columns: BTreeSet<String> = connection
        .prepare("SELECT name FROM pragma_table_info('local_entry_photos')")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let transaction = connection.unchecked_transaction()?;
    if !columns.contains("is_cover") {
        transaction.execute_batch(
            "ALTER TABLE local_entry_photos ADD COLUMN is_cover INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    if !columns.contains("added_at") {
        transaction.execute_batch(
            "ALTER TABLE local_entry_photos ADD COLUMN added_at INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    transaction.execute_batch(&format!("PRAGMA user_version = {LOCAL_SCHEMA_VERSION};"))?;
    transaction.commit()?;
    Ok(())
}

fn initialize_local_sync_settings(connection: &Connection) -> Result<(), VaultError> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_sync_settings (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            vault_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_group_state (
            vault_id TEXT NOT NULL PRIMARY KEY,
            content_key BLOB NOT NULL CHECK (length(content_key) = 32),
            transport_secret BLOB NOT NULL CHECK (length(transport_secret) = 32)
        );
        CREATE TABLE IF NOT EXISTS sync_membership_events (
            vault_id TEXT NOT NULL,
            sequence INTEGER NOT NULL,
            event_json TEXT NOT NULL,
            PRIMARY KEY (vault_id, sequence)
        );
        CREATE TABLE IF NOT EXISTS local_membership_notices (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            removed_by TEXT NOT NULL DEFAULT '',
            removed_at INTEGER NOT NULL DEFAULT 0,
            leave_request TEXT NOT NULL DEFAULT '',
            leave_signature TEXT NOT NULL DEFAULT '',
            leave_secret BLOB,
            leave_address TEXT NOT NULL DEFAULT '',
            leave_attempted_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS sync_memberships (
            vault_id TEXT NOT NULL,
            device_id TEXT NOT NULL,
            member_json TEXT NOT NULL,
            PRIMARY KEY (vault_id, device_id)
        );
        CREATE TABLE IF NOT EXISTS local_sync_schedule_seen (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            vault_id TEXT NOT NULL,
            every_windows INTEGER NOT NULL
        );",
    )?;
    // Builds of the `sync-schedule-v1` draft kept the value last seen in `local_sync_schedule`, the
    // table of this PC's own check intervals (`lan_sync::schedule`). Whichever was created first
    // broke the other; that copy is only a cache, so it goes, and the check intervals start over.
    let draft_table: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info('local_sync_schedule') WHERE name = 'every_windows')",
        [],
        |row| row.get(0),
    )?;
    if draft_table {
        connection.execute_batch("DROP TABLE local_sync_schedule;")?;
    }
    connection.execute(
        "INSERT OR IGNORE INTO local_sync_settings (id, vault_id) VALUES (1, ?1)",
        [Uuid::new_v4().to_string()],
    )?;
    Ok(())
}

/// Protocol `master-password-v1` (`master_password.rs`): every paired device keeps the managing
/// phone's master password. This PC never manages, so it only reads the phone's checks and writes
/// its own switches.
impl UnlockedVault {
    /// The phone's check this PC still has to switch to, as last read. While it is set, sync waits:
    /// no pass runs and this PC is not offered on Wi-Fi.
    pub fn master_password_switch(&self) -> Option<&crate::master_password::PendingSwitch> {
        self.master_password_switch.as_ref()
    }

    /// Reads the switch again from the stored changes and the membership, and keeps the check it
    /// asks for (`held_master_password_check`). On an error the last answer stays, so a sync that
    /// waits keeps waiting.
    pub fn refresh_master_password(&mut self) -> Result<(), VaultError> {
        let switch = self.read_master_password_switch()?;
        self.connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS local_master_password_switch (
                id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
                vault_id TEXT NOT NULL,
                check_hash TEXT NOT NULL
            );",
        )?;
        match &switch {
            Some(pending) => self.connection.execute(
                "INSERT OR REPLACE INTO local_master_password_switch (id, vault_id, check_hash) VALUES (1, ?1, ?2)",
                params![pending.vault_id, pending.current.hash],
            )?,
            None => self.connection.execute("DELETE FROM local_master_password_switch", [])?,
        };
        self.master_password_switch = switch;
        Ok(())
    }

    /// The change hash of the check this PC was last asked to switch to in `vault_id`: it stays
    /// asked for while the managing phone has no check of its own yet (`current_or_held`).
    fn held_master_password_check(&self, vault_id: &str) -> Result<Option<String>, VaultError> {
        let exists: bool = self.connection.query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_master_password_switch')",
            [],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(None);
        }
        Ok(self
            .connection
            .query_row(
                "SELECT check_hash FROM local_master_password_switch WHERE id = 1 AND vault_id = ?1",
                [vault_id],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// The current check (`master_password::current_or_held`) when this PC is an active member that
    /// has not switched to it and was added before it. Checks come only from changes this PC applied,
    /// which verified their author's signature and chain, and only the managing phone's count: a
    /// check from any other device, a former managing phone's included, is ignored there.
    fn read_master_password_switch(&self) -> Result<Option<crate::master_password::PendingSwitch>, VaultError> {
        use crate::master_password as rules;
        if !self.is_enrolled()? {
            return Ok(None);
        }
        let Some(local) = self.local_device_id() else { return Ok(None) };
        let Some(key) = self.sync_content_key()? else { return Ok(None) };
        let events = self.membership_events()?;
        // A membership that doesn't verify syncs nothing either; a removed PC leaves the group.
        let Ok(verified) = crate::membership::verify(&events) else { return Ok(None) };
        if !verified.members.get(&local).is_some_and(|member| member.active) {
            return Ok(None);
        }
        let rows: Vec<(String, String, String, String, String, String, String)> = self
            .connection
            .prepare(
                "SELECT o.device_id, o.entity_id, o.kind, o.mutation_id, o.payload_ciphertext, o.payload_nonce, o.hash
                 FROM sync_operations o LEFT JOIN sync_applied_operations a ON a.mutation_id = o.mutation_id
                 WHERE o.vault_id = ?1 AND o.entity_type = ?2 AND (a.mutation_id IS NOT NULL OR o.device_id = ?3)",
            )?
            .query_map(params![verified.vault_id, rules::ENTITY_TYPE, local], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?))
            })?
            .collect::<Result<_, _>>()?;
        let mut candidates = Vec::new();
        let mut switched: Option<u64> = None;
        for (author, entity_id, kind, mutation_id, ciphertext, nonce, hash) in rows {
            let operation = ChangeRecord::create(
                verified.vault_id.clone(), "", 1, GENESIS_HASH, mutation_id, rules::ENTITY_TYPE, entity_id.clone(),
                ChangeKind::Upsert, 0, RecordVersion::default(), "", ciphertext, nonce, "",
            );
            let Ok(plaintext) = payload::decrypt(&*key, &operation) else { continue };
            let plaintext = Zeroizing::new(plaintext);
            let Ok(value) = serde_json::from_slice::<serde_json::Value>(&plaintext) else { continue };
            match rules::read(&verified.vault_id, &author, &entity_id, kind == "upsert", &value) {
                Some(rules::Record::Check(check)) => {
                    // A device's own check holds its password as much as a switch does.
                    if author == local {
                        switched = switched.max(Some(check.epoch));
                    }
                    candidates.push(rules::Candidate { author, hash, check });
                }
                Some(rules::Record::Switched(epoch)) if author == local => switched = switched.max(Some(epoch)),
                _ => {}
            }
        }
        let steps: Vec<(rules::Step, &str)> = events.iter().map(|event| (membership_step(event.action), event.subject_device_id.as_str())).collect();
        let head = events.len() as u64;
        let held = self.held_master_password_check(&verified.vault_id)?;
        let current = rules::current_or_held(&candidates, head, &verified.manager_device_id, held.as_deref());
        Ok(current
            .filter(|current| !rules::satisfied(&local, current, switched, rules::added_at(&steps, &local)))
            .map(|current| rules::PendingSwitch { vault_id: verified.vault_id.clone(), current }))
    }

    /// Records that this PC's vault now opens with the password of check `epoch`: a signed
    /// `master_password` change under this PC's own device ID, `{"switchedEpoch": E}`. No feature
    /// gate: the phone wrote the check only when every active member announced the feature, and
    /// every device that receives this switch also holds that check.
    pub fn record_master_password_switch(&mut self, epoch: u64) -> Result<(), VaultError> {
        let device_id = self.local_device_id().ok_or(VaultError::NotSharing)?;
        self.write_change(
            crate::master_password::ENTITY_TYPE,
            &device_id,
            ChangeKind::Upsert,
            crate::master_password::switched_payload(epoch),
            |_| Ok(()),
        )?;
        self.refresh_master_password()
    }
}

/// Protocol `sync-schedule-v1` (`sync_schedule.rs`): the managing device chooses how often phones
/// check in on Wi-Fi in the background. This PC dials in every window whatever the value; it shows
/// the value, and writes a new one only while it is the managing device.
impl UnlockedVault {
    /// "Do all my devices support `item_type`" (`item_types.rs`): the names of the other active devices that don't
    /// read it yet. Empty when they all do, or when this PC isn't in a sync group.
    pub fn devices_without_item_type(&self, item_type: &str) -> Result<Vec<String>, VaultError> {
        if !self.is_enrolled()? {
            return Ok(Vec::new());
        }
        let Some(local) = self.local_device_id() else { return Ok(Vec::new()) };
        // A membership that doesn't verify keeps adding closed.
        let Ok(verified) = crate::membership::verify(&self.membership_events()?) else { return Ok(vec!["your other devices".to_owned()]) };
        // A managing phone marked as lost will never be updated, so nothing waits for it. Should it come back on
        // an older version, it sets the new item aside and asks for an update, as for any type it can't read.
        let lost = self.manager_lost()?.then_some(verified.manager_device_id.as_str());
        Ok(crate::item_types::devices_without_in_vault(&self.connection, &verified, &local, item_type)
            .iter()
            .filter(|device| Some(device.as_str()) != lost)
            .map(|device| self.member_name(device).unwrap_or_else(|| "a paired device".to_owned()))
            .collect())
    }

    /// The interval in force and whether this PC may change it. Keeps the value it reads as the one
    /// last seen here, which counts while the managing device has no choice of its own (a transfer).
    /// Writes only when that value changed.
    pub fn sync_schedule(&self) -> Result<crate::sync_schedule::View, VaultError> {
        use crate::sync_schedule as rules;
        let mut view = rules::View { every_windows: rules::DEFAULT_EVERY_WINDOWS, ..Default::default() };
        if !self.is_enrolled()? {
            return Ok(view);
        }
        let (Some(local), Some(key)) = (self.local_device_id(), self.sync_content_key()?) else { return Ok(view) };
        // A membership that doesn't verify syncs nothing either.
        let Ok(verified) = crate::membership::verify(&self.membership_events()?) else { return Ok(view) };
        let last_seen = self.last_seen_sync_schedule(&verified.vault_id)?;
        view.every_windows = last_seen.filter(|every| rules::valid_every(*every)).unwrap_or(rules::DEFAULT_EVERY_WINDOWS);
        if !verified.members.get(&local).is_some_and(|member| member.active) {
            return Ok(view);
        }
        let candidates = self.sync_schedule_candidates(&verified.vault_id, &verified.manager_device_id, &*key)?;
        let manager = Some(verified.manager_device_id.as_str());
        let every = rules::current_every(&candidates, manager, last_seen);
        if rules::current(&candidates, manager).is_some() && last_seen != Some(every) {
            self.connection.execute(
                "INSERT OR REPLACE INTO local_sync_schedule_seen (id, vault_id, every_windows) VALUES (1, ?1, ?2)",
                params![verified.vault_id, every as i64],
            )?;
        }
        view.shared = true;
        view.every_windows = every;
        view.is_manager = verified.manager_device_id == local;
        view.manager_name = if view.is_manager { None } else { self.member_name(&verified.manager_device_id) };
        let others: Vec<&str> = verified.members.values()
            .filter(|member| member.active && member.device_id != local)
            .map(|member| member.device_id.as_str())
            .collect();
        let waiting = rules::devices_without_feature(&others, |device| {
            crate::appearance::peer_features(&self.connection, &verified.vault_id, device)
        });
        view.devices_needing_update = waiting.iter()
            .map(|device| self.member_name(device).unwrap_or_else(|| "A paired device".to_owned()))
            .collect();
        // The same gate as appearance changes: a lone PC writes nothing, so a device on an older
        // build paired later never gets the choice in its pairing snapshot.
        view.can_change = view.is_manager
            && crate::appearance::gate_open_for(&self.connection, &verified, &local, rules::FEATURE);
        Ok(view)
    }

    /// Writes `every_windows` as this managing PC's choice, a signed `sync_schedule` change under the
    /// vault ID. Only while [Self::sync_schedule] says it may change it. The value this PC already
    /// chose writes nothing; a value it only inherited (shown after a transfer, before this PC chose)
    /// is written, so that it becomes this PC's own choice.
    pub fn set_sync_schedule_every(&mut self, every_windows: u64) -> Result<crate::sync_schedule::View, VaultError> {
        use crate::sync_schedule as rules;
        if !rules::valid_every(every_windows) {
            return Err(VaultError::InvalidSyncSchedule);
        }
        let view = self.sync_schedule()?;
        if !view.can_change {
            return Err(VaultError::SyncScheduleLocked);
        }
        let key = self.sync_content_key()?.ok_or(VaultError::NotSharing)?;
        let verified = crate::membership::verify(&self.membership_events()?).map_err(|_| VaultError::NotSharing)?;
        let candidates = self.sync_schedule_candidates(&verified.vault_id, &verified.manager_device_id, &*key)?;
        let previous = rules::current(&candidates, Some(verified.manager_device_id.as_str()));
        if previous.is_some_and(|previous| previous.schedule.every_windows == every_windows) {
            return Ok(view);
        }
        let now = u64::try_from(now_millis()?).map_err(|_| VaultError::Clock)?;
        let schedule = rules::Schedule { every_windows, set_at_ms: rules::next_set_at(now, previous) };
        self.write_change(rules::ENTITY_TYPE, &verified.vault_id, ChangeKind::Upsert, rules::payload(schedule), |_| Ok(()))?;
        self.sync_schedule()
    }

    /// The value this PC last read as current in `vault_id`, if any. The table is created when the
    /// vault opens (`initialize_local_sync_settings`).
    fn last_seen_sync_schedule(&self, vault_id: &str) -> Result<Option<u64>, VaultError> {
        let stored: Option<i64> = self
            .connection
            .query_row("SELECT every_windows FROM local_sync_schedule_seen WHERE id = 1 AND vault_id = ?1", [vault_id], |row| row.get(0))
            .optional()?;
        Ok(stored.and_then(|every| u64::try_from(every).ok()))
    }

    /// `manager`'s valid choices held here ([Self::managers_payloads]).
    fn sync_schedule_candidates(&self, vault_id: &str, manager: &str, key: &[u8]) -> Result<Vec<crate::sync_schedule::Candidate>, VaultError> {
        use crate::sync_schedule as rules;
        Ok(self
            .managers_payloads(rules::ENTITY_TYPE, vault_id, manager, key)?
            .into_iter()
            .filter_map(|change| {
                let value = serde_json::from_slice::<serde_json::Value>(&change.plaintext).ok()?;
                let schedule = rules::read(vault_id, &change.entity_id, change.upsert, &value)?;
                Some(rules::Candidate { author: manager.to_owned(), hash: change.hash, schedule })
            })
            .collect())
    }

    /// `manager`'s changes of `entity_type` held here, decrypted, for a setting of the whole vault that is read from the
    /// history (`sync_schedule.rs`, `lock_code.rs`). A change counts once this PC applied it, which verified
    /// its author's signature and chain, or when it is this PC's own or came in a pairing snapshot
    /// (verified as a whole, and never marked as received). A received change that waits or was set
    /// aside (unreadable, or by a managing phone marked as lost) does not count.
    fn managers_payloads(&self, entity_type: &str, vault_id: &str, manager: &str, key: &[u8]) -> Result<Vec<ManagersChange>, VaultError> {
        let rows: Vec<(String, String, String, String, String, String)> = self
            .connection
            .prepare(
                "SELECT o.entity_id, o.kind, o.mutation_id, o.payload_ciphertext, o.payload_nonce, o.hash
                 FROM sync_operations o
                 WHERE o.vault_id = ?1 AND o.entity_type = ?2 AND o.device_id = ?3
                   AND (EXISTS (SELECT 1 FROM sync_applied_operations a WHERE a.mutation_id = o.mutation_id)
                        OR NOT EXISTS (SELECT 1 FROM sync_received_operations r WHERE r.mutation_id = o.mutation_id))",
            )?
            .query_map(params![vault_id, entity_type, manager], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
            })?
            .collect::<Result<_, _>>()?;
        let mut changes = Vec::new();
        for (entity_id, kind, mutation_id, ciphertext, nonce, hash) in rows {
            let operation = ChangeRecord::create(
                vault_id, "", 1, GENESIS_HASH, mutation_id, entity_type, entity_id.clone(),
                ChangeKind::Upsert, 0, RecordVersion::default(), "", ciphertext, nonce, "",
            );
            let Ok(plaintext) = payload::decrypt(key, &operation) else { continue };
            changes.push(ManagersChange { entity_id, upsert: kind == "upsert", plaintext: Zeroizing::new(plaintext), hash });
        }
        Ok(changes)
    }
}

/// One change of the managing device, decrypted (`UnlockedVault::managers_payloads`).
struct ManagersChange {
    entity_id: String,
    upsert: bool,
    plaintext: Zeroizing<Vec<u8>>,
    hash: String,
}

fn membership_step(action: crate::membership::MembershipAction) -> crate::master_password::Step {
    use crate::{master_password::Step, membership::MembershipAction};
    match action {
        MembershipAction::Genesis => Step::Genesis,
        MembershipAction::Add => Step::Add,
        MembershipAction::Transfer => Step::Transfer,
        _ => Step::Other,
    }
}

impl Drop for UnlockedVault {
    fn drop(&mut self) {
        // Only this vault's claim goes: another unlocked instance keeps its keys (C1).
        if let Ok(vault_id) = self.connection.query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get::<_, String>(0)) {
            self.keyring.release(&vault_id);
        }
        self.key.zeroize();
    }
}

/// `PRAGMA key = "x'<64 hex digits>'";` in one buffer of exact size, so it never reallocates and
/// leaves no copy of the key text behind. The buffer is wiped when it drops.
pub(crate) fn key_statement(key: &[u8; 32]) -> Zeroizing<String> {
    const PREFIX: &str = "PRAGMA key = \"x'";
    const SUFFIX: &str = "'\";";
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut statement = Zeroizing::new(String::with_capacity(PREFIX.len() + 64 + SUFFIX.len()));
    statement.push_str(PREFIX);
    for byte in key {
        statement.push(DIGITS[usize::from(byte >> 4)] as char);
        statement.push(DIGITS[usize::from(byte & 0x0f)] as char);
    }
    statement.push_str(SUFFIX);
    statement
}

fn open_database(path: &Path, key: &[u8; 32], create: bool) -> Result<Connection, VaultError> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
        | if create {
            OpenFlags::SQLITE_OPEN_CREATE
        } else {
            OpenFlags::empty()
        };
    let connection = Connection::open_with_flags(path, flags)?;
    // SQLCipher's raw-key form skips a second password KDF. The random key is
    // wrapped with Argon2id and AES-GCM in the bootstrap file.
    connection.execute_batch(&key_statement(key))?;
    connection.query_row("PRAGMA cipher_version", [], |_| Ok(()))?;
    connection.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))?;
    Ok(connection)
}

/// Argon2id settings that turn the master password into the key that wraps the vault key.
///
/// Memory stays at 64 MiB on every device. The number of passes is timed on the device so that
/// one unlock takes about [`KDF_TARGET`], as KeePassXC does, and it never drops below the
/// 2.2.9 setting. An attacker who copies the vault folder pays the same cost for each guess.
/// The Android app uses the same rules (`PasswordCrypto` in the Android repository).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct KdfParams {
    memory_kib: u32,
    iterations: u32,
    parallelism: u32,
}

/// About one second on the device that saves the file. Tests use the minimum, so that the many
/// test vaults stay fast.
const KDF_TARGET: std::time::Duration =
    std::time::Duration::from_millis(if cfg!(test) { 0 } else { 1_000 });
const KDF_MAX_ITERATIONS: u32 = 64;

impl KdfParams {
    /// The fixed setting of bootstrap format 1, and the lowest setting Nuvori saves.
    const LEGACY: Self = Self { memory_kib: 65_536, iterations: 3, parallelism: 1 };

    /// Settings read from a file stay within these limits, so that a damaged or edited file
    /// cannot make the unlock use gigabytes of memory or run for minutes.
    fn valid(&self) -> bool {
        self.memory_kib == Self::LEGACY.memory_kib
            && (Self::LEGACY.iterations..=KDF_MAX_ITERATIONS).contains(&self.iterations)
            && self.parallelism == Self::LEGACY.parallelism
    }

    /// Passes that fill [`KDF_TARGET`], given the time that `iterations` passes took here.
    fn for_measured(elapsed: std::time::Duration, iterations: u32) -> Self {
        Self::for_measured_within(elapsed, iterations, KDF_TARGET)
    }

    fn for_measured_within(elapsed: std::time::Duration, iterations: u32, target: std::time::Duration) -> Self {
        let per_pass = elapsed.as_secs_f64() / f64::from(iterations.max(1));
        Self { iterations: iterations_for(per_pass, target.as_secs_f64()), ..Self::LEGACY }
    }

    /// Times the legacy setting (3 passes) on this device, the same measurement as the unlock
    /// of a format 1 file. Used when no unlock has measured it yet: a new vault.
    fn calibrated() -> Result<Self, VaultError> {
        Self::calibrated_within(KDF_TARGET)
    }

    fn calibrated_within(target: std::time::Duration) -> Result<Self, VaultError> {
        if target.is_zero() {
            return Ok(Self::LEGACY);
        }
        let salt: [u8; 16] = random_array()?;
        let started = std::time::Instant::now();
        Zeroizing::new(derive("nuvori-kdf-calibration", &salt, Self::LEGACY)?);
        Ok(Self::for_measured_within(started.elapsed(), Self::LEGACY.iterations, target))
    }
}

/// Whole passes for `target` seconds when one pass takes `per_pass` seconds, kept between the
/// legacy minimum and [`KDF_MAX_ITERATIONS`].
fn iterations_for(per_pass: f64, target: f64) -> u32 {
    let wanted = if per_pass > 0.0 { (target / per_pass).round() } else { f64::from(KDF_MAX_ITERATIONS) };
    (wanted.clamp(f64::from(KdfParams::LEGACY.iterations), f64::from(KDF_MAX_ITERATIONS))) as u32
}

/// Wraps `vault_key` with a fresh salt and nonce under `password`, in bootstrap format 2.
fn wrap_vault_key(vault_key: &[u8; 32], password: &str, kdf: KdfParams) -> Result<VaultBootstrap, VaultError> {
    let salt: [u8; 16] = random_array()?;
    let nonce: [u8; 12] = random_array()?;
    let wrapping_key = Zeroizing::new(derive(password, &salt, kdf)?);
    let wrapped = Aes256Gcm::new_from_slice(&*wrapping_key)
        .expect("32-byte key")
        .encrypt(Nonce::from_slice(&nonce), vault_key.as_ref())
        .map_err(|_| VaultError::KeyWrappingFailed)?;
    Ok(VaultBootstrap {
        format_version: BOOTSTRAP_VERSION,
        salt: URL_SAFE_NO_PAD.encode(salt),
        nonce: URL_SAFE_NO_PAD.encode(nonce),
        wrapped_key: URL_SAFE_NO_PAD.encode(wrapped),
        kdf: Some(kdf),
    })
}

/// The vault key that `password` unwraps from `bootstrap` (format 2 only), or an error.
fn unwrap_bootstrap(bootstrap: &VaultBootstrap, password: &str) -> Result<Zeroizing<[u8; 32]>, VaultError> {
    let params = bootstrap.kdf_params()?;
    let salt: [u8; 16] = decode_array(&bootstrap.salt)?;
    let nonce: [u8; 12] = decode_array(&bootstrap.nonce)?;
    let wrapped = URL_SAFE_NO_PAD.decode(&bootstrap.wrapped_key)?;
    let wrapping_key = Zeroizing::new(derive(password, &salt, params)?);
    let mut unwrapped = Aes256Gcm::new_from_slice(&*wrapping_key)
        .expect("32-byte key")
        .decrypt(Nonce::from_slice(&nonce), wrapped.as_ref())
        .map_err(|_| VaultError::WrongPasswordOrCorruptKey)?;
    let key: Result<[u8; 32], _> = unwrapped.as_slice().try_into();
    unwrapped.zeroize();
    key.map(Zeroizing::new).map_err(|_| VaultError::InvalidVaultKey)
}

fn derive(password: &str, salt: &[u8; 16], kdf: KdfParams) -> Result<[u8; 32], VaultError> {
    let params = Params::new(kdf.memory_kib, kdf.iterations, kdf.parallelism, Some(32))
        .map_err(|error| VaultError::Argon2(error.to_string()))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0; 32];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|error| VaultError::Argon2(error.to_string()))?;
    Ok(key)
}

fn random_array<const N: usize>() -> Result<[u8; N], VaultError> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|error| VaultError::Random(error.to_string()))?;
    Ok(bytes)
}

fn decode_array<const N: usize>(encoded: &str) -> Result<[u8; N], VaultError> {
    URL_SAFE_NO_PAD
        .decode(encoded)?
        .try_into()
        .map_err(|_| VaultError::InvalidBootstrap)
}

fn write_new_bootstrap(path: &Path, bootstrap: &VaultBootstrap) -> Result<(), VaultError> {
    let temporary = path.with_file_name(format!("vault-key-{}.tmp", Uuid::new_v4()));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(&serde_json::to_vec(bootstrap)?)?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        Ok::<_, VaultError>(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultBootstrap {
    format_version: u16,
    salt: String,
    nonce: String,
    wrapped_key: String,
    /// Format 2 only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kdf: Option<KdfParams>,
}

impl VaultBootstrap {
    /// The Argon2id settings this file was saved with. A format from a newer Nuvori is refused
    /// before any key derivation runs.
    fn kdf_params(&self) -> Result<KdfParams, VaultError> {
        match (self.format_version, self.kdf) {
            (LEGACY_BOOTSTRAP_VERSION, None) => Ok(KdfParams::LEGACY),
            (BOOTSTRAP_VERSION, Some(kdf)) if kdf.valid() => Ok(kdf),
            (LEGACY_BOOTSTRAP_VERSION | BOOTSTRAP_VERSION, _) => Err(VaultError::InvalidBootstrap),
            (version, _) => Err(VaultError::UnsupportedBootstrap(version)),
        }
    }
}

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("Windows Hello unlock failed: {0}")]
    Hello(String),
    #[error("vault storage failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("encrypted database failed: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("vault schema failed: {0}")]
    Store(#[from] StoreError),
    #[error("device identity failed: {0}")]
    Identity(#[from] IdentityError),
    #[error("sync payload failed: {0}")]
    Payload(#[from] PayloadError),
    #[error("passkey is invalid: {0}")]
    Passkey(#[from] PasskeyError),
    #[error("vault metadata failed: {0}")]
    Json(#[from] serde_json::Error),
    #[error("vault metadata encoding failed: {0}")]
    Base64(#[from] base64::DecodeError),
    #[error("encrypted backup failed: {0}")]
    Backup(#[from] crate::pvault::BackupError),
    #[error("password must have at least 12 characters")]
    PasswordTooShort,
    #[error("vault already exists")]
    AlreadyInitialized,
    #[error("unsupported vault key format {0}")]
    UnsupportedBootstrap(u16),
    #[error("vault key metadata is invalid")]
    InvalidBootstrap,
    #[error("wrong password or damaged vault key")]
    WrongPasswordOrCorruptKey,
    #[error("vault key has an invalid length")]
    InvalidVaultKey,
    #[error("vault key wrapping failed")]
    KeyWrappingFailed,
    #[error("password derivation failed: {0}")]
    Argon2(String),
    #[error("secure random generation failed: {0}")]
    Random(String),
    #[error("note title and body are required and must fit the size limit")]
    InvalidNote,
    #[error("note was not found")]
    NoteNotFound,
    #[error("entry fields are invalid")]
    InvalidEntry,
    /// A new item of a type some paired devices don't read yet: the line names them (`item_types::waiting_line`).
    #[error("{0}")]
    ItemTypeWaiting(String),
    #[error("linked code is not an authenticator in this vault")]
    LinkedCodeNotFound,
    #[error("photo is invalid or exceeds the size limit")]
    InvalidPhoto,
    #[error("photo was not found")]
    PhotoNotFound,
    #[error("entry was not found")]
    EntryNotFound,
    #[error("a different password is already saved for this website account")]
    BrowserLoginConflict,
    #[error("saved passwords changed after the import review")]
    ImportChanged,
    #[error("group fields are invalid")]
    InvalidGroup,
    #[error("group was not found")]
    GroupNotFound,
    #[error("an item can be in at most 100 groups")]
    TooManyGroups,
    #[error("the duplicates changed after they were listed")]
    DuplicatesChanged,
    #[error("passkey ID already exists")]
    PasskeyAlreadyExists,
    #[error("passkey was not found")]
    PasskeyNotFound,
    #[error("system clock is unavailable")]
    Clock,
    #[error("device identity is missing for an existing change chain")]
    MissingDeviceIdentity,
    #[error("this vault is not sharing with another device")]
    NotSharing,
    #[error("resolve sync conflicts before stopping sharing")]
    PendingConflicts,
    #[error("the managing device cannot leave without transferring its role")]
    ManagingDevice,
    #[error("this PC is still in a sync group")]
    StillSharing,
    #[error("note has no matching change record")]
    MissingNoteChange,
    #[error("the vault database is open in another program")]
    InUse,
    #[error("device name is empty, too long or has control characters")]
    InvalidDeviceName,
    #[error("background sync interval is not 1, 2 or 4 sync windows")]
    InvalidSyncSchedule,
    #[error("only the managing device changes the background sync interval, once every device can read it")]
    SyncScheduleLocked,
    #[error("this item is locked: open it with the lock code first")]
    ItemLocked,
    #[error("a lock code has 4 or 6 digits")]
    InvalidLockCode,
    #[error("the lock code is off")]
    LockCodeOff,
    #[error("only the managing device sets the lock code")]
    LockCodeManaged,
    #[error("the new lock code record didn't become the one that counts")]
    LockCodeNotChanged,
}

/// An "AUTOFILL" item's profile; unknown or missing fields are empty.
fn profile_of(entry: &serde_json::Value) -> browser::ProfileDetails {
    let stored: serde_json::Value = serde_json::from_str(entry["primaryValue"].as_str().unwrap_or("")).unwrap_or_default();
    let text = |field: &str| stored[field].as_str().unwrap_or("").to_owned();
    browser::ProfileDetails {
        name: text("name"), email: text("email"), phone: text("phone"), address1: text("address1"),
        address2: text("address2"), unit: text("unit"), city: text("city"), state: text("state"),
        postal_code: text("postalCode"), country: text("country"),
        // Only a well-formed date leaves the vault for a page.
        birth_date: Some(text("birthDate")).filter(|date| browser::valid_birth_date(date)).unwrap_or_default(),
    }
}

/// Lower-case letters and digits only: "Git Hub!" -> "github".
fn squash(value: &str) -> String {
    value.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
}

/// The registrable name of a site: "https://accounts.google.co.uk" -> "google".
fn site_label(origin: &str) -> Option<String> {
    let host = url::Url::parse(origin).ok()?.host_str()?.to_owned();
    let domain = psl::domain_str(&host).unwrap_or(&host);
    let label = squash(domain.split('.').next()?);
    (!label.is_empty()).then_some(label)
}

#[cfg(test)]
mod tests {
    #[test]
    fn profile_of_reads_a_well_formed_birth_date_only() {
        let entry = |value: &str| serde_json::json!({ "primaryValue": value });
        assert_eq!(profile_of(&entry(r#"{"name":"A","birthDate":"1990-07-04"}"#)).birth_date, "1990-07-04");
        assert_eq!(profile_of(&entry(r#"{"name":"A","birthDate":"July 4"}"#)).birth_date, "");
        assert_eq!(profile_of(&entry(r#"{"name":"A"}"#)).birth_date, "");
    }

    #[test]
    fn browser_cards_profiles_and_codes() {
        let directory = std::env::temp_dir().join(format!("nuvori-browser-items-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Travel", "primaryValue": "4111 1111 1111 1111",
            "secondaryValue": "A Person", "tertiaryValue": "7/29", "fourthValue": "123"})).unwrap();
        let card_id = card["id"].as_str().unwrap();
        // A card saved without a color lists the default green, so the extension draws it as in the app.
        assert_eq!(vault.browser_cards().unwrap(), vec![(card_id.to_owned(), "Travel".to_owned(), "Visa · •••• 1111 · 7/29".to_owned(), Some(0xFF08704A))]);
        let details = vault.browser_card(card_id).unwrap().unwrap();
        assert_eq!((details.number.as_str(), details.expiry.as_str(), details.cvv.as_str()), ("4111111111111111", "07/29", "123"));

        vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Mail", "primaryValue": "me@example.com",
            "secondaryValue": "pw", "tertiaryValue": "https://mail.example.org"})).unwrap();
        let named = vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "GitHub", "primaryValue": "octo",
            "secondaryValue": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"})).unwrap();
        let by_account = vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "Work mail", "primaryValue": "Me@example.com",
            "secondaryValue": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"})).unwrap();
        vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "Bank", "primaryValue": "x",
            "secondaryValue": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"})).unwrap();
        let ids = |codes: Vec<(String, String, String)>| codes.into_iter().map(|code| code.0).collect::<Vec<_>>();
        assert_eq!(ids(vault.browser_codes("https://github.com", false).unwrap()), vec![named["id"].as_str().unwrap()]);
        assert_eq!(ids(vault.browser_codes("https://mail.example.org", false).unwrap()), vec![by_account["id"].as_str().unwrap()]);
        let all = vault.browser_codes("https://github.com", true).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].0, named["id"].as_str().unwrap(), "matches first");
        // A code linked to the site's login comes first, before codes matched by name or account,
        // even when its own name says nothing about the site.
        let linked = vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "Zeta key", "primaryValue": "",
            "secondaryValue": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"})).unwrap();
        let linked_id = linked["id"].as_str().unwrap();
        vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Mail 2", "primaryValue": "second@example.com",
            "secondaryValue": "pw", "tertiaryValue": "https://mail.example.org", "linkedAuthenticatorId": linked_id})).unwrap();
        assert_eq!(ids(vault.browser_codes("https://mail.example.org", false).unwrap()), vec![linked_id, by_account["id"].as_str().unwrap()]);
        assert_eq!(vault.browser_linked_codes("https://mail.example.org").unwrap(),
            BTreeMap::from([(linked_id.to_owned(), "second@example.com".to_owned())]));
        assert!(vault.browser_linked_codes("https://github.com").unwrap().is_empty(), "linked to another site's login");
        assert_eq!(vault.browser_codes("https://github.com", true).unwrap().len(), 4);
        let code = vault.browser_code(named["id"].as_str().unwrap(), 59).unwrap().unwrap();
        assert_eq!((code.value.as_str(), code.seconds_left), ("287082", 1));
        // A copy at 58.5 seconds keeps this code; a moment later it takes the next one, and says so.
        let to_copy = |millis| {
            let code = vault.browser_code_to_copy(named["id"].as_str().unwrap(), millis).unwrap().unwrap();
            (code.value.clone(), code.seconds_left, code.next)
        };
        assert_eq!(to_copy(58_500), ("287082".to_owned(), 2, false));
        let next = vault.browser_code(named["id"].as_str().unwrap(), 60).unwrap().unwrap();
        assert_ne!(next.value, "287082");
        assert_eq!(to_copy(58_501), (next.value.clone(), 32, true));
        // A fill then waits for that code to start.
        assert_eq!(vault.browser_code_wait(named["id"].as_str().unwrap(), 58_500).unwrap(), 0);
        assert_eq!(vault.browser_code_wait(named["id"].as_str().unwrap(), 58_501).unwrap(), 1_519);
        assert_eq!(vault.browser_code_wait("missing", 58_501).unwrap(), 0);

        let pending = |card: Option<browser::CardDetails>, profile: Option<browser::ProfileDetails>| browser::PendingDetails {
            version: 1, origin: "https://shop.example".into(), created_at: 0,
            kind: if card.is_some() { browser::ItemKind::Card } else { browser::ItemKind::Profile }, card, profile,
        };
        let same_card = pending(Some(browser::CardDetails::with("4111111111111111", "", "")), None);
        assert!(!vault.save_browser_details(&same_card, None).unwrap(), "already saved by number");
        let new_card = pending(Some(browser::CardDetails::with("5500000000000004", "01/30", "")), None);
        assert!(vault.save_browser_details(&new_card, None).unwrap());
        assert!(vault.browser_cards().unwrap().iter().any(|card| card.1 == "Mastercard •••• 0004"));
        let home = browser::ProfileDetails { name: "A Person".into(), city: "Pune".into(), postal_code: "411001".into(), ..Default::default() };
        assert!(vault.review_browser_details(&pending(None, Some(home.clone()))).unwrap());
        assert!(vault.save_browser_details(&pending(None, Some(home.clone())), Some("Home")).unwrap());
        assert!(!vault.save_browser_details(&pending(None, Some(browser::ProfileDetails { city: "pune".into(), ..Default::default() })), None).unwrap());
        let profiles = vault.browser_profiles().unwrap();
        assert_eq!((profiles[0].1.as_str(), profiles[0].2.as_str()), ("Home", "A Person · Pune"));
        assert_eq!(profiles[0].3.postal_code, "411001");
        assert_eq!(vault.browser_profile(&profiles[0].0).unwrap().unwrap().postal_code, "411001");
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    /// unknown-types-v1: an item and a folder of a newer type are kept (backups carry them) but no list shows them.
    #[test]
    fn items_of_a_newer_type_are_kept_but_not_listed() {
        let directory = std::env::temp_dir().join(format!("nuvori-set-aside-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Mail", "primaryValue": "sam", "secondaryValue": "pw"})).unwrap();
        let mut newer = vault.list_entries().unwrap()[0].clone();
        newer["id"] = "gym".into();
        newer["type"] = "FUTURE".into();
        newer["title"] = "Gym".into();
        newer.as_object_mut().unwrap().remove("groupIds");
        vault.connection().execute("INSERT INTO local_entries (id, type, data_json, updated_at) VALUES ('gym', 'FUTURE', ?1, 1)",
            [newer.to_string()]).unwrap();
        vault.connection().execute("INSERT INTO local_groups (id, name, notes, folder_type) VALUES ('cards', 'Member cards', '', 'FUTURE')",
            []).unwrap();
        assert_eq!(vault.list_entries().unwrap().len(), 1);
        assert!(vault.list_groups().unwrap().iter().all(|group| group.id != "cards"));
        assert!(!vault.entry_counts().unwrap().contains_key("FUTURE"));
        let contents = vault.backup_contents(None).unwrap();
        assert!(contents.entries.iter().any(|entry| entry["id"] == "gym"), "a backup keeps it");
        assert!(contents.groups.iter().any(|group| group.id == "cards"));
        crate::pvault::metadata(&contents).unwrap();
        // Deleted on another device: this PC keeps no copy of an item it never showed.
        crate::local_recovery::keep_deleted(vault.connection(), "gym", 5, true).unwrap();
        assert!(crate::local_recovery::trashed_items(vault.connection()).unwrap().is_empty());
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn browser_profile_updates_only_the_parts_the_prompt_showed() {
        let directory = std::env::temp_dir().join(format!("nuvori-profile-merge-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        // Saved as Android writes it, plus a key this app doesn't know.
        let saved = vault.save_entry(serde_json::json!({"type": "AUTOFILL", "title": "Home", "primaryValue":
            r#"{"name":"Test Person","email":"test@example.com","phone":"","address1":"12 Main Street","country":"US","extra":"kept"}"#})).unwrap();
        let id = saved["id"].as_str().unwrap().to_owned();
        let before = saved["updatedAt"].as_i64().unwrap();
        let pending = |profile: browser::ProfileDetails| browser::PendingDetails {
            version: 1, origin: "https://shop.example".into(), created_at: 0, kind: browser::ItemKind::Profile, card: None, profile: Some(profile),
        };
        let capture = browser::ProfileDetails { name: "TEST PERSON".into(), email: "Test@Example.com".into(), phone: "(512) 555-0100".into(),
            address1: "12 Main St.".into(), city: "Austin".into(), ..Default::default() };
        let review = vault.review_browser_profile(&capture).unwrap();
        assert_eq!((review.result.as_str(), review.target_id.as_deref(), review.target_title.as_deref()), ("update", Some(id.as_str()), Some("Home")));
        assert_eq!((review.add.clone(), review.replace.clone()), (vec!["phone".to_owned(), "city".to_owned()], Vec::<String>::new()));
        assert!(vault.review_browser_details(&pending(capture.clone())).unwrap(), "something to save");
        // A request that doesn't match the vault's own classification changes nothing.
        let asked = |result: profile_merge::MergeResult, add: &[&str], replace: &[&str]| browser::ProfileMergeRequest {
            result, add: add.iter().map(|part| (*part).to_owned()).collect(), replace: replace.iter().map(|part| (*part).to_owned()).collect(),
        };
        use profile_merge::{MergeOutcome, MergeResult};
        assert_eq!(vault.merge_browser_profile(&capture, &id, &asked(MergeResult::Update, &["phone"], &[])).unwrap(), MergeOutcome::Changed);
        assert_eq!(vault.merge_browser_profile(&capture, &id, &asked(MergeResult::ConflictUpdate, &["phone", "city"], &["name"])).unwrap(), MergeOutcome::Changed);
        assert_eq!(vault.merge_browser_profile(&capture, "another-id", &asked(MergeResult::Update, &["phone", "city"], &[])).unwrap(), MergeOutcome::Changed);
        assert_eq!(vault.entry_of_type(&id, "AUTOFILL").unwrap().unwrap()["primaryValue"], saved["primaryValue"]);
        assert_eq!(vault.merge_browser_profile(&capture, &id, &asked(MergeResult::Update, &["phone", "city"], &[])).unwrap(), MergeOutcome::Updated);
        let entry = vault.entry_of_type(&id, "AUTOFILL").unwrap().unwrap();
        let values: serde_json::Value = serde_json::from_str(entry["primaryValue"].as_str().unwrap()).unwrap();
        assert_eq!(values, serde_json::json!({"name": "Test Person", "email": "test@example.com", "phone": "(512) 555-0100",
            "address1": "12 Main Street", "country": "US", "extra": "kept", "city": "Austin"}), "saved spellings stay; nothing cleared");
        assert_eq!((entry["title"].as_str(), entry["id"].as_str()), (Some("Home"), Some(id.as_str())));
        assert!(entry["updatedAt"].as_i64().unwrap() >= before);
        assert_eq!(vault.browser_profiles().unwrap().len(), 1, "no new profile");
        // Now everything is saved: no prompt, and a second update is refused as already saved.
        assert!(!vault.review_browser_details(&pending(capture.clone())).unwrap());
        assert_eq!(vault.merge_browser_profile(&capture, &id, &asked(MergeResult::Update, &["phone", "city"], &[])).unwrap(), MergeOutcome::AlreadySaved);
        // A new phone for the same email replaces only the phone, after the prompt showed the old one.
        let moved = browser::ProfileDetails { email: "test@example.com".into(), phone: "+44 20 7946 0000".into(), ..Default::default() };
        let review = vault.review_browser_profile(&moved).unwrap();
        assert_eq!((review.result.as_str(), review.replace.clone()), ("conflict_update", vec!["phone".to_owned()]));
        assert_eq!(review.current.get("phone").map(String::as_str), Some("(512) 555-0100"));
        assert_eq!(vault.merge_browser_profile(&moved, &id, &asked(MergeResult::ConflictUpdate, &[], &["phone"])).unwrap(), MergeOutcome::Updated);
        let entry = vault.entry_of_type(&id, "AUTOFILL").unwrap().unwrap();
        let values: serde_json::Value = serde_json::from_str(entry["primaryValue"].as_str().unwrap()).unwrap();
        assert_eq!((values["phone"].as_str(), values["city"].as_str(), values["extra"].as_str()), (Some("+44 20 7946 0000"), Some("Austin"), Some("kept")));
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    use super::*;
    use crate::identity::verify_signature;

    fn read_bootstrap(directory: &Path) -> serde_json::Value {
        serde_json::from_slice(&fs::read(directory.join(BOOTSTRAP_FILE)).unwrap()).unwrap()
    }

    fn login(vault: &mut UnlockedVault, password: &str, group_ids: &[&str]) -> String {
        let saved = vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Mail", "primaryValue": "me@example.com",
            "secondaryValue": password, "tertiaryValue": "https://mail.example.org", "notes": "keep me", "groupIds": group_ids})).unwrap();
        saved["id"].as_str().unwrap().to_owned()
    }

    fn passwords(vault: &UnlockedVault, id: &str) -> Vec<String> {
        vault.previous_passwords(id).unwrap().into_iter().map(|old| old.password).collect()
    }

    #[test]
    fn exact_duplicate_logins_are_found_and_only_a_chosen_copy_goes() {
        let directory = std::env::temp_dir().join(format!("nuvori-duplicate-logins-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let copies = ["a", "b", "c"].map(|_| login(&mut vault, "synthetic-same-password", &[]));
        let [oldest, middle, newest] = copies.clone();
        let other = login(&mut vault, "synthetic-other-password", &[]);
        let with_photo = login(&mut vault, "synthetic-same-password", &[]);
        // Saves in the same millisecond would otherwise be ordered by ID alone.
        for (age, id) in copies.iter().enumerate() {
            let json: String = vault.connection
                .query_row("SELECT data_json FROM local_entries WHERE id = ?1", [id], |row| row.get(0)).unwrap();
            let mut entry: serde_json::Value = serde_json::from_str(&json).unwrap();
            entry["createdAt"] = (10 + age as i64).into();
            vault.connection.execute("UPDATE local_entries SET data_json = ?2 WHERE id = ?1",
                params![id, serde_json::to_string(&entry).unwrap()]).unwrap();
        }
        vault.add_entry_photo(&with_photo, "image/png", &base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nphoto")).unwrap();

        // One set: the oldest copy stays, a login with different fields and one with a photo are left out.
        let sets = vault.exact_password_duplicates().unwrap();
        assert_eq!(sets.len(), 1, "{sets:?}");
        assert_eq!(sets[0].keep, oldest);
        assert_eq!(sets[0].remove, vec![middle.clone(), newest.clone()]);

        // The copy the user picked goes to Recently deleted; the kept copy and the others stay.
        assert_eq!(vault.delete_exact_password_duplicates(&[middle.clone()]).unwrap(), 1);
        let left: Vec<String> = vault.list_entries().unwrap().iter()
            .map(|entry| entry["id"].as_str().unwrap().to_owned()).collect();
        assert!(!left.contains(&middle));
        for id in [&oldest, &newest, &other, &with_photo] {
            assert!(left.contains(id), "{id} stays");
        }
        assert!(vault.trashed_items().unwrap().iter().any(|item| item.item_id == middle));

        // Only a copy that is still an exact duplicate can go: not the kept one, not another login,
        // and not one deleted a moment ago.
        for id in [&oldest, &other, &middle, &with_photo] {
            assert!(matches!(vault.delete_exact_password_duplicates(std::slice::from_ref(id)),
                Err(VaultError::DuplicatesChanged)), "{id} is not removable");
        }
        // Asking for a copy together with something else deletes nothing at all.
        assert!(matches!(vault.delete_exact_password_duplicates(&[newest.clone(), other.clone()]),
            Err(VaultError::DuplicatesChanged)));
        assert!(vault.list_entries().unwrap().iter().any(|entry| entry["id"].as_str() == Some(newest.as_str())));

        assert_eq!(vault.delete_exact_password_duplicates(&[]).unwrap(), 0);
        assert_eq!(vault.delete_exact_password_duplicates(&[newest.clone(), newest]).unwrap(), 1, "asked for twice, deleted once");
        assert!(vault.exact_password_duplicates().unwrap().is_empty());
    }

    #[test]
    fn the_change_revision_moves_with_each_change_and_only_then() {
        let directory = std::env::temp_dir().join(format!("nuvori-revision-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let start = vault.change_revision().unwrap();
        assert_eq!(vault.change_revision().unwrap(), start, "reading changes nothing");
        login(&mut vault, "first", &[]);
        let saved = vault.change_revision().unwrap();
        assert!(saved > start, "a saved item writes a change");
        assert_eq!(vault.change_revision().unwrap(), saved);
        login(&mut vault, "second", &[]);
        let again = vault.change_revision().unwrap();
        assert!(again > saved);
        // An applied mark and a membership event move it too.
        let mutation: String = vault.connection.query_row("SELECT mutation_id FROM sync_operations LIMIT 1", [], |row| row.get(0)).unwrap();
        vault.connection.execute("INSERT INTO sync_applied_operations (mutation_id, change_hash, outcome, applied_at_utc) VALUES (?1, 'h', 'applied', 'now')", [&mutation]).unwrap();
        let applied = vault.change_revision().unwrap();
        assert!(applied > again);
        vault.connection.execute("INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES ('v', 1, '{}')", []).unwrap();
        assert!(vault.change_revision().unwrap() > applied);
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_changed_password_is_kept_newest_first_up_to_ten() {
        let directory = std::env::temp_dir().join(format!("nuvori-history-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let id = login(&mut vault, "first", &[]);
        assert!(passwords(&vault, &id).is_empty(), "a new login has no history");
        vault.save_entry(serde_json::json!({"id": id, "title": "Mail (renamed)"})).unwrap();
        assert!(passwords(&vault, &id).is_empty(), "a change without a new password adds nothing");
        vault.save_entry(serde_json::json!({"id": id, "secondaryValue": "second"})).unwrap();
        assert_eq!(passwords(&vault, &id), ["first"]);
        for index in 3..=13 {
            vault.save_entry(serde_json::json!({"id": id, "secondaryValue": format!("password {index}")})).unwrap();
        }
        let history = passwords(&vault, &id);
        assert_eq!(history.len(), 10);
        assert_eq!((history[0].as_str(), history[9].as_str()), ("password 12", "password 3"));
        // Cards and codes have no password history.
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Travel", "primaryValue": "4111 1111 1111 1111"})).unwrap();
        let card_id = card["id"].as_str().unwrap();
        vault.save_entry(serde_json::json!({"id": card_id, "secondaryValue": "A Person"})).unwrap();
        assert!(passwords(&vault, card_id).is_empty());
        vault.clear_previous_passwords(&id).unwrap();
        assert!(passwords(&vault, &id).is_empty());
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_deleted_login_restores_as_a_new_item_with_its_folder_and_history() {
        let directory = std::env::temp_dir().join(format!("nuvori-trash-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let folder = vault.save_group(None, "Work", "", "PASSWORD").unwrap();
        let id = login(&mut vault, "old secret", &[&folder.id]);
        vault.save_entry(serde_json::json!({"id": id, "secondaryValue": "new secret"})).unwrap();
        vault.delete_entry(&id).unwrap();

        let trash = vault.trashed_items().unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!((trash[0].title.as_str(), trash[0].item_type.as_str(), trash[0].deleted_elsewhere), ("Mail", "PASSWORD", false));
        assert_eq!(trash[0].expires_at - trash[0].deleted_at, 30 * 24 * 60 * 60 * 1000);
        assert!(vault.list_entries().unwrap().is_empty());

        let restored = vault.restore_trashed(&trash[0].id).unwrap();
        let new_id = restored["id"].as_str().unwrap();
        assert_ne!(new_id, id, "the deleted ID keeps its tombstone; the restored item is new");
        let entries = vault.list_entries().unwrap();
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert_eq!((entry["title"].as_str(), entry["secondaryValue"].as_str(), entry["notes"].as_str()), (Some("Mail"), Some("new secret"), Some("keep me")));
        assert_eq!(entry["groupIds"], serde_json::json!([folder.id]));
        assert_eq!(passwords(&vault, new_id), ["old secret"]);
        assert!(vault.trashed_items().unwrap().is_empty());
        // The restore is an ordinary signed change, so it syncs like a new item.
        assert!(ChangeStore::record(&vault.connection, "entry", new_id).unwrap().is_some());
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rich_note_formatting_is_saved_synced_and_kept_by_plain_edits() {
        let directory = std::env::temp_dir().join(format!("nuvori-rich-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        // The "inline marks" fixture from docs/rich-notes/fixtures.json, as the Android app writes it.
        let fixtures: serde_json::Value = serde_json::from_str(include_str!("../../docs/rich-notes/fixtures.json")).unwrap();
        let fixture = &fixtures["fixtures"][0];
        let (plain, rich) = (fixture["plain"].as_str().unwrap(), fixture["encoded"].as_str().unwrap());
        let note = vault.save_rich_note(None, "Formatted", plain, Some(rich), None).unwrap();
        assert_eq!(note.rich, rich);
        let stored = |vault: &mut UnlockedVault| -> serde_json::Value {
            let json: String = vault.connection().query_row("SELECT data_json FROM local_note_details WHERE id = ?1", [&note.id], |row| row.get(0)).unwrap();
            serde_json::from_str(&json).unwrap()
        };
        assert_eq!(stored(&mut vault)["fourthValue"], rich, "the sync entry carries the formatting byte for byte");
        assert_eq!(stored(&mut vault)["notes"], plain);
        assert_eq!(vault.list_notes().unwrap()[0].rich, rich);

        // An edit that sends no formatting keeps it; readers see the text changed and show the text.
        vault.save_note(Some(&note.id), "Formatted", "Edited as plain text", None).unwrap();
        assert_eq!(vault.list_notes().unwrap()[0].rich, rich);
        // Saving it as a plain note clears it.
        vault.save_rich_note(Some(&note.id), "Formatted", "Plain now", Some(""), None).unwrap();
        assert_eq!(vault.list_notes().unwrap()[0].rich, "");
        assert_eq!(stored(&mut vault)["fourthValue"], "");

        for bad in ["not json", "[1,2]", &"x".repeat(MAX_RICH_NOTE_BYTES + 1)] {
            assert!(matches!(vault.save_rich_note(None, "Bad", "Body", Some(bad), None), Err(VaultError::InvalidNote)));
        }
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_note_keeps_its_pin_and_tags_in_the_entry_every_app_reads() {
        let directory = std::env::temp_dir().join(format!("nuvori-note-marks-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let note = vault.save_marked_note(None, "Trip", "Passport", Some(""), None,
            NoteMarks { favorite: Some(true), tags: Some("  Travel, Lisbon ".into()), ..Default::default() }).unwrap();
        assert!(note.favorite);
        assert_eq!(note.tags, "Travel, Lisbon");
        let stored = |vault: &mut UnlockedVault| -> serde_json::Value {
            let json: String = vault.connection().query_row("SELECT data_json FROM local_note_details WHERE id = ?1", [&note.id], |row| row.get(0)).unwrap();
            serde_json::from_str(&json).unwrap()
        };
        // The phone reads Pin as the entry's `favorite` and the tags as its `tags`.
        assert_eq!((stored(&mut vault)["favorite"].as_bool(), stored(&mut vault)["tags"].as_str()), (Some(true), Some("Travel, Lisbon")));
        let listed = &vault.list_notes().unwrap()[0];
        assert_eq!((listed.favorite, listed.tags.as_str()), (true, "Travel, Lisbon"));

        // A save that sends neither (an older build, a checklist tick) keeps both.
        vault.save_rich_note(Some(&note.id), "Trip", "Passport, tickets", None, None).unwrap();
        let listed = &vault.list_notes().unwrap()[0];
        assert_eq!((listed.favorite, listed.tags.as_str()), (true, "Travel, Lisbon"));
        // Unpin and clear the tags.
        vault.save_marked_note(Some(&note.id), "Trip", "Passport, tickets", None, None,
            NoteMarks { favorite: Some(false), tags: Some(String::new()), ..Default::default() }).unwrap();
        assert_eq!((stored(&mut vault)["favorite"].as_bool(), stored(&mut vault)["tags"].as_str()), (Some(false), Some("")));
        // A copy keeps the tags but isn't pinned.
        vault.save_marked_note(Some(&note.id), "Trip", "Passport, tickets", None, None,
            NoteMarks { favorite: Some(true), tags: Some("Travel".into()), ..Default::default() }).unwrap();
        let copy = vault.duplicate_note(&note.id).unwrap();
        assert_eq!((copy.favorite, copy.tags.as_str()), (false, "Travel"));

        assert!(matches!(vault.save_marked_note(None, "Bad", "Body", None, None,
            NoteMarks { favorite: None, tags: Some("x".repeat(MAX_NOTE_TAGS_BYTES + 1)), ..Default::default() }), Err(VaultError::InvalidNote)));
        // Tags another device wrote, whatever their length, never stop an edit that leaves them out.
        let long = "x".repeat(MAX_NOTE_TAGS_BYTES + 1);
        let mut entry = stored(&mut vault);
        entry["tags"] = long.clone().into();
        vault.connection().execute("UPDATE local_note_details SET data_json = ?2 WHERE id = ?1",
            rusqlite::params![note.id, entry.to_string()]).unwrap();
        vault.save_rich_note(Some(&note.id), "Trip", "Passport only", None, None).unwrap();
        assert_eq!(stored(&mut vault)["tags"].as_str(), Some(long.as_str()));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn duplicating_keeps_the_details_and_folders_but_not_the_secrets() {
        let directory = std::env::temp_dir().join(format!("nuvori-duplicate-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let folder = vault.save_group(None, "Work", "", "").unwrap();
        let login = vault.save_entry(serde_json::json!({
            "type": "PASSWORD", "title": "Bank", "primaryValue": "sam", "secondaryValue": "synthetic-secret",
            "tertiaryValue": "https://bank.example", "favorite": true, "groupIds": [folder.id],
        })).unwrap();
        let copy = vault.duplicate_entry(login["id"].as_str().unwrap()).unwrap();
        assert_ne!(copy["id"], login["id"]);
        assert_eq!((copy["title"].as_str(), copy["primaryValue"].as_str(), copy["secondaryValue"].as_str()), (Some("Bank copy"), Some("sam"), Some("")));
        assert_eq!(copy["tertiaryValue"], "https://bank.example");
        assert_eq!(copy["favorite"], false);
        assert_eq!(vault.group_ids(copy["id"].as_str().unwrap()).unwrap(), [folder.id.clone()]);
        // The original is unchanged.
        let original = vault.list_entries().unwrap().into_iter().find(|entry| entry["id"] == login["id"]).unwrap();
        assert_eq!(original["secondaryValue"], "synthetic-secret");

        // A card and a security question copy too, with their secrets left out.
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Travel card", "primaryValue": "4111111111111111", "fourthValue": "123"})).unwrap();
        let card_copy = vault.duplicate_entry(card["id"].as_str().unwrap()).unwrap();
        assert_eq!((card_copy["primaryValue"].as_str(), card_copy["fourthValue"].as_str()), (Some(""), Some("")));
        let question = vault.save_entry(serde_json::json!({"type": "QUESTION", "title": "Pet", "primaryValue": "First pet?", "secondaryValue": "synthetic-answer"})).unwrap();
        let question_copy = vault.duplicate_entry(question["id"].as_str().unwrap()).unwrap();
        assert_eq!((question_copy["primaryValue"].as_str(), question_copy["secondaryValue"].as_str()), (Some("First pet?"), Some("")));
        // An ordinary save still needs the secret, also on the copy.
        assert!(matches!(vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Blank"})), Err(VaultError::InvalidEntry)));
        assert!(matches!(vault.save_entry(serde_json::json!({"id": copy["id"], "title": "Bank copy 2"})), Err(VaultError::InvalidEntry)));

        let code = vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "Code", "secondaryValue": "JBSWY3DPEHPK3PXP"})).unwrap();
        assert!(matches!(vault.duplicate_entry(code["id"].as_str().unwrap()), Err(VaultError::InvalidEntry)));
        assert!(matches!(vault.duplicate_entry("missing"), Err(VaultError::EntryNotFound)));

        let note_folder = vault.save_group(None, "Home", "", "NOTE").unwrap();
        let note = vault.save_rich_note(None, "Wi-Fi", "Network: home", Some(""), Some(vec![note_folder.id.clone()])).unwrap();
        let copy = vault.duplicate_note(&note.id).unwrap();
        assert_ne!(copy.id, note.id);
        assert_eq!((copy.title.as_str(), copy.body.as_str()), ("Wi-Fi copy", "Network: home"));
        assert_eq!(copy.group_ids, [note_folder.id]);
        assert_eq!(vault.list_notes().unwrap().len(), 2);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn notes_go_to_the_trash_and_old_trash_is_purged() {
        let directory = std::env::temp_dir().join(format!("nuvori-trash-notes-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let note = vault.save_note(None, "Wi-Fi", "router password: synthetic", None).unwrap();
        vault.delete_note(&note.id).unwrap();
        let trash = vault.trashed_items().unwrap();
        assert_eq!((trash[0].kind.as_str(), trash[0].item_type.as_str()), ("note", "NOTE"));
        vault.restore_trashed(&trash[0].id).unwrap();
        let notes = vault.list_notes().unwrap();
        assert_eq!((notes[0].title.as_str(), notes[0].body.as_str()), ("Wi-Fi", "router password: synthetic"));

        // Items older than 30 days are gone after the next unlock, with their previous passwords.
        let id = login(&mut vault, "a", &[]);
        vault.save_entry(serde_json::json!({"id": id, "secondaryValue": "b"})).unwrap();
        vault.delete_entry(&id).unwrap();
        vault.delete_note(&notes[0].id).unwrap();
        let old = now_millis().unwrap() - 31 * 24 * 60 * 60 * 1000;
        vault.connection.execute("UPDATE local_trash SET deleted_at = ?1 WHERE kind = 'entry'", [old]).unwrap();
        drop(vault);
        let vault = store.unlock("synthetic-test-password").unwrap();
        let trash = vault.trashed_items().unwrap();
        assert_eq!(trash.iter().map(|item| item.kind.as_str()).collect::<Vec<_>>(), ["note"]);
        assert!(passwords(&vault, &id).is_empty());

        vault.forget_trashed(&trash[0].id).unwrap();
        assert!(vault.trashed_items().unwrap().is_empty());
        assert!(matches!(vault.forget_trashed("missing"), Err(VaultError::EntryNotFound)));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// A new or changed setup key follows the rule shared with Android; a code that already has another
    /// one can still be starred, renamed, deleted and restored.
    #[test]
    fn a_new_setup_key_is_checked_and_an_older_one_is_left_alone() {
        let directory = std::env::temp_dir().join(format!("nuvori-setup-keys-{}", Uuid::new_v4()));
        let mut vault = VaultStore::new(&directory).create("synthetic-test-password").unwrap();
        let code = |key: &str| serde_json::json!({"type": "AUTHENTICATOR", "title": "Code", "secondaryValue": key});
        for refused in ["JBSWY3DP", "JBSWY3DPEHPK3PX", "JBSWY3DPEHPK3PXPA", "not a key"] {
            assert!(matches!(vault.save_entry(code(refused)), Err(VaultError::InvalidEntry)), "{refused}");
        }
        let saved = vault.save_entry(code("jbsw-y3dp ehpk 3pxp pb")).unwrap();
        assert_eq!(saved["secondaryValue"], "JBSWY3DPEHPK3PXPPA", "the bits left over are zeroed");

        // A key an earlier version saved.
        let id = saved["id"].as_str().unwrap().to_owned();
        vault.connection.execute("UPDATE local_entries SET data_json = json_set(data_json, '$.secondaryValue', 'JBSWY3DP') WHERE id = ?1", [&id]).unwrap();
        assert_eq!(vault.save_entry(serde_json::json!({"id": id, "favorite": true})).unwrap()["secondaryValue"], "JBSWY3DP");
        assert_eq!(vault.save_entry(serde_json::json!({"id": id, "title": "Renamed", "secondaryValue": "JBSWY3DP"})).unwrap()["title"], "Renamed");
        assert!(matches!(vault.save_entry(serde_json::json!({"id": id, "secondaryValue": "JBSWY3DPE"})), Err(VaultError::InvalidEntry)));
        vault.delete_entry(&id).unwrap();
        let trash = vault.trashed_items().unwrap();
        let restored = vault.restore_trashed(&trash[0].id).unwrap();
        let entries = vault.list_entries().unwrap();
        let entry = entries.iter().find(|entry| entry["id"] == restored["id"]).unwrap();
        assert_eq!((entry["title"].as_str(), entry["secondaryValue"].as_str()), (Some("Renamed"), Some("JBSWY3DP")));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// The phone allows 300 characters, over 500 bytes in some scripts: such a name can be edited here.
    #[test]
    fn a_long_name_from_the_phone_can_be_kept() {
        let directory = std::env::temp_dir().join(format!("nuvori-long-names-{}", Uuid::new_v4()));
        let mut vault = VaultStore::new(&directory).create("synthetic-test-password").unwrap();
        let long = "\u{0c05}".repeat(300);
        let login = |title: &str| serde_json::json!({"type": "PASSWORD", "title": title, "secondaryValue": "pw"});
        assert_eq!(vault.save_entry(login(&long)).unwrap()["title"], long.as_str());
        assert_eq!(vault.save_note(None, &long, "body", None).unwrap().title, long);
        assert!(crate::migration_inventory::read(&vault.connection.unchecked_transaction().unwrap()).is_ok(), "this PC can still pair");
        assert!(matches!(vault.save_entry(login(&"a".repeat(4_001))), Err(VaultError::InvalidEntry)));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// Android `importAuthenticatorAccounts`: new accounts become codes, a code already saved with
    /// the same setup key is left alone, and a saved name with another key is skipped.
    #[test]
    fn an_authenticator_import_adds_new_codes_and_skips_saved_and_conflicting_ones() {
        use crate::authenticator_import::{Source, Status, Summary};
        let directory = std::env::temp_dir().join(format!("nuvori-codes-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        vault.save_entry(serde_json::json!({
            "type": "AUTHENTICATOR", "title": "GitHub", "primaryValue": "me", "secondaryValue": "JBSWY3DPEHPK3PXP",
        })).unwrap();
        let sources = [Source::Text { text: [
            "otpauth://totp/GitHub:me?secret=JBSWY3DPEHPK3PXP&issuer=GitHub",
            "otpauth://totp/GitHub:me?secret=GEZDGNBVGY3TQOJQ&issuer=GitHub",
            "otpauth://totp/Mail:new%40example.com?secret=MFRGGZDFMZTWQ2LK&issuer=Mail&digits=8&period=60",
        ].join("\n") }];
        let collected = crate::authenticator_import::collect(&sources).unwrap();
        let review = vault.review_authenticator_import(&collected).unwrap();
        assert_eq!(review.items.iter().map(|item| item.status).collect::<Vec<_>>(), [Status::AlreadySaved, Status::Conflict, Status::New]);
        assert_eq!(vault.import_authenticators(&collected).unwrap(), Summary { added: 1, already_saved: 1, conflicts: 1, skipped: 0 });
        let codes: Vec<serde_json::Value> = vault.list_entries().unwrap().into_iter().filter(|entry| entry["type"] == "AUTHENTICATOR").collect();
        assert_eq!(codes.len(), 2);
        let mail = codes.iter().find(|entry| entry["title"] == "Mail").unwrap();
        assert_eq!((mail["primaryValue"].as_str(), mail["secondaryValue"].as_str()), (Some("new@example.com"), Some("MFRGGZDFMZTWQ2LK")));
        assert_eq!((mail["totpDigits"].as_u64(), mail["totpPeriod"].as_u64(), mail["totpAlgorithm"].as_str()), (Some(8), Some(60), Some("SHA1")));
        // A second run adds nothing.
        assert_eq!(vault.import_authenticators(&collected).unwrap(), Summary { added: 0, already_saved: 2, conflicts: 1, skipped: 0 });
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_restore_replaces_every_item_and_keeps_the_master_password() {
        let directory = std::env::temp_dir().join(format!("nuvori-restore-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        // The backup: a login in a folder with a photo, and a note, saved from this vault.
        let folder = vault.save_group(None, "Work", "", "").unwrap();
        let kept = login(&mut vault, "backed-up", &[&folder.id]);
        let image = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nphoto");
        vault.add_entry_photo(&kept, "image/png", &image).unwrap();
        let note = vault.save_note(None, "Backed up", "synthetic body", None).unwrap();
        let metadata = crate::pvault::metadata(&vault.backup_contents(None).unwrap()).unwrap();
        let key = crate::pvault::BackupKey::new("synthetic-test-password", crate::pvault::Kdf::LEGACY).unwrap();
        let file = crate::pvault::write::<_, VaultError>(Vec::new(), &key, &metadata, |id| vault.backup_photo(id)).unwrap();
        // After the backup: an edit with a previous password, a new login and a deleted note.
        vault.save_entry(serde_json::json!({"id": kept, "secondaryValue": "changed"})).unwrap();
        login(&mut vault, "later", &[]);
        vault.delete_note(&note.id).unwrap();
        let vault_id = |vault: &UnlockedVault| -> String {
            vault.connection.query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0)).unwrap()
        };
        let before = vault_id(&vault);

        let plan = crate::backup_restore::read(std::io::Cursor::new(file), "synthetic-test-password").unwrap();
        assert_eq!(vault.restore_role().unwrap(), crate::backup_restore::SyncRole::None);
        assert!(!vault.leave_group_before_restore().unwrap(), "not in a group: nothing to leave");
        assert!(vault.replace_with_backup(&plan).unwrap());

        let check = |vault: &UnlockedVault| {
            let entries = vault.list_entries().unwrap();
            assert_eq!(entries.len(), 1, "the login added after the backup is gone");
            assert_eq!((entries[0]["id"].as_str(), entries[0]["secondaryValue"].as_str()), (Some(kept.as_str()), Some("backed-up")));
            assert_eq!(entries[0]["groupIds"], serde_json::json!([folder.id]));
            let notes = vault.list_notes().unwrap();
            assert_eq!((notes.len(), notes[0].id.as_str(), notes[0].body.as_str()), (1, note.id.as_str(), "synthetic body"));
            assert_eq!(vault.list_entry_photos(&kept).unwrap().len(), 1);
            assert!(vault.trashed_items().unwrap().is_empty(), "Recently deleted goes too");
            assert!(passwords(vault, &kept).is_empty(), "and the previous passwords");
            assert!(ChangeStore::record(&vault.connection, "entry", &kept).unwrap().is_some(), "a new history");
        };
        check(&vault);
        assert_ne!(vault_id(&vault), before, "a new vault ID, as on Android");
        drop(vault);
        // The same master password opens it.
        let vault = store.unlock("synthetic-test-password").unwrap();
        check(&vault);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_keepass_import_saves_linked_codes_and_notes_and_skips_duplicates() {
        use crate::keepass_import::{Code, Login, Plan};
        let directory = std::env::temp_dir().join(format!("nuvori-keepass-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        login(&mut vault, "already-here", &[]);
        let item = |title: &str, password: &str, url: &str, code: Option<Code>| Login {
            title: title.into(), username: "me@example.com".into(), password: password.into(), url: url.into(),
            notes: "from KeePass".into(), tags: "KeePass: Work".into(), code,
        };
        let plan = Plan { logins: vec![
            item("Mail", "already-here", "https://mail.example.org/other-page", None),
            item("Bank", "synthetic-bank", "https://bank.example", Some(Code { secret: "JBSWY3DPEHPK3PXP".into(), algorithm: "SHA1", digits: 6, period: 30 })),
            item("Bank copy", "synthetic-bank", "https://bank.example/login", None),
            item("Broken code", "synthetic-x", "https://x.example", Some(Code { secret: "JBSWY3DPEHPK3PXP".into(), algorithm: "SHA1", digits: 9, period: 30 })),
            item("Office Wi-Fi", "", "", None),
        ], ..Plan::default() };

        let summary = vault.import_keepass(&plan).unwrap();
        assert_eq!((summary.logins, summary.codes, summary.notes, summary.duplicates, summary.codes_skipped), (2, 1, 1, 2, 1));
        let entries = vault.list_entries().unwrap();
        let bank = entries.iter().find(|entry| entry["title"] == "Bank").unwrap();
        let code = entries.iter().find(|entry| entry["type"] == "AUTHENTICATOR").unwrap();
        assert_eq!(bank["linkedAuthenticatorId"], code["id"]);
        assert_eq!((code["secondaryValue"].as_str(), bank["tags"].as_str()), (Some("JBSWY3DPEHPK3PXP"), Some("KeePass: Work")));
        let notes = vault.list_notes().unwrap();
        assert_eq!(notes[0].title, "Office Wi-Fi");
        // Each new item is an ordinary signed change, so it syncs to paired devices.
        assert!(ChangeStore::record(&vault.connection, "entry", bank["id"].as_str().unwrap()).unwrap().is_some());

        // The same file again adds nothing new.
        let again = vault.import_keepass(&plan).unwrap();
        assert_eq!((again.logins, again.duplicates), (0, 4));

        // L6: deleting the code on this PC clears the login's link to it, as on Android.
        let (bank_id, code_id) = (bank["id"].as_str().unwrap().to_owned(), code["id"].as_str().unwrap().to_owned());
        vault.delete_entry(&code_id).unwrap();
        let entries = vault.list_entries().unwrap();
        let bank = entries.iter().find(|entry| entry["id"] == bank_id.as_str()).unwrap();
        assert_eq!(bank["linkedAuthenticatorId"], "");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_login_links_only_to_a_code_in_this_vault_and_loses_it_with_the_code() {
        let directory = std::env::temp_dir().join(format!("nuvori-linked-code-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let code = vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "GitHub", "primaryValue": "octo",
            "secondaryValue": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"})).unwrap();
        let code_id = code["id"].as_str().unwrap().to_owned();
        let login_id = login(&mut vault, "synthetic-password", &[]);
        let linked = vault.save_entry(serde_json::json!({"id": login_id, "linkedAuthenticatorId": code_id})).unwrap();
        assert_eq!(linked["linkedAuthenticatorId"], code_id);

        // Only a login carries a link, and only to an authenticator this vault still holds.
        let missing = vault.save_entry(serde_json::json!({"id": login_id, "linkedAuthenticatorId": "no-such-code"}));
        assert!(matches!(missing, Err(VaultError::LinkedCodeNotFound)));
        let to_a_login = vault.save_entry(serde_json::json!({"id": login_id, "linkedAuthenticatorId": login_id}));
        assert!(matches!(to_a_login, Err(VaultError::LinkedCodeNotFound)));
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Travel", "primaryValue": "4111111111111111",
            "linkedAuthenticatorId": code_id}));
        assert!(matches!(card, Err(VaultError::LinkedCodeNotFound)));
        // A refused save leaves the login as it was.
        let stored = |vault: &UnlockedVault| vault.list_entries().unwrap().into_iter()
            .find(|entry| entry["id"].as_str() == Some(&login_id)).unwrap();
        assert_eq!(stored(&vault)["linkedAuthenticatorId"], code_id);
        let unchanged = stored(&vault);

        // Deleting the code clears the link, without touching anything else in the login and
        // without writing a change for it, as on Android.
        let before = ChangeStore::record(&vault.connection, "entry", &login_id).unwrap();
        vault.delete_entry(&code_id).unwrap();
        let after = stored(&vault);
        assert_eq!(after["linkedAuthenticatorId"], "");
        assert_eq!(after["secondaryValue"], unchanged["secondaryValue"]);
        assert_eq!(after["updatedAt"], unchanged["updatedAt"]);
        assert_eq!(
            ChangeStore::record(&vault.connection, "entry", &login_id).unwrap().map(|record| record.revision),
            before.map(|record| record.revision),
        );
        // The login saves again now that it holds no link.
        vault.save_entry(serde_json::json!({"id": login_id, "title": "Mail again"})).unwrap();
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_password_import_adds_new_logins_and_replaces_only_chosen_passwords() {
        use crate::password_import::{Choices, ImportedLogin, Status};
        let directory = std::env::temp_dir().join(format!("nuvori-password-import-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let saved = |vault: &mut UnlockedVault, url: &str, password: &str| vault.save_entry(serde_json::json!({"type": "PASSWORD",
            "title": "Saved", "primaryValue": "me", "secondaryValue": password, "tertiaryValue": url, "notes": "kept"})).unwrap()["id"].as_str().unwrap().to_owned();
        let same = saved(&mut vault, "https://same.example", "same");
        let changed = saved(&mut vault, "https://changed.example", "stale");
        let kept = saved(&mut vault, "https://kept.example", "old");
        let login = |url: &str, password: &str| ImportedLogin::new("Imported", "me", password, url, "");
        let logins = crate::password_import::Export { logins: vec![login("https://new.example/login", "n1"), login("https://skipped.example", "n2"),
            login("https://same.example/x", "same"), login("https://changed.example", "fresh"), login("https://kept.example", "new")], ..Default::default() };
        let review = vault.review_password_import(6, &logins).unwrap();
        assert_eq!(review.items.iter().map(|item| item.status).collect::<Vec<_>>(),
            [Status::New, Status::New, Status::AlreadySaved, Status::PasswordDiffers, Status::PasswordDiffers]);
        let choices = Choices { token: review.token.clone(), skip_new: vec![1], use_imported: vec![3], skip_cards: Vec::new() };

        // A matched login changed after the review (here its password, as a sync could): the
        // import is refused and nothing is saved.
        vault.save_entry(serde_json::json!({"id": kept, "secondaryValue": "older"})).unwrap();
        let before = vault.list_entries().unwrap().len();
        assert!(matches!(vault.import_passwords(6, &logins, &choices), Err(VaultError::ImportChanged)));
        assert_eq!(vault.list_entries().unwrap().len(), before);

        let choices = Choices { token: vault.review_password_import(6, &logins).unwrap().token, ..choices };
        let summary = vault.import_passwords(6, &logins, &choices).unwrap();
        assert_eq!((summary.added, summary.updated, summary.skipped_exact, summary.skipped_conflicts, summary.duplicate_rows), (1, 1, 1, 1, 1));
        let entries = vault.list_entries().unwrap();
        let by_url = |url: &str| entries.iter().find(|entry| entry["tertiaryValue"] == url).cloned();
        let added = by_url("https://new.example/login").unwrap();
        assert_eq!((added["type"].as_str(), added["title"].as_str(), added["secondaryValue"].as_str()), (Some("PASSWORD"), Some("Imported"), Some("n1")));
        assert!(by_url("https://skipped.example").is_none(), "an unticked new login isn't added");
        let updated = entries.iter().find(|entry| entry["id"] == changed.as_str()).unwrap();
        assert_eq!((updated["secondaryValue"].as_str(), updated["title"].as_str(), updated["notes"].as_str()), (Some("fresh"), Some("Saved"), Some("kept")),
            "only the password changes");
        assert_eq!(entries.iter().find(|entry| entry["id"] == kept.as_str()).unwrap()["secondaryValue"], "older");
        assert_eq!(entries.iter().find(|entry| entry["id"] == same.as_str()).unwrap()["secondaryValue"], "same");
        assert_eq!(vault.previous_passwords(&changed).unwrap().len(), 1, "the replaced password is kept in Previous passwords");
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn the_key_statement_matches_sqlcipher_syntax_without_growing_its_buffer() {
        let key: [u8; 32] = std::array::from_fn(|index| (index * 37 + 5) as u8);
        let statement = key_statement(&key);
        assert_eq!(statement.as_str(), format!("PRAGMA key = \"x'{}'\";", hex::encode(key)));
        // Exactly the reserved size: no reallocation left a copy of the key text behind.
        assert_eq!(statement.len(), statement.capacity());
    }

    #[test]
    fn a_new_vault_saves_its_argon2id_settings() {
        let directory = std::env::temp_dir().join(format!("nuvori-kdf-new-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        drop(store.create("synthetic-test-password").unwrap());
        let file = read_bootstrap(&directory);
        assert_eq!(file["formatVersion"], 2);
        assert_eq!(file["kdf"], serde_json::json!({"memoryKib": 65_536, "iterations": 3, "parallelism": 1}));
        drop(store.unlock("synthetic-test-password").unwrap());
        assert!(matches!(store.unlock("wrong-test-password"), Err(VaultError::WrongPasswordOrCorruptKey)));
        fs::remove_dir_all(directory).unwrap();
    }

    /// A Windows 2.2.9 vault: format 1, no settings in the file, always 64 MiB and 3 passes.
    #[test]
    fn a_format_1_vault_opens_and_is_saved_again_in_format_2() {
        let directory = std::env::temp_dir().join(format!("nuvori-kdf-legacy-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        vault.save_note(None, "Kept", "across the upgrade", None).unwrap();
        let key = vault.key;
        drop(vault);
        let mut legacy = wrap_vault_key(&key, "synthetic-test-password", KdfParams::LEGACY).unwrap();
        legacy.format_version = LEGACY_BOOTSTRAP_VERSION;
        legacy.kdf = None;
        let path = directory.join(BOOTSTRAP_FILE);
        write_new_bootstrap(&path, &legacy).unwrap();
        assert_eq!(read_bootstrap(&directory).get("kdf"), None, "the file looks like 2.2.9 wrote it");

        assert!(matches!(store.unlock("wrong-test-password"), Err(VaultError::WrongPasswordOrCorruptKey)));
        assert_eq!(read_bootstrap(&directory)["formatVersion"], 1, "a wrong password changes nothing");

        let vault = store.unlock("synthetic-test-password").unwrap();
        assert_eq!(vault.list_notes().unwrap()[0].title, "Kept");
        drop(vault);
        let upgraded = read_bootstrap(&directory);
        assert_eq!(upgraded["formatVersion"], 2);
        assert_eq!(upgraded["kdf"]["memoryKib"], 65_536);
        assert_ne!(upgraded["salt"], serde_json::to_value(&legacy.salt).unwrap(), "a new salt");

        // The same vault key is inside: the database and the Hello unlock keep working.
        let vault = store.unlock("synthetic-test-password").unwrap();
        assert_eq!(vault.key, key);
        drop(vault);
        assert!(fs::read_dir(&directory).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn edited_or_newer_key_files_are_refused_before_any_key_derivation() {
        let directory = std::env::temp_dir().join(format!("nuvori-kdf-limits-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        drop(store.create("synthetic-test-password").unwrap());
        let path = directory.join(BOOTSTRAP_FILE);
        let original = read_bootstrap(&directory);
        let edit = |change: &dyn Fn(&mut serde_json::Value)| {
            let mut file = original.clone();
            change(&mut file);
            fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
            store.unlock("synthetic-test-password").err()
        };
        // 4 GiB of memory or a thousand passes would freeze the unlock: refused.
        assert!(matches!(edit(&|file| file["kdf"]["memoryKib"] = 4_194_304.into()), Some(VaultError::InvalidBootstrap)));
        assert!(matches!(edit(&|file| file["kdf"]["iterations"] = 1_000.into()), Some(VaultError::InvalidBootstrap)));
        // Fewer passes than 2.2.9 used would weaken the file: refused.
        assert!(matches!(edit(&|file| file["kdf"]["iterations"] = 1.into()), Some(VaultError::InvalidBootstrap)));
        assert!(matches!(edit(&|file| file["kdf"]["parallelism"] = 8.into()), Some(VaultError::InvalidBootstrap)));
        assert!(matches!(edit(&|file| { file.as_object_mut().unwrap().remove("kdf"); }), Some(VaultError::InvalidBootstrap)));
        assert!(matches!(edit(&|file| file["formatVersion"] = 3.into()), Some(VaultError::UnsupportedBootstrap(3))));
        fs::write(&path, serde_json::to_vec(&original).unwrap()).unwrap();
        drop(store.unlock("synthetic-test-password").unwrap());
        fs::remove_dir_all(directory).unwrap();
    }

    /// Real Argon2id runs on this machine: the timed setting must take about the target time.
    #[test]
    fn calibration_on_this_machine_meets_the_target() {
        let target = std::time::Duration::from_millis(400);
        let params = KdfParams::calibrated_within(target).unwrap();
        assert!(params.valid(), "{params:?}");
        let salt = [7u8; 16];
        let started = std::time::Instant::now();
        derive("synthetic-test-password", &salt, params).unwrap();
        let took = started.elapsed();
        eprintln!("calibrated {params:?}: one derivation took {took:?} for a {target:?} target");
        if params.iterations > KdfParams::LEGACY.iterations && params.iterations < KDF_MAX_ITERATIONS {
            // A debug build and a busy test machine are noisy: allow a wide band around the target.
            assert!(took > target / 3 && took < target * 3, "{took:?} for {target:?}");
        }
    }

    #[test]
    fn passes_fill_about_one_second_within_the_limits() {
        // 44 ms per 64 MiB pass (measured on a desktop PC): about 23 passes for one second.
        assert_eq!(iterations_for(0.044, 1.0), 23);
        // A slow phone-class device keeps the 2.2.9 minimum, never less.
        assert_eq!(iterations_for(0.6, 1.0), 3);
        // A very fast device, or a timer that reports 0, stops at the maximum.
        assert_eq!(iterations_for(0.001, 1.0), KDF_MAX_ITERATIONS);
        assert_eq!(iterations_for(0.0, 1.0), KDF_MAX_ITERATIONS);
        // The legacy unlock measures 3 passes; the result is per pass.
        let params = KdfParams { iterations: iterations_for(0.264 / 3.0, 1.0), ..KdfParams::LEGACY };
        assert_eq!(params.iterations, 11);
        assert!(params.valid());
    }

    #[test]
    fn encrypted_vault_reopens_and_rejects_wrong_password() {
        let directory = std::env::temp_dir().join(format!("nuvori-vault-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store
            .create("twelve-character-password")
            .expect("vault must be created");
        assert!(store.is_initialized());
        vault.connection().execute(
            "INSERT INTO vault_records (entity_type, entity_id, payload_ciphertext, revision, record_version_json) VALUES ('entry', 'one', 'secret-test-value', 1, '{}')",
            [],
        ).expect("test record must be stored");
        drop(vault);

        let bytes = fs::read(directory.join(DATABASE_FILE)).expect("database must exist");
        assert!(!bytes.starts_with(b"SQLite format 3"));
        assert!(
            !bytes
                .windows(b"secret-test-value".len())
                .any(|part| part == b"secret-test-value")
        );
        assert!(matches!(
            store.unlock("wrong-password-123"),
            Err(VaultError::WrongPasswordOrCorruptKey)
        ));
        let mut reopened = store
            .unlock("twelve-character-password")
            .expect("vault must reopen");
        let value: String = reopened
            .connection()
            .query_row(
                "SELECT payload_ciphertext FROM vault_records WHERE entity_id = 'one'",
                [],
                |row| row.get(0),
            )
            .expect("test record must survive restart");
        assert_eq!(value, "secret-test-value");
        drop(reopened);
        fs::remove_dir_all(directory).expect("test directory must be removed");
    }

    #[test]
    fn notes_survive_reopen_and_delete_from_encrypted_vault() {
        let directory = std::env::temp_dir().join(format!("nuvori-notes-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let note = vault
            .save_note(None, "Travel", "Recovery phrase stays private", None)
            .unwrap();
        assert_eq!(vault.note_count().unwrap(), 1);
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 1);
        let (mutation_id, occurred_at, ciphertext, nonce, signature, hash): (String, String, String, String, String, String) = vault.connection().query_row(
            "SELECT mutation_id, occurred_at_utc, payload_ciphertext, payload_nonce, device_signature, hash FROM sync_operations WHERE entity_id = ?1",
            [&note.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        ).unwrap();
        let identity = vault.identity_store.get_or_create().unwrap();
        let vault_id: String = vault
            .connection()
            .query_row("SELECT vault_id FROM local_sync_settings", [], |row| {
                row.get(0)
            })
            .unwrap();
        let operation = ChangeRecord::create(
            vault_id,
            &identity.device_id,
            1,
            GENESIS_HASH,
            mutation_id,
            "entry",
            &note.id,
            ChangeKind::Upsert,
            0,
            RecordVersion::from_entries([(&identity.device_id, 1)]),
            occurred_at,
            ciphertext,
            nonce,
            signature.clone(),
        );
        assert_eq!(operation.hash, hash);
        let signature: [u8; 64] = URL_SAFE_NO_PAD
            .decode(signature)
            .unwrap()
            .try_into()
            .unwrap();
        assert!(verify_signature(
            &identity.public_key,
            &operation.signing_bytes(),
            &signature
        ));
        let payload: serde_json::Value =
            serde_json::from_slice(&payload::decrypt(&vault.key, &operation).unwrap()).unwrap();
        assert_eq!(payload["entry"]["type"], "NOTE");
        assert_eq!(payload["entry"]["notes"], note.body);
        assert_eq!(payload["groupIds"], serde_json::json!([]));
        drop(vault);

        let database = fs::read(directory.join(DATABASE_FILE)).unwrap();
        assert!(
            !database
                .windows(note.body.len())
                .any(|window| window == note.body.as_bytes())
        );

        let mut reopened = store.unlock("twelve-character-password").unwrap();
        assert_eq!(reopened.list_notes().unwrap()[0].body, note.body);
        let edited = reopened
            .save_note(Some(&note.id), "Travel updated", "New contents", None)
            .unwrap();
        assert_eq!(edited.id, note.id);
        assert_eq!(edited.created_at, note.created_at);
        assert_eq!(
            ChangeStore::operation_count(reopened.connection()).unwrap(),
            2
        );
        reopened.delete_note(&note.id).unwrap();
        assert_eq!(
            ChangeStore::operation_count(reopened.connection()).unwrap(),
            3
        );
        let tombstones: u32 = reopened
            .connection()
            .query_row(
                "SELECT count(*) FROM sync_tombstones WHERE entity_id = ?1",
                [&note.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tombstones, 1);
        assert!(reopened.list_notes().unwrap().is_empty());
        assert!(matches!(
            reopened.delete_note(&note.id),
            Err(VaultError::NoteNotFound)
        ));
        drop(reopened);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn enrolled_vault_uses_shared_content_key_for_new_changes() {
        let directory = std::env::temp_dir().join(format!("nuvori-enrolled-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        vault
            .connection()
            .execute(
                "INSERT INTO sync_group_state (vault_id, content_key, transport_secret)
                 VALUES ('android-vault', ?1, ?2)",
                params![[7_u8; 32].as_slice(), [8_u8; 32].as_slice()],
            )
            .unwrap();
        vault
            .connection()
            .execute(
                "UPDATE local_sync_settings SET vault_id = 'android-vault' WHERE id = 1",
                [],
            )
            .unwrap();
        let note = vault
            .save_note(None, "Imported", "New shared note", None)
            .unwrap();
        let (mutation_id, device_id, ciphertext, nonce, signature, occurred_at):
            (String, String, String, String, String, String) = vault
            .connection()
            .query_row(
                "SELECT mutation_id, device_id, payload_ciphertext, payload_nonce,
                        device_signature, occurred_at_utc FROM sync_operations WHERE entity_id = ?1",
                [&note.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
            )
            .unwrap();
        let operation = ChangeRecord::create(
            "android-vault",
            &device_id,
            1,
            GENESIS_HASH,
            mutation_id,
            "entry",
            &note.id,
            ChangeKind::Upsert,
            0,
            RecordVersion::from_entries([(&device_id, 1)]),
            occurred_at,
            ciphertext,
            nonce,
            signature,
        );
        assert!(payload::decrypt(&vault.key, &operation).is_err());
        let plaintext = payload::decrypt(&[7_u8; 32], &operation).unwrap();
        let entry: serde_json::Value = serde_json::from_slice(&plaintext).unwrap();
        assert_eq!(entry["entry"]["notes"], "New shared note");
        vault
            .connection()
            .execute(
                "INSERT INTO sync_membership_events (vault_id, sequence, event_json)
             VALUES ('android-vault', 1, '{}')",
                [],
            )
            .unwrap();
        vault
            .connection()
            .execute("DELETE FROM sync_group_state", [])
            .unwrap();
        assert!(matches!(
            vault.save_note(None, "Unsafe", "Missing shared key", None),
            Err(VaultError::InvalidVaultKey)
        ));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn leaving_group_keeps_local_content_and_rebuilds_its_history() {
        use p256::{
            SecretKey,
            pkcs8::{EncodePrivateKey, EncodePublicKey},
        };
        let directory = std::env::temp_dir().join(format!("nuvori-leave-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        vault.connection().execute(
            "INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES ('android-vault', ?1, ?2)",
            params![[7_u8; 32].as_slice(), [8_u8; 32].as_slice()],
        ).unwrap();
        vault
            .connection()
            .execute(
                "UPDATE local_sync_settings SET vault_id = 'android-vault' WHERE id = 1",
                [],
            )
            .unwrap();
        let group = vault.save_group(None, "Notes", "", "NOTE").unwrap();
        let note = vault
            .save_note(
                None,
                "Kept note",
                "Private content",
                Some(vec![group.id.clone()]),
            )
            .unwrap();
        let entry = vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Example login", "primaryValue": "someone", "secondaryValue": "secret"})).unwrap();
        let entry_id = entry["id"].as_str().unwrap();
        vault
            .add_entry_photo(
                entry_id,
                "image/gif",
                &URL_SAFE_NO_PAD.encode(b"GIF89aexample"),
            )
            .unwrap();
        let secret = SecretKey::from_slice(&[9; 32]).unwrap();
        let passkey = VaultPasskey {
            id: URL_SAFE_NO_PAD.encode([7; 32]),
            rp_id: "example.com".to_owned(),
            user_handle: URL_SAFE_NO_PAD.encode([3; 16]),
            username: "alice".to_owned(),
            display_name: "Alice".to_owned(),
            private_key: URL_SAFE_NO_PAD.encode(secret.to_pkcs8_der().unwrap().as_bytes()),
            public_key: URL_SAFE_NO_PAD
                .encode(secret.public_key().to_public_key_der().unwrap().as_bytes()),
            created_at: 100,
        };
        vault.save_passkey(passkey).unwrap();
        vault.connection().execute(
            "INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES ('android-vault', 1, '{}')", [],
        ).unwrap();
        vault.connection().execute(
            "INSERT INTO sync_conflicts (conflict_id, entity_type, entity_id, local_change_hash, remote_change_hash, local_version_json, remote_version_json, detected_at_utc) VALUES ('conflict', 'entry', 'unresolved', 'local', 'remote', '{}', '{}', 'now')", [],
        ).unwrap();
        assert!(matches!(
            vault.stop_sharing(),
            Err(VaultError::PendingConflicts)
        ));
        assert!(vault.is_enrolled().unwrap());
        vault
            .connection()
            .execute("DELETE FROM sync_conflicts", [])
            .unwrap();

        vault.stop_sharing().unwrap();
        assert!(!vault.is_enrolled().unwrap());
        assert_eq!(vault.list_notes().unwrap()[0].body, "Private content");
        assert_eq!(vault.list_notes().unwrap()[0].group_ids, vec![group.id]);
        assert_eq!(vault.list_entries().unwrap()[0]["secondaryValue"], "secret");
        assert_eq!(vault.list_entry_photos(entry_id).unwrap().len(), 1);
        assert_eq!(vault.list_passkeys().unwrap()[0].rp_id, "example.com");
        assert_eq!(vault.local_change_count().unwrap(), 4);
        let vault_id: String = vault
            .connection()
            .query_row(
                "SELECT vault_id FROM local_sync_settings WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_ne!(vault_id, "android-vault");
        let old_operations: i64 = vault
            .connection()
            .query_row(
                "SELECT count(*) FROM sync_operations WHERE vault_id = 'android-vault'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(old_operations, 0);
        vault
            .save_note(Some(&note.id), "Kept note", "Edited after leaving", None)
            .unwrap();
        drop(vault);
        let reopened = store.unlock("twelve-character-password").unwrap();
        assert_eq!(
            reopened.list_notes().unwrap()[0].body,
            "Edited after leaving"
        );
        assert_eq!(reopened.local_change_count().unwrap(), 5);
        drop(reopened);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn version_zero_vault_gains_photo_metadata_without_losing_photos() {
        let directory = std::env::temp_dir().join(format!("nuvori-schema-test-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("correct horse battery staple").unwrap();
        let entry = vault
            .save_entry(serde_json::json!({
                "type": "CARD", "title": "Card", "primaryValue": "4111111111111111"
            }))
            .unwrap();
        let entry_id = entry["id"].as_str().unwrap().to_owned();
        // Rebuild the photo table exactly as builds before schema version 1 created it.
        vault
            .connection()
            .execute_batch(
                "DROP TABLE local_entry_photos;
                 CREATE TABLE local_entry_photos (
                     id TEXT NOT NULL PRIMARY KEY, entry_id TEXT NOT NULL,
                     mime_type TEXT NOT NULL, data BLOB NOT NULL
                 );
                 PRAGMA user_version = 0;",
            )
            .unwrap();
        vault
            .connection()
            .execute(
                "INSERT INTO local_entry_photos (id, entry_id, mime_type, data) VALUES ('old-photo', ?1, 'image/png', ?2)",
                params![entry_id, b"\x89PNG\r\n\x1a\nold".to_vec()],
            )
            .unwrap();
        drop(vault);

        let mut vault = store.unlock("correct horse battery staple").unwrap();
        let version: i64 = vault
            .connection()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, LOCAL_SCHEMA_VERSION);
        let photos = vault.list_entry_photos(&entry_id).unwrap();
        assert_eq!(photos.len(), 1);
        assert_eq!((photos[0].id.as_str(), photos[0].is_cover, photos[0].added_at), ("old-photo", false, 0));
        vault
            .add_entry_photo(&entry_id, "image/png", &base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nnew"))
            .unwrap();
        let photos = vault.list_entry_photos(&entry_id).unwrap();
        assert!(photos.iter().all(|photo| !photo.is_cover) && photos[1].added_at > 0, "a new photo is never the cover by itself");
        drop(vault);
        // Reopening at the current version is a no-op.
        let vault = store.unlock("correct horse battery staple").unwrap();
        assert_eq!(vault.list_entry_photos(&entry_id).unwrap().len(), 2);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn hello_key_opens_vault_and_reset_removes_it() {
        let directory = std::env::temp_dir().join(format!("nuvori-hello-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        vault
            .save_note(None, "Hello note", "Still encrypted", None)
            .unwrap();
        // A stand-in signer replaces the Windows Hello prompt; the file format and DPAPI are real.
        let sealed = hello::seal(vault.key_for_hello(), hello::test_signer(1)).unwrap();
        store.enable_hello(&sealed).unwrap();
        assert!(store.hello_enabled());
        drop(vault);
        let key = hello::open(&store.hello_file().unwrap(), hello::test_signer(1)).unwrap();
        let reopened = store.unlock_hello(&key).unwrap();
        assert_eq!(reopened.list_notes().unwrap()[0].body, "Still encrypted");
        drop(reopened);
        // A different Hello key cannot open the file, and the vault stays intact.
        assert!(hello::open(&store.hello_file().unwrap(), hello::test_signer(2)).is_err());
        assert!(store.is_initialized() && store.hello_enabled());
        store.disable_hello().unwrap();
        assert!(!store.hello_enabled());
        let vault = store.unlock("twelve-character-password").unwrap();
        let sealed = hello::seal(vault.key_for_hello(), hello::test_signer(1)).unwrap();
        store.enable_hello(&sealed).unwrap();
        drop(vault);
        store.reset_files().unwrap();
        assert!(!store.hello_enabled());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn hello_opens_the_vault_only_inside_the_master_password_window() {
        let directory = std::env::temp_dir().join(format!("nuvori-hello-window-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let vault = store.create("twelve-character-password").unwrap();
        let sealed = hello::seal(vault.key_for_hello(), hello::test_signer(1)).unwrap();
        store.enable_hello(&sealed).unwrap();
        // Creating the vault typed the master password: 1 day of Windows Hello.
        assert_eq!(store.master_password_interval(&vault), crate::hello_window::DAY_MS);
        assert_eq!(store.hello_lock_screen(), "ready");
        drop(vault);
        let key = hello::open(&store.hello_file().unwrap(), hello::test_signer(1)).unwrap();
        let vault = store.unlock_hello(&key).unwrap();

        // A new choice ends the window: Hello refuses until the master password is typed.
        assert!(store.set_master_password_interval(&vault, crate::hello_window::WEEK_MS).unwrap());
        assert!(!store.set_master_password_interval(&vault, crate::hello_window::WEEK_MS).unwrap());
        assert!(store.set_master_password_interval(&vault, 3_600_000).is_err());
        assert_eq!(store.hello_lock_screen(), "password");
        drop(vault);
        let refused = store.unlock_hello(&key).err().unwrap();
        assert_eq!(refused.to_string(), format!("Windows Hello unlock failed: {}", crate::hello_window::CLOSED));
        let mut vault = store.unlock("twelve-character-password").unwrap();
        assert_eq!(store.hello_lock_screen(), "ready");

        // Past the window, or with the clock set back, Hello refuses again.
        let now = now_millis().unwrap();
        vault.connection().execute("UPDATE hello_window SET password_at = ?1, last_seen_at = ?1", [now - crate::hello_window::WEEK_MS]).unwrap();
        drop(vault);
        assert!(store.unlock_hello(&key).is_err());
        let mut vault = store.unlock("twelve-character-password").unwrap();
        vault.connection().execute("UPDATE hello_window SET last_seen_at = ?1", [now + 3_600_000]).unwrap();
        drop(vault);
        assert!(store.unlock_hello(&key).is_err());

        // Every unlock: the button never shows and Hello never opens the vault.
        let vault = store.unlock("twelve-character-password").unwrap();
        assert!(store.set_master_password_interval(&vault, 0).unwrap());
        drop(vault);
        assert_eq!(store.hello_lock_screen(), "everyUnlock");
        let _ = store.unlock("twelve-character-password").unwrap();
        assert_eq!(store.hello_lock_screen(), "everyUnlock");
        let refused = store.unlock_hello(&key).err().unwrap();
        assert_eq!(refused.to_string(), format!("Windows Hello unlock failed: {}", crate::hello_window::EVERY_UNLOCK));

        store.disable_hello().unwrap();
        assert!(!directory.join(crate::hello_window::HINT_FILE).exists());
        store.reset_files().unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_hello_file_opens_once_and_is_replaced() {
        let directory = std::env::temp_dir().join(format!("nuvori-hello-legacy-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let vault = store.create("twelve-character-password").unwrap();
        let key = Zeroizing::new(*vault.key_for_hello());
        drop(vault);
        // A file from Nuvori 2.2.3 and earlier: the vault key under DPAPI only.
        fs::write(directory.join(HELLO_FILE), hello::protect_legacy_for_test(&key)).unwrap();
        assert!(store.hello_enabled());
        let saved = store.hello_file().unwrap();
        assert!(hello::is_legacy(&saved));
        assert!(store.enable_hello(&saved).is_err(), "a legacy file is never saved again");
        let legacy_key = hello::open_legacy(&saved).unwrap();
        drop(store.unlock_hello(&legacy_key).unwrap());
        // The upgrade the unlock command performs right after.
        store.enable_hello(&hello::seal(&legacy_key, hello::test_signer(1)).unwrap()).unwrap();
        let upgraded = store.hello_file().unwrap();
        assert!(!hello::is_legacy(&upgraded));
        assert_eq!(*hello::open(&upgraded, hello::test_signer(1)).unwrap(), *key);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn reset_removes_only_this_vault_after_password_check() {
        let directory = std::env::temp_dir().join(format!("nuvori-reset-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        vault
            .save_note(None, "Delete me", "Local content", None)
            .unwrap();
        drop(vault);
        assert!(matches!(
            store.verify_password("wrong-password-123"),
            Err(VaultError::WrongPasswordOrCorruptKey)
        ));
        assert!(store.is_initialized());
        store.verify_password("twelve-character-password").unwrap();
        let recovery_record = directory.join(crate::recovery_kit::FILE_NAME);
        fs::write(&recovery_record, b"NVRK\x01 a Recovery Kit record").unwrap();
        store.reset_files().unwrap();
        assert!(!store.is_initialized());
        assert!(!recovery_record.exists(), "the Recovery Kit record goes with the vault");
        let fresh = store.create("another-long-password").unwrap();
        assert!(fresh.list_notes().unwrap().is_empty());
        drop(fresh);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_new_vault_never_keeps_a_recovery_kit_record_from_an_earlier_one() {
        // An older Nuvori's "start fresh" doesn't know the record and leaves it behind.
        let directory = std::env::temp_dir().join(format!("nuvori-recovery-leftover-{}", Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let recovery_record = directory.join(crate::recovery_kit::FILE_NAME);
        fs::write(&recovery_record, b"NVRK\x01 a Recovery Kit record").unwrap();
        let store = VaultStore::new(&directory);
        assert!(!store.is_initialized(), "a record alone is not a vault");
        let vault = store.create("twelve-character-password").unwrap();
        assert!(!recovery_record.exists());
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn previous_local_notes_are_backfilled_once() {
        let directory =
            std::env::temp_dir().join(format!("nuvori-note-upgrade-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        vault.connection().execute(
            "INSERT INTO local_notes (id, title, body, created_at, updated_at) VALUES ('old-note', 'Old', 'Existing content', 123, 456)",
            [],
        ).unwrap();
        drop(vault);

        let vault = store.unlock("twelve-character-password").unwrap();
        assert_eq!(vault.list_notes().unwrap()[0].body, "Existing content");
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), 1);
        drop(vault);
        let vault = store.unlock("twelve-character-password").unwrap();
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), 1);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn failed_change_does_not_edit_visible_note() {
        let directory = std::env::temp_dir().join(format!("nuvori-note-atomic-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let note = vault.save_note(None, "First", "Original", None).unwrap();
        vault
            .connection()
            .execute_batch(
                "CREATE TRIGGER reject_new_operation BEFORE INSERT ON sync_operations
             BEGIN SELECT RAISE(ABORT, 'simulated operation failure'); END;",
            )
            .unwrap();

        assert!(matches!(
            vault.save_note(Some(&note.id), "Changed", "New contents", None),
            Err(VaultError::Store(StoreError::Sqlite(_)))
        ));
        assert_eq!(vault.list_notes().unwrap()[0].body, "Original");
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 1);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn browser_update_preserves_the_entry_and_rejects_stale_approval() {
        use sha2::{Digest, Sha256};
        let directory = std::env::temp_dir().join(format!("nuvori-browser-update-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let entry = vault.save_entry(serde_json::json!({
            "type": "PASSWORD", "title": "Personal account", "primaryValue": "alice",
            "secondaryValue": "old-secret", "tertiaryValue": "https://example.com",
            "notes": "Keep these notes", "favorite": true
        })).unwrap();
        let id = entry["id"].as_str().unwrap();
        let old_hash: [u8; 32] = Sha256::digest(b"old-secret").into();
        assert!(vault.review_browser_login("https://example.com", "alice", "new-secret").is_err());
        assert_eq!(vault.local_change_count().unwrap(), 1);
        assert!(vault.update_browser_login("https://other.example.com", id, "alice", "new-secret", &old_hash).is_err());
        vault.save_entry(serde_json::json!({"id": id, "type": "PASSWORD", "title": "Personal account", "secondaryValue": "edited-in-app"})).unwrap();
        assert!(matches!(vault.update_browser_login("https://example.com", id, "alice", "new-secret", &old_hash), Err(VaultError::BrowserLoginConflict)));
        assert_eq!(vault.selected_login(id, "https://example.com").unwrap().unwrap().1, "edited-in-app");
        let fresh_hash: [u8; 32] = Sha256::digest(b"edited-in-app").into();
        vault.update_browser_login("https://example.com", id, "alice", "new-secret", &fresh_hash).unwrap();
        let saved = vault.list_entries().unwrap().remove(0);
        for field in ["id", "title", "notes", "favorite", "createdAt", "primaryValue", "tertiaryValue", "groupIds"] { assert_eq!(saved[field], entry[field], "{field}"); }
        assert_eq!(saved["secondaryValue"], "new-secret");
        assert_eq!(vault.local_change_count().unwrap(), 3);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn an_email_typed_in_another_case_is_the_same_account_and_other_names_keep_their_case() {
        use sha2::{Digest, Sha256};
        let directory = std::env::temp_dir().join(format!("nuvori-browser-case-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        assert!(vault.save_new_browser_login("https://example.com", "alice@example.com", "alice-secret", None).unwrap());
        assert!(vault.save_new_browser_login("https://example.com", "Bob", "bob-secret", None).unwrap());
        // Same password: already saved, no second login for "Alice@Example.com".
        assert!(!vault.review_browser_login("https://example.com", "Alice@Example.com", "alice-secret").unwrap());
        assert!(!vault.save_new_browser_login("https://example.com", "ALICE@example.com", "alice-secret", None).unwrap());
        // New password: an update of the saved login, never a new one.
        assert!(matches!(vault.review_browser_login("https://example.com", "Alice@Example.com", "changed"), Err(VaultError::BrowserLoginConflict)));
        let id = vault.matching_logins("https://example.com").unwrap().into_iter().find(|(_, _, user)| user == "alice@example.com").unwrap().0;
        let hash: [u8; 32] = Sha256::digest(b"alice-secret").into();
        vault.update_browser_login("https://example.com", &id, "Alice@Example.com", "changed", &hash).unwrap();
        let (saved_user, saved_password) = vault.selected_login(&id, "https://example.com").unwrap().unwrap();
        assert_eq!((saved_user.as_str(), saved_password.as_str()), ("alice@example.com", "changed"), "the saved username keeps its case");
        // A name that is not an e-mail address keeps its case: "bob" is another account.
        assert!(vault.review_browser_login("https://example.com", "bob", "bob-secret").unwrap());
        assert_eq!(vault.matching_logins("https://example.com").unwrap().len(), 2);
        assert!(crate::browser::same_account("a@b.co", "A@B.CO"));
        assert!(!crate::browser::same_account("Bob", "bob"));
        assert!(!crate::browser::same_account("", "a@b.co"));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn password_only_and_titled_browser_logins_match_only_their_own_username() {
        use sha2::{Digest, Sha256};
        let directory = std::env::temp_dir().join(format!("nuvori-browser-title-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        assert!(vault.save_new_browser_login("https://example.com", "alice", "alice-secret", Some("  Work mail  ")).unwrap());
        assert!(vault.save_new_browser_login("https://example.com", "", "pin-secret", None).unwrap());
        let logins = vault.matching_logins("https://example.com").unwrap();
        let titles: BTreeMap<String, String> = logins.iter().map(|(_, title, user)| (user.clone(), title.clone())).collect();
        assert_eq!(titles["alice"], "Work mail");
        assert_eq!(titles[""], "example.com");
        // Same password-only capture again is already saved; a new password conflicts only with
        // the empty-username login, never with alice's.
        assert!(!vault.review_browser_login("https://example.com", "", "pin-secret").unwrap());
        assert!(matches!(vault.review_browser_login("https://example.com", "", "alice-secret"), Err(VaultError::BrowserLoginConflict)));
        assert!(matches!(vault.review_browser_login("https://example.com", "", "new-pin"), Err(VaultError::BrowserLoginConflict)));
        assert!(vault.review_browser_login("https://example.com", "bob", "pin-secret").unwrap());
        let empty_id = logins.iter().find(|(_, _, user)| user.is_empty()).unwrap().0.clone();
        let alice_id = logins.iter().find(|(_, _, user)| user == "alice").unwrap().0.clone();
        let alice_hash: [u8; 32] = Sha256::digest(b"alice-secret").into();
        assert!(matches!(vault.update_browser_login("https://example.com", &alice_id, "", "new-pin", &alice_hash), Err(VaultError::BrowserLoginConflict)));
        let pin_hash: [u8; 32] = Sha256::digest(b"pin-secret").into();
        vault.update_browser_login("https://example.com", &empty_id, "", "new-pin", &pin_hash).unwrap();
        assert_eq!(vault.selected_login(&alice_id, "https://example.com").unwrap().unwrap().1, "alice-secret");
        assert!(matches!(vault.save_new_browser_login("https://example.com", "carol", "x", Some("Bad\u{7}title")), Err(VaultError::InvalidEntry)));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn browser_login_save_is_origin_bound_and_does_not_overwrite_passwords() {
        let directory = std::env::temp_dir().join(format!("nuvori-browser-save-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        assert!(vault.save_new_browser_login("https://example.com", "alice", "first-secret", None).unwrap());
        assert_eq!(vault.local_change_count().unwrap(), 1);
        assert!(!vault.save_new_browser_login("https://example.com", "alice", "first-secret", None).unwrap());
        assert_eq!(vault.local_change_count().unwrap(), 1);
        assert!(matches!(vault.save_new_browser_login("https://example.com", "alice", "new-secret", None), Err(VaultError::BrowserLoginConflict)));
        assert!(matches!(vault.save_new_browser_login("https://example.com.evil.test", "  ", "secret", None), Err(VaultError::InvalidEntry)));
        assert!(vault.matching_logins("https://example.com.evil.test").unwrap().is_empty());
        assert_eq!(vault.matching_logins("https://example.com").unwrap()[0].2, "alice");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn login_entry_uses_android_fields_and_signed_change_history() {
        let directory = std::env::temp_dir().join(format!("nuvori-entry-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let created = vault
            .save_entry(serde_json::json!({
                "type": "PASSWORD", "title": "Example", "primaryValue": "alice",
                "secondaryValue": "secret", "tertiaryValue": "https://example.com"
            }))
            .unwrap();
        assert_eq!(created["type"], "PASSWORD");
        assert_eq!(created["cardKind"], "CREDIT");
        assert_eq!(
            vault.matching_logins("https://example.com").unwrap().len(),
            1
        );
        assert!(
            vault
                .matching_logins("https://login.example.com")
                .unwrap()
                .is_empty()
        );
        assert!(
            vault
                .selected_login(created["id"].as_str().unwrap(), "https://login.example.com")
                .unwrap()
                .is_none()
        );
        assert_eq!(vault.entry_counts().unwrap()["PASSWORD"], 1);
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 1);
        let id = created["id"].as_str().unwrap();
        let changed = vault
            .save_entry(serde_json::json!({
                "id": id, "type": "PASSWORD", "title": "Example renamed"
            }))
            .unwrap();
        assert_eq!(changed["secondaryValue"], "secret");
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 2);
        assert!(matches!(
            vault.save_entry(serde_json::json!({
                "id": id, "type": "CARD", "title": "Wrong type", "primaryValue": "1234"
            })),
            Err(VaultError::InvalidEntry)
        ));
        drop(vault);

        let mut vault = store.unlock("twelve-character-password").unwrap();
        assert_eq!(vault.list_entries().unwrap()[0]["title"], "Example renamed");
        vault.delete_entry(id).unwrap();
        assert!(vault.list_entries().unwrap().is_empty());
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 3);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn entry_photos_are_encrypted_database_data_and_do_not_change_signed_history() {
        let directory = std::env::temp_dir().join(format!("nuvori-entry-photo-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let entry = vault
            .save_entry(serde_json::json!({
                "type": "CARD", "title": "Travel card", "primaryValue": "4111111111111111"
            }))
            .unwrap();
        let entry_id = entry["id"].as_str().unwrap();
        let image = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nphoto");
        vault
            .add_entry_photo(entry_id, "image/png", &image)
            .unwrap();
        assert_eq!(vault.list_entry_photos(entry_id).unwrap().len(), 1);
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 1);
        assert!(matches!(
            vault.add_entry_photo(entry_id, "image/png", "YWJj"),
            Err(VaultError::InvalidPhoto)
        ));
        drop(vault);

        let database = fs::read(directory.join(DATABASE_FILE)).unwrap();
        assert!(!database.windows(5).any(|window| window == b"photo"));
        let mut vault = store.unlock("twelve-character-password").unwrap();
        let photos = vault.list_entry_photos(entry_id).unwrap();
        assert_eq!(photos.len(), 1);
        vault.delete_entry(entry_id).unwrap();
        assert!(vault.list_entry_photos(entry_id).is_err());
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn notes_hold_photos_placed_by_id_and_rotate_or_crop_keeps_the_id() {
        let directory = std::env::temp_dir().join(format!("nuvori-note-photos-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let note = vault.save_note(None, "Passport", "Renew in 2031", None).unwrap();
        let png = |tail: &[u8]| {
            base64::engine::general_purpose::STANDARD.encode([b"\x89PNG\r\n\x1a\n".as_slice(), tail].concat())
        };
        // A note takes photos like any item (note-photo-block.md section 9).
        let first = vault.add_entry_photo_with_id(&note.id, "image/png", &png(b"one"), None).unwrap();
        // The editor's id, placed in the note's text before saving, becomes the photo's id.
        let placed = "3f0c6a52-6c1e-4a8e-9a39-0f1f0b7f2d11";
        assert_eq!(vault.add_entry_photo_with_id(&note.id, "image/png", &png(b"two"), Some(placed)).unwrap(), placed);
        assert!(matches!(vault.add_entry_photo_with_id(&note.id, "image/png", &png(b"again"), Some(placed)), Err(VaultError::InvalidPhoto)));
        assert!(matches!(vault.add_entry_photo_with_id(&note.id, "image/png", &png(b"bad"), Some("../x")), Err(VaultError::InvalidPhoto)));
        assert!(matches!(vault.add_entry_photo_with_id("no-such-note", "image/png", &png(b"x"), None), Err(VaultError::EntryNotFound)));
        let photos = vault.list_entry_photos(&note.id).unwrap();
        assert_eq!(photos.iter().map(|photo| photo.id.as_str()).collect::<Vec<_>>(), [first.as_str(), placed]);

        // Rotate or crop: the same id, the new image, the cover mark kept.
        vault.replace_entry_photo(placed, "image/png", &png(b"rotated")).unwrap();
        let photos = vault.list_entry_photos(&note.id).unwrap();
        let edited = photos.iter().find(|photo| photo.id == placed).unwrap();
        assert!(edited.data_url.ends_with(&png(b"rotated")) && !edited.is_cover);
        assert!(matches!(vault.replace_entry_photo(placed, "image/png", "YWJj"), Err(VaultError::InvalidPhoto)));
        assert!(matches!(vault.replace_entry_photo("no-such-photo", "image/png", &png(b"x")), Err(VaultError::PhotoNotFound)));

        // In a sync group the replaced image travels as a photo upsert with the same id.
        vault
            .connection()
            .execute(
                "INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES ('android-vault', ?1, ?2)",
                params![[7_u8; 32].as_slice(), [8_u8; 32].as_slice()],
            )
            .unwrap();
        vault.connection().execute("UPDATE local_sync_settings SET vault_id = 'android-vault' WHERE id = 1", []).unwrap();
        assert_eq!(vault.publish_unsynced_photos().unwrap(), 2, "a note's photos are published too");
        let before = ChangeStore::operation_count(vault.connection()).unwrap();
        vault.replace_entry_photo(&first, "image/png", &png(b"cropped")).unwrap();
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), before + 1);
        let upserts: i64 = vault
            .connection()
            .query_row("SELECT count(*) FROM sync_operations WHERE entity_type = 'photo' AND entity_id = ?1", [&first], |row| row.get(0))
            .unwrap();
        assert_eq!(upserts, 2);

        // Deleting the note deletes its photos, and the group is told about each one.
        vault.delete_note(&note.id).unwrap();
        let left: i64 = vault.connection().query_row("SELECT count(*) FROM local_entry_photos", [], |row| row.get(0)).unwrap();
        assert_eq!(left, 0);
        let tombstones: i64 = vault
            .connection()
            .query_row("SELECT count(*) FROM sync_tombstones WHERE entity_type = 'photo'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tombstones, 2);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_chosen_photo_covers_the_item_and_a_shared_one_tells_the_group() {
        let directory = std::env::temp_dir().join(format!("nuvori-cover-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let entry = vault
            .save_entry(serde_json::json!({
                "type": "CARD", "title": "Travel card", "primaryValue": "4111111111111111"
            }))
            .unwrap();
        let entry_id = entry["id"].as_str().unwrap().to_owned();
        let png = |tail: &[u8]| {
            base64::engine::general_purpose::STANDARD
                .encode([b"\x89PNG\r\n\x1a\n".as_slice(), tail].concat())
        };
        vault.add_entry_photo(&entry_id, "image/png", &png(b"one")).unwrap();
        vault.add_entry_photo(&entry_id, "image/png", &png(b"two")).unwrap();
        // A new photo is never the cover by itself: the owner chooses one, and the cover is listed first.
        let photos = vault.list_entry_photos(&entry_id).unwrap();
        assert_eq!((photos.len(), photos[0].is_cover, photos[1].is_cover), (2, false, false));
        let (first, second) = (photos[0].id.clone(), photos[1].id.clone());

        vault.set_cover_photo(&second).unwrap();
        let photos = vault.list_entry_photos(&entry_id).unwrap();
        assert_eq!((photos[0].id.as_str(), photos[0].is_cover, photos[1].is_cover), (second.as_str(), true, false));
        // Chosen here: it never waits for Show in lists (covers in lists, cover_thumbs.rs). A card's
        // cover never shows in lists, so it never waits either.
        assert!(!photos[0].cover_waits && !photos[1].cover_waits);
        // On its own the choice is kept here: these photos were never part of a signed history.
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 1);
        assert!(matches!(vault.set_cover_photo("no-such-photo"), Err(VaultError::PhotoNotFound)));

        // In a sync group it travels as Android's `photo_cover` change: the item names the photo.
        vault
            .connection()
            .execute(
                "INSERT INTO sync_group_state (vault_id, content_key, transport_secret)
                 VALUES ('android-vault', ?1, ?2)",
                params![[7_u8; 32].as_slice(), [8_u8; 32].as_slice()],
            )
            .unwrap();
        vault
            .connection()
            .execute("UPDATE local_sync_settings SET vault_id = 'android-vault' WHERE id = 1", [])
            .unwrap();
        assert_eq!(vault.publish_unsynced_photos().unwrap(), 2);
        vault.set_cover_photo(&first).unwrap();
        let photos = vault.list_entry_photos(&entry_id).unwrap();
        assert_eq!((photos[0].id.as_str(), photos[0].is_cover, photos[1].is_cover), (first.as_str(), true, false));
        let (mutation_id, device_id, kind, ciphertext, nonce, occurred_at, signature):
            (String, String, String, String, String, String, String) = vault
            .connection()
            .query_row(
                "SELECT mutation_id, device_id, kind, payload_ciphertext, payload_nonce,
                        occurred_at_utc, device_signature FROM sync_operations
                 WHERE entity_type = 'photo_cover' AND entity_id = ?1",
                [&entry_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)),
            )
            .unwrap();
        assert_eq!(kind, "upsert");
        let operation = ChangeRecord::create(
            "android-vault",
            &device_id,
            4,
            GENESIS_HASH,
            mutation_id,
            "photo_cover",
            &entry_id,
            ChangeKind::Upsert,
            0,
            RecordVersion::from_entries([(&device_id, 1)]),
            occurred_at,
            ciphertext,
            nonce,
            signature,
        );
        let payload: serde_json::Value =
            serde_json::from_slice(&payload::decrypt(&[7_u8; 32], &operation).unwrap()).unwrap();
        assert_eq!(payload, serde_json::json!({"coverPhotoId": first}));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn folder_membership_is_saved_in_the_signed_entry_and_survives_reopen() {
        let directory = std::env::temp_dir().join(format!("nuvori-folders-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let folder = vault
            .save_group(None, "Work", "Shared work items", "PASSWORD")
            .unwrap();
        let entry = vault
            .save_entry(serde_json::json!({
                "type": "PASSWORD", "title": "Work account", "secondaryValue": "secret",
                "groupIds": [folder.id]
            }))
            .unwrap();
        assert_eq!(entry["groupIds"], serde_json::json!([folder.id]));
        let id = entry["id"].as_str().unwrap().to_owned();
        let group_id = folder.id.clone();
        let operation: (String, String, String, String, String, String, i64, String) = vault.connection().query_row(
            "SELECT vault_id, device_id, mutation_id, occurred_at_utc, payload_ciphertext, payload_nonce, sequence, previous_hash
             FROM sync_operations WHERE entity_type = 'entry' AND entity_id = ?1", [&id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?))
        ).unwrap();
        let change = ChangeRecord::create(
            operation.0,
            operation.1.clone(),
            operation.6 as u64,
            operation.7,
            operation.2,
            "entry",
            &id,
            ChangeKind::Upsert,
            0,
            RecordVersion::from_entries([(&operation.1, 1)]),
            operation.3,
            operation.4,
            operation.5,
            "",
        );
        let payload: serde_json::Value =
            serde_json::from_slice(&payload::decrypt(&vault.key, &change).unwrap()).unwrap();
        assert_eq!(payload["groupIds"], serde_json::json!([group_id]));
        drop(vault);
        let mut vault = store.unlock("twelve-character-password").unwrap();
        assert_eq!(
            vault.list_entries().unwrap()[0]["groupIds"],
            serde_json::json!([group_id])
        );
        assert!(matches!(
            vault.save_entry(serde_json::json!({
                "type": "CARD", "title": "Wrong category", "primaryValue": "4111",
                "groupIds": [group_id]
            })),
            Err(VaultError::InvalidEntry)
        ));
        let notes_folder = vault.save_group(None, "Private notes", "", "NOTE").unwrap();
        let note = vault
            .save_note(
                None,
                "Plan",
                "Keep this",
                Some(vec![notes_folder.id.clone()]),
            )
            .unwrap();
        assert_eq!(
            vault.list_notes().unwrap()[0].group_ids,
            vec![notes_folder.id.clone()]
        );
        assert!(matches!(
            vault.save_note(
                Some(&note.id),
                "Plan",
                "Keep this",
                Some(vec![group_id.clone()])
            ),
            Err(VaultError::InvalidNote)
        ));
        vault.delete_group(&group_id).unwrap();
        assert_eq!(
            vault.list_entries().unwrap()[0]["groupIds"],
            serde_json::json!([])
        );
        assert_eq!(
            vault.list_notes().unwrap()[0].group_ids,
            vec![notes_folder.id]
        );
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// The payload of this PC's newest change of `entity_id`, and how many it wrote.
    fn newest_payload(vault: &UnlockedVault, entity_type: &str, entity_id: &str) -> (serde_json::Value, i64) {
        let row: (String, String, String, String, String, i64) = vault.connection.query_row(
            "SELECT vault_id, device_id, mutation_id, payload_ciphertext, payload_nonce, count(*) OVER ()
             FROM sync_operations WHERE entity_type = ?1 AND entity_id = ?2 ORDER BY sequence DESC LIMIT 1",
            [entity_type, entity_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        ).unwrap();
        let change = ChangeRecord::create(row.0, row.1.clone(), 1, GENESIS_HASH, row.2, entity_type, entity_id, ChangeKind::Upsert, 0,
            RecordVersion::from_entries([(&row.1, 1)]), "", row.3, row.4, "");
        (serde_json::from_slice(&payload::decrypt(&vault.key, &change).unwrap()).unwrap(), row.5)
    }

    fn stored_entry(vault: &UnlockedVault, id: &str) -> (String, i64) {
        vault.connection.query_row("SELECT data_json, updated_at FROM local_entries WHERE id = ?1", [id],
            |row| Ok((row.get(0)?, row.get(1)?))).unwrap()
    }

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn group_items_change_together_and_keep_every_field_and_edit_time() {
        let directory = std::env::temp_dir().join(format!("nuvori-group-items-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let bank = vault.save_group(None, "Bank", "", "").unwrap().id;
        let trip = vault.save_group(None, "Trip", "", "").unwrap().id;
        let logins = vault.save_group(None, "Logins", "", "PASSWORD").unwrap().id;
        let login_id = login(&mut vault, "first", &[&trip, &logins]);
        vault.save_entry(serde_json::json!({"id": login_id, "secondaryValue": "second"})).unwrap();
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Visa", "primaryValue": "4111111111111111",
            "secondaryValue": "12/30", "fourthValue": "123", "favorite": true, "tags": "daily"})).unwrap();
        let card = card["id"].as_str().unwrap().to_owned();
        // A field a newer phone added, and an edit from long ago.
        vault.connection.execute(
            "UPDATE local_entries SET updated_at = 1000, data_json = json_set(data_json, '$.updatedAt', 1000, '$.fromANewerPhone', 'kept')
             WHERE id = ?1", [&card]).unwrap();
        let rich = r#"{"blocks":[{"text":"PIN is in the safe"}]}"#;
        let note = vault.save_marked_note(None, "Branch", "PIN is in the safe", Some(rich), None,
            NoteMarks { favorite: Some(true), tags: Some("home".to_owned()), ..Default::default() }).unwrap().id;
        vault.connection.execute("UPDATE local_notes SET updated_at = 2000 WHERE id = ?1", [&note]).unwrap();
        vault.connection.execute("UPDATE local_note_details SET data_json = json_set(data_json, '$.updatedAt', 2000, '$.color', 7) WHERE id = ?1",
            [&note]).unwrap();
        let details = |vault: &UnlockedVault| -> String {
            vault.connection.query_row("SELECT data_json FROM local_note_details WHERE id = ?1", [&note], |row| row.get(0)).unwrap()
        };
        let image = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nphoto");
        vault.add_entry_photo(&card, "image/png", &image).unwrap();
        let photo = vault.list_entry_photos(&card).unwrap()[0].id.clone();
        vault.set_cover_photo(&photo).unwrap();
        let before = (stored_entry(&vault, &login_id), stored_entry(&vault, &card), details(&vault));
        let operations = ChangeStore::operation_count(&vault.connection).unwrap();

        assert_eq!(vault.set_group_items(&bank, &ids(&[&card, &login_id, &note, "missing", &card]), &ids(&["missing-too"])).unwrap(), 3);
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), operations + 3, "one change for each item");
        assert_eq!((stored_entry(&vault, &login_id), stored_entry(&vault, &card), details(&vault)), before, "nothing of an item changes");
        let (payload, _) = newest_payload(&vault, "entry", &card);
        assert_eq!(payload["entry"], serde_json::from_str::<serde_json::Value>(&before.1.0).unwrap());
        assert_eq!((payload["entry"]["fourthValue"].as_str(), payload["entry"]["updatedAt"].as_i64(), payload["entry"]["fromANewerPhone"].as_str()),
            (Some("123"), Some(1000), Some("kept")));
        assert_eq!(payload["groupIds"], serde_json::json!([bank]));
        let (payload, _) = newest_payload(&vault, "entry", &note);
        assert_eq!(payload["entry"], serde_json::from_str::<serde_json::Value>(&before.2).unwrap());
        assert_eq!((payload["entry"]["fourthValue"].as_str(), payload["entry"]["notes"].as_str(), payload["entry"]["updatedAt"].as_i64()),
            (Some(rich), Some("PIN is in the safe"), Some(2000)));
        let mut all = ids(&[&bank, &trip, &logins]);
        all.sort();
        let (payload, _) = newest_payload(&vault, "entry", &login_id);
        assert_eq!(payload["groupIds"], serde_json::json!(all), "its other group and its folder stay");
        assert_eq!(vault.group_ids(&login_id).unwrap(), all);
        let shown = vault.list_notes().unwrap();
        assert_eq!((shown[0].updated_at, shown[0].group_ids.clone(), shown[0].favorite, shown[0].tags.as_str()), (2000, vec![bank.clone()], true, "home"));
        assert_eq!(passwords(&vault, &login_id), ["first"], "no new previous password");
        assert!(vault.trashed_items().unwrap().is_empty());
        let photos = vault.list_entry_photos(&card).unwrap();
        assert_eq!((photos.len(), photos[0].id.as_str(), photos[0].is_cover), (1, photo.as_str(), true));

        // The same again changes nothing; adds and removes go together.
        assert_eq!(vault.set_group_items(&bank, &ids(&[&card, &note]), &[]).unwrap(), 0);
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), operations + 3);
        assert_eq!(vault.set_group_items(&trip, &ids(&[&card]), &ids(&[&login_id, &note])).unwrap(), 2);
        let mut both = ids(&[&bank, &trip]);
        both.sort();
        assert_eq!(vault.group_ids(&card).unwrap(), both, "an item can be in two groups");
        assert!(!vault.group_ids(&login_id).unwrap().contains(&trip));

        // The signed chain is whole: it opens again and an ordinary save follows it.
        drop(vault);
        let mut vault = store.unlock("synthetic-test-password").unwrap();
        assert_eq!(vault.group_ids(&card).unwrap(), both);
        vault.save_entry(serde_json::json!({"id": card, "title": "Visa gold"})).unwrap();
        assert_eq!(vault.group_ids(&card).unwrap(), both);
        assert!(stored_entry(&vault, &card).1 > 1000, "an edit is dated as always");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn group_items_refuse_a_folder_and_leave_everything_on_an_error() {
        let directory = std::env::temp_dir().join(format!("nuvori-group-refused-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let bank = vault.save_group(None, "Bank", "", "").unwrap().id;
        let logins = vault.save_group(None, "Logins", "", "PASSWORD").unwrap().id;
        let mut two = [login(&mut vault, "a", &[]), login(&mut vault, "b", &[])];
        two.sort();
        assert!(matches!(vault.set_group_items(&logins, &two, &[]), Err(VaultError::InvalidGroup)));
        assert!(matches!(vault.set_group_items("missing", &two, &[]), Err(VaultError::GroupNotFound)));

        // An item of a newer type is kept aside, never written.
        vault.connection.execute("INSERT INTO local_entries (id, type, data_json, updated_at) VALUES ('gym', 'FUTURE', '{}', 1)", []).unwrap();
        assert_eq!(vault.set_group_items(&bank, &ids(&["gym"]), &[]).unwrap(), 0);
        assert!(vault.group_ids("gym").unwrap().is_empty());

        // The second item is already in 100 groups: the first isn't added either.
        for number in 0..MAX_ITEM_GROUPS {
            vault.connection.execute("INSERT INTO local_groups (id, name, notes, folder_type) VALUES (?1, 'G', '', '')", [format!("g{number}")]).unwrap();
            vault.connection.execute("INSERT INTO entry_groups (entry_id, group_id) VALUES (?1, ?2)", params![two[1], format!("g{number}")]).unwrap();
        }
        let operations = ChangeStore::operation_count(&vault.connection).unwrap();
        assert!(matches!(vault.set_group_items(&bank, &two, &[]), Err(VaultError::TooManyGroups)));
        assert!(vault.group_ids(&two[0]).unwrap().is_empty());
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), operations);
        assert_eq!(vault.set_group_items("g0", &[], &two[1..]).unwrap(), 1, "going out always works");
        assert_eq!(vault.set_group_items(&bank, &two, &[]).unwrap(), 2);

        // A write that fails on the second item takes the first back too.
        vault.connection.execute_batch(&format!(
            "CREATE TRIGGER reject_second BEFORE INSERT ON sync_operations WHEN NEW.entity_id = '{}'
             BEGIN SELECT RAISE(ABORT, 'simulated operation failure'); END;", two[1])).unwrap();
        let operations = ChangeStore::operation_count(&vault.connection).unwrap();
        assert!(vault.set_group_items(&bank, &[], &two).is_err());
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), operations);
        assert_eq!(vault.group_ids(&two[0]).unwrap(), [bank.clone()]);
        vault.connection.execute_batch("DROP TRIGGER reject_second").unwrap();
        assert_eq!(vault.set_group_items(&bank, &[], &two).unwrap(), 2, "and it can be tried again");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// Android `convertCardFoldersToGroups`: at unlock, on this device only.
    #[test]
    fn a_folder_of_cards_opens_as_a_plain_group_without_a_change() {
        let directory = std::env::temp_dir().join(format!("nuvori-card-folder-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let folder = vault.save_group(None, "Bank", "Keep together", "").unwrap().id;
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Visa", "primaryValue": "4111", "groupIds": [folder]})).unwrap();
        vault.connection.execute("UPDATE local_groups SET folder_type = 'CARD' WHERE id = ?1", [&folder]).unwrap();
        let operations = ChangeStore::operation_count(&vault.connection).unwrap();
        drop(vault);
        let mut vault = store.unlock("synthetic-test-password").unwrap();
        let group = vault.list_groups().unwrap().remove(0);
        assert_eq!((group.name.as_str(), group.notes.as_str(), group.folder_type.as_str()), ("Bank", "Keep together", ""));
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), operations, "nothing goes to sync");
        let login_id = login(&mut vault, "a", &[]);
        assert_eq!(vault.set_group_items(&folder, &ids(&[&login_id]), &[]).unwrap(), 1, "a login fits in it now");
        assert_eq!(vault.group_ids(card["id"].as_str().unwrap()).unwrap(), [folder.clone()]);

        // The window may still ask for a folder of cards: it is saved and sent as a plain group.
        let saved = vault.save_group(Some(&folder), "Bank", "", "CARD").unwrap();
        assert_eq!(saved.folder_type, "");
        assert_eq!(newest_payload(&vault, "group", &folder).0["group"]["folderType"], "");
        assert_eq!(vault.group_ids(&login_id).unwrap(), [folder]);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// An older version applied a login from the phone without its folder of cards; the login's change still names it.
    #[test]
    fn items_left_out_of_a_folder_of_cards_come_back_when_it_becomes_a_group() {
        let directory = std::env::temp_dir().join(format!("nuvori-card-folder-items-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let folder = vault.save_group(None, "Bank", "", "").unwrap().id;
        let other = vault.save_group(None, "Work", "", "").unwrap().id;
        let inside = login(&mut vault, "a", &[&folder, &other]);
        let taken_out = login(&mut vault, "b", &[&folder]);
        vault.set_group_items(&folder, &[], &ids(&[&taken_out])).unwrap();
        let note = vault.save_note(None, "Branch", "Open until five", Some(vec![folder.clone()])).unwrap().id;
        vault.connection.execute("DELETE FROM entry_groups WHERE group_id = ?1", [&folder]).unwrap();
        vault.connection.execute("UPDATE local_groups SET folder_type = 'CARD' WHERE id = ?1", [&folder]).unwrap();
        let operations = ChangeStore::operation_count(&vault.connection).unwrap();

        vault.card_folders_to_groups().unwrap();
        let mut both = [folder.clone(), other];
        both.sort();
        assert_eq!(vault.group_ids(&inside).unwrap(), both);
        assert_eq!(vault.group_ids(&note).unwrap(), [folder.clone()]);
        assert!(vault.group_ids(&taken_out).unwrap().is_empty(), "the newest change counts, not an older one");
        assert!(vault.list_groups().unwrap().iter().all(|group| group.folder_type.is_empty()));
        assert_eq!(ChangeStore::operation_count(&vault.connection).unwrap(), operations, "nothing goes to sync");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_backup_with_a_folder_of_cards_restores_it_as_a_plain_group() {
        let directory = std::env::temp_dir().join(format!("nuvori-restore-cards-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let folder = vault.save_group(None, "Bank", "", "").unwrap().id;
        let card = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Visa", "primaryValue": "4111", "groupIds": [folder]})).unwrap();
        let mut contents = vault.backup_contents(None).unwrap();
        contents.groups[0].folder_type = "CARD".to_owned(); // As an older version saved it.
        let metadata = crate::pvault::metadata(&contents).unwrap();
        let key = crate::pvault::BackupKey::new("synthetic-test-password", crate::pvault::Kdf::LEGACY).unwrap();
        let file = crate::pvault::write::<_, VaultError>(Vec::new(), &key, &metadata, |id| vault.backup_photo(id)).unwrap();
        let plan = crate::backup_restore::read(std::io::Cursor::new(file), "synthetic-test-password").unwrap();
        assert!(vault.replace_with_backup(&plan).unwrap());
        assert_eq!(vault.list_groups().unwrap()[0].folder_type, "");
        assert_eq!(vault.group_ids(card["id"].as_str().unwrap()).unwrap(), [folder.clone()]);
        assert_eq!(newest_payload(&vault, "group", &folder).0["group"]["folderType"], "", "the new history says so too");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn logins_with_passkeys_marks_only_the_same_account_on_a_matching_site() {
        use p256::{
            SecretKey,
            pkcs8::{EncodePrivateKey, EncodePublicKey},
        };
        let directory = std::env::temp_dir().join(format!("nuvori-passkey-mark-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let mut login = |title: &str, username: &str, url: &str| {
            vault.save_entry(serde_json::json!({
                "type": "PASSWORD", "title": title, "primaryValue": username,
                "secondaryValue": "secret", "tertiaryValue": url
            })).unwrap()["id"].as_str().unwrap().to_owned()
        };
        let same_account = login("GitHub", "Dev@Example.com ", "https://github.com/login");
        let subdomain = login("GitHub gist", "dev@example.com", "https://gist.github.com");
        let bare_host = login("GitHub bare", "dev@example.com", "github.com");
        let other_account = login("GitHub work", "work@example.com", "https://github.com");
        let other_site = login("GitLab", "dev@example.com", "https://gitlab.com");
        let lookalike = login("Fake", "dev@example.com", "https://notgithub.com");
        let plain_http = login("Old", "dev@example.com", "http://github.com");
        let linked = vault.save_entry(serde_json::json!({
            "type": "PASSWORD", "title": "Linked on the phone", "primaryValue": "dev@example.com",
            "secondaryValue": "secret", "tertiaryValue": "", "autofillOrigins": "https://other.example\nhttps://github.com"
        })).unwrap()["id"].as_str().unwrap().to_owned();
        assert!(vault.logins_with_passkeys().unwrap().is_empty(), "no passkeys, no marks");

        let secret = SecretKey::from_slice(&[9; 32]).unwrap();
        vault.save_passkey(VaultPasskey {
            id: URL_SAFE_NO_PAD.encode([7; 32]),
            rp_id: "github.com".to_owned(),
            user_handle: URL_SAFE_NO_PAD.encode([3; 16]),
            username: "dev@example.com".to_owned(),
            display_name: "Dev".to_owned(),
            private_key: URL_SAFE_NO_PAD.encode(secret.to_pkcs8_der().unwrap().as_bytes()),
            public_key: URL_SAFE_NO_PAD.encode(secret.public_key().to_public_key_der().unwrap().as_bytes()),
            created_at: 100,
        }).unwrap();

        let marked = vault.logins_with_passkeys().unwrap();
        assert!(marked.contains(&same_account), "username case and outer spaces do not matter");
        assert!(marked.contains(&subdomain), "an RP ID covers its subdomains");
        assert!(marked.contains(&bare_host), "a website saved without https:// still counts");
        assert!(marked.contains(&linked), "an origin linked on Android counts like the saved website");
        for id in [&other_account, &other_site, &lookalike, &plain_http] {
            assert!(!marked.contains(id));
        }
        assert_eq!(marked.len(), 4);
        // A sign-in with the passkey counts for exactly the logins it marks.
        let used: std::collections::HashSet<String> = vault.logins_for_passkey("github.com", "dev@example.com").unwrap().into_iter().collect();
        assert_eq!(used, marked);
    }

    #[test]
    fn passkey_private_key_stays_encrypted_and_deletion_has_a_tombstone() {
        use p256::{
            SecretKey,
            pkcs8::{EncodePrivateKey, EncodePublicKey},
        };
        let directory = std::env::temp_dir().join(format!("nuvori-passkey-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let secret = SecretKey::from_slice(&[9; 32]).unwrap();
        let key = VaultPasskey {
            id: URL_SAFE_NO_PAD.encode([7; 32]),
            rp_id: "example.com".to_owned(),
            user_handle: URL_SAFE_NO_PAD.encode([3; 16]),
            username: "alice".to_owned(),
            display_name: "Alice".to_owned(),
            private_key: URL_SAFE_NO_PAD.encode(secret.to_pkcs8_der().unwrap().as_bytes()),
            public_key: URL_SAFE_NO_PAD
                .encode(secret.public_key().to_public_key_der().unwrap().as_bytes()),
            created_at: 100,
        };
        vault.save_passkey(key.clone()).unwrap();
        assert_eq!(vault.list_passkeys().unwrap()[0].rp_id, "example.com");
        assert!(matches!(
            vault.save_passkey(key.clone()),
            Err(VaultError::PasskeyAlreadyExists)
        ));
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), 1);
        drop(vault);
        let bytes = fs::read(directory.join(DATABASE_FILE)).unwrap();
        assert!(
            !bytes
                .windows(key.private_key.len())
                .any(|bytes| bytes == key.private_key.as_bytes())
        );
        let mut vault = store.unlock("twelve-character-password").unwrap();
        vault.delete_passkey(&key.id).unwrap();
        assert!(vault.list_passkeys().unwrap().is_empty());
        let tombstones: i64 = vault
            .connection()
            .query_row(
                "SELECT count(*) FROM sync_tombstones WHERE entity_type = 'passkey'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tombstones, 1);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// C1: checking the master password (card codes, Windows Hello, reset) opens no second unlocked
    /// vault, so the keys of a rotated epoch stay loaded, and writes keep the newest epoch.
    #[test]
    fn verifying_the_password_keeps_the_rotated_keys_of_the_unlocked_vault() {
        let directory = std::env::temp_dir().join(format!("nuvori-c1-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let vault = store.create("synthetic-test-password").unwrap();
        let vault_id: String = vault.connection.query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0)).unwrap();
        vault.connection.execute_batch(crate::epoch_keys::SCHEMA).unwrap();
        vault.connection.execute("INSERT INTO sync_epoch_keys VALUES (?1, 2, ?2, ?3)", params![vault_id, &[7u8; 32][..], &[8u8; 32][..]]).unwrap();
        crate::epoch_keys::load(&vault.connection, &vault.keyring).unwrap();
        store.verify_password("synthetic-test-password").unwrap();
        assert!(store.verify_password("wrong").is_err());
        assert_eq!(crate::epoch_keys::content_key(&vault_id, 2).map(|key| *key), Some([7; 32]));
        let payload = payload::encrypt_in(&vault.connection, &[1; 32], "entry", &vault_id, "m", "e", b"{}").unwrap();
        assert!(payload.nonce.starts_with("e2."));
        drop(vault);
        assert!(crate::epoch_keys::content_key(&vault_id, 2).is_none(), "locking releases them");
        std::fs::remove_dir_all(directory).ok();
    }

    /// Android `VaultKeyFile.changePassword`: the same vault key is wrapped under the new password, so
    /// every item, the signed history and Windows Hello keep working, and only the new password opens it.
    #[test]
    fn a_new_master_password_opens_the_same_vault_and_the_old_one_stops_working() {
        let directory = std::env::temp_dir().join(format!("nuvori-password-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("first-master-password").unwrap();
        vault.save_note(None, "Kept", "Still here", None).unwrap();
        let history = ChangeStore::operation_count(vault.connection()).unwrap();
        let key = Zeroizing::new(*vault.key_for_hello());
        let sealed = hello::seal(vault.key_for_hello(), hello::test_signer(1)).unwrap();
        store.enable_hello(&sealed).unwrap();
        let hello_file = fs::read(directory.join(HELLO_FILE)).unwrap();
        let before = fs::read(directory.join(BOOTSTRAP_FILE)).unwrap();

        // Refused changes leave the key file exactly as it was.
        assert!(matches!(store.change_password(&key, "first-master-password", "too-short"), Err(VaultError::PasswordTooShort)));
        assert!(matches!(
            store.change_password(&key, "wrong-master-password", "second-master-password"),
            Err(VaultError::WrongPasswordOrCorruptKey)
        ));
        assert!(
            matches!(store.change_password(&[0; 32], "first-master-password", "second-master-password"), Err(VaultError::WrongPasswordOrCorruptKey)),
            "only the key of the vault that is unlocked is wrapped again"
        );
        assert_eq!(fs::read(directory.join(BOOTSTRAP_FILE)).unwrap(), before);

        store.change_password(&key, "first-master-password", "second-master-password").unwrap();
        let old = serde_json::from_slice::<serde_json::Value>(&before).unwrap();
        let new = read_bootstrap(&directory);
        assert_eq!(new["formatVersion"], 2);
        assert_ne!(new["salt"], old["salt"], "a new salt, as Android's persistWrappedKey");
        assert_ne!(new["wrappedKey"], old["wrappedKey"]);
        assert_eq!(fs::read(directory.join(HELLO_FILE)).unwrap(), hello_file, "Windows Hello seals the vault key, which is unchanged");
        assert!(
            fs::read_dir(&directory).unwrap().all(|file| !file.unwrap().file_name().to_string_lossy().ends_with(".tmp")),
            "the temporary key file is renamed into place"
        );

        // The open vault keeps working; nothing in the database was rewritten.
        vault.save_note(None, "After", "Saved after the change", None).unwrap();
        assert_eq!(ChangeStore::operation_count(vault.connection()).unwrap(), history + 1);
        drop(vault);

        assert!(matches!(store.unlock("first-master-password"), Err(VaultError::WrongPasswordOrCorruptKey)));
        assert!(store.verify_password("first-master-password").is_err());
        store.verify_password("second-master-password").unwrap();
        let reopened = store.unlock("second-master-password").unwrap();
        let mut bodies: Vec<String> = reopened.list_notes().unwrap().into_iter().map(|note| note.body).collect();
        bodies.sort();
        assert_eq!(bodies, ["Saved after the change", "Still here"]);
        drop(reopened);
        let hello_key = hello::open(&store.hello_file().unwrap(), hello::test_signer(1)).unwrap();
        assert_eq!(store.unlock_hello(&hello_key).unwrap().list_notes().unwrap().len(), 2);
        fs::remove_dir_all(directory).unwrap();
    }

    /// A change cut off before its rename leaves only a stray temporary file: the old password still
    /// opens the vault, and a later change still works.
    #[test]
    fn an_interrupted_password_change_keeps_the_old_password() {
        let directory = std::env::temp_dir().join(format!("nuvori-password-cut-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let vault = store.create("first-master-password").unwrap();
        let key = Zeroizing::new(*vault.key_for_hello());
        drop(vault);
        fs::write(directory.join(format!("vault-key-{}.tmp", Uuid::new_v4())), b"{\"formatVersion\":2,\"sal").unwrap();
        store.unlock("first-master-password").unwrap();
        store.change_password(&key, "first-master-password", "second-master-password").unwrap();
        store.unlock("second-master-password").unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    /// Android blocks a password change while another device shares the vault, so every paired
    /// device keeps the managing device's password. A PC on its own may change it.
    #[test]
    fn a_paired_pc_shares_its_vault_and_an_unpaired_one_does_not() {
        let directory = std::env::temp_dir().join(format!("nuvori-password-shared-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("first-master-password").unwrap();
        assert!(!vault.shares_with_other_devices().unwrap());
        enroll_this_pc(&mut vault, "android-vault", [7; 32], None);
        assert!(vault.shares_with_other_devices().unwrap());
        vault.connection().execute("DELETE FROM sync_membership_events WHERE sequence = 1", []).unwrap();
        assert!(vault.shares_with_other_devices().unwrap(), "a membership that doesn't verify counts as shared");
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// Signed membership with `host` managing and this PC added, as Android writes it.
    pub(super) fn enroll_this_pc(vault: &mut UnlockedVault, vault_id: &str, content_key: [u8; 32], this_pc_name: Option<&str>) -> (String, [u8; 32]) {
        use ed25519_dalek::{Signer, SigningKey};
        use sha2::{Digest, Sha256};
        let identity = vault.identity_store.get_or_create().unwrap();
        vault.connection().execute(
            "INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES (?1, ?2, ?3)",
            params![vault_id, content_key.as_slice(), [8_u8; 32].as_slice()],
        ).unwrap();
        vault.connection().execute("UPDATE local_sync_settings SET vault_id = ?1 WHERE id = 1", [vault_id]).unwrap();
        let host = SigningKey::from_bytes(&[5; 32]);
        let signed = |previous: Option<&crate::membership::MembershipEvent>, action, subject: &str, subject_key: [u8; 32]| {
            let mut event = crate::membership::MembershipEvent {
                vault_id: vault_id.to_owned(),
                sequence: previous.map_or(1, |event| event.sequence + 1),
                format_version: 1,
                previous_hash: previous.map_or(GENESIS_HASH.to_owned(), |event| event.hash.clone()),
                action,
                issuer_device_id: "host".to_owned(),
                subject_device_id: subject.to_owned(),
                subject_public_key: URL_SAFE_NO_PAD.encode(subject_key),
                key_epoch: 1,
                signature: String::new(),
                hash: String::new(),
            };
            let bytes = event.signing_bytes().unwrap();
            event.signature = URL_SAFE_NO_PAD.encode(host.sign(&bytes).to_bytes());
            let mut digest = Sha256::new();
            digest.update(&bytes);
            digest.update(event.signature.as_bytes());
            event.hash = hex::encode(digest.finalize());
            event
        };
        let genesis = signed(None, crate::membership::MembershipAction::Genesis, "host", host.verifying_key().to_bytes());
        let add = signed(Some(&genesis), crate::membership::MembershipAction::Add, &identity.device_id, identity.public_key);
        for event in [&genesis, &add] {
            vault.connection().execute(
                "INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES (?1, ?2, ?3)",
                params![vault_id, event.sequence as i64, serde_json::to_string(event).unwrap()],
            ).unwrap();
        }
        crate::membership::verify(&[genesis, add]).expect("the test chain verifies");
        if let Some(name) = this_pc_name {
            let member = serde_json::json!({
                "vaultId": vault_id, "deviceId": identity.device_id, "displayName": name,
                "identityPublicKey": identity.public_key_base64_url(), "status": "ACTIVE",
                "addedByDeviceId": "host", "membershipSequence": 2, "keyEpoch": 1
            });
            vault.connection().execute(
                "INSERT INTO sync_memberships (vault_id, device_id, member_json) VALUES (?1, ?2, ?3)",
                params![vault_id, identity.device_id, member.to_string()],
            ).unwrap();
        }
        (identity.device_id, identity.public_key)
    }

    /// `pins-v1`: a new PIN, and one from Recently deleted, waits until every other device reads PINs.
    #[test]
    fn a_new_pin_waits_until_every_device_reads_pins() {
        let directory = std::env::temp_dir().join(format!("nuvori-pin-gate-{}", Uuid::new_v4()));
        let mut vault = VaultStore::new(&directory).create("twelve-character-password").unwrap();
        let pin = |title: &str| serde_json::json!({"type": "PIN", "title": title, "secondaryValue": "4821"});
        let saved = vault.save_pin_entry(pin("Before pairing")).unwrap();
        let id = saved["id"].as_str().unwrap().to_owned();
        let gone = vault.save_pin_entry(pin("Deleted")).unwrap();
        vault.delete_entry(gone["id"].as_str().unwrap()).unwrap();
        let trashed = vault.trashed_items().unwrap()[0].id.clone();
        enroll_this_pc(&mut vault, "android-vault", [7; 32], None);

        for features in [None, Some(vec![crate::item_types::WALLET_PASSES_FEATURE.to_owned()])] {
            if let Some(features) = &features {
                crate::appearance::record_peer_features(&vault.connection, "android-vault", "host", features).unwrap();
            }
            assert_eq!(vault.devices_without_item_type("PIN").unwrap().len(), 1);
            assert!(matches!(vault.save_pin_entry(pin("New")), Err(VaultError::ItemTypeWaiting(line)) if line.ends_with("to add PINs.")));
            assert!(matches!(vault.restore_trashed(&trashed), Err(VaultError::ItemTypeWaiting(_))));
            assert_eq!(vault.trashed_items().unwrap().len(), 1, "it stays there until it can come back");
        }
        vault.save_pin_entry(serde_json::json!({"id": id, "title": "Renamed"})).expect("a saved PIN can still be changed");
        crate::appearance::record_peer_features(&vault.connection, "android-vault", "host", &[crate::item_types::PINS_FEATURE.to_owned()]).unwrap();
        vault.save_pin_entry(pin("New")).unwrap();
        vault.restore_trashed(&trashed).unwrap();
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    fn device_name_changes(vault: &mut UnlockedVault) -> Vec<ChangeRecord> {
        let mut statement = vault.connection().prepare(
            "SELECT format_version, vault_id, device_id, sequence, previous_hash, mutation_id, entity_type, entity_id,
                    base_revision, record_version_json, occurred_at_utc, payload_ciphertext, payload_nonce, device_signature, hash
             FROM sync_operations WHERE entity_type = 'device_name' ORDER BY sequence",
        ).unwrap();
        statement.query_map([], |row| {
            let version: String = row.get(9)?;
            Ok(ChangeRecord {
                format_version: row.get(0)?,
                vault_id: row.get(1)?,
                device_id: row.get(2)?,
                sequence: row.get::<_, i64>(3)? as u64,
                previous_hash: row.get(4)?,
                mutation_id: row.get(5)?,
                entity_type: row.get(6)?,
                entity_id: row.get(7)?,
                kind: ChangeKind::Upsert,
                base_revision: row.get::<_, i64>(8)? as u64,
                record_version: serde_json::from_str(&version).unwrap(),
                occurred_at_utc: row.get(10)?,
                payload_ciphertext: row.get(11)?,
                payload_nonce: row.get(12)?,
                device_signature: row.get(13)?,
                hash: row.get(14)?,
            })
        }).unwrap().collect::<Result<_, _>>().unwrap()
    }

    fn shown_name(vault: &mut UnlockedVault, device_id: &str) -> Option<String> {
        vault.connection().query_row(
            "SELECT member_json FROM sync_memberships WHERE device_id = ?1", [device_id],
            |row| row.get::<_, String>(0),
        ).optional().unwrap().map(|json| serde_json::from_str::<serde_json::Value>(&json).unwrap()["displayName"].as_str().unwrap().to_owned())
    }

    /// Stores a `sync_schedule` change by `author` as a received one, applied when `applied`.
    fn store_schedule_change(vault: &mut UnlockedVault, author: &str, sequence: i64, entity_id: &str, payload: serde_json::Value, applied: bool) {
        store_received_change(vault, crate::sync_schedule::ENTITY_TYPE, author, sequence, entity_id, &serde_json::to_vec(&payload).unwrap(), applied);
    }

    /// Stores a change of `entity_type` by `author` as a received one, applied when `applied`.
    pub(super) fn store_received_change(vault: &mut UnlockedVault, entity_type: &str, author: &str, sequence: i64, entity_id: &str, plaintext: &[u8], applied: bool) {
        // `<author>-schedule-<n>` for the interval, as its tests delete them by name.
        let mutation = format!("{author}-{}-{sequence}", entity_type.trim_start_matches("sync_"));
        let sealed = crate::payload::encrypt(&[7; 32], entity_type, "android-vault", &mutation, entity_id, plaintext).unwrap();
        let hash = format!("{author}-hash-{entity_type}-{sequence}");
        vault.connection().execute(
            "INSERT INTO sync_operations (mutation_id, format_version, vault_id, device_id, sequence, previous_hash, entity_type,
                 entity_id, kind, base_revision, record_version_json, occurred_at_utc, payload_ciphertext, payload_nonce,
                 device_signature, hash)
             VALUES (?1, 1, 'android-vault', ?2, ?3, 'previous', ?4, ?5, 'upsert', 0, '{}', '2026-12-16T12:00:00Z', ?6, ?7, 'signed', ?8)",
            params![mutation, author, sequence, entity_type, entity_id, sealed.ciphertext, sealed.nonce, hash],
        ).unwrap();
        vault.connection().execute("INSERT INTO sync_received_operations (mutation_id) VALUES (?1)", [&mutation]).unwrap();
        if applied {
            vault.connection().execute(
                "INSERT INTO sync_applied_operations (mutation_id, change_hash, outcome, applied_at_utc) VALUES (?1, ?2, 'applied', 'now')",
                params![mutation, hash],
            ).unwrap();
        }
    }

    /// `sync-schedule-v1`: only the managing phone's applied choices count, the newest first; a member
    /// PC can't change the interval, and keeps the value it last saw while the phone has none.
    #[test]
    fn a_member_pc_follows_the_managing_phones_background_interval() {
        use crate::sync_schedule::FEATURE;
        let directory = std::env::temp_dir().join(format!("nuvori-sync-schedule-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let alone = vault.sync_schedule().unwrap();
        assert!(!alone.shared && !alone.is_manager && !alone.can_change);
        assert_eq!(alone.every_windows, 1);
        enroll_this_pc(&mut vault, "android-vault", [7; 32], None);

        let view = vault.sync_schedule().unwrap();
        assert!(view.shared && !view.is_manager && !view.can_change);
        assert_eq!(view.every_windows, 1, "every window until the managing phone chooses");
        assert_eq!(view.devices_needing_update, vec!["A paired device".to_owned()]);
        assert_eq!(view.manager_name, None, "no name known for the managing phone yet");
        let host = serde_json::json!({
            "vaultId": "android-vault", "deviceId": "host", "displayName": "Pixel 8",
            "identityPublicKey": "AAAA", "status": "ACTIVE", "addedByDeviceId": "host", "membershipSequence": 1, "keyEpoch": 1
        });
        vault.connection().execute(
            "INSERT INTO sync_memberships (vault_id, device_id, member_json) VALUES ('android-vault', 'host', ?1)", [host.to_string()],
        ).unwrap();
        assert_eq!(vault.sync_schedule().unwrap().manager_name.as_deref(), Some("Pixel 8"));
        crate::appearance::record_peer_features(vault.connection(), "android-vault", "host", &[FEATURE.to_owned()]).unwrap();
        assert!(vault.sync_schedule().unwrap().devices_needing_update.is_empty());
        assert!(matches!(vault.set_sync_schedule_every(3), Err(VaultError::InvalidSyncSchedule)));
        assert!(matches!(vault.set_sync_schedule_every(2), Err(VaultError::SyncScheduleLocked)), "only the managing device chooses");

        let choice = |every: u64, at: u64| serde_json::json!({"syncSchedule": {"everyWindows": every, "setAtMs": at}});
        store_schedule_change(&mut vault, "host", 1, "android-vault", choice(4, 100), true);
        assert_eq!(vault.sync_schedule().unwrap().every_windows, 4);
        // Not counted: a newer choice still waiting (or set aside), another device's, one under another ID.
        store_schedule_change(&mut vault, "host", 2, "android-vault", choice(2, 200), false);
        store_schedule_change(&mut vault, "tablet", 1, "android-vault", choice(2, 300), true);
        store_schedule_change(&mut vault, "host", 3, "another-id", choice(2, 400), true);
        assert_eq!(vault.sync_schedule().unwrap().every_windows, 4);
        store_schedule_change(&mut vault, "host", 4, "android-vault", choice(2, 50), true);
        assert_eq!(vault.sync_schedule().unwrap().every_windows, 4, "the newest choice counts, not the last stored");

        // Without a choice of the managing phone's (as after a transfer), the value last seen stays.
        for table in ["sync_applied_operations", "sync_received_operations", "sync_operations"] {
            vault.connection().execute(&format!("DELETE FROM {table} WHERE mutation_id LIKE 'host-schedule-%'"), []).unwrap();
        }
        assert_eq!(vault.sync_schedule().unwrap().every_windows, 4);
        // The value last seen has its own table: this PC's own check intervals still read and save.
        crate::lan_sync::set_schedule(vault.connection(), crate::lan_sync::Schedule { wifi_seconds: 300, drive_seconds: 60 }).unwrap();
        assert_eq!(crate::lan_sync::schedule(vault.connection()).wifi_seconds, 300);
        assert_eq!(vault.sync_schedule().unwrap().every_windows, 4);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// Builds of the `sync-schedule-v1` draft kept the value last seen in the table of this PC's
    /// check intervals. Opening the vault drops that copy, so both settings work again.
    #[test]
    fn opening_the_vault_drops_the_drafts_schedule_table() {
        let directory = std::env::temp_dir().join(format!("nuvori-sync-schedule-draft-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        vault.connection().execute_batch(
            "CREATE TABLE local_sync_schedule (id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1), vault_id TEXT NOT NULL, every_windows INTEGER NOT NULL);
             INSERT INTO local_sync_schedule VALUES (1, 'android-vault', 4);",
        ).unwrap();
        assert!(crate::lan_sync::set_schedule(vault.connection(), crate::lan_sync::Schedule { wifi_seconds: 300, drive_seconds: 60 }).is_err());
        drop(vault);
        let mut vault = store.unlock("twelve-character-password").unwrap();
        crate::lan_sync::set_schedule(vault.connection(), crate::lan_sync::Schedule { wifi_seconds: 300, drive_seconds: 60 }).unwrap();
        assert_eq!(crate::lan_sync::schedule(vault.connection()).wifi_seconds, 300);
        // A table of check intervals is kept as it is.
        drop(vault);
        let mut vault = store.unlock("twelve-character-password").unwrap();
        assert_eq!(crate::lan_sync::schedule(vault.connection()).wifi_seconds, 300);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// The phone "host" offers the managing role, this PC accepts, the phone transfers it.
    pub(super) fn transfer_to_this_pc(vault: &mut UnlockedVault, pc: &str) {
        use crate::membership::{MembershipAction, MembershipEvent};
        use ed25519_dalek::{Signer, SigningKey};
        use sha2::{Digest, Sha256};
        let host = SigningKey::from_bytes(&[5; 32]);
        let mut events = vault.membership_events().unwrap();
        for (action, issuer) in [(MembershipAction::OfferTransfer, "host"), (MembershipAction::AcceptTransfer, pc),
            (MembershipAction::Transfer, "host")] {
            let previous = events.last().unwrap();
            let mut event = MembershipEvent {
                vault_id: "android-vault".to_owned(), sequence: previous.sequence + 1, format_version: 1,
                previous_hash: previous.hash.clone(), action, issuer_device_id: issuer.to_owned(),
                subject_device_id: pc.to_owned(), subject_public_key: String::new(), key_epoch: 1,
                signature: String::new(), hash: String::new(),
            };
            let bytes = event.signing_bytes().unwrap();
            let signature = if issuer == "host" { host.sign(&bytes).to_bytes() } else { vault.identity_store.sign(&bytes).unwrap() };
            event.signature = URL_SAFE_NO_PAD.encode(signature);
            let mut digest = Sha256::new();
            digest.update(&bytes);
            digest.update(event.signature.as_bytes());
            event.hash = hex::encode(digest.finalize());
            vault.connection().execute(
                "INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES ('android-vault', ?1, ?2)",
                params![event.sequence as i64, serde_json::to_string(&event).unwrap()],
            ).unwrap();
            events.push(event);
        }
    }

    /// `sync-schedule-v1`: after the phone hands the managing role to this PC, the PC shows the
    /// interval it inherited, and choosing that same value makes it the PC's own choice, once.
    #[test]
    fn a_new_managing_pc_can_confirm_the_interval_it_inherited() {
        let directory = std::env::temp_dir().join(format!("nuvori-sync-schedule-transfer-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let (pc, _) = enroll_this_pc(&mut vault, "android-vault", [7; 32], None);
        crate::appearance::record_peer_features(vault.connection(), "android-vault", "host", &[crate::sync_schedule::FEATURE.to_owned()]).unwrap();
        let choice = |every: u64, at: u64| serde_json::json!({"syncSchedule": {"everyWindows": every, "setAtMs": at}});
        store_schedule_change(&mut vault, "host", 1, "android-vault", choice(4, 100), true);
        assert_eq!(vault.sync_schedule().unwrap().every_windows, 4);

        transfer_to_this_pc(&mut vault, &pc);
        let schedule_changes = |vault: &UnlockedVault| -> i64 {
            vault.connection.query_row("SELECT count(*) FROM sync_operations WHERE entity_type = ?1 AND device_id = ?2",
                params![crate::sync_schedule::ENTITY_TYPE, pc], |row| row.get(0)).unwrap()
        };
        let view = vault.sync_schedule().unwrap();
        assert!(view.is_manager && view.can_change);
        assert_eq!((view.every_windows, view.manager_name), (4, None), "the inherited value shows");
        assert_eq!(schedule_changes(&vault), 0);
        // Choosing the value shown makes it this PC's own; choosing it again writes nothing.
        assert_eq!(vault.set_sync_schedule_every(4).unwrap().every_windows, 4);
        assert_eq!(schedule_changes(&vault), 1);
        vault.set_sync_schedule_every(4).unwrap();
        assert_eq!(schedule_changes(&vault), 1);
        assert_eq!(vault.set_sync_schedule_every(2).unwrap().every_windows, 2);
        assert_eq!(schedule_changes(&vault), 2);
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// Android `LocalDeviceNameChangeWriter`: the PC names only itself, in a signed `device_name`
    /// change sealed with the group key, and the new name shows here and on a paired device.
    #[test]
    fn renaming_this_pc_signs_a_device_name_change_that_paired_devices_apply() {
        let directory = std::env::temp_dir().join(format!("nuvori-rename-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        assert!(matches!(vault.rename_this_device("Work laptop"), Err(VaultError::NotSharing)), "an unpaired PC has no name in a group");
        let (device_id, public_key) = enroll_this_pc(&mut vault, "android-vault", [7; 32], Some("Windows device"));

        let (too_long, too_many_units) = ("x".repeat(41), "😀".repeat(21));
        let refused: [&str; 6] = ["", "   ", &too_long, &too_many_units, "Work\nlaptop", "Tab\tname"];
        for bad in refused {
            assert!(matches!(vault.rename_this_device(bad), Err(VaultError::InvalidDeviceName)), "{bad:?} is refused");
        }
        assert!(device_name_changes(&mut vault).is_empty());
        assert!(!vault.rename_this_device("Windows device").unwrap(), "the same name writes nothing");
        assert!(device_name_changes(&mut vault).is_empty());

        assert!(vault.rename_this_device("  Work laptop  ").unwrap());
        assert_eq!(shown_name(&mut vault, &device_id).as_deref(), Some("Work laptop"));
        assert!(vault.membership_status().unwrap().devices.iter().any(|device| device.is_this_device && device.name == "Work laptop"));
        let changes = device_name_changes(&mut vault);
        assert_eq!(changes.len(), 1);
        let change = &changes[0];
        assert_eq!((change.entity_id.as_str(), change.device_id.as_str()), (device_id.as_str(), device_id.as_str()));
        assert_eq!(change.hash, change.compute_hash());
        let signature: [u8; 64] = URL_SAFE_NO_PAD.decode(&change.device_signature).unwrap().try_into().unwrap();
        assert!(verify_signature(&public_key, &change.signing_bytes(), &signature), "signed by this PC's identity");
        assert!(payload::decrypt(&vault.key, change).is_err(), "sealed with the group key, not this PC's vault key");
        let sealed: serde_json::Value = serde_json::from_slice(&payload::decrypt(&[7; 32], change).unwrap()).unwrap();
        // The rename also carries this PC's Google account for Drive sync (here: not connected).
        assert_eq!(sealed, serde_json::json!({ "name": "Work laptop", "driveAccount": {"v": 1, "email": "", "id": "", "since": ""} }));

        // A second rename continues this PC's chain.
        assert!(vault.rename_this_device("Home PC").unwrap());
        let changes = device_name_changes(&mut vault);
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[1].previous_hash, changes[0].hash);
        assert_eq!(changes[1].sequence, changes[0].sequence + 1);
        crate::sync::validate_chain(&changes).unwrap();

        // A paired device with the same group applies the change and shows the new name.
        let other_directory = std::env::temp_dir().join(format!("nuvori-rename-peer-{}", Uuid::new_v4()));
        let other_store = VaultStore::new(&other_directory);
        let mut other = other_store.create("twelve-character-password").unwrap();
        other.connection().execute("INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES ('android-vault', ?1, ?2)",
            params![[7_u8; 32].as_slice(), [8_u8; 32].as_slice()]).unwrap();
        let member = vault.connection().query_row("SELECT member_json FROM sync_memberships WHERE device_id = ?1", [&device_id], |row| row.get::<_, String>(0)).unwrap();
        let mut member: serde_json::Value = serde_json::from_str(&member).unwrap();
        member["displayName"] = "Windows device".into();
        other.connection().execute("INSERT INTO sync_memberships (vault_id, device_id, member_json) VALUES ('android-vault', ?1, ?2)",
            params![device_id, member.to_string()]).unwrap();
        // The receive path a paired PC runs: verify against this PC's key, store, then apply.
        let batch = crate::incoming::IncomingVerifier::new("android-vault", &device_id, public_key, 0, GENESIS_HASH)
            .unwrap()
            .verify_batch(changes.clone())
            .unwrap();
        crate::incoming_store::IncomingStore::persist_batch(other.connection(), &batch).unwrap();
        for change in &changes {
            crate::incoming_apply::IncomingApply::apply(other.connection(), change, &[7; 32]).unwrap();
        }
        assert_eq!(shown_name(&mut other, &device_id).as_deref(), Some("Home PC"));

        drop((vault, other));
        fs::remove_dir_all(directory).unwrap();
        fs::remove_dir_all(other_directory).unwrap();
    }

    /// The decrypted payloads of this PC's `device_name` changes, oldest first.
    fn device_name_payloads(vault: &mut UnlockedVault) -> Vec<serde_json::Value> {
        device_name_changes(vault).iter().map(|change| serde_json::from_slice(&payload::decrypt(&[7; 32], change).unwrap()).unwrap()).collect()
    }

    /// The managing phone ("host" in [enroll_this_pc]) tells the group its Google account, as a
    /// signed `device_name` change that arrives through sync.
    fn receive_host_claim(vault: &mut UnlockedVault, sequence: u64, previous: &str, claim: serde_json::Value) -> ChangeRecord {
        use ed25519_dalek::{Signer, SigningKey};
        let host = SigningKey::from_bytes(&[5; 32]);
        let mutation = Uuid::new_v4().to_string();
        let body = serde_json::to_vec(&serde_json::json!({ "name": "Pixel 8", "driveAccount": claim })).unwrap();
        let encrypted = payload::encrypt(&[7; 32], "device_name", "android-vault", &mutation, "host", &body).unwrap();
        let change = ChangeRecord::create_signed_with("android-vault", "host", sequence, previous, mutation, "device_name", "host",
            ChangeKind::Upsert, sequence - 1, RecordVersion::from_entries([("host", sequence)]), "2026-12-03T04:05:06Z",
            encrypted.ciphertext, encrypted.nonce, |message| Ok::<_, VaultError>(host.sign(message).to_bytes())).unwrap();
        let batch = crate::incoming::IncomingVerifier::new("android-vault", "host", host.verifying_key().to_bytes(), sequence - 1, previous)
            .unwrap()
            .verify_batch(vec![change.clone()])
            .unwrap();
        crate::incoming_store::IncomingStore::persist_batch(vault.connection(), &batch).unwrap();
        change
    }

    /// One Google account for Drive sync: every `device_name` change of this PC carries its claim
    /// (renames too), and a publish writes only when the account changed, never for `since` alone.
    #[test]
    fn every_device_name_change_of_this_pc_carries_its_google_account() {
        let directory = std::env::temp_dir().join(format!("nuvori-drive-claim-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        assert!(!crate::drive_account::publish(&mut vault).unwrap(), "an unpaired PC publishes nothing");
        crate::lan_sync::cloud::save_account(vault.connection(), "bob@example.com", "222", "refresh-0").unwrap();
        assert!(!crate::drive_account::publish(&mut vault).unwrap());
        assert_eq!(crate::drive_account::view(&mut vault), None, "the card shows what it always did");
        crate::lan_sync::cloud::remove_account(vault.connection()).unwrap();
        let (device_id, _) = enroll_this_pc(&mut vault, "android-vault", [7; 32], Some("Windows device"));
        let off = serde_json::json!({"v": 1, "email": "", "id": "", "since": ""});

        // Not connected: published once, then nothing while nothing changes.
        assert!(crate::drive_account::publish(&mut vault).unwrap());
        assert!(!crate::drive_account::publish(&mut vault).unwrap());
        assert_eq!(device_name_payloads(&mut vault), vec![serde_json::json!({"name": "Windows device", "driveAccount": off})]);

        // Connected: the claim names the account, with `since` in whole seconds.
        crate::lan_sync::cloud::save_account(vault.connection(), "bob@example.com", "222", "refresh-1").unwrap();
        vault.connection().execute("UPDATE cloud_sync_account SET connected_at_utc = '2026-12-01T10:00:00.25Z'", []).unwrap();
        assert!(crate::drive_account::publish(&mut vault).unwrap());
        let bob = serde_json::json!({"v": 1, "email": "bob@example.com", "id": "222", "since": "2026-12-01T10:00:00Z"});
        assert_eq!(device_name_payloads(&mut vault)[1], serde_json::json!({"name": "Windows device", "driveAccount": bob}));

        // A rename keeps the claim, so nothing needs writing after it.
        assert!(vault.rename_this_device("Studio PC").unwrap());
        assert_eq!(device_name_payloads(&mut vault)[2], serde_json::json!({"name": "Studio PC", "driveAccount": bob}));
        assert!(!crate::drive_account::publish(&mut vault).unwrap(), "the rename already carried it");

        // Signing in again with the same account keeps `since` and writes nothing.
        crate::lan_sync::cloud::save_account(vault.connection(), "BOB@example.com", "222", "refresh-2").unwrap();
        assert!(!crate::drive_account::publish(&mut vault).unwrap());

        // Disconnecting publishes "not connected" under the current name.
        crate::lan_sync::cloud::remove_account(vault.connection()).unwrap();
        assert!(crate::drive_account::publish(&mut vault).unwrap());
        assert_eq!(device_name_payloads(&mut vault)[3], serde_json::json!({"name": "Studio PC", "driveAccount": off}));
        assert!(vault.rename_this_device("Desk PC").unwrap());
        assert_eq!(device_name_payloads(&mut vault)[4], serde_json::json!({"name": "Desk PC", "driveAccount": off}));

        let changes = device_name_changes(&mut vault);
        assert!(changes.iter().all(|change| change.entity_id == device_id && change.device_id == device_id));
        crate::sync::validate_chain(&changes).unwrap();
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// The managing phone uses ada@example.com and this PC bob@example.com: the card says so,
    /// Connect expects the phone's account, and the phone's claim reaches the view only through its
    /// signed change. Without the phone's claim (an older build), nothing new shows.
    #[test]
    fn a_pc_on_another_account_than_the_managing_phone_is_told_and_offered_the_phones() {
        use crate::drive_account::{View, check_sign_in, connect_plan, view};
        let directory = std::env::temp_dir().join(format!("nuvori-drive-view-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        enroll_this_pc(&mut vault, "android-vault", [7; 32], Some("Studio PC"));
        let host_key = ed25519_dalek::SigningKey::from_bytes(&[5; 32]).verifying_key().to_bytes();
        let phone = serde_json::json!({"vaultId": "android-vault", "deviceId": "host", "displayName": "Pixel 8",
            "identityPublicKey": URL_SAFE_NO_PAD.encode(host_key), "status": "ACTIVE", "addedByDeviceId": "host",
            "membershipSequence": 1, "keyEpoch": 1});
        vault.connection().execute("INSERT INTO sync_memberships (vault_id, device_id, member_json) VALUES ('android-vault', 'host', ?1)",
            [phone.to_string()]).unwrap();
        crate::lan_sync::cloud::save_account(vault.connection(), "bob@example.com", "222", "refresh").unwrap();
        let none = View { state: "none", manager_name: "Pixel 8".into(), ..View::default() };
        assert_eq!(view(&mut vault), Some(none.clone()), "the phone runs an older build: nothing new shows");
        assert_eq!(connect_plan(&mut vault).expected, None);
        assert_eq!(connect_plan(&mut vault).hint.as_deref(), Some("bob@example.com"), "a sign-in again preselects this PC's own account");

        let first = receive_host_claim(&mut vault, 1, GENESIS_HASH,
            serde_json::json!({"v": 1, "email": "ada@example.com", "id": "111", "since": "2026-12-01T10:00:00Z"}));
        assert_eq!(view(&mut vault), Some(View { group_email: "ada@example.com".into(), expected_email: "ada@example.com".into(),
            state: "differs", differing: Vec::new(), manager_name: "Pixel 8".into() }));
        let plan = connect_plan(&mut vault);
        assert_eq!((plan.expected.as_ref().map(|account| account.email.as_str()), plan.hint.as_deref()),
            (Some("ada@example.com"), Some("ada@example.com")));
        let bob = crate::google_drive::DriveUser { email: "bob@example.com".into(), id: "222".into() };
        assert!(check_sign_in(plan.expected.as_ref(), &bob).is_err(), "signing in with this PC's own account again is refused");

        // Switched to the phone's account: everything matches.
        crate::lan_sync::cloud::save_account(vault.connection(), "ada@example.com", "111", "refresh-2").unwrap();
        assert_eq!(view(&mut vault).unwrap().state, "matches");
        // Not connected: an offer of the phone's account.
        crate::lan_sync::cloud::remove_account(vault.connection()).unwrap();
        assert_eq!(view(&mut vault).unwrap().state, "offer");
        assert_eq!(view(&mut vault).unwrap().expected_email, "ada@example.com");

        // The phone disconnects: no device connected is left, so no account is expected.
        receive_host_claim(&mut vault, 2, &first.hash, serde_json::json!({"v": 1, "email": "", "id": "", "since": ""}));
        assert_eq!(view(&mut vault), Some(none));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }

    /// A PC whose row was never saved (an older pairing) gets one made from the signed membership.
    #[test]
    fn renaming_a_pc_without_a_saved_name_makes_its_member_row() {
        let directory = std::env::temp_dir().join(format!("nuvori-rename-row-{}", Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let (device_id, public_key) = enroll_this_pc(&mut vault, "android-vault", [7; 32], None);
        assert!(vault.rename_this_device("Study desktop").unwrap());
        let json: String = vault.connection().query_row("SELECT member_json FROM sync_memberships WHERE device_id = ?1", [&device_id], |row| row.get(0)).unwrap();
        let member: crate::snapshot::SnapshotMember = serde_json::from_str(&json).unwrap();
        assert_eq!(member.display_name, "Study desktop");
        assert_eq!(member.identity_public_key, URL_SAFE_NO_PAD.encode(public_key));
        assert_eq!((member.status.as_str(), member.added_by_device_id.as_str(), member.membership_sequence), ("ACTIVE", "host", 2));
        drop(vault);
        fs::remove_dir_all(directory).unwrap();
    }
}
