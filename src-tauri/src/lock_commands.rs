//! What the windows ask of the lock code (`lock_code.rs`, `vault/locked_items`). The vault enforces every rule by itself:
//! these commands only bring the code or the master password to it and log what happened, without a name or a digit.
//!
//! - A code is tried by [`UnlockedVault::try_lock_code`], which counts before it answers. A master password goes through the
//!   same check as a PIN's (`pins::master_password`), so five wrong ones in a row lock the vault, wherever they were typed.
//! - What was opened closes when the window goes away or the vault changes ([`window_hidden`], [`vault_changed`]), and the page
//!   is told, so it covers what it shows at once.
//! - While the keypad or an open item is on screen, every window stays out of screen captures, whatever the setting
//!   says: the keypad shows which key is which digit.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use zeroize::Zeroizing;

use crate::{
    ManagedState,
    activity::{self, Category, Level},
    desktop,
    lock_code::State as LockState,
    lock_gate,
    pins::{self, PasswordRefused},
    public_vault_error, screen_capture,
    vault::{
        UnlockedVault, VaultError,
        locked_items::{OpenItem, Tried, View},
    },
};

/// Tells the main window that nothing is open any more.
const CLOSED_EVENT: &str = "locked-items-closed";

const UNLOCK_FIRST: &str = "Unlock the vault first";

/// The keypad or an open item is on screen, as the main window says itself.
static ON_SCREEN: AtomicBool = AtomicBool::new(false);

/// What a check did.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Answer {
    /// The item, whole. A PIN has nothing to show here: its own check comes next.
    Open { item: Option<OpenItem> },
    /// The master password was right, or the change was made; `count` items changed.
    Done { count: usize },
    /// Wrong; the master password alone opens items after `left` more.
    WrongCode { left: u32 },
    /// Five wrong codes, or no code is known on this PC.
    PasswordOnly,
    /// A wrong master password; the vault locks after `left` more.
    WrongPassword { left: u32 },
    /// The fifth wrong master password in a row: the vault is locked.
    VaultLocked,
    /// The window was hidden, or the vault or the lock code changed, while the check ran.
    Closed,
}

fn close(app: &AppHandle) {
    lock_gate::close_every_gate();
    let _ = app.emit_to(desktop::MAIN_WINDOW, CLOSED_EVENT, ());
}

/// The vault opened or closed.
pub(crate) fn vault_changed(app: &AppHandle) {
    close(app);
}

/// The main window was minimized or hidden to the tray. It stays out of captures until the page is covered
/// ([`protect_locked_screen`]): Windows keeps a hidden window's last picture for its previews.
pub(crate) fn window_hidden(app: &AppHandle) {
    close(app);
}

/// The main window is gone, and with it any page that would end the protection.
pub(crate) fn window_closed(app: &AppHandle) {
    close(app);
    ON_SCREEN.store(false, Ordering::SeqCst);
    screen_capture::force_for_locked_item(app, false);
}

fn with_vault<T>(state: &ManagedState, run: impl FnOnce(&mut UnlockedVault) -> Result<T, VaultError>) -> Result<T, String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    run(app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?).map_err(public_vault_error)
}

/// Checks the code or the master password. The inner `Err` is the answer for the window: nothing opened.
fn check(app: &AppHandle, state: &ManagedState, code: Option<Zeroizing<String>>, password: Option<Zeroizing<String>>) -> Result<Result<(), Answer>, String> {
    if let Some(password) = password {
        return Ok(match pins::master_password(app, state, &password, "Lock code")? {
            Ok(()) => {
                with_vault(state, |vault| vault.forget_wrong_codes())?;
                Ok(())
            }
            Err(PasswordRefused::Wrong { left }) => Err(Answer::WrongPassword { left }),
            Err(PasswordRefused::Locked) => Err(Answer::VaultLocked),
        });
    }
    let code = code.ok_or_else(|| public_vault_error(VaultError::ItemLocked))?;
    // The vault stays locked for others while the code is checked: tries sent at the same time take turns.
    Ok(match with_vault(state, |vault| vault.try_lock_code(&code))? {
        Tried::Right => Ok(()),
        Tried::Wrong { left } => {
            activity::log(Level::Warning, Category::Security, "Wrong lock code");
            Err(Answer::WrongCode { left })
        }
        Tried::PasswordOnly => {
            activity::log(Level::Warning, Category::Security, "Wrong lock code: the master password is needed now");
            Err(Answer::PasswordOnly)
        }
    })
}

async fn blocking<T: Send + Unpin + 'static>(run: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run).await.map_err(|_| "The check stopped unexpectedly".to_owned())?
}

#[tauri::command]
pub fn lock_code_view(state: State<'_, ManagedState>) -> Result<View, String> {
    with_vault(state.inner(), |vault| vault.lock_view())
}

/// Opens item `id` with the code or the master password, until it is left. Without either: only one that needs no check.
#[tauri::command]
pub async fn open_locked_item(
    id: String,
    code: Option<String>,
    password: Option<String>,
    window: tauri::WebviewWindow,
    state: State<'_, ManagedState>,
) -> Result<Answer, String> {
    let (code, password) = (code.map(Zeroizing::new), password.map(Zeroizing::new));
    let (app, state) = (window.app_handle().clone(), state.inner().clone());
    blocking(move || {
        // From before the check: whatever closes while it runs wins.
        let gate = with_vault(&state, |vault| Ok(vault.lock_gate()))?;
        let ticket = gate.ticket();
        let passed = match (&code, &password) {
            (None, None) => None,
            _ => match check(&app, &state, code, password)? {
                Ok(()) => Some(ticket),
                Err(answer) => return Ok(answer),
            },
        };
        // Out of screen captures before it can be drawn, whatever the page asked.
        screen_capture::force_for_locked_item(&app, true);
        let opened = with_vault(&state, |vault| vault.open_item(&id, passed));
        if !matches!(opened, Ok(Some(_))) {
            screen_capture::force_for_locked_item(&app, ON_SCREEN.load(Ordering::SeqCst));
        }
        Ok(match opened? {
            Some(item) => Answer::Open { item },
            None => Answer::Closed,
        })
    })
    .await
}

/// Item `id` again while it is open: after it was saved, or a sync changed it.
#[tauri::command]
pub fn read_locked_item(id: String, state: State<'_, ManagedState>) -> Result<OpenItem, String> {
    with_vault(state.inner(), |vault| vault.read_locked_item(&id))
}

/// The page left item `id`.
#[tauri::command]
pub fn close_locked_item(id: String, state: State<'_, ManagedState>) -> Result<(), String> {
    let app = state.lock().map_err(|_| "Vault state is unavailable")?;
    if let Some(vault) = app.unlocked.as_ref() {
        vault.lock_gate().leave(&id);
    }
    Ok(())
}

/// Locks items. No check: it only takes something away from sight.
#[tauri::command]
pub async fn lock_items(ids: Vec<String>, state: State<'_, ManagedState>) -> Result<usize, String> {
    let state = state.inner().clone();
    // Each item is signed on its own, so hundreds take a moment.
    blocking(move || {
        let count = with_vault(&state, |vault| vault.lock_items(&ids))?;
        if count > 0 {
            activity::log(Level::Success, Category::Items, format!("Items locked: {count}"));
        }
        Ok(count)
    })
    .await
}

/// Takes the lock off exactly these items, all of them or none, after one check for the lot. No check while the lock code is
/// off, or for the one item that is open.
#[tauri::command]
pub async fn remove_item_locks(
    ids: Vec<String>,
    code: Option<String>,
    password: Option<String>,
    window: tauri::WebviewWindow,
    state: State<'_, ManagedState>,
) -> Result<Answer, String> {
    let (code, password) = (code.map(Zeroizing::new), password.map(Zeroizing::new));
    let (app, state) = (window.app_handle().clone(), state.inner().clone());
    blocking(move || {
        let gate = with_vault(&state, |vault| Ok(vault.lock_gate()))?;
        let ticket = gate.ticket();
        let passed = match (&code, &password) {
            (None, None) => None,
            _ => match check(&app, &state, code, password)? {
                Ok(()) => Some(ticket),
                Err(answer) => return Ok(answer),
            },
        };
        let count = with_vault(&state, |vault| vault.remove_locks(&ids, passed))?;
        let Some(count) = count else { return Ok(Answer::Closed) };
        if count > 0 {
            activity::log(Level::Info, Category::Items, format!("Locks removed: {count}"));
        }
        Ok(Answer::Done { count })
    })
    .await
}

/// The master password, before a new code is typed: it allows one change ([`set_lock_code`]) within two minutes, and only
/// until the page is left ([`forget_lock_code_change`]).
#[tauri::command]
pub async fn confirm_lock_code_change(password: String, window: tauri::WebviewWindow, state: State<'_, ManagedState>) -> Result<Answer, String> {
    let password = Zeroizing::new(password);
    let (app, state) = (window.app_handle().clone(), state.inner().clone());
    blocking(move || {
        let gate = with_vault(&state, |vault| Ok(vault.lock_gate()))?;
        let ticket = gate.ticket();
        if let Err(answer) = check(&app, &state, None, Some(password))? {
            return Ok(answer);
        }
        Ok(if gate.allow_setup(ticket, pins::pin_grant::now()) { Answer::Done { count: 0 } } else { Answer::Closed })
    })
    .await
}

/// The page left without a new code: whoever sits here next is asked for the master password again.
#[tauri::command]
pub fn forget_lock_code_change(state: State<'_, ManagedState>) -> Result<(), String> {
    let app = state.lock().map_err(|_| "Vault state is unavailable")?;
    if let Some(vault) = app.unlocked.as_ref() {
        vault.lock_gate().forget_setup();
    }
    Ok(())
}

pub(crate) const PAIRING_NEEDS_PASSWORD: &str = "This PC has locked items. Enter this PC's master password too.";

/// Pairing replaces this PC's master password with the phone's, and the group's lock code replaces the one here: with a phone
/// of their own, anyone at the unlocked PC could open every locked item. So while there are any, this PC's own master
/// password comes first. The inner `Err` is the answer for the window: pairing doesn't start. True: it was right.
pub(crate) async fn before_pairing(app: AppHandle, state: ManagedState, current: Option<String>) -> Result<Result<bool, Answer>, String> {
    let current = current.map(Zeroizing::new);
    blocking(move || {
        if !with_vault(&state, |vault| vault.guards_items())? {
            return Ok(Ok(false));
        }
        let current = current.filter(|current| !current.is_empty()).ok_or(PAIRING_NEEDS_PASSWORD)?;
        Ok(match pins::master_password(&app, &state, &current, "Pairing")? {
            Ok(()) => Ok(true),
            Err(PasswordRefused::Wrong { left }) => Err(Answer::WrongPassword { left }),
            Err(PasswordRefused::Locked) => Err(Answer::VaultLocked),
        })
    })
    .await
}

/// Turns the lock code on, or changes it, right after [`confirm_lock_code_change`].
#[tauri::command]
pub async fn set_lock_code(code: String, state: State<'_, ManagedState>) -> Result<View, String> {
    let code = Zeroizing::new(code);
    let state = state.inner().clone();
    blocking(move || {
        let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
        let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
        if !vault.lock_gate().take_setup(pins::pin_grant::now()) {
            return Err("Enter your master password again.".to_owned());
        }
        let was_on = vault.lock_state().map_err(public_vault_error)? == LockState::On;
        vault.set_lock_code(&code).map_err(public_vault_error)?;
        activity::log(Level::Success, Category::Security, if was_on { "Lock code changed" } else { "Lock code turned on" });
        vault.lock_view().map_err(public_vault_error)
    })
    .await
}

#[tauri::command]
pub async fn turn_off_lock_code(password: String, window: tauri::WebviewWindow, state: State<'_, ManagedState>) -> Result<Answer, String> {
    let password = Zeroizing::new(password);
    let (app, state) = (window.app_handle().clone(), state.inner().clone());
    blocking(move || {
        let gate = with_vault(&state, |vault| Ok(vault.lock_gate()))?;
        let ticket = gate.ticket();
        if let Err(answer) = check(&app, &state, None, Some(password))? {
            return Ok(answer);
        }
        if !gate.is_current(ticket) {
            return Ok(Answer::Closed);
        }
        with_vault(&state, |vault| vault.turn_off_lock_code())?;
        activity::log(Level::Warning, Category::Security, "Lock code turned off");
        Ok(Answer::Done { count: 0 })
    })
    .await
}

#[tauri::command]
pub fn set_lock_scramble(on: bool, state: State<'_, ManagedState>) -> Result<View, String> {
    with_vault(state.inner(), |vault| {
        vault.set_lock_scramble(on)?;
        vault.lock_view()
    })
}

/// Star or pin of one item, on the stored item: the window may only have a copy without its content.
#[tauri::command]
pub fn set_item_favorite(id: String, favorite: bool, state: State<'_, ManagedState>) -> Result<(), String> {
    with_vault(state.inner(), |vault| vault.set_item_favorite(&id, favorite))
}

/// The keypad or an open item is on screen: every window stays out of screenshots, recordings and screen sharing, even
/// with "Allow screenshots of Nuvori" on. Only the page ends it, once it is off the screen, or [`window_closed`].
#[tauri::command]
pub fn protect_locked_screen(on: bool, app: AppHandle) {
    ON_SCREEN.store(on, Ordering::SeqCst);
    screen_capture::force_for_locked_item(&app, on);
}
