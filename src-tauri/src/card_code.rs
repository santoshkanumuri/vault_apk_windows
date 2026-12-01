//! CARD-1 on Windows: a card's security code (CVV) is shown or copied in the app only after the
//! user proves they are here, with Windows Hello or the master password, as Android asks for a
//! fingerprint. One check, or an unlock, lets codes through for a minute ([`grace::GRACE`]).
//!
//! The backend enforces it, not the window: the item list ([`redact`]) never carries a card's
//! code, only whether it has one, and [`reveal_card_security_code`] and
//! [`copy_card_security_code`] refuse until a check is fresh. The time of the last check lives only
//! here. The browser extension's card fill keeps its own approval window (`approve_card_code`).
//!
//! Saving a card from the editor keeps the saved code unless the editor says it changed it
//! ([`keep_saved_code`]), so an item sent back without its code (a favorite toggled, a card edited
//! without touching the code) never loses it.

use serde::Serialize;
use tauri::State;
use zeroize::Zeroizing;

use crate::{
    ManagedState,
    activity::{self, Category, Level},
    browser::card_digits,
    clipboard, hello, public_vault_error,
};

#[path = "card_code_grace.rs"]
pub mod grace;

/// Only the backend knows when the user was last checked.
static GRACE: grace::Grace = grace::Grace::new();

/// The editor's flag: the security code in this save is new (typed, or cleared after showing it).
const CHANGED: &str = "securityCodeChanged";
/// What the item list says instead of the code.
const HAS_CODE: &str = "hasSecurityCode";
const CODE: &str = "fourthValue";

/// An unlock counts as a check; a lock forgets it. Called on every unlock and lock (`vault_changed`).
pub fn vault_changed(unlocked: bool) {
    if unlocked { GRACE.note_check(grace::now()) } else { GRACE.forget() }
}

fn is_card(entry: &serde_json::Value) -> bool {
    entry.get("type").and_then(serde_json::Value::as_str) == Some("CARD")
}

/// A card as the windows see it: `fourthValue` is always empty, and `hasSecurityCode` says whether
/// a code is saved. Other items are unchanged.
pub fn redact(mut entry: serde_json::Value) -> serde_json::Value {
    if is_card(&entry) && let Some(fields) = entry.as_object_mut() {
        // Digits only, as show and copy read it (`browser_card`), so "has a code" never disagrees with them.
        let has_code = fields.get(CODE).and_then(serde_json::Value::as_str).is_some_and(|code| !card_digits(code).is_empty());
        fields.insert(CODE.to_owned(), "".into());
        fields.insert(HAS_CODE.to_owned(), has_code.into());
    }
    entry
}

pub fn redact_all(entries: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
    entries.into_iter().map(redact).collect()
}

/// Before an editor save: a card that is already saved (`saved_type` is "CARD") keeps its stored
/// code unless the draft says it changed it. The window's own flags are never stored.
pub fn keep_saved_code(draft: &mut serde_json::Value, saved_type: Option<&str>) {
    let Some(fields) = draft.as_object_mut() else { return };
    let changed = fields.remove(CHANGED).and_then(|flag| flag.as_bool()) == Some(true);
    fields.remove(HAS_CODE);
    if saved_type == Some("CARD") && !changed {
        fields.remove(CODE);
    }
}

/// What a reveal or copy did. `needsCheck` asks the window for Windows Hello or the master
/// password, then to try again.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CodeAccess {
    NeedsCheck,
    Shown { code: String },
    Copied,
    /// The card has no security code saved.
    NoCode,
}

/// The card's code while a check is fresh; `Ok(None)` when it needs one first.
fn read_code(state: &ManagedState, id: &str) -> Result<Option<Zeroizing<String>>, String> {
    let app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let vault = app.unlocked.as_ref().ok_or("Unlock the vault first")?;
    if !GRACE.is_fresh(grace::now()) {
        return Ok(None);
    }
    let mut card = vault.browser_card(id).map_err(public_vault_error)?.ok_or("This card isn't in the vault anymore")?;
    // The rest of the card is wiped when it drops.
    Ok(Some(Zeroizing::new(std::mem::take(&mut card.cvv))))
}

/// Windows Hello (no `password`) or the master password. A success starts a new grace minute.
#[tauri::command]
pub async fn check_for_card_code(
    password: Option<String>,
    window: tauri::WebviewWindow,
    state: State<'_, ManagedState>,
) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|_| "Windows Hello needs an app window")?.0 as isize;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        match password {
            Some(password) => {
                let password = Zeroizing::new(password);
                let app = state.lock().map_err(|_| "Vault state is unavailable")?;
                app.unlocked.as_ref().ok_or("Unlock the vault first")?;
                app.store.verify_password(&password).map_err(|error| {
                    activity::log(Level::Warning, Category::Security, "Card security code check failed");
                    public_vault_error(error)
                })?;
            }
            None => {
                if state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
                    return Err("Unlock the vault first".to_owned());
                }
                // The prompt runs without the vault lock held.
                hello::verify_for(windows::Win32::Foundation::HWND(hwnd as *mut _), "Show or copy this card's security code")?;
            }
        }
        // A lock while the prompt was open wins: no grace for a vault that closed.
        if state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
            return Err("Unlock the vault first".to_owned());
        }
        GRACE.note_check(grace::now());
        Ok(())
    })
    .await
    .map_err(|_| "The check stopped unexpectedly".to_owned())?
}

#[tauri::command]
pub fn reveal_card_security_code(id: String, state: State<'_, ManagedState>) -> Result<CodeAccess, String> {
    Ok(match read_code(state.inner(), &id)? {
        None => CodeAccess::NeedsCheck,
        Some(code) if code.is_empty() => CodeAccess::NoCode,
        Some(code) => CodeAccess::Shown { code: code.to_string() },
    })
}

/// Copies the code without clipboard history or cloud clipboard (`clipboard.rs`), so it never
/// passes through the window.
#[tauri::command]
pub async fn copy_card_security_code(
    id: String,
    clear_after_seconds: u32,
    state: State<'_, ManagedState>,
) -> Result<CodeAccess, String> {
    let Some(code) = read_code(state.inner(), &id)? else { return Ok(CodeAccess::NeedsCheck) };
    if code.is_empty() {
        return Ok(CodeAccess::NoCode);
    }
    let text = code.to_string();
    drop(code);
    tauri::async_runtime::spawn_blocking(move || clipboard::copy_secret(text, clear_after_seconds))
        .await
        .map_err(|_| "The clipboard could not be set".to_owned())??;
    Ok(CodeAccess::Copied)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_list_never_carries_a_card_code() {
        let card = redact(json!({"id": "c", "type": "CARD", "primaryValue": "4111111111111111", "fourthValue": "123"}));
        assert_eq!(card["fourthValue"], "");
        assert_eq!(card["hasSecurityCode"], true);
        assert_eq!(card["primaryValue"], "4111111111111111", "the card number is unchanged");
        let blank = redact(json!({"id": "c", "type": "CARD", "fourthValue": "  "}));
        assert_eq!(blank["hasSecurityCode"], false);
        let no_digits = redact(json!({"id": "c", "type": "CARD", "fourthValue": "n/a"}));
        assert_eq!(no_digits["hasSecurityCode"], false, "show and copy would find no digits either");
        assert_eq!(redact(json!({"type": "CARD", "fourthValue": " 12 3"}))["hasSecurityCode"], true);
        let missing = redact(json!({"id": "c", "type": "CARD"}));
        assert_eq!((missing["fourthValue"].as_str(), missing["hasSecurityCode"].as_bool()), (Some(""), Some(false)));
        let login = json!({"id": "l", "type": "PASSWORD", "secondaryValue": "secret", "fourthValue": "x"});
        assert_eq!(redact(login.clone()), login, "other items are untouched");
        assert_eq!(redact_all(vec![json!({"type": "CARD", "fourthValue": "1234"})])[0]["fourthValue"], "");
    }

    #[test]
    fn an_edit_keeps_the_saved_code_unless_it_changed_it() {
        let mut untouched = json!({"id": "c", "type": "CARD", "favorite": true, "fourthValue": "", "hasSecurityCode": true});
        keep_saved_code(&mut untouched, Some("CARD"));
        assert_eq!(untouched, json!({"id": "c", "type": "CARD", "favorite": true}));

        let mut changed = json!({"id": "c", "type": "CARD", "fourthValue": "987", "securityCodeChanged": true, "hasSecurityCode": true});
        keep_saved_code(&mut changed, Some("CARD"));
        assert_eq!(changed, json!({"id": "c", "type": "CARD", "fourthValue": "987"}));

        let mut cleared = json!({"id": "c", "type": "CARD", "fourthValue": "", "securityCodeChanged": true});
        keep_saved_code(&mut cleared, Some("CARD"));
        assert_eq!(cleared["fourthValue"], "", "a code shown and then cleared is removed");

        let mut not_a_flag = json!({"id": "c", "type": "CARD", "fourthValue": "", "securityCodeChanged": "yes"});
        keep_saved_code(&mut not_a_flag, Some("CARD"));
        assert!(not_a_flag.get("fourthValue").is_none());

        let mut new_card = json!({"type": "CARD", "fourthValue": "123"});
        keep_saved_code(&mut new_card, None);
        assert_eq!(new_card["fourthValue"], "123", "a new card saves the code it was given");

        let mut note = json!({"id": "n", "type": "PASSWORD", "fourthValue": "x"});
        keep_saved_code(&mut note, Some("PASSWORD"));
        assert_eq!(note["fourthValue"], "x");
    }
}
