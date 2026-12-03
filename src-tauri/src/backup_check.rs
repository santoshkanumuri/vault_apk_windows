//! "Check a backup" on the Backups page: proves that this PC's newest Google Drive backup opens,
//! and with which password, without restoring anything (review SYNC-3).
//!
//! - The newest backup this PC wrote (its own backup ID, `drive_backup_plan.rs`) is streamed from
//!   Google Drive straight into the reader a restore uses (`backup_restore::read`), which opens it
//!   with the password and checks all of it in memory: every segment up to the last, every archive
//!   member and every item, as a restore would before replacing anything. Nothing goes to disk:
//!   not the download, and nothing decrypted. A wrong password stops the download after the header.
//! - Only the counts are kept: items and photos, and when the backup was made (from its name).
//!   What was read is dropped at once, in buffers that are wiped when dropped. The vault is never
//!   touched, except for the time of the last check.
//! - "Last checked" is saved in the vault database with the time the password the backups open
//!   with was entered (`drive_backup.rs`), so the card can suggest a check once that changes.
//!
//! This PC's own backups: they are the ones the card describes, and the password it names opens
//! them. A backup's name holds only the device that wrote it, not the sync group, and each phone
//! checks its own.

use std::{
    fmt,
    io::{self, Read},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use tauri::State;
use zeroize::Zeroizing;

use crate::{
    ManagedState,
    activity::{self, Category, Level},
    backup_restore::{self, RestoreError},
    drive_backup::{self, plan},
    google_drive,
    lan_sync::cloud::{self, CloudError, CloudStore},
};

/// Pieces of the download waiting to be read. Only ciphertext; the bound keeps memory small.
const PIECES_AHEAD: usize = 16;
/// How often a read waiting for the next piece looks at "Cancel".
const PIECE_WAIT: Duration = Duration::from_millis(200);

/// True while a check runs: one at a time.
static CHECKING: AtomicBool = AtomicBool::new(false);
/// "Cancel" in the dialog. Cleared when a check starts.
static CANCEL: AtomicBool = AtomicBool::new(false);

/// Holds [`CHECKING`] for one check and clears it however the check ends, a panic included.
struct Checking;

impl Checking {
    fn start() -> Option<Self> {
        if CHECKING.swap(true, Ordering::SeqCst) {
            return None;
        }
        CANCEL.store(false, Ordering::SeqCst);
        Some(Self)
    }
}

impl Drop for Checking {
    fn drop(&mut self) {
        CHECKING.store(false, Ordering::SeqCst);
    }
}

/// Why a check found no answer. A wrong password is an answer: [`Outcome`] carries it.
#[derive(Debug)]
enum Failure {
    NoBackup,
    WrongPassword,
    Damaged,
    /// Not a backup this version reads.
    Unsupported,
    /// A backup with no password slot: only its Recovery Kit opens it (Recovery Kit spec 4.6).
    KitOnly,
    TooLarge,
    /// It opens, but a restore would refuse it, for this reason (`backup_restore.rs`).
    Invalid(&'static str),
    Drive(CloudError),
    Canceled,
}

impl Failure {
    /// A fixed sentence for the dialog, with no account, file name or path in it.
    fn message(&self) -> String {
        match self {
            Self::NoBackup => "There's no backup from this PC in your Google Drive yet. Back up now, then check it.".to_owned(),
            Self::WrongPassword => "That password doesn't open this backup.".to_owned(),
            Self::Damaged => "This backup is damaged. Back up now to make a new one, then check again.".to_owned(),
            Self::Unsupported => "This version of Nuvori can't read this backup. Update Nuvori, then check again.".to_owned(),
            Self::KitOnly => "This backup opens only with its Recovery Kit, so a password can't check it.".to_owned(),
            Self::TooLarge => "This backup is too large to restore on this PC, so it can't be checked here.".to_owned(),
            Self::Invalid(why) => format!("This backup can't be restored: {why}. Back up now to make a new one, then check again."),
            Self::Drive(CloudError::Auth) => cloud::AUTH_NEEDED.to_owned(),
            Self::Drive(CloudError::Offline) => "Can't reach Google Drive. Check the internet connection and try again.".to_owned(),
            Self::Drive(CloudError::Busy) => "Google Drive is busy. Try again in a few minutes.".to_owned(),
            Self::Drive(CloudError::NotFound) => "The backup changed in Google Drive while it was checked. Try again.".to_owned(),
            Self::Drive(CloudError::Quota | CloudError::Other(_)) => "Couldn't download the backup. Try again.".to_owned(),
            Self::Canceled => "The check was canceled.".to_owned(),
        }
    }
}

/// A [`Failure`] carried inside the `io::Error` that the download's reader returns, so it comes
/// back out through the backup reader.
#[derive(Debug)]
struct Stopped(Failure);

impl fmt::Display for Stopped {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("the download stopped")
    }
}

impl std::error::Error for Stopped {}

fn stopped(failure: Failure) -> io::Error {
    io::Error::other(Stopped(failure))
}

/// What a failed read means: the download's own reason, or what the reader found.
fn reading_failure(error: RestoreError) -> Failure {
    match error {
        RestoreError::WrongPasswordOrDamaged => Failure::WrongPassword,
        RestoreError::Unsupported => Failure::Unsupported,
        RestoreError::Damaged => Failure::Damaged,
        RestoreError::TooLarge => Failure::TooLarge,
        RestoreError::Invalid(why) => Failure::Invalid(why),
        // A password read gives only `NoPasswordSlot`: a backup that only a Recovery Kit opens (no
        // Nuvori writes one; the spec's readers accept it). The others come only from a kit read.
        RestoreError::NoPasswordSlot => Failure::KitOnly,
        RestoreError::NoKitSlot | RestoreError::DifferentKit(_) | RestoreError::WrongKitOrDamaged => {
            Failure::Unsupported
        }
        RestoreError::Io(error) => match error.into_inner().map(|inner| inner.downcast::<Stopped>()) {
            Some(Ok(stopped)) => stopped.0,
            _ => Failure::Drive(CloudError::Other("the backup couldn't be read".into())),
        },
    }
}

/// This PC's newest backup in the Drive.
fn newest(store: &mut dyn CloudStore, backup_id: &str) -> Result<plan::BackupFile, Failure> {
    let files = store.list(None).map_err(Failure::Drive)?;
    let newest = plan::available(&files).into_iter().find(|backup| backup.backup_id == backup_id).ok_or(Failure::NoBackup)?;
    if newest.size == 0 {
        return Err(Failure::Damaged);
    }
    if newest.size > backup_restore::MAX_FILE {
        return Err(Failure::TooLarge);
    }
    Ok(newest)
}

enum Piece {
    Bytes(Vec<u8>),
    End,
    Failed(CloudError),
}

/// Downloads `file_id` on a thread of its own and hands the pieces over, so the backup reader can
/// pull them. The thread stops at its next piece once the reader is gone.
fn download<S: CloudStore + Send + 'static>(mut store: S, file_id: String, size: u64) -> Result<Receiver<Piece>, Failure> {
    let (sender, pieces) = mpsc::sync_channel(PIECES_AHEAD);
    thread::Builder::new()
        .name("backup-check-download".into())
        .spawn(move || {
            let result = store.download(&file_id, size, &mut |chunk| {
                sender.send(Piece::Bytes(chunk.to_vec())).map_err(|_| CloudError::Other("the check stopped".into()))
            });
            let _ = sender.send(match result {
                Ok(()) => Piece::End,
                Err(error) => Piece::Failed(error),
            });
        })
        .map_err(|_| Failure::Drive(CloudError::Other("no download thread".into())))?;
    Ok(pieces)
}

/// The download as a reader. It ends only once the whole file, at its listed size, has arrived.
struct Download<'a> {
    pieces: Receiver<Piece>,
    current: Vec<u8>,
    at: usize,
    received: u64,
    size: u64,
    ended: bool,
    cancel: &'a AtomicBool,
}

impl<'a> Download<'a> {
    fn new(pieces: Receiver<Piece>, size: u64, cancel: &'a AtomicBool) -> Self {
        Self { pieces, current: Vec::new(), at: 0, received: 0, size, ended: false, cancel }
    }
}

impl Read for Download<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        while self.at == self.current.len() {
            if self.ended {
                return Ok(0);
            }
            if self.cancel.load(Ordering::SeqCst) {
                return Err(stopped(Failure::Canceled));
            }
            match self.pieces.recv_timeout(PIECE_WAIT) {
                Ok(Piece::Bytes(bytes)) => {
                    self.received += bytes.len() as u64;
                    if self.received > self.size {
                        return Err(stopped(Failure::Drive(CloudError::Other("larger than listed".into()))));
                    }
                    self.current = bytes;
                    self.at = 0;
                }
                Ok(Piece::End) if self.received == self.size => self.ended = true,
                Ok(Piece::End) => return Err(stopped(Failure::Drive(CloudError::Other("download incomplete".into())))),
                Ok(Piece::Failed(error)) => return Err(stopped(Failure::Drive(error))),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(stopped(Failure::Drive(CloudError::Other("download stopped".into()))));
                }
            }
        }
        let count = out.len().min(self.current.len() - self.at);
        out[..count].copy_from_slice(&self.current[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

/// Downloads `backup` and reads all of it with `password`, as a restore would, then drops what it
/// read. Returns what the backup holds.
fn read_backup<S: CloudStore + Send + 'static>(
    store: S,
    backup: &plan::BackupFile,
    password: &str,
    cancel: &AtomicBool,
) -> Result<backup_restore::Summary, Failure> {
    let pieces = download(store, backup.file_id.clone(), backup.size)?;
    let plan = backup_restore::read(Download::new(pieces, backup.size, cancel), password).map_err(reading_failure)?;
    Ok(plan.summary())
}

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS drive_backup_check (
    id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
    checked_at INTEGER NOT NULL,
    password_set_at INTEGER NOT NULL)";

/// The saved row: when a backup was last checked (0 for never), and when the backups' password was
/// entered, as of that check, or as first seen before any check.
fn saved(db: &Connection) -> rusqlite::Result<Option<(i64, i64)>> {
    db.execute_batch(SCHEMA)?;
    db.query_row("SELECT checked_at, password_set_at FROM drive_backup_check WHERE id = 1", [], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })
    .optional()
}

/// `(checked_at, password_set_at)` for the card. Before the first check, the backups' password
/// time is saved as first seen, so a password entered later still suggests a check.
fn read_status(db: &Connection, password_set_at: Option<i64>) -> rusqlite::Result<(i64, i64)> {
    match (saved(db)?, password_set_at) {
        (Some(row), _) => Ok(row),
        (None, Some(set_at)) if set_at > 0 => {
            db.execute("INSERT INTO drive_backup_check (id, checked_at, password_set_at) VALUES (1, 0, ?1)", [set_at])?;
            Ok((0, set_at))
        }
        (None, _) => Ok((0, 0)),
    }
}

/// Records a check of a backup made at `made_at`. It counts for the backups' current password
/// only when it was made with it, at or after `password_set_at`; an older one keeps the earlier time.
fn record(db: &Connection, checked_at: i64, made_at: i64, password_set_at: i64) -> rusqlite::Result<()> {
    let previous = saved(db)?.map_or(0, |(_, set_at)| set_at);
    let set_at = if made_at >= password_set_at { password_set_at } else { previous };
    db.execute(
        "INSERT OR REPLACE INTO drive_backup_check (id, checked_at, password_set_at) VALUES (1, ?1, ?2)",
        params![checked_at, set_at],
    )?;
    Ok(())
}

fn storage(error: rusqlite::Error) -> String {
    activity::diagnostic(Category::Vault, "Backup check settings failed", &error);
    "Couldn't read this PC's backup settings.".to_owned()
}

/// What the card shows about checks. Times are Unix milliseconds; 0 for none.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckStatus {
    pub checked_at: i64,
    /// When the backups' password was entered, as of the last check (or as first seen).
    pub password_set_at: i64,
    pub checking: bool,
}

/// The answer of a check that ran to the end.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// False: the password doesn't open the backup.
    pub opened: bool,
    pub items: usize,
    pub photos: usize,
    /// When the backup was made. It opens with the master password this PC had then.
    pub made_at: i64,
    pub checked_at: i64,
}

#[tauri::command]
pub fn drive_backup_check_status(state: State<'_, ManagedState>) -> Result<CheckStatus, String> {
    let mut app = state.lock().map_err(|_| "Vault state unavailable".to_owned())?;
    let vault = app.unlocked.as_mut().ok_or("Unlock the vault first")?;
    let db = vault.connection();
    let identity = drive_backup::backup_identity(db).map_err(storage)?;
    let (checked_at, password_set_at) = read_status(db, identity.map(|(_, set_at)| set_at)).map_err(storage)?;
    Ok(CheckStatus { checked_at, password_set_at, checking: CHECKING.load(Ordering::SeqCst) })
}

/// Downloads this PC's newest backup, opens it with `password` and reads all of it, in memory.
/// Nothing in the vault changes but the time of the last check.
#[tauri::command]
pub async fn check_drive_backup(password: String, state: State<'_, ManagedState>) -> Result<Outcome, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let password = Zeroizing::new(password);
        let Some(_checking) = Checking::start() else { return Err("A check is already running.".to_owned()) };
        let (backup_id, password_set_at, refresh_token) = {
            let mut app = state.lock().map_err(|_| "Vault state unavailable".to_owned())?;
            let vault = app.unlocked.as_mut().ok_or("Unlock the vault first")?;
            let (backup_id, password_set_at) = drive_backup::backup_identity(vault.connection())
                .map_err(storage)?
                .ok_or_else(|| Failure::NoBackup.message())?;
            let account = cloud::account(vault.connection()).ok_or("Connect Google Drive on this PC first.")?;
            (backup_id, password_set_at, account.refresh_token)
        };
        let mut drive = google_drive::GoogleDrive::new(refresh_token);
        let backup = newest(&mut drive, &backup_id).map_err(|failure| failed(&failure))?;
        let read = read_backup(drive, &backup, &password, &CANCEL);
        drop(password);
        match read {
            Ok(summary) => {
                let checked_at = activity::now_millis() as i64;
                // The vault may have locked meanwhile: the answer still stands, unrecorded.
                if let Ok(mut app) = state.lock()
                    && let Some(vault) = app.unlocked.as_mut()
                    && let Err(error) = record(vault.connection(), checked_at, backup.created_at, password_set_at)
                {
                    activity::diagnostic(Category::Vault, "Couldn't save the backup check", &error);
                }
                activity::log(
                    Level::Success,
                    Category::Vault,
                    format!("Checked a Google Drive backup: it opens, with {} items and {} photos", summary.items, summary.photos),
                );
                Ok(Outcome { opened: true, items: summary.items, photos: summary.photos, made_at: backup.created_at, checked_at })
            }
            Err(Failure::WrongPassword) => {
                activity::log(Level::Warning, Category::Security, "Backup check: that password doesn't open the newest backup");
                Ok(Outcome { opened: false, items: 0, photos: 0, made_at: backup.created_at, checked_at: 0 })
            }
            Err(failure) => Err(failed(&failure)),
        }
    })
    .await
    .map_err(|_| "The check stopped unexpectedly.".to_owned())?
}

/// Logs a check that found no answer and returns its sentence.
fn failed(failure: &Failure) -> String {
    match failure {
        Failure::Canceled => {}
        Failure::Damaged | Failure::Unsupported | Failure::Invalid(_) | Failure::Drive(CloudError::Other(_)) => {
            activity::diagnostic(Category::Vault, "Backup check failed", format!("{failure:?}"));
        }
        _ => activity::log(Level::Warning, Category::Vault, "A Google Drive backup check didn't finish"),
    }
    failure.message()
}

/// "Cancel" while a check runs. The check stops at its next read and keeps nothing.
#[tauri::command]
pub fn cancel_drive_backup_check() {
    if CHECKING.load(Ordering::SeqCst) {
        CANCEL.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, atomic::AtomicU64},
        time::Instant,
    };

    use serde_json::{Value, json};

    use super::*;
    use crate::{
        lan_sync::cloud::CloudFile,
        pvault::{self, BackupError, BackupKey, Kdf, Metadata},
    };

    const PASSWORD: &str = "correct horse battery staple";
    const THIS: &str = "0123456789abcdef";
    const OTHER: &str = "fedcba9876543210";
    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];

    /// Google Drive, as a check uses it. Sends a file in pieces and counts what it sent.
    #[derive(Clone, Default)]
    struct FakeDrive {
        files: Vec<(CloudFile, Vec<u8>)>,
        piece: usize,
        /// Fails with the error once this many bytes were sent.
        fail_after: Option<(usize, CloudError)>,
        /// Sends this many bytes fewer than the file has, then ends as if that were all.
        short_by: usize,
        sent: Arc<AtomicU64>,
        finished: Arc<AtomicBool>,
    }

    impl FakeDrive {
        fn with(mut self, name: &str, body: Vec<u8>) -> Self {
            let id = format!("drive-{}", self.files.len() + 1);
            let size = body.len() as u64;
            self.files.push((CloudFile { id, name: name.to_owned(), size, modified: String::new() }, body));
            self
        }

        fn backup(self, backup_id: &str, made_at: i64, body: Vec<u8>) -> Self {
            self.with(&plan::name(backup_id, made_at).unwrap(), body)
        }

        fn wait_until_finished(&self) {
            let start = Instant::now();
            while !self.finished.load(Ordering::SeqCst) {
                assert!(start.elapsed() < Duration::from_secs(10), "the download thread ends");
                thread::sleep(Duration::from_millis(10));
            }
        }
    }

    impl CloudStore for FakeDrive {
        fn list(&mut self, _modified_after: Option<&str>) -> Result<Vec<CloudFile>, CloudError> {
            Ok(self.files.iter().map(|(file, _)| file.clone()).collect())
        }

        fn download(&mut self, id: &str, max_bytes: u64, sink: &mut dyn FnMut(&[u8]) -> Result<(), CloudError>) -> Result<(), CloudError> {
            let piece = self.piece.max(1);
            let result = (|| {
                let body = &self.files.iter().find(|(file, _)| file.id == id).ok_or(CloudError::NotFound)?.1;
                if body.len() as u64 > max_bytes {
                    return Err(CloudError::Other("larger".into()));
                }
                for (index, chunk) in body[..body.len() - self.short_by].chunks(piece).enumerate() {
                    if let Some((after, error)) = &self.fail_after
                        && index * piece >= *after
                    {
                        return Err(error.clone());
                    }
                    sink(chunk)?;
                    self.sent.fetch_add(chunk.len() as u64, Ordering::SeqCst);
                }
                Ok(())
            })();
            self.finished.store(true, Ordering::SeqCst);
            result
        }

        fn upload(&mut self, _name: &str, _size: u64, _content: &mut dyn Read) -> Result<CloudFile, CloudError> {
            unreachable!("a check never uploads")
        }

        fn replace(&mut self, _id: &str, _content: &[u8]) -> Result<CloudFile, CloudError> {
            unreachable!("a check never writes")
        }

        fn delete(&mut self, _id: &str) -> Result<(), CloudError> {
            unreachable!("a check never deletes")
        }
    }

    fn item(id: &str, kind: &str) -> Value {
        json!({
            "id": id, "type": kind, "title": id, "primaryValue": "sam", "secondaryValue": "hunter2",
            "tertiaryValue": "", "fourthValue": "", "cardKind": "CREDIT", "network": "", "totpAlgorithm": "SHA1",
            "totpDigits": 6, "totpPeriod": 30, "linkedApps": "", "autofillSignatures": "", "autofillOrigins": "",
            "linkedAuthenticatorId": "", "notes": "", "color": 0, "tags": "", "favorite": false, "lastOpenedAt": 0,
            "sortOrder": 1, "createdAt": 1, "updatedAt": 2
        })
    }

    /// A backup as this PC writes it, with three items and the photos given.
    fn backup_file(password: &str, photos: &[(&str, Vec<u8>)]) -> Vec<u8> {
        let json = json!({
            "version": 9, "vaultId": "vault-a",
            "entries": [item("login", "PASSWORD"), item("card", "CARD"), item("note", "NOTE")],
            "groups": [], "links": [], "passkeys": [],
            "photos": photos.iter().map(|(id, _)| json!({"id": id, "entryId": "card", "isCover": false, "addedAt": 1})).collect::<Vec<_>>(),
        });
        let metadata = Metadata {
            json: Zeroizing::new(serde_json::to_vec(&json).unwrap()),
            photo_ids: photos.iter().map(|(id, _)| (*id).to_owned()).collect(),
        };
        let key = BackupKey::new(password, Kdf::LEGACY).unwrap();
        pvault::write::<_, BackupError>(Vec::new(), &key, &metadata, |id| {
            Ok(Zeroizing::new(photos.iter().find(|(photo, _)| *photo == id).unwrap().1.clone()))
        })
        .unwrap()
    }

    fn photo(size: usize) -> Vec<u8> {
        let mut bytes = JPEG.to_vec();
        bytes.resize(size.max(JPEG.len()), 7);
        bytes
    }

    fn check(drive: &FakeDrive, password: &str, cancel: &AtomicBool) -> Result<(plan::BackupFile, backup_restore::Summary), Failure> {
        let mut store = drive.clone();
        let backup = newest(&mut store, THIS)?;
        let summary = read_backup(store, &backup, password, cancel)?;
        Ok((backup, summary))
    }

    fn go() -> AtomicBool {
        AtomicBool::new(false)
    }

    #[test]
    fn this_pcs_newest_backup_opens_and_says_what_it_holds() {
        let body = backup_file(PASSWORD, &[("p-1", photo(3000)), ("p-2", photo(10))]);
        let drive = FakeDrive { piece: 4096, ..FakeDrive::default() }
            .backup(THIS, 100, b"an older backup".to_vec())
            .backup(OTHER, 300, b"another device's".to_vec())
            .with("nv1.group.device.1.2", b"a sync file".to_vec())
            .backup(THIS, 200, body);
        let (backup, summary) = check(&drive, PASSWORD, &go()).unwrap();
        assert_eq!((backup.created_at, backup.file_id.as_str()), (200, "drive-4"), "this PC's newest, not the other device's");
        assert_eq!((summary.items, summary.photos), (3, 2));
    }

    #[test]
    fn a_backup_read_one_byte_at_a_time_reads_the_same() {
        let drive = FakeDrive { piece: 1, ..FakeDrive::default() }.backup(THIS, 1, backup_file(PASSWORD, &[("p-1", photo(70))]));
        let (_, summary) = check(&drive, PASSWORD, &go()).unwrap();
        assert_eq!((summary.items, summary.photos), (3, 1));
    }

    #[test]
    fn a_wrong_password_is_an_answer_and_stops_the_download() {
        let body = backup_file(PASSWORD, &[("p-1", photo(3 * 1024 * 1024))]);
        let size = body.len() as u64;
        let drive = FakeDrive { piece: 16 * 1024, ..FakeDrive::default() }.backup(THIS, 1, body);
        assert!(matches!(check(&drive, "not the password at all", &go()), Err(Failure::WrongPassword)));
        drive.wait_until_finished();
        assert!(drive.sent.load(Ordering::SeqCst) < size / 2, "the rest of the file is not downloaded");
    }

    #[test]
    fn with_no_backup_from_this_pc_there_is_nothing_to_check() {
        let drive = FakeDrive::default().backup(OTHER, 1, b"another device's".to_vec()).with("nv1.group.device.1.2", b"sync".to_vec());
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::NoBackup)));
    }

    #[test]
    fn a_download_that_ends_early_is_not_a_good_backup() {
        let drive = FakeDrive { piece: 1000, short_by: 1, ..FakeDrive::default() }.backup(THIS, 1, backup_file(PASSWORD, &[]));
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::Drive(CloudError::Other(_)))));
    }

    #[test]
    fn a_drive_failure_while_downloading_says_so() {
        let body = backup_file(PASSWORD, &[("p-1", photo(200_000))]);
        let drive = FakeDrive { piece: 1000, fail_after: Some((100_000, CloudError::Offline)), ..FakeDrive::default() }.backup(THIS, 1, body);
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::Drive(CloudError::Offline))));
    }

    #[test]
    fn a_canceled_check_stops() {
        let drive = FakeDrive { piece: 1000, ..FakeDrive::default() }.backup(THIS, 1, backup_file(PASSWORD, &[]));
        assert!(matches!(check(&drive, PASSWORD, &AtomicBool::new(true)), Err(Failure::Canceled)));
    }

    #[test]
    fn a_changed_byte_after_the_header_is_damage_not_a_wrong_password() {
        let mut body = backup_file(PASSWORD, &[("p-1", photo(5000))]);
        let at = body.len() - 40;
        body[at] ^= 1;
        let drive = FakeDrive { piece: 1000, ..FakeDrive::default() }.backup(THIS, 1, body);
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::Damaged)));
    }

    #[test]
    fn a_file_that_is_not_a_backup_is_unsupported() {
        let drive = FakeDrive { piece: 1000, ..FakeDrive::default() }.backup(THIS, 1, vec![b'x'; 4000]);
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::Unsupported)));
    }

    #[test]
    fn a_backup_with_a_recovery_kit_slot_checks_with_its_password() {
        let vectors: Value = serde_json::from_str(include_str!("../fixtures/recovery-kit-v1.json")).unwrap();
        let (backup, password) = (&vectors["backup"], vectors["backup"]["password"].as_str().unwrap());
        let drive = FakeDrive { piece: 100, ..FakeDrive::default() }.backup(THIS, 1, hex::decode(backup["fileV3Hex"].as_str().unwrap()).unwrap());
        assert_eq!(check(&drive, password, &go()).unwrap().1.items, 1);
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::WrongPassword)));
        let recovery_only = vectors["headerCases"].as_array().unwrap().iter().find(|case| case["withPassword"] == "no-password-slot").unwrap();
        let drive = FakeDrive { piece: 100, ..FakeDrive::default() }.backup(THIS, 1, hex::decode(recovery_only["fileHex"].as_str().unwrap()).unwrap());
        assert!(matches!(check(&drive, password, &go()), Err(Failure::KitOnly)));
    }

    #[test]
    fn a_backup_a_restore_would_refuse_says_why() {
        let drive = FakeDrive { piece: 1000, ..FakeDrive::default() }.backup(THIS, 1, backup_file(PASSWORD, &[("p-1", b"not an image".to_vec())]));
        assert!(matches!(check(&drive, PASSWORD, &go()), Err(Failure::Invalid(_))));
    }

    #[test]
    fn a_backup_too_large_to_restore_is_not_downloaded() {
        let mut drive = FakeDrive::default().backup(THIS, 1, b"small".to_vec());
        drive.files[0].0.size = backup_restore::MAX_FILE + 1;
        assert!(matches!(newest(&mut drive, THIS), Err(Failure::TooLarge)));
    }

    #[test]
    fn last_checked_counts_for_the_password_the_backup_was_made_with() {
        let db = Connection::open_in_memory().unwrap();
        assert_eq!(read_status(&db, None).unwrap(), (0, 0), "backups never turned on");
        assert_eq!(read_status(&db, Some(100)).unwrap(), (0, 100), "the password time is kept as first seen");
        assert_eq!(read_status(&db, Some(500)).unwrap(), (0, 100), "and stays, so a later password shows");
        record(&db, 1_000, 400, 500).unwrap();
        assert_eq!(read_status(&db, Some(500)).unwrap(), (1_000, 100), "a backup made before that password counts for the old one");
        record(&db, 2_000, 600, 500).unwrap();
        assert_eq!(read_status(&db, Some(500)).unwrap(), (2_000, 500), "one made with it counts for it");
    }

    #[test]
    fn every_failure_has_a_sentence_without_account_or_file_data() {
        for failure in [
            Failure::NoBackup,
            Failure::WrongPassword,
            Failure::Damaged,
            Failure::Unsupported,
            Failure::KitOnly,
            Failure::TooLarge,
            Failure::Invalid("a photo in it is incomplete"),
            Failure::Canceled,
            Failure::Drive(CloudError::Auth),
            Failure::Drive(CloudError::Offline),
            Failure::Drive(CloudError::Busy),
            Failure::Drive(CloudError::Quota),
            Failure::Drive(CloudError::NotFound),
            Failure::Drive(CloudError::Other("nvbak1.0123456789abcdef.1764000000000 at user@example.com".into())),
        ] {
            let message = failure.message();
            assert!(message.ends_with('.') && message.len() > 20, "{message}");
            assert!(!message.contains('@') && !message.contains("nvbak"), "{message}");
        }
    }
}
