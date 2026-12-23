//! Recovery Kit (security review SEC-3 part b) on this PC: the commands behind Settings > Security >
//! Recovery Kit, the lock screen's "Use your Recovery Kit", and a restore with the kit. The spec is
//! `shared/recovery-kit/SPEC.md`; the cryptography is in `recovery_kit.rs`, the record on disk in
//! `recovery_kit_record.rs`.
//!
//! A kit is one reusable key for this PC only, made here and never synced. It opens the vault in
//! place of the master password. On a PC that doesn't share its vault, it opens only one screen
//! (spec 5.2): set a new master password. While that screen shows, the vault key is held here
//! alone, never in `AppState::unlocked`, so every other command, the browser extension, sync and
//! Google Drive backup treat the vault as locked. Lock or Cancel wipes it; nothing has changed, so
//! the kit works again. A paired PC keeps the managing phone's master password and can't set its
//! own (Windows never manages), so there the kit opens the vault as a password unlock does (owner
//! decision on #58): sync runs, and once the phone sets a new master password, the existing switch
//! prompt (`switch_master_password`, #20) asks for it.
//!
//! Making, replacing, removing or adding a kit needs the master password, checked first (spec 6.1);
//! checking a kit needs nothing. When Google Drive backup is on, every change makes a new Drive key
//! with a new keyset for the kit that remains, before the record changes.
//!
//! Never logged, kept or returned: the key, its text, anything typed into a kit field, or which
//! character of it was wrong (spec 7.2). Errors are fixed sentences; the screen names a wrong
//! character from its own field. Every key and copy of the vault key is `Zeroizing`.

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, State};
use zeroize::Zeroizing;

use crate::{
    AppSnapshot, ManagedState, PAIRED_PASSWORD_CHANGE, VaultBrowserProvider,
    activity::{self, Category, Level},
    backup_restore,
    browser_ipc::BrowserIpcServer,
    drive_backup, master_password_check,
    pvault::{BackupKey, Kdf, KitSlot},
    public_vault_error,
    recovery_kit::{self, KEY_BYTES, ParseError, RecordError},
    recovery_kit_record::{self as record, Kit, Stored},
    vault::{UnlockedVault, VaultError, VaultStore},
};

const STATE: &str = "Vault state is unavailable";
const UNLOCK_FIRST: &str = "Unlock the vault first";

// Spec 1.5. The screen names the character itself: this sentence is for a key it didn't check.
const INVALID_CHARACTER: &str = "A character in this key isn't used in Recovery Kit keys. Check each character on your printed kit.";
const TOO_SHORT: &str = "The key is too short. It has 28 characters, in 7 groups of 4.";
const TOO_LONG: &str = "The key is too long. It has 28 characters, in 7 groups of 4.";
const CHECKSUM: &str = "This key has a typo. Check each group against your printed kit.";
// Spec 5.1.
const INVALID_RECORD: &str = "This PC's Recovery Kit data is damaged, so a kit can't open the vault here. A backup made with the kit can still be restored.";
const UNSUPPORTED_RECORD: &str = "This PC's Recovery Kit was made by a newer version of Nuvori. Update Nuvori to use it.";
const STALE_RECORD: &str = "The Recovery Kit on this PC belongs to an earlier vault, so it can't open this one.";
const NO_KIT: &str = "This PC has no Recovery Kit.";
const SESSION_ENDED: &str = "The Recovery Kit screen was open too long. Open the vault with your kit again.";
const ALREADY_UNLOCKED: &str = "The vault is already unlocked.";
const SAME_PASSWORD: &str = "That's already your master password. Choose a new one.";
const NEW_PASSWORD_FAILED: &str = "Couldn't set the new master password. Nothing changed, so your kit still works.";
// Spec 6.
const MISMATCH: &str = "That doesn't match the key on screen.";
const MAKE_ENDED: &str = "The new kit was open too long and was wiped. Start again.";
const CHANGED: &str = "The vault changed meanwhile. Nothing changed. Try again.";
const KIT_FAILED: &str = "Couldn't save the Recovery Kit. Nothing changed.";
const ALREADY_THIS_KIT: &str = "This Recovery Kit already opens this PC. Nothing changed.";
const NO_RESTORED_KIT: &str = "Type the kit again in Settings > Security > Recovery Kit > Add a kit you have.";

/// How long a kit unlock waits on its one screen, and how long a new kit waits to be typed back.
const SESSION_LIFETIME: Duration = Duration::from_secs(15 * 60);
const MAKE_LIFETIME: Duration = Duration::from_secs(30 * 60);

fn parse_message(error: ParseError) -> String {
    match error {
        ParseError::InvalidCharacter => INVALID_CHARACTER,
        ParseError::TooShort => TOO_SHORT,
        ParseError::TooLong => TOO_LONG,
        ParseError::Checksum => CHECKSUM,
    }
    .to_owned()
}

fn record_message(error: RecordError, kit_id: Option<[u8; recovery_kit::KIT_ID_BYTES]>) -> String {
    match (error, kit_id) {
        (RecordError::DifferentKit, Some(kit_id)) => {
            format!("This is a different Recovery Kit. The kit for this PC has kit ID {}.", recovery_kit::kit_id_text(&kit_id))
        }
        (RecordError::Unsupported, _) => UNSUPPORTED_RECORD.to_owned(),
        _ => INVALID_RECORD.to_owned(),
    }
}

/// Compares two secrets of the same length without stopping at the first difference.
fn same(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len() && left.iter().zip(right).fold(0u8, |difference, (a, b)| difference | (a ^ b)) == 0
}

fn now() -> u64 {
    activity::now_millis()
}

fn lock(state: &ManagedState) -> Result<std::sync::MutexGuard<'_, crate::AppState>, String> {
    state.lock().map_err(|_| STATE.to_owned())
}

/// Runs `work` off the UI thread: Argon2id, file reads and database writes.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "The Recovery Kit step stopped unexpectedly.".to_owned())?
}

// The kit unlock's one screen (spec 5.1 and 5.2).

struct Session {
    vault_key: Zeroizing<[u8; 32]>,
    started: Instant,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

/// A new master password was set with the kit: Settings offers a new kit once (owner decision).
static OFFER_NEW_KIT: AtomicBool = AtomicBool::new(false);
/// A paired PC is open with the kit, until it locks: its switch to the phone's new master password
/// is that new password, so the offer applies then too.
static OPENED_PAIRED: AtomicBool = AtomicBool::new(false);

fn end_session() {
    if let Ok(mut session) = SESSION.lock() {
        *session = None;
    }
}

fn session_key() -> Result<Zeroizing<[u8; 32]>, String> {
    let mut session = SESSION.lock().map_err(|_| STATE.to_owned())?;
    match session.as_ref() {
        Some(open) if open.started.elapsed() < SESSION_LIFETIME => Ok(Zeroizing::new(*open.vault_key)),
        _ => {
            *session = None;
            Err(SESSION_ENDED.to_owned())
        }
    }
}

/// The vault opened with the key the kit released, for the one screen's checks. Dropped (and its
/// key wiped) before the command returns, unless the new password is saved.
fn open_with_kit_key(store: &VaultStore, vault_key: &[u8; 32]) -> Result<UnlockedVault, String> {
    store.unlock_with_recovery_key(vault_key).map_err(|error| match error {
        VaultError::WrongPasswordOrCorruptKey => STALE_RECORD.to_owned(),
        other => public_vault_error(other),
    })
}

/// What "Use your Recovery Kit" did (spec 5.1 and 5.2).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KitUnlock {
    /// A paired PC opened as after a password unlock: the window shows this. `None` on a PC that
    /// doesn't share its vault, where the one screen (set a new master password) shows.
    snapshot: Option<AppSnapshot>,
}

enum Opened {
    Screen,
    Vault(AppSnapshot),
}

/// Lock, auto-lock and a restore's end: the kit screen, a kit being made and a restored kit go.
pub(crate) fn forget() {
    end_session();
    OPENED_PAIRED.store(false, Ordering::SeqCst);
    if let Ok(mut pending) = PENDING.lock() {
        *pending = None;
    }
    if let Ok(mut restored) = RESTORED.lock() {
        *restored = None;
    }
}

/// At every unlock, as soon as the vault key is in hand (spec 3.5): a kit screen still open is
/// closed, and a record that doesn't match the vault is removed with a one-time notice.
pub(crate) fn after_unlock(store: &VaultStore, vault: &UnlockedVault) {
    end_session();
    OPENED_PAIRED.store(false, Ordering::SeqCst);
    let _ = record::check(store.directory(), vault.key_for_hello());
}

/// `switch_master_password` (#20) adopted the phone's new master password. After a kit opened this
/// paired PC, that is the new password the kit led to, so Settings offers a new kit once.
pub(crate) fn after_master_password_switch() {
    if OPENED_PAIRED.swap(false, Ordering::SeqCst) {
        OFFER_NEW_KIT.store(true, Ordering::SeqCst);
    }
}

/// Whether the lock screen offers "Use your Recovery Kit": only when this PC has a record (spec
/// 5.1). A damaged or newer one is offered too, so its message shows when the kit is typed.
#[tauri::command]
pub(crate) fn recovery_kit_on_lock_screen(state: State<'_, ManagedState>) -> Result<bool, String> {
    let app = lock(state.inner())?;
    if app.unlocked.is_some() || !app.store.is_initialized() {
        return Ok(false);
    }
    Ok(matches!(record::read(app.store.directory()), Ok(Stored::Kit(_) | Stored::Unsupported | Stored::Invalid)))
}

/// "Use your Recovery Kit" on the lock screen (spec 5.1). No throttle: the key has 128 bits, and a
/// wrong one costs nothing here. A failure never deletes the record.
#[tauri::command]
pub(crate) async fn unlock_with_recovery_kit(
    key: String,
    app_handle: AppHandle,
    state: State<'_, ManagedState>,
    browser: State<'_, Arc<BrowserIpcServer>>,
) -> Result<KitUnlock, String> {
    let state = state.inner().clone();
    let browser = browser.inner().clone();
    let key = Zeroizing::new(key);
    let opened = blocking(move || {
        let result = kit_unlock(&state, &key);
        match &result {
            Ok(_) => activity::log(Level::Success, Category::Security, "Vault opened with the Recovery Kit"),
            Err(_) => activity::log(Level::Warning, Category::Security, "A Recovery Kit didn't open the vault"),
        }
        if let Ok(Opened::Vault(_)) = &result {
            browser.set_provider(Some(Arc::new(VaultBrowserProvider { state: state.clone() })));
        }
        result
    })
    .await?;
    Ok(match opened {
        Opened::Screen => KitUnlock { snapshot: None },
        Opened::Vault(snapshot) => {
            crate::vault_changed(&app_handle, true);
            KitUnlock { snapshot: Some(snapshot) }
        }
    })
}

fn kit_unlock(state: &ManagedState, text: &str) -> Result<Opened, String> {
    let key = recovery_kit::parse(text).map_err(parse_message)?;
    let mut app = lock(state)?;
    if app.unlocked.is_some() {
        return Err(ALREADY_UNLOCKED.to_owned());
    }
    let stored = record::read(app.store.directory()).map_err(|error| {
        activity::diagnostic(Category::Security, "Could not read the Recovery Kit data", error);
        INVALID_RECORD.to_owned()
    })?;
    let record = match stored {
        Stored::Kit(record) => record,
        Stored::Unsupported => return Err(UNSUPPORTED_RECORD.to_owned()),
        Stored::Invalid => return Err(INVALID_RECORD.to_owned()),
        Stored::None => return Err(NO_KIT.to_owned()),
    };
    let vault_key = record.open(&key).map_err(|error| record_message(error, Some(record.kit_id())))?;
    let vault = open_with_kit_key(&app.store, &vault_key)?;
    if !vault.shares_with_other_devices().map_err(public_vault_error)? {
        drop(vault);
        *SESSION.lock().map_err(|_| STATE.to_owned())? = Some(Session { vault_key, started: Instant::now() });
        return Ok(Opened::Screen);
    }
    // A paired PC: unlocked as `unlock_vault` unlocks it, so sync runs and the phone's next master
    // password reaches the switch prompt. A switch already waiting shows that prompt at once.
    after_unlock(&app.store, &vault);
    if let Err(failure) = app.store.unlock_throttle().clear() {
        activity::diagnostic(Category::Security, "Could not clear the wrong-password count", failure);
    }
    app.unlocked = Some(vault);
    // What arrived while locked, and received changes that wait, apply now, as after an unlock (H5).
    crate::apply_after_unlock(&mut app);
    OPENED_PAIRED.store(true, Ordering::SeqCst);
    Ok(Opened::Vault(app.snapshot()?))
}

/// Whether the one screen is still open (the window reloaded while it showed).
#[tauri::command]
pub(crate) fn recovery_kit_session(state: State<'_, ManagedState>) -> Result<bool, String> {
    if session_key().is_err() {
        return Ok(false);
    }
    if lock(state.inner())?.unlocked.is_some() {
        end_session();
        return Ok(false);
    }
    Ok(true)
}

/// Cancel on the one screen: the key is wiped and nothing has changed.
#[tauri::command]
pub(crate) fn end_recovery_kit_session() {
    end_session();
}

/// `vault`, opened with the kit's key, after its master password changed: unlocked as after an
/// unlock with the new password. Returns the snapshot the window shows.
fn finish_kit_unlock(app: &mut crate::AppState, vault: UnlockedVault) -> Result<AppSnapshot, String> {
    end_session();
    // Spec 3.5: every unlock checks the record, a kit unlock too.
    let _ = record::check(app.store.directory(), vault.key_for_hello());
    if let Err(failure) = app.store.unlock_throttle().clear() {
        activity::diagnostic(Category::Security, "Could not clear the wrong-password count", failure);
    }
    app.unlocked = Some(vault);
    // What arrived while locked, and received changes that wait, apply now, as after an unlock (H5).
    crate::apply_after_unlock(app);
    app.snapshot()
}

/// "Set a new master password" after a kit unlock, on a PC that doesn't share its vault (spec 5.2):
/// the vault key is wrapped under `replacement` as Windows Hello's "Forgot it?" does (#35), then
/// the vault opens. The kit keeps working; Settings offers a new kit once.
#[tauri::command]
pub(crate) async fn set_master_password_with_recovery_kit(
    replacement: String,
    app_handle: AppHandle,
    state: State<'_, ManagedState>,
    browser: State<'_, Arc<BrowserIpcServer>>,
) -> Result<AppSnapshot, String> {
    let state = state.inner().clone();
    let browser = browser.inner().clone();
    let replacement = Zeroizing::new(replacement);
    let snapshot = blocking(move || {
        let vault_key = session_key()?;
        let snapshot = {
            // Held for the checks and the new key file (Argon2id runs), so a lock and unlock can't
            // read the key file in between.
            let mut guard = lock(&state)?;
            let app = &mut *guard;
            if app.unlocked.is_some() {
                end_session();
                return Err(ALREADY_UNLOCKED.to_owned());
            }
            let mut vault = open_with_kit_key(&app.store, &vault_key)?;
            if vault.shares_with_other_devices().map_err(public_vault_error)? {
                return Err(PAIRED_PASSWORD_CHANGE.to_owned());
            }
            // SEC-4 (#56): the same rule as every new master password.
            master_password_check::require_new(&replacement, Some(&mut vault))?;
            match app.store.verify_password(&replacement) {
                Ok(()) => return Err(SAME_PASSWORD.to_owned()),
                Err(VaultError::WrongPasswordOrCorruptKey) => {}
                Err(other) => {
                    activity::diagnostic(Category::Security, "New master password with the Recovery Kit failed", &other);
                    return Err(NEW_PASSWORD_FAILED.to_owned());
                }
            }
            app.store.adopt_password(&vault_key, &replacement).map_err(|error| {
                activity::diagnostic(Category::Security, "New master password with the Recovery Kit failed", &error);
                NEW_PASSWORD_FAILED.to_owned()
            })?;
            activity::log(Level::Success, Category::Security, "Master password changed with the Recovery Kit");
            OFFER_NEW_KIT.store(true, Ordering::SeqCst);
            finish_kit_unlock(app, vault)?
        };
        browser.set_provider(Some(Arc::new(VaultBrowserProvider { state: state.clone() })));
        // Google Drive backup takes the new password at once (spec 5.2), off the vault lock.
        drive_backup::take_new_password(&state, &replacement);
        Ok(snapshot)
    })
    .await?;
    crate::vault_changed(&app_handle, true);
    Ok(snapshot)
}

// Settings > Security > Recovery Kit (spec 6).

/// What Settings shows about this PC's kit.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KitStatus {
    /// `none`, `on`, or `unsupported` (a newer Nuvori's kit, kept and not used).
    state: &'static str,
    /// `XXXX-XXXX`, when `on`. Public: it is printed on the kit and in backup headers.
    kit_id: String,
    /// When the kit was made, in milliseconds since 1970, when `on`.
    created_at: u64,
    /// When "Check my kit" last opened this vault with this kit on this PC (Ways back in), or 0.
    checked_at: u64,
}

fn kit_status(kit: &Kit) -> KitStatus {
    match kit {
        Kit::Verified { slot, created_at } => KitStatus { state: "on", kit_id: recovery_kit::kit_id_text(&slot.id), created_at: *created_at, checked_at: 0 },
        Kit::Unsupported => KitStatus { state: "unsupported", kit_id: String::new(), created_at: 0, checked_at: 0 },
        Kit::None => KitStatus { state: "none", kit_id: String::new(), created_at: 0, checked_at: 0 },
    }
}

fn current_status(state: &ManagedState) -> Result<KitStatus, String> {
    let app = lock(state)?;
    let vault = app.unlocked.as_ref().ok_or(UNLOCK_FIRST)?;
    let mut status = kit_status(&record::current(app.store.directory(), vault.key_for_hello()));
    if status.state == "on" {
        status.checked_at = record::checked_at(app.store.directory(), &status.kit_id);
    }
    Ok(status)
}

#[tauri::command]
pub(crate) fn recovery_kit_status(state: State<'_, ManagedState>) -> Result<KitStatus, String> {
    current_status(state.inner())
}

/// One-time notices, each taken once: a record removed at unlock (spec 3.5), and the offer of a new
/// kit after a new master password was set with the kit.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KitNotices {
    removed: bool,
    offer_new_kit: bool,
}

#[tauri::command]
pub(crate) fn recovery_kit_notices(state: State<'_, ManagedState>) -> Result<KitNotices, String> {
    if lock(state.inner())?.unlocked.is_none() {
        return Ok(KitNotices { removed: false, offer_new_kit: false });
    }
    Ok(KitNotices { removed: record::take_removed_notice(), offer_new_kit: OFFER_NEW_KIT.swap(false, Ordering::SeqCst) })
}

/// What spec 6.1 step 1 found: the master password is right, with what the next steps need.
struct Checked {
    vault_key: Zeroizing<[u8; 32]>,
    kdf: Kdf,
    salt: String,
    drive_on: bool,
    kit: Kit,
}

/// Spec 6.1 step 1: the vault is unlocked (a kit unlock alone never is) and `password` is its
/// master password. A wrong one changes nothing.
fn check_password(app: &AppHandle, state: &ManagedState, password: &str) -> Result<Checked, String> {
    crate::pins::require_master_password(app, state, password, "Recovery Kit change")?;
    let mut guard = lock(state)?;
    let app = &mut *guard;
    let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
    Ok(Checked {
        vault_key: Zeroizing::new(*vault.key_for_hello()),
        kdf: app.store.backup_kdf().map_err(public_vault_error)?,
        salt: app.store.password_salt().map_err(public_vault_error)?,
        drive_on: drive_backup::backup_on(vault.connection()),
        kit: record::current(app.store.directory(), vault.key_for_hello()),
    })
}

/// Spec 6.1 step 2: when Google Drive backup is on, a new Drive key with a new keyset, for the kit
/// that remains. Never under the vault lock (Argon2id).
fn new_drive_key(checked: &Checked, password: &str, kit: Option<&KitSlot>) -> Result<Option<BackupKey>, String> {
    if !checked.drive_on {
        return Ok(None);
    }
    drive_backup::new_key(password, checked.kdf, kit).map(Some)
}

enum Change<'a> {
    Write { key: &'a [u8; KEY_BYTES], created_at: u64 },
    Remove,
}

/// Spec 6.1 steps 3 to 5, under the vault lock: the record changes, then the Drive key is saved,
/// and an old kit that went counts as a password change for this PC's Drive backups. Returns
/// whether an old kit went.
fn commit(state: &ManagedState, checked: &Checked, change: Change<'_>, drive_key: Option<&BackupKey>) -> Result<bool, String> {
    let mut guard = lock(state)?;
    let app = &mut *guard;
    let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
    if !same(vault.key_for_hello(), &*checked.vault_key) {
        return Err(CHANGED.to_owned());
    }
    let directory = app.store.directory();
    let before = record::current(directory, &checked.vault_key);
    let failed = |error: std::io::Error| {
        activity::diagnostic(Category::Security, "Could not save the Recovery Kit data", error);
        KIT_FAILED.to_owned()
    };
    let kept = match change {
        Change::Write { key, created_at } => {
            let record = recovery_kit::build_record(key, &checked.vault_key, created_at).ok_or(KIT_FAILED)?;
            record::write(directory, &record).map_err(failed)?;
            Some(record.kit_id())
        }
        Change::Remove => {
            record::remove(directory).map_err(failed)?;
            None
        }
    };
    let old_kit_gone = match before {
        Kit::Verified { slot, .. } => kept != Some(slot.id),
        Kit::Unsupported => true,
        Kit::None => false,
    };
    if drive_key.is_some() || old_kit_gone {
        let now = i64::try_from(now()).unwrap_or(i64::MAX);
        if let Err(error) = drive_backup::rebuild_for_kit(vault.connection(), drive_key, &checked.salt, old_kit_gone, now) {
            // The kit match rule (spec 4.7) holds Drive backups until the card has the password.
            activity::diagnostic(Category::Vault, "Could not save the Drive backup key for the Recovery Kit", &error);
        }
    }
    Ok(old_kit_gone)
}

/// A kit made in Settings, from its master password until it is typed back. Wiped on cancel, lock,
/// or after [`MAKE_LIFETIME`].
struct Pending {
    key: Zeroizing<[u8; KEY_BYTES]>,
    created_at: u64,
    checked: Checked,
    drive_key: Option<BackupKey>,
    started: Instant,
}

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

/// A new kit, for the screen to show once (spec 6.2 step 3). The key text is wiped when this is.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewKit {
    #[serde(serialize_with = "secret_text")]
    key: Zeroizing<String>,
    kit_id: String,
    created_at: u64,
    /// For the printed page.
    device_name: String,
    /// The kit it replaces, `XXXX-XXXX`, or empty.
    replaces: String,
}

fn secret_text<S: serde::Serializer>(text: &Zeroizing<String>, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(text)
}

/// "Make a Recovery Kit" and "Make a new kit", after the explanation (spec 6.2 and 6.4): checks
/// the master password, makes R, and the Drive key for it when backup is on. Nothing is saved until
/// the key is typed back ([`confirm_recovery_kit`]).
#[tauri::command]
pub(crate) async fn prepare_recovery_kit(password: String, app: AppHandle, state: State<'_, ManagedState>) -> Result<NewKit, String> {
    let state = state.inner().clone();
    let password = Zeroizing::new(password);
    blocking(move || {
        let checked = check_password(&app, &state, &password)?;
        let mut key = Zeroizing::new([0u8; KEY_BYTES]);
        getrandom::fill(&mut *key).map_err(|_| KIT_FAILED.to_owned())?;
        let kit = recovery_kit::derive(&key);
        let drive_key = new_drive_key(&checked, &password, Some(&KitSlot { id: kit.id, public: kit.public }))?;
        let device_name = {
            let app = lock(&state)?;
            let vault = app.unlocked.as_ref().ok_or(UNLOCK_FIRST)?;
            vault.local_device_id().and_then(|id| vault.display_name_of(&id)).unwrap_or_default()
        };
        let made = NewKit {
            key: recovery_kit::encode(&key),
            kit_id: recovery_kit::kit_id_text(&kit.id),
            created_at: now(),
            device_name,
            replaces: checked.kit.id().map(|id| recovery_kit::kit_id_text(&id)).unwrap_or_default(),
        };
        *PENDING.lock().map_err(|_| STATE.to_owned())? =
            Some(Pending { key, created_at: made.created_at, checked, drive_key, started: Instant::now() });
        Ok(made)
    })
    .await
}

/// The new kit typed back (spec 6.2 step 4): it must be the key on screen. Then 6.1 saves it.
#[tauri::command]
pub(crate) async fn confirm_recovery_kit(typed: String, state: State<'_, ManagedState>) -> Result<KitStatus, String> {
    let state = state.inner().clone();
    let typed = Zeroizing::new(typed);
    blocking(move || {
        let key = recovery_kit::parse(&typed).map_err(parse_message)?;
        let pending = {
            let mut slot = PENDING.lock().map_err(|_| STATE.to_owned())?;
            match slot.as_ref() {
                Some(pending) if pending.started.elapsed() >= MAKE_LIFETIME => {
                    *slot = None;
                    return Err(MAKE_ENDED.to_owned());
                }
                Some(pending) if !same(&*key, &*pending.key) => return Err(MISMATCH.to_owned()),
                Some(_) => slot.take().expect("checked above"),
                None => return Err(MAKE_ENDED.to_owned()),
            }
        };
        let change = Change::Write { key: &pending.key, created_at: pending.created_at };
        let replaced = commit(&state, &pending.checked, change, pending.drive_key.as_ref())?;
        activity::log(Level::Success, Category::Security, if replaced { "Recovery Kit replaced" } else { "Recovery Kit made" });
        current_status(&state)
    })
    .await
}

/// Cancel before the kit is typed back: R is wiped and nothing was saved.
#[tauri::command]
pub(crate) fn cancel_recovery_kit() {
    if let Ok(mut pending) = PENDING.lock() {
        *pending = None;
    }
}

/// When the kit was made, for "This kit opens this PC" (spec 6.3).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckedKit {
    kit_id: String,
    created_at: u64,
}

/// "Check my kit" (spec 6.3): no password, nothing written; the log gets only "Recovery Kit checked".
#[tauri::command]
pub(crate) async fn check_recovery_kit(key: String, state: State<'_, ManagedState>) -> Result<CheckedKit, String> {
    let state = state.inner().clone();
    let key = Zeroizing::new(key);
    blocking(move || {
        let result = check_kit(&state, &key);
        activity::log(Level::Info, Category::Security, "Recovery Kit checked");
        result
    })
    .await
}

fn check_kit(state: &ManagedState, text: &str) -> Result<CheckedKit, String> {
    let key = recovery_kit::parse(text).map_err(parse_message)?;
    let app = lock(state)?;
    let vault = app.unlocked.as_ref().ok_or(UNLOCK_FIRST)?;
    let record = match record::read(app.store.directory()) {
        Ok(Stored::Kit(record)) => record,
        Ok(Stored::Unsupported) => return Err(UNSUPPORTED_RECORD.to_owned()),
        Ok(Stored::Invalid) => return Err(INVALID_RECORD.to_owned()),
        Ok(Stored::None) => return Err(NO_KIT.to_owned()),
        Err(error) => {
            activity::diagnostic(Category::Security, "Could not read the Recovery Kit data", error);
            return Err(INVALID_RECORD.to_owned());
        }
    };
    let opened = record.open(&key).map_err(|error| record_message(error, Some(record.kit_id())))?;
    if !same(&*opened, vault.key_for_hello()) {
        return Err(STALE_RECORD.to_owned());
    }
    let kit_id = recovery_kit::kit_id_text(&record.kit_id());
    // Ways back in and the Recovery Kit page show when the kit last opened this vault. Only a date is lost if this fails.
    if let Err(error) = record::mark_checked(app.store.directory(), &kit_id, now()) {
        activity::diagnostic(Category::Security, "Could not remember when the Recovery Kit was checked", error);
    }
    Ok(CheckedKit { kit_id, created_at: record.created_at() })
}

/// "Remove" (spec 6.5), after its confirmation: the kit opens nothing here any more, and the Drive
/// backups that open with it go once a new one is up.
#[tauri::command]
pub(crate) async fn remove_recovery_kit(password: String, app: AppHandle, state: State<'_, ManagedState>) -> Result<KitStatus, String> {
    let state = state.inner().clone();
    let password = Zeroizing::new(password);
    blocking(move || {
        let checked = check_password(&app, &state, &password)?;
        let drive_key = new_drive_key(&checked, &password, None)?;
        commit(&state, &checked, Change::Remove, drive_key.as_ref())?;
        activity::log(Level::Success, Category::Security, "Recovery Kit removed");
        current_status(&state)
    })
    .await
}

/// "Add a kit you have" (spec 6.6): a kit made earlier on this PC, or the one a backup was just
/// restored with, becomes this PC's kit, replacing any other.
#[tauri::command]
pub(crate) async fn add_recovery_kit(key: String, password: String, app: AppHandle, state: State<'_, ManagedState>) -> Result<KitStatus, String> {
    let state = state.inner().clone();
    let (text, password) = (Zeroizing::new(key), Zeroizing::new(password));
    blocking(move || {
        let key = recovery_kit::parse(&text).map_err(parse_message)?;
        add_kit(&app, &state, &key, &password)
    })
    .await
}

fn add_kit(app: &AppHandle, state: &ManagedState, key: &[u8; KEY_BYTES], password: &str) -> Result<KitStatus, String> {
    let checked = check_password(app, state, password)?;
    let kit = recovery_kit::derive(key);
    if checked.kit.id() == Some(kit.id) {
        return Err(ALREADY_THIS_KIT.to_owned());
    }
    let drive_key = new_drive_key(&checked, password, Some(&KitSlot { id: kit.id, public: kit.public }))?;
    commit(state, &checked, Change::Write { key, created_at: now() }, drive_key.as_ref())?;
    activity::log(Level::Success, Category::Security, "Recovery Kit added");
    current_status(state)
}

// Restore with the kit (spec 5.3).

/// The kit a backup was just opened with, for "Use this Recovery Kit on this PC too?" after the
/// restore. Wiped once answered, on lock, or after [`MAKE_LIFETIME`].
struct Restored {
    key: Zeroizing<[u8; KEY_BYTES]>,
    started: Instant,
}

static RESTORED: Mutex<Option<Restored>> = Mutex::new(None);

/// The restore dialog's "Use Recovery Kit instead": opens the chosen file with the kit, as
/// `restore_open_backup` opens it with a password. Hold, review and replace are unchanged.
#[tauri::command]
pub(crate) async fn restore_open_backup_with_kit(key: String, state: State<'_, ManagedState>) -> Result<backup_restore::Review, String> {
    let state = state.inner().clone();
    let text = Zeroizing::new(key);
    blocking(move || {
        let key = recovery_kit::parse(&text).map_err(parse_message)?;
        let path = backup_restore::chosen().ok_or("Choose the backup file again.")?;
        let sync = {
            let app = lock(&state)?;
            app.unlocked.as_ref().ok_or(UNLOCK_FIRST)?.restore_role().map_err(public_vault_error)?
        };
        // No vault lock while the whole file is read.
        let plan = backup_restore::open_file_with_kit(&path, &key).map_err(crate::restore_error)?;
        let summary = plan.summary();
        let app = lock(&state)?;
        if app.unlocked.is_none() {
            return Err("The vault locked before the backup opened. Unlock it and try again.".to_owned());
        }
        if !backup_restore::hold(&path, plan) {
            return Err("Choose the backup file again.".to_owned());
        }
        drop(app);
        *RESTORED.lock().map_err(|_| STATE.to_owned())? = Some(Restored { key, started: Instant::now() });
        activity::log(Level::Info, Category::Vault, "Opened a backup to restore with the Recovery Kit");
        Ok(backup_restore::Review { file_name: backup_restore::file_name(&path), summary, sync })
    })
    .await
}

/// "Use this Recovery Kit on this PC too?" after a kit restore: Add a kit you have (6.6) with the
/// kit the backup opened with. Needs the master password.
#[tauri::command]
pub(crate) async fn add_restored_recovery_kit(password: String, app: AppHandle, state: State<'_, ManagedState>) -> Result<KitStatus, String> {
    let state = state.inner().clone();
    let password = Zeroizing::new(password);
    blocking(move || {
        let key = {
            let mut restored = RESTORED.lock().map_err(|_| STATE.to_owned())?;
            match restored.as_ref() {
                Some(kit) if kit.started.elapsed() < MAKE_LIFETIME => Zeroizing::new(*kit.key),
                _ => {
                    *restored = None;
                    return Err(NO_RESTORED_KIT.to_owned());
                }
            }
        };
        // Kept after a failure (a wrong password), so the person can try again.
        let status = add_kit(&app, &state, &key, &password)?;
        forget_restored();
        Ok(status)
    })
    .await
}

fn forget_restored() {
    if let Ok(mut restored) = RESTORED.lock() {
        *restored = None;
    }
}

/// "Not now", or the restore was canceled: the kit typed for the restore is wiped.
#[tauri::command]
pub(crate) fn forget_restored_recovery_kit() {
    forget_restored();
}

/// Hides every window from screen capture while a kit key or field is on screen (spec 7.3), even
/// when screenshots are allowed in Settings.
#[tauri::command]
pub(crate) fn protect_recovery_kit_screen(on: bool, app: AppHandle) {
    crate::screen_capture::force_for_recovery_kit(&app, on);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_are_fixed_sentences_that_never_hold_the_key() {
        for error in [ParseError::InvalidCharacter, ParseError::TooShort, ParseError::TooLong, ParseError::Checksum] {
            let message = parse_message(error);
            assert!(message.ends_with('.'), "{message}");
            assert!(!message.contains("7HKW"), "{message}");
        }
        assert_eq!(record_message(RecordError::DifferentKit, Some([0; 5])), "This is a different Recovery Kit. The kit for this PC has kit ID 0000-0000.");
        assert_eq!(record_message(RecordError::Invalid, Some([0; 5])), INVALID_RECORD);
        assert_eq!(record_message(RecordError::Unsupported, None), UNSUPPORTED_RECORD);
    }

    #[test]
    fn secrets_compare_whole() {
        assert!(same(&[7; 16], &[7; 16]));
        let mut last = [7u8; 16];
        last[15] ^= 1;
        assert!(!same(&[7; 16], &last));
        assert!(!same(&[7; 16], &[7; 15]));
    }

    /// A paired PC opened with the kit: its switch to the phone's new password offers a new kit once,
    /// and a switch after an ordinary unlock, or after a lock, doesn't.
    #[test]
    fn a_switch_after_a_paired_kit_unlock_offers_a_new_kit_once() {
        OFFER_NEW_KIT.store(false, Ordering::SeqCst);
        OPENED_PAIRED.store(false, Ordering::SeqCst);
        after_master_password_switch();
        assert!(!OFFER_NEW_KIT.load(Ordering::SeqCst));
        OPENED_PAIRED.store(true, Ordering::SeqCst);
        forget();
        after_master_password_switch();
        assert!(!OFFER_NEW_KIT.load(Ordering::SeqCst), "a lock ends what the kit opened");
        OPENED_PAIRED.store(true, Ordering::SeqCst);
        after_master_password_switch();
        assert!(OFFER_NEW_KIT.swap(false, Ordering::SeqCst));
        after_master_password_switch();
        assert!(!OFFER_NEW_KIT.load(Ordering::SeqCst), "once");
    }

    /// Spec 5.1 to 5.2 and 6, on a real vault: the record a kit makes opens the vault with the
    /// kit's key alone, a record of another vault is stale, and a new password keeps the kit.
    #[test]
    fn a_kit_record_opens_this_vault_and_survives_a_new_master_password() {
        const OLD: &str = "old master password";
        let directory = std::env::temp_dir().join(format!("nuvori-kit-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let vault = store.create(OLD).unwrap();
        let vault_key = Zeroizing::new(*vault.key_for_hello());
        drop(vault);
        let key = [0x5a; KEY_BYTES];
        record::write(store.directory(), &recovery_kit::build_record(&key, &vault_key, 1).unwrap()).unwrap();

        let Ok(Stored::Kit(saved)) = record::read(store.directory()) else { panic!("no record") };
        let opened = saved.open(&key).unwrap();
        assert!(same(&*opened, &*vault_key));
        let kit_vault = store.unlock_with_recovery_key(&opened).unwrap();
        assert!(!kit_vault.shares_with_other_devices().unwrap(), "an unpaired PC gets the one screen, not an unlock");
        store.adopt_password(&opened, "a brand new master password").unwrap();
        drop(kit_vault);
        assert!(store.unlock("a brand new master password").is_ok());
        assert_eq!(record::current(store.directory(), &vault_key).id(), Some(recovery_kit::derive(&key).id), "the kit stays valid");

        // A record that an earlier vault left: its key doesn't fit this database.
        assert!(matches!(store.unlock_with_recovery_key(&[9; 32]), Err(VaultError::WrongPasswordOrCorruptKey)));
        assert_eq!(open_with_kit_key(&store, &[9; 32]).err().as_deref(), Some(STALE_RECORD));
        let _ = std::fs::remove_dir_all(directory);
    }
}
