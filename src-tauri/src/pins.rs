//! PINs on Windows (`docs/pins/pins.json`): a name, the PIN and one linked card or login. A PIN is an
//! ordinary item of type `PIN` (`item_types::PIN`), so it syncs, merges and is backed up like any other.
//!
//! What sets it apart is that its value never enters a list. [`UnlockedVault::list_entries`] leaves PINs out,
//! so no screen, search, export, auto-type or the browser extension can hold one; [`list`] reads the name
//! and the link only. The value leaves the vault in two places, [`reveal_pin`] and [`copy_pin`], and each
//! asks for Windows Hello or the master password first, every time. The rules are in `pin_grant.rs`: an
//! unlock or a card's security code check doesn't count, a check is for one PIN, and five wrong passwords
//! in a row lock the vault. The backend enforces it, not the window.
//!
//! Only [`save`] and [`move_links`] write a PIN; the generic item commands refuse one. Nothing here logs
//! or reports a PIN, its name or how long it is.

use std::{
    collections::HashMap,
    sync::{Arc, atomic::{AtomicBool, Ordering}},
};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use zeroize::{Zeroize, Zeroizing};

use crate::{
    ManagedState,
    activity::{self, Category, Level},
    browser_ipc::BrowserIpcServer,
    clipboard, desktop, hello,
    item_types::PIN,
    public_vault_error, screen_capture,
    vault::{UnlockedVault, VaultError},
};

#[path = "pin_grant.rs"]
pub mod pin_grant;

use pin_grant::{PinGate, Ticket, Wrong};

/// Only the backend knows who was checked, for which PIN and when.
static GATE: PinGate = PinGate::new();

/// A PIN's dialog or its editor is open in the main window, as it says itself.
static DIALOG_OPEN: AtomicBool = AtomicBool::new(false);

/// Tells the main window to hide a PIN on screen at once: it was hidden, or the vault locked.
const HIDDEN_EVENT: &str = "pins-hidden";
/// Tells the main window why the vault locks: five wrong master passwords (`src/app/vault.tsx`).
const TRIES_EVENT: &str = "vault-locked-by-tries";

const UNLOCK_FIRST: &str = "Unlock the vault first";
const GONE: &str = "That PIN no longer exists.";

// ---------- In the vault ----------

/// A PIN as the windows see it. No value, and nothing about it either: not whether there is one, nor its length.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinItem {
    pub id: String,
    pub title: String,
    /// It carries the lock code's lock (`lock_code.rs`): the code comes before the PIN's own check.
    pub locked: bool,
    /// The linked card or login, or "". An ID that isn't here (deleted, not synced yet) reads as not linked.
    pub linked_id: String,
    pub updated_at: i64,
}

const COLUMNS: &str = "id, json_extract(data_json, '$.title'), json_extract(data_json, '$.tertiaryValue'), updated_at,
    json_extract(data_json, '$.network') = 'LOCKED'";

fn pin_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<PinItem> {
    Ok(PinItem {
        id: row.get(0)?,
        title: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        linked_id: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        updated_at: row.get(3)?,
        locked: row.get::<_, Option<bool>>(4)?.unwrap_or_default(),
    })
}

/// Every PIN, without its value: the query doesn't even read it.
pub(crate) fn list(db: &Connection) -> rusqlite::Result<Vec<PinItem>> {
    let mut statement = db.prepare(&format!("SELECT {COLUMNS} FROM local_entries WHERE type = 'PIN' ORDER BY id"))?;
    let pins = statement.query_map([], pin_item)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(pins)
}

fn find(db: &Connection, id: &str) -> rusqlite::Result<Option<PinItem>> {
    db.query_row(&format!("SELECT {COLUMNS} FROM local_entries WHERE type = 'PIN' AND id = ?1"), [id], pin_item).optional()
}

/// The PIN itself, as it is saved. Only [`reveal_pin`] and [`copy_pin`] ask, after a check.
fn value(db: &Connection, id: &str) -> rusqlite::Result<Option<Zeroizing<String>>> {
    db.query_row("SELECT json_extract(data_json, '$.secondaryValue') FROM local_entries WHERE type = 'PIN' AND id = ?1", [id], |row| {
        Ok(Zeroizing::new(row.get::<_, Option<String>>(0)?.unwrap_or_default()))
    })
    .optional()
}

/// What the editor sends. `pin` is missing when a saved PIN stays as it is: the editor never gets it.
/// No `Debug`: it holds a PIN.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinDraft {
    id: Option<String>,
    title: String,
    #[serde(default)]
    linked_id: String,
    pin: Option<String>,
}

fn storage_error(error: rusqlite::Error) -> String {
    public_vault_error(VaultError::from(error))
}

/// Saves a new PIN, or changes one. A replaced PIN goes to this PC's Recently deleted as "<name> (old)"
/// (`local_recovery::keep_replaced_pin`). A new one waits while a paired device can't read PINs yet.
pub(crate) fn save(vault: &mut UnlockedVault, mut draft: PinDraft) -> Result<PinItem, String> {
    let typed = draft.pin.take().map(Zeroizing::new);
    let id = draft.id.take().filter(|id| !id.is_empty());
    let saved = match &id {
        Some(id) => {
            // A locked PIN could be replaced here without anyone knowing the code.
            vault.require_open(id).map_err(public_vault_error)?;
            Some(find(vault.connection(), id).map_err(storage_error)?.ok_or(GONE)?)
        }
        None => None,
    };
    let title = draft.title.trim();
    if title.is_empty() {
        return Err("Enter a name.".to_owned());
    }
    // A longer name from another device may stay; a new one may not be longer than Android takes.
    let same_title = saved.as_ref().is_some_and(|saved| saved.title.trim() == title);
    if !same_title && title.chars().count() > pin_grant::NAME_MAX {
        return Err(format!("Use {} characters at most for the name.", pin_grant::NAME_MAX));
    }
    let same_link = saved.as_ref().is_some_and(|saved| saved.linked_id == draft.linked_id);
    if !draft.linked_id.is_empty() && !same_link {
        let linked = vault.entry_type(&draft.linked_id).map_err(public_vault_error)?;
        if !matches!(linked.as_deref(), Some("CARD" | "PASSWORD")) {
            return Err("Choose a card or login that is still in this vault.".to_owned());
        }
    }
    let pin = match &typed {
        Some(typed) => Some(Zeroizing::new(pin_grant::normalize(typed).map_err(|refused| refused.message().to_owned())?)),
        None if id.is_none() => return Err(pin_grant::Refused::Empty.message().to_owned()),
        None => None,
    };
    let mut entry = serde_json::json!({"type": PIN, "title": title, "tertiaryValue": draft.linked_id});
    if let Some(id) = &id {
        entry["id"] = id.as_str().into();
    }
    if let Some(pin) = &pin {
        entry["secondaryValue"] = pin.as_str().into();
    }
    // Without a new PIN the saved one stays, whatever another device put in it.
    let mut entry = vault.save_pin_entry(entry).map_err(public_vault_error)?;
    let item = PinItem {
        id: entry["id"].as_str().unwrap_or_default().to_owned(),
        title: entry["title"].as_str().unwrap_or_default().to_owned(),
        linked_id: entry["tertiaryValue"].as_str().unwrap_or_default().to_owned(),
        updated_at: entry["updatedAt"].as_i64().unwrap_or_default(),
        locked: crate::lock_code::is_locked(&entry),
    };
    if let serde_json::Value::String(pin) = &mut entry["secondaryValue"] {
        pin.zeroize();
    }
    Ok(item)
}

/// The PINs linked to `from` link to `to` from now on, each as an ordinary signed change: a card or login
/// that came back from Recently deleted has a new ID, and a removed duplicate login hands its PINs to the
/// one that stays. Returns how many moved.
pub(crate) fn move_links(vault: &mut UnlockedVault, from: &str, to: &str) -> Result<usize, VaultError> {
    if from.is_empty() || from == to {
        return Ok(0);
    }
    let linked: Vec<String> = list(vault.connection())?.into_iter().filter(|pin| pin.linked_id == from).map(|pin| pin.id).collect();
    for id in &linked {
        let mut saved = vault.save_pin_entry(serde_json::json!({"id": id, "tertiaryValue": to}))?;
        if let serde_json::Value::String(pin) = &mut saved["secondaryValue"] {
            pin.zeroize();
        }
    }
    crate::local_recovery::move_trashed_pin_links(vault.connection(), &HashMap::from([(from.to_owned(), to.to_owned())]))?;
    Ok(linked.len())
}

// ---------- The check ----------

/// What showing or copying a PIN did.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum PinAccess {
    Shown { pin: String },
    /// The clipboard is cleared after this many seconds.
    Copied { seconds: u32 },
    /// Nothing is saved in it (another device or a backup brought it that way).
    Empty,
    /// Windows Hello didn't confirm it, or (`canceled`) it was closed, here or in Windows.
    NotConfirmed { canceled: bool },
    /// A wrong master password; the vault locks after `left` more.
    WrongPassword { left: u32 },
    /// The fifth wrong master password in a row: the vault is locked.
    Locked,
}

/// The vault opened or closed: every grant, count and check still open is void, and a PIN on screen goes at once,
/// without waiting for the window to ask what changed. The windows stay out of screen captures until its dialog
/// is gone ([`protect_pin_screen`]): until then the PIN may still be drawn.
pub(crate) fn vault_changed(app: &AppHandle) {
    GATE.vault_changed();
    let _ = app.emit_to(desktop::MAIN_WINDOW, HIDDEN_EVENT, ());
}

/// The main window was minimized or hidden to the tray: the PIN on screen goes with it. The protection stays
/// here too: Windows keeps a hidden window's last picture for its previews.
pub(crate) fn window_hidden(app: &AppHandle) {
    GATE.hide();
    let _ = app.emit_to(desktop::MAIN_WINDOW, HIDDEN_EVENT, ());
}

/// The main window is gone, and with it any dialog that would end the protection.
pub(crate) fn window_closed(app: &AppHandle) {
    GATE.hide();
    DIALOG_OPEN.store(false, Ordering::SeqCst);
    screen_capture::force_for_pin(app, false);
}

/// Five wrong passwords: locks as Ctrl+L does. The lock screen's own waiting applies from there.
fn lock_vault(app: &AppHandle) {
    let locked = crate::lock(
        app.state::<ManagedState>().inner(),
        app.state::<Arc<BrowserIpcServer>>().inner(),
        app.state::<Arc<crate::PairingController>>().inner(),
    );
    if locked.is_ok() {
        activity::log(Level::Warning, Category::Security, "Vault locked: five wrong master passwords in a row");
        // First, so the unlock page says it from the start.
        let _ = app.emit_to(desktop::MAIN_WINDOW, TRIES_EVENT, ());
        crate::vault_changed(app, false);
    }
}

pub(crate) const VAULT_LOCKED: &str = "That was the fifth wrong master password in a row, so Nuvori locked.";

/// Why a master password opened nothing.
pub(crate) enum PasswordRefused {
    /// The vault locks after `left` more.
    Wrong { left: u32 },
    /// The fifth wrong one in a row: the vault is locked.
    Locked,
}

/// The one check of a master password inside the open vault, for a PIN, for the lock code (`lock_commands.rs`) and for
/// everything else that asks for it ([`require_master_password`]): wrong ones count together, and the fifth in a row locks
/// the vault, so no page lets anyone try without end. `what` starts the line in the activity log.
pub(crate) fn master_password(app: &AppHandle, state: &ManagedState, password: &str, what: &str) -> Result<Result<(), PasswordRefused>, String> {
    let wrong = {
        let vault = state.lock().map_err(|_| "Vault state is unavailable")?;
        if vault.unlocked.is_none() {
            return Err(UNLOCK_FIRST.to_owned());
        }
        // Read with the vault held: tries sent at the same time take turns here.
        if GATE.is_closed() {
            drop(vault);
            lock_vault(app);
            return Ok(Err(PasswordRefused::Locked));
        }
        match vault.store.verify_password(password) {
            Ok(()) => {
                GATE.passed();
                return Ok(Ok(()));
            }
            Err(VaultError::WrongPasswordOrCorruptKey) => GATE.wrong_password(),
            Err(error) => return Err(public_vault_error(error)),
        }
    };
    Ok(Err(match wrong {
        Wrong::Left(left) => {
            activity::log(Level::Warning, Category::Security, format!("{what} check failed: wrong master password"));
            PasswordRefused::Wrong { left }
        }
        Wrong::Lock => {
            lock_vault(app);
            PasswordRefused::Locked
        }
    }))
}

/// What `left` more tries mean, in the words of the lock code's own page (`src/text/lock.ts`).
pub(crate) fn tries_line(left: u32) -> String {
    format!("The vault locks after {left} more {}.", if left == 1 { "try" } else { "tries" })
}

/// [`master_password`] for a page that shows one line when it was wrong. Call it without the vault lock.
pub(crate) fn require_master_password(app: &AppHandle, state: &ManagedState, password: &str, what: &str) -> Result<(), String> {
    master_password(app, state, password, what)?.map_err(|refused| match refused {
        PasswordRefused::Wrong { left } => format!("That password didn't work. {}", tries_line(left)),
        PasswordRefused::Locked => VAULT_LOCKED.to_owned(),
    })
}

/// Windows Hello (no `password`) or the master password. The ticket is from before the check began, so a lock
/// or a closed PIN while it was open wins. The inner `Err` is the answer for the window: no PIN.
fn check(
    app: &AppHandle,
    state: &ManagedState,
    hwnd: isize,
    message: &str,
    password: Option<Zeroizing<String>>,
) -> Result<Result<Ticket, PinAccess>, String> {
    if state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
        return Err(UNLOCK_FIRST.to_owned());
    }
    if GATE.is_closed() {
        // The lock after five wrong passwords didn't go through: again, before anything else.
        lock_vault(app);
        return Ok(Err(PinAccess::Locked));
    }
    let ticket = GATE.ticket();
    match password {
        Some(password) => match master_password(app, state, &password, "PIN")? {
            Ok(()) => {}
            Err(PasswordRefused::Wrong { left }) => return Ok(Err(PinAccess::WrongPassword { left })),
            Err(PasswordRefused::Locked) => return Ok(Err(PinAccess::Locked)),
        },
        None => {
            // The prompt runs without the vault lock held.
            if let Err(reason) = hello::verify_for(windows::Win32::Foundation::HWND(hwnd as *mut _), message) {
                return Ok(Err(PinAccess::NotConfirmed { canceled: reason == hello::CANCELED }));
            }
        }
    }
    if !GATE.is_current(ticket) {
        return Ok(Err(PinAccess::NotConfirmed { canceled: true }));
    }
    GATE.passed();
    Ok(Ok(ticket))
}

/// A locked PIN asks for the lock code first, before Windows shows anything.
fn require_open(state: &ManagedState, id: &str) -> Result<(), String> {
    let app = state.lock().map_err(|_| "Vault state is unavailable")?;
    app.unlocked.as_ref().ok_or(UNLOCK_FIRST)?.require_open(id).map_err(public_vault_error)
}

fn read(state: &ManagedState, id: &str) -> Result<Zeroizing<String>, String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
    // The code of a locked PIN is still in force: Windows Hello or the master password alone never replaces it.
    vault.require_open(id).map_err(public_vault_error)?;
    let pin = value(vault.connection(), id).map_err(storage_error)?;
    Ok(pin.ok_or(GONE)?)
}

// ---------- Commands ----------

#[tauri::command]
pub fn list_pins(state: State<'_, ManagedState>) -> Result<Vec<PinItem>, String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
    list(vault.connection()).map_err(storage_error)
}

#[tauri::command]
pub fn save_pin(draft: PinDraft, state: State<'_, ManagedState>) -> Result<PinItem, String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
    let saved = save(vault, draft)?;
    activity::log(Level::Success, Category::Items, "PIN saved");
    Ok(saved)
}

/// It stays in this PC's Recently deleted for 30 days, as any deleted item does.
#[tauri::command]
pub fn delete_pin(id: String, state: State<'_, ManagedState>) -> Result<(), String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let vault = app.unlocked.as_mut().ok_or(UNLOCK_FIRST)?;
    find(vault.connection(), &id).map_err(storage_error)?.ok_or(GONE)?;
    vault.delete_entry(&id).map_err(public_vault_error)?;
    GATE.hide();
    activity::log(Level::Info, Category::Items, "PIN deleted");
    Ok(())
}

/// Shows PIN `id`, after a check of its own every time.
#[tauri::command]
pub async fn reveal_pin(
    id: String,
    password: Option<String>,
    window: tauri::WebviewWindow,
    state: State<'_, ManagedState>,
) -> Result<PinAccess, String> {
    let password = password.map(Zeroizing::new);
    let hwnd = window.hwnd().map_err(|_| "Windows Hello needs an app window")?.0 as isize;
    let (app, state) = (window.app_handle().clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        require_open(&state, &id)?;
        let ticket = match check(&app, &state, hwnd, "Show your PIN", password)? {
            Ok(ticket) => ticket,
            Err(answer) => return Ok(answer),
        };
        let pin = read(&state, &id)?;
        // Out of screenshots and screen sharing before it can be drawn, whatever its dialog asked. A lock or a
        // close in between voids the ticket: nothing is shown, and an open dialog alone keeps the protection.
        screen_capture::force_for_pin(&app, true);
        if !GATE.show(ticket, &id, pin_grant::now()) {
            screen_capture::force_for_pin(&app, DIALOG_OPEN.load(Ordering::SeqCst));
            return Ok(PinAccess::NotConfirmed { canceled: true });
        }
        if pin.is_empty() {
            return Ok(PinAccess::Empty);
        }
        Ok(PinAccess::Shown { pin: pin.to_string() })
    })
    .await
    .map_err(|_| "The check stopped unexpectedly".to_owned())?
}

/// Copies PIN `id` without it passing through the window: out of clipboard history and the cloud clipboard,
/// and cleared after the owner's own delay, 30 seconds at the latest. It asks first, unless that PIN is on
/// screen now. A copy grants nothing: the next one asks again.
#[tauri::command]
pub async fn copy_pin(
    id: String,
    clear_after_seconds: u32,
    password: Option<String>,
    window: tauri::WebviewWindow,
    state: State<'_, ManagedState>,
) -> Result<PinAccess, String> {
    let password = password.map(Zeroizing::new);
    let hwnd = window.hwnd().map_err(|_| "Windows Hello needs an app window")?.0 as isize;
    let (app, state) = (window.app_handle().clone(), state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        require_open(&state, &id)?;
        if !GATE.is_shown(&id, pin_grant::now())
            && let Err(answer) = check(&app, &state, hwnd, "Copy your PIN", password)?
        {
            return Ok(answer);
        }
        // Taken before the PIN is read: if the vault locks from here on, nothing is written.
        let ticket = clipboard::copy_ticket();
        let pin = read(&state, &id)?;
        if pin.is_empty() {
            return Ok(PinAccess::Empty);
        }
        let seconds = pin_grant::clipboard_seconds(clear_after_seconds);
        clipboard::copy_secret_since(pin.to_string(), seconds, ticket)?;
        Ok(PinAccess::Copied { seconds })
    })
    .await
    .map_err(|_| "The clipboard could not be set".to_owned())?
}

/// The PIN on screen was hidden, or the check for one was closed.
#[tauri::command]
pub fn hide_pin() {
    GATE.hide();
}

/// While a PIN's dialog or its editor is open, every window stays out of screenshots, recordings and screen
/// sharing, even with "Allow screenshots of Nuvori" on. Only the dialog ends it, once it is off the screen, or
/// [`window_closed`].
#[tauri::command]
pub fn protect_pin_screen(on: bool, app: AppHandle) {
    DIALOG_OPEN.store(on, Ordering::SeqCst);
    screen_capture::force_for_pin(&app, on);
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::vault::VaultStore;

    const VALUE: &str = "4821*77#";

    struct TestVault {
        directory: std::path::PathBuf,
        vault: Option<UnlockedVault>,
    }

    impl TestVault {
        fn new() -> Self {
            let directory = std::env::temp_dir().join(format!("nuvori-pins-{}", uuid::Uuid::new_v4()));
            let vault = VaultStore::new(&directory).create("synthetic-test-password").unwrap();
            Self { directory, vault: Some(vault) }
        }

        fn vault(&mut self) -> &mut UnlockedVault {
            self.vault.as_mut().unwrap()
        }

        fn card(&mut self, title: &str) -> String {
            id_of(&self.vault().save_entry(json!({"type": "CARD", "title": title, "primaryValue": "4111111111111111"})).unwrap())
        }

        fn pin(&mut self, title: &str, linked: &str, pin: &str) -> PinItem {
            save(self.vault(), draft(None, title, linked, Some(pin))).unwrap()
        }

        fn value(&mut self, id: &str) -> String {
            value(self.vault().connection(), id).unwrap().unwrap().to_string()
        }
    }

    impl Drop for TestVault {
        fn drop(&mut self) {
            self.vault = None;
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    fn id_of(entry: &Value) -> String {
        entry["id"].as_str().unwrap().to_owned()
    }

    fn draft(id: Option<&str>, title: &str, linked: &str, pin: Option<&str>) -> PinDraft {
        PinDraft { id: id.map(str::to_owned), title: title.to_owned(), linked_id: linked.to_owned(), pin: pin.map(str::to_owned) }
    }

    /// `docs/pins/pins.json`, the same file as in the Android repository.
    #[test]
    fn the_shared_rules_hold() {
        let shared: Value = serde_json::from_str(include_str!("../../docs/pins/pins.json")).unwrap();
        assert_eq!((shared["type"].as_str(), shared["feature"].as_str()), (Some(PIN), Some(crate::item_types::PINS_FEATURE)));
        let limits = &shared["limits"];
        assert_eq!(limits["nameMax"], pin_grant::NAME_MAX as u64);
        assert_eq!((limits["pinMin"].as_u64(), limits["pinMax"].as_u64()), (Some(pin_grant::PIN_MIN as u64), Some(pin_grant::PIN_MAX as u64)));
        assert_eq!(limits["grantSeconds"], pin_grant::GRANT.as_secs());
        assert_eq!(limits["clipboardMaxSeconds"], u64::from(pin_grant::CLIPBOARD_MAX_SECONDS));
        assert_eq!(limits["wrongPasswords"], u64::from(pin_grant::WRONG_PASSWORDS));
        for case in shared["normalize"].as_array().unwrap() {
            let typed = case["typed"].as_str().unwrap();
            match pin_grant::normalize(typed) {
                Ok(pin) => assert_eq!(Some(pin.as_str()), case["pin"].as_str(), "{typed}"),
                Err(refused) => {
                    assert!(case["pin"].is_null(), "{typed}");
                    assert_eq!(Some(refused.name()), case["reason"].as_str(), "{typed}");
                }
            }
        }
        for case in shared["waiting"].as_array().unwrap() {
            let devices: Vec<String> = case["devices"].as_array().unwrap().iter().map(|name| name.as_str().unwrap().to_owned()).collect();
            assert_eq!(Some(crate::item_types::pins_waiting_line(&devices).as_str()), case["line"].as_str());
        }
    }

    #[test]
    fn a_pin_is_stored_in_the_fields_every_item_has() {
        let mut test = TestVault::new();
        let card = test.card("Travel card");
        let saved = test.pin("  Travel card PIN ", &card, " 48-21 ");
        assert_eq!((saved.title.as_str(), saved.linked_id.as_str()), ("Travel card PIN", card.as_str()));
        let stored: String = test.vault().connection()
            .query_row("SELECT data_json FROM local_entries WHERE id = ?1", [&saved.id], |row| row.get(0)).unwrap();
        let stored: Value = serde_json::from_str(&stored).unwrap();
        assert_eq!((stored["type"].as_str(), stored["title"].as_str()), (Some("PIN"), Some("Travel card PIN")));
        assert_eq!((stored["secondaryValue"].as_str(), stored["tertiaryValue"].as_str()), (Some("4821"), Some(card.as_str())));
        for field in ["primaryValue", "fourthValue", "notes", "network", "tags", "linkedAuthenticatorId"] {
            assert_eq!(stored[field], "", "{field}");
        }
        // The same fields as any other item, so nothing about sync or backups changes.
        let login = test.vault().save_entry(json!({"type": "PASSWORD", "title": "Mail", "secondaryValue": "pw"})).unwrap();
        let mut fields: Vec<&String> = login.as_object().unwrap().keys().filter(|key| *key != "groupIds").collect();
        let mut pin_fields: Vec<&String> = stored.as_object().unwrap().keys().collect();
        fields.sort();
        pin_fields.sort();
        assert_eq!(fields, pin_fields);
    }

    /// The main security rule: only a check hands out a PIN, so nothing else may ever hold one.
    #[test]
    fn no_list_ever_holds_a_pin() {
        let mut test = TestVault::new();
        // Named and linked so that every site, name and account match would find it.
        let login = id_of(&test.vault().save_entry(json!({"type": "PASSWORD", "title": "GitHub", "primaryValue": "octo",
            "secondaryValue": "pw", "tertiaryValue": "https://github.com"})).unwrap());
        let pin = test.pin("GitHub", &login, VALUE);
        let vault = test.vault();

        assert_eq!(list(vault.connection()).unwrap(), vec![pin.clone()]);
        let listed = serde_json::to_value(&pin).unwrap();
        assert_eq!(listed.as_object().unwrap().keys().collect::<std::collections::BTreeSet<_>>(),
            ["id", "linkedId", "locked", "title", "updatedAt"].map(str::to_owned).iter().collect::<std::collections::BTreeSet<_>>());

        // The window's list, and with it search, quick search, health, duplicates, auto-type, imports and exports.
        let entries = vault.list_entries().unwrap();
        assert_eq!(entries.len(), 1);
        assert!(entries.iter().all(|entry| entry["type"] != PIN));
        assert!(!serde_json::to_string(&entries).unwrap().contains(VALUE));
        assert!(!crate::plain_export::logins_csv(&entries, &[], true).contents.contains(VALUE));
        assert!(vault.exact_password_duplicates().unwrap().is_empty());

        // The browser extension: no list has it, and its ID opens nothing.
        let origin = "https://github.com";
        let browser = format!("{:?}{:?}{:?}{:?}{:?}{:?}", vault.browser_cards().unwrap(), vault.all_logins().unwrap(),
            vault.browser_codes(origin, true).unwrap(), vault.favorite_logins().unwrap(), vault.related_logins(origin).unwrap(),
            vault.browser_linked_codes(origin).unwrap());
        assert!(!browser.contains(&pin.id) && !browser.contains(VALUE), "{browser}");
        assert!(vault.browser_profiles().unwrap().is_empty());
        assert!(vault.any_login(&pin.id).unwrap().is_none());
        assert!(vault.fillable_login(&pin.id, origin).unwrap().is_none());
        assert!(vault.browser_card(&pin.id).unwrap().is_none());
        assert!(vault.browser_profile(&pin.id).unwrap().is_none());
        assert!(vault.browser_code(&pin.id, 0).unwrap().is_none());
    }

    #[test]
    fn the_generic_item_commands_refuse_a_pin() {
        let mut test = TestVault::new();
        let pin = test.pin("Front door", "", VALUE);
        let vault = test.vault();
        let folder = vault.save_group(None, "Home", "", "").unwrap();
        for refused in [
            json!({"type": "PIN", "title": "New", "secondaryValue": "1234"}),
            json!({"id": pin.id, "title": "Renamed"}),
            json!({"id": pin.id, "type": "PIN", "favorite": true}),
            json!({"id": pin.id, "groupIds": [folder.id]}),
            // Turning it into an item whose secret the lists show.
            json!({"id": pin.id, "type": "QUESTION"}),
        ] {
            assert!(matches!(vault.save_entry(refused.clone()), Err(VaultError::InvalidEntry)), "{refused}");
        }
        assert!(matches!(vault.duplicate_entry(&pin.id), Err(VaultError::InvalidEntry)));
        assert_eq!(vault.set_group_items(&folder.id, std::slice::from_ref(&pin.id), &[]).unwrap(), 0, "a PIN is in no group");
        assert!(matches!(vault.list_entry_photos(&pin.id), Err(VaultError::EntryNotFound)));
        assert!(matches!(vault.add_entry_photo(&pin.id, "image/png", "iVBORw0KGgo="), Err(VaultError::EntryNotFound)));
        assert!(vault.previous_passwords(&pin.id).unwrap().is_empty());
        assert_eq!(list(vault.connection()).unwrap(), vec![pin.clone()], "nothing changed");
        assert_eq!(test.value(&pin.id), VALUE);
    }

    #[test]
    fn an_edit_without_a_pin_keeps_the_saved_one_and_a_new_one_keeps_the_old() {
        let mut test = TestVault::new();
        let pin = test.pin("Gym", "", "38#1");
        let renamed = save(test.vault(), draft(Some(&pin.id), "Gym locker", "", None)).unwrap();
        assert_eq!((renamed.id.as_str(), renamed.title.as_str()), (pin.id.as_str(), "Gym locker"));
        assert_eq!(test.value(&pin.id), "38#1");
        assert!(test.vault().trashed_items().unwrap().is_empty(), "a new name replaces no PIN");
        save(test.vault(), draft(Some(&pin.id), "Gym locker", "", Some("3-8-#1"))).unwrap();
        assert!(test.vault().trashed_items().unwrap().is_empty(), "nor does the same PIN typed again");

        save(test.vault(), draft(Some(&pin.id), "Gym locker", "", Some("5520"))).unwrap();
        assert_eq!(test.value(&pin.id), "5520");
        let trash = test.vault().trashed_items().unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!((trash[0].title.as_str(), trash[0].item_type.as_str(), trash[0].kind.as_str()), ("Gym locker (old)", "PIN", "entry"));
        assert!(!serde_json::to_string(&trash).unwrap().contains("38#1"), "Recently deleted never shows it");
        let restored = test.vault().restore_trashed(&trash[0].id).unwrap();
        assert_eq!(restored["type"], "PIN");
        let restored = id_of(&restored);
        assert_ne!(restored, pin.id);
        assert_eq!((test.value(&restored).as_str(), test.value(&pin.id).as_str()), ("38#1", "5520"));
    }

    /// The longest name with " (old)" after it couldn't be saved here or on the phone.
    #[test]
    fn an_old_pins_name_can_be_saved_again() {
        let mut test = TestVault::new();
        let pin = test.pin(&format!("{} {}", "n".repeat(113), "é".repeat(6)), "", "381");
        save(test.vault(), draft(Some(&pin.id), &pin.title, "", Some("5520"))).unwrap();
        let old = test.vault().trashed_items().unwrap().remove(0);
        assert_eq!(old.title, format!("{} (old)", "n".repeat(113)));
        let restored = id_of(&test.vault().restore_trashed(&old.id).unwrap());
        assert!(save(test.vault(), draft(Some(&restored), &old.title, "", Some("7777"))).is_ok());
        assert!(save(test.vault(), draft(None, &old.title, "", Some("7777"))).is_ok());
    }

    /// An ID that is one item's old and another's new is followed once.
    #[test]
    fn trashed_links_move_in_one_pass() {
        let mut test = TestVault::new();
        let (a, b) = (test.card("A"), test.card("B"));
        for linked in [&a, &b] {
            let pin = test.pin(linked, linked, "4821");
            test.vault().delete_entry(&pin.id).unwrap();
        }
        let moved = [(a.clone(), b.clone()), (b.clone(), "c".to_owned())].into();
        crate::local_recovery::move_trashed_pin_links(test.vault().connection(), &moved).unwrap();
        let linked = |test: &mut TestVault, title: &str| -> String {
            test.vault().connection().query_row("SELECT json_extract(data_json, '$.tertiaryValue') FROM local_trash WHERE title = ?1", [title], |row| row.get(0)).unwrap()
        };
        assert_eq!((linked(&mut test, &a), linked(&mut test, &b)), (b, "c".to_owned()));
    }

    #[test]
    fn what_a_save_refuses() {
        let mut test = TestVault::new();
        let note = test.vault().save_note(None, "Wi-Fi", "text", None).unwrap();
        let question = id_of(&test.vault().save_entry(json!({"type": "QUESTION", "title": "Pet", "primaryValue": "Who?", "secondaryValue": "Rex"})).unwrap());
        let pin = test.pin("Gym", "", "381");
        let other_pin = test.pin("Door", "", "4490#");
        let vault = test.vault();
        for (refused, why) in [
            (draft(None, "  ", "", Some("1234")), "no name"),
            (draft(None, &"n".repeat(121), "", Some("1234")), "a long name"),
            (draft(None, "New", "", None), "no PIN"),
            (draft(None, "New", "", Some(" - ")), "a blank PIN"),
            (draft(Some(&pin.id), "Gym", "", Some("")), "clearing a saved PIN"),
            (draft(None, "New", "", Some("12")), "a short PIN"),
            (draft(None, "New", "", Some("12.34")), "another character"),
            (draft(None, "New", "gone", Some("1234")), "a link to nothing"),
            (draft(None, "New", &note.id, Some("1234")), "a link to a note"),
            (draft(None, "New", &question, Some("1234")), "a link to another kind"),
            (draft(None, "New", &other_pin.id, Some("1234")), "a link to a PIN"),
            (draft(Some("gone"), "New", "", Some("1234")), "a PIN that is gone"),
            (draft(Some(&question), "New", "", Some("1234")), "an item that isn't a PIN"),
        ] {
            let message = save(vault, refused).unwrap_err();
            assert!(!message.contains("1234") && !message.contains("12.34"), "{why}: {message}");
        }
        assert_eq!(list(vault.connection()).unwrap().len(), 2);
        assert!(save(vault, draft(None, &"é".repeat(120), "", Some("1234"))).is_ok(), "120 characters, not bytes");
    }

    /// A PIN from another device or a backup is never refused, changed or dropped.
    #[test]
    fn a_pin_that_arrived_with_another_value_can_still_be_renamed_and_restored() {
        let mut test = TestVault::new();
        for arrived in ["", "12.4 \u{1F511}"] {
            let pin = test.pin("Odd", "", "1234");
            test.vault().connection().execute("UPDATE local_entries SET data_json = json_set(data_json, '$.secondaryValue', ?2, '$.tertiaryValue', 'not-here-yet') WHERE id = ?1",
                [pin.id.as_str(), arrived]).unwrap();
            let renamed = save(test.vault(), draft(Some(&pin.id), "Renamed", "not-here-yet", None)).unwrap();
            assert_eq!(renamed.linked_id, "not-here-yet", "a link that isn't here yet stays");
            assert_eq!(test.value(&pin.id), arrived);
            test.vault().delete_entry(&pin.id).unwrap();
            let trashed = test.vault().trashed_items().unwrap()[0].id.clone();
            let restored = id_of(&test.vault().restore_trashed(&trashed).unwrap());
            assert_eq!(test.value(&restored), arrived);
        }
    }

    #[test]
    fn a_restored_card_takes_its_pins_along() {
        let mut test = TestVault::new();
        let card = test.card("Travel card");
        let pin = test.pin("Travel card PIN", &card, "4821");
        let second = test.pin("Travel card ATM", &card, "1111");
        let door = test.pin("Front door", "", "4490#");
        test.vault().delete_entry(&second.id).unwrap();
        test.vault().delete_entry(&card).unwrap();
        assert_eq!(list(test.vault().connection()).unwrap().len(), 2, "a card's PINs stay when it is deleted");
        fn trashed(vault: &UnlockedVault, item: &str) -> String {
            vault.trashed_items().unwrap().into_iter().find(|kept| kept.item_id == item).unwrap().id
        }
        fn linked(test: &mut TestVault, id: &str) -> String {
            find(test.vault().connection(), id).unwrap().unwrap().linked_id
        }
        let copy = trashed(test.vault(), &card);
        let back = id_of(&test.vault().restore_trashed(&copy).unwrap());
        assert_ne!(back, card);
        assert_eq!(linked(&mut test, &pin.id), back);
        assert_eq!(linked(&mut test, &door.id), "");
        assert_eq!(test.value(&pin.id), "4821");
        // An ordinary signed change, so the other devices follow.
        let changes: i64 = test.vault().connection()
            .query_row("SELECT count(*) FROM sync_operations WHERE entity_type = 'entry' AND entity_id = ?1", [&pin.id], |row| row.get(0)).unwrap();
        assert_eq!(changes, 2);
        // The PIN that was deleted too comes back to the same card.
        let copy = trashed(test.vault(), &second.id);
        let second = id_of(&test.vault().restore_trashed(&copy).unwrap());
        assert_eq!(linked(&mut test, &second), back);
    }

    #[test]
    fn a_removed_duplicate_hands_its_pins_to_the_login_that_stays() {
        let mut test = TestVault::new();
        let login = |test: &mut TestVault| id_of(&test.vault().save_entry(json!({"type": "PASSWORD", "title": "Mail", "primaryValue": "me",
            "secondaryValue": "pw", "tertiaryValue": "https://mail.example.com"})).unwrap());
        login(&mut test);
        login(&mut test);
        let set = test.vault().exact_password_duplicates().unwrap().remove(0);
        let pin = test.pin("Mail app", &set.remove[0], "9021");
        assert_eq!(test.vault().delete_exact_password_duplicates(&set.remove).unwrap(), 1);
        assert_eq!(find(test.vault().connection(), &pin.id).unwrap().unwrap().linked_id, set.keep);
    }

    /// Leaving a group, or a PC of its own: a PIN is in this PC's history, or the next phone wouldn't get it.
    #[test]
    fn a_pin_is_in_a_new_history_too() {
        let mut test = TestVault::new();
        let pin = test.pin("Front door", "", "4490#");
        test.vault().connection().execute("DELETE FROM vault_records WHERE entity_type = 'entry' AND entity_id = ?1", [&pin.id]).unwrap();
        test.vault = None;
        test.vault = Some(VaultStore::new(&test.directory).unlock("synthetic-test-password").unwrap());
        let known: bool = test.vault().connection()
            .query_row("SELECT EXISTS(SELECT 1 FROM vault_records WHERE entity_type = 'entry' AND entity_id = ?1)", [&pin.id], |row| row.get(0)).unwrap();
        assert!(known);
        let contents = test.vault().backup_contents(None).unwrap();
        assert!(contents.entries.iter().any(|entry| entry["id"] == pin.id.as_str() && entry["secondaryValue"] == "4490#"), "and in backups");
    }

    #[test]
    fn answers_name_their_status() {
        assert_eq!(serde_json::to_value(PinAccess::Copied { seconds: 30 }).unwrap(), json!({"status": "copied", "seconds": 30}));
        assert_eq!(serde_json::to_value(PinAccess::NotConfirmed { canceled: true }).unwrap(), json!({"status": "notConfirmed", "canceled": true}));
        assert_eq!(serde_json::to_value(PinAccess::WrongPassword { left: 2 }).unwrap(), json!({"status": "wrongPassword", "left": 2}));
        assert_eq!(serde_json::to_value(PinAccess::Locked).unwrap(), json!({"status": "locked"}));
    }
}
