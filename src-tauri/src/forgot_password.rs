//! "Forgot it? Set a new one" (security review SEC-3a): a new master password without the current
//! one, while Windows Hello may still open the vault.
//!
//! Change master password (`change_master_password` in lib.rs) proves that the person knows the
//! current password. This command proves instead that they pass Windows Hello now, inside this
//! command: it opens the saved Windows Hello unlock again (`hello::unseal`, which asks Windows Hello
//! to sign with the vault's Hello key), and the vault key that comes out must be the key of the vault
//! that is open. Nothing the window sends can say that the check passed, and an earlier unlock with
//! Windows Hello doesn't count: an open vault says nothing about who is at the PC now.
//!
//! The rules of a Windows Hello unlock and of Change master password still apply:
//! - Windows Hello must be on and inside its window (`hello_window.rs`): it stands in for the master
//!   password only while it could open the vault on its own.
//! - A PC that shares its vault with another active device can't change the master password, exactly
//!   as `change_master_password` refuses it (`UnlockedVault::shares_with_other_devices`): every
//!   device keeps the managing phone's master password, and only the phone changes it.
//! - The new password follows the create-vault rule (at least 12 characters).
//!
//! The vault key is then wrapped under the new password with `VaultStore::adopt_password`, the path
//! that switches this PC to the phone's new password: the same key, so the database, Windows Hello,
//! the device identity and the sync keys stay as they are. A cancel or failure before that write
//! changes nothing, and the write itself replaces the key file in one step. No password, key or
//! Hello signature is logged or returned.

use tauri::State;
use zeroize::Zeroizing;

use crate::{
    activity::{self, Category, Level},
    hello, hello_window,
    vault::{UnlockedVault, VaultError, VaultStore},
    ManagedState, PAIRED_PASSWORD_CHANGE,
};

/// The create-vault and Change master password minimum (`MIN_PASSWORD_LENGTH` in vault.rs).
const MIN_PASSWORD_CHARS: usize = 12;
/// The Windows Hello prompt of a saved unlock from Nuvori 2.2.3 and earlier (consent prompt).
const LEGACY_PROMPT: &str = "Set a new master password for Nuvori";

const TOO_SHORT: &str = "Use a new master password with at least 12 characters.";
const HELLO_OFF: &str =
    "Windows Hello unlock is off on this PC, so it can't stand in for your master password.";
const HELLO_CLOSED: &str =
    "Windows Hello can't stand in for your master password now. It does only for a while after the master password was last entered.";
const HELLO_EVERY_UNLOCK: &str =
    "Windows Hello can't stand in for your master password. Nuvori asks for the master password at every unlock, as set in Settings.";
const HELLO_CHANGED: &str =
    "The vault or Windows Hello changed while Windows Hello was open. Nothing changed. Try again.";
const SAME_PASSWORD: &str = "That's already your master password. Nothing changed.";
const HELLO_NOT_CONFIRMED: &str = "Windows Hello didn't confirm it's you, so nothing changed. Try again.";
const HELLO_LOCKED_OUT: &str =
    "Windows Hello is locked after too many tries, so nothing changed. Try again once Windows lets you use your PIN, face or fingerprint.";
const HELLO_SAVED_UNLOCK: &str =
    "Windows Hello can't open this vault's saved unlock any more, so it can't stand in for your master password. Nothing changed.";
const FAILED: &str = "Couldn't set the new master password. Your current password still works.";

/// Why a new master password with Windows Hello is refused at `now`, or `None` when it may go
/// ahead. Checked before the Windows Hello prompt, so nobody is asked to confirm a change that would
/// be refused, and again after it, under the vault lock.
fn refusal(
    shares_with_other_devices: bool,
    hello_enabled: bool,
    window: &hello_window::Window,
    now: i64,
    replacement: &str,
) -> Option<&'static str> {
    if shares_with_other_devices {
        return Some(PAIRED_PASSWORD_CHANGE);
    }
    if !hello_enabled {
        return Some(HELLO_OFF);
    }
    if !hello_window::allows(window, now) {
        return Some(if window.interval_ms == 0 { HELLO_EVERY_UNLOCK } else { HELLO_CLOSED });
    }
    if replacement.chars().count() < MIN_PASSWORD_CHARS {
        return Some(TOO_SHORT);
    }
    None
}

/// [refusal] for the vault that is open.
fn check(store: &VaultStore, vault: &mut UnlockedVault, replacement: &str) -> Result<(), String> {
    let shares = vault.shares_with_other_devices().map_err(crate::public_vault_error)?;
    let window = hello_window::read(vault.connection()).map_err(|error| {
        activity::diagnostic(Category::Security, "Could not read the Windows Hello window", &error);
        FAILED.to_owned()
    })?;
    let now = i64::try_from(activity::now_millis()).map_err(|_| FAILED.to_owned())?;
    match refusal(shares, store.hello_enabled(), &window, now, replacement) {
        // SEC-4: the new password must pass the master password rule too.
        None => crate::master_password_check::require_new(replacement, Some(vault)),
        Some(reason) => {
            let why = match reason {
                TOO_SHORT => None,
                PAIRED_PASSWORD_CHANGE => Some("this PC shares its vault"),
                _ => Some("Windows Hello can't stand in for the master password now"),
            };
            if let Some(why) = why {
                activity::log(Level::Warning, Category::Security, format!("New master password with Windows Hello blocked: {why}"));
            }
            Err(reason.to_owned())
        }
    }
}

/// A new Windows Hello prompt for the saved unlock `saved`; the vault key it protects. A saved unlock
/// from Nuvori 2.2.3 and earlier opens as `unlock_hello` opens it: the consent prompt, then DPAPI.
fn confirm_with_hello(hwnd: isize, saved: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
    if hello::is_legacy(saved) {
        hello::verify_for(windows::Win32::Foundation::HWND(hwnd as *mut _), LEGACY_PROMPT)?;
        hello::open_legacy(saved)
    } else {
        hello::unseal(saved)
    }
}

/// A Windows Hello error from `hello.rs`, worded for someone who doesn't know the master password:
/// those errors end with "Use your master password". A cancel stays as it is, so the window can tell
/// it apart.
fn hello_failure(error: String) -> String {
    match error.as_str() {
        hello::CANCELED => error,
        hello::LOCKED_OUT => HELLO_LOCKED_OUT.to_owned(),
        hello::ENABLE_AGAIN | hello::INVALID_FILE | hello::NEWER_VERSION => HELLO_SAVED_UNLOCK.to_owned(),
        _ => HELLO_NOT_CONFIRMED.to_owned(),
    }
}

/// Compares two vault keys without stopping at the first difference.
fn same_key(left: &[u8; 32], right: &[u8; 32]) -> bool {
    left.iter().zip(right).fold(0u8, |difference, (a, b)| difference | (a ^ b)) == 0
}

/// After the Windows Hello prompt, under the vault lock: `key` is what Windows Hello just released
/// from `saved`. Checks everything again, then wraps the vault key under `replacement`.
fn save_after_hello(store: &VaultStore, vault: &mut UnlockedVault, key: &[u8; 32], saved: &[u8], replacement: &str) -> Result<(), String> {
    // The same vault and the same saved unlock as before the prompt.
    if !same_key(vault.key_for_hello(), key) || store.hello_file().ok().as_deref() != Some(saved) {
        return Err(HELLO_CHANGED.to_owned());
    }
    check(store, vault, replacement)?;
    match store.verify_password(replacement) {
        Ok(()) => return Err(SAME_PASSWORD.to_owned()),
        Err(VaultError::WrongPasswordOrCorruptKey) => {}
        Err(other) => {
            activity::diagnostic(Category::Security, "New master password with Windows Hello failed", &other);
            return Err(FAILED.to_owned());
        }
    }
    store.adopt_password(key, replacement).map_err(|error| {
        activity::diagnostic(Category::Security, "New master password with Windows Hello failed", &error);
        FAILED.to_owned()
    })?;
    activity::log(Level::Success, Category::Security, "Master password changed with Windows Hello");
    // Wrong guesses at the old password mean nothing now, so the next unlock with the new one doesn't
    // wait. Cleared only once the new key file is saved.
    if let Err(failure) = store.unlock_throttle().clear() {
        activity::diagnostic(Category::Security, "Could not clear the wrong-password count", failure);
    }
    Ok(())
}

/// Settings > Change master password > Don't remember it?: wraps the vault key under `replacement`
/// after a new Windows Hello confirmation, without the current password. See the module comment.
#[tauri::command]
pub(crate) async fn set_master_password_with_hello(
    replacement: String,
    window: tauri::WebviewWindow,
    state: State<'_, ManagedState>,
) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|_| "Windows Hello needs an app window")?.0 as isize;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let replacement = Zeroizing::new(replacement);
        let saved = {
            let mut guard = state.lock().map_err(|_| "Vault state is unavailable")?;
            let app = &mut *guard;
            let vault = app.unlocked.as_mut().ok_or("Unlock the vault first")?;
            check(&app.store, vault, &replacement)?;
            app.store.hello_file().map_err(crate::public_vault_error)?
        };
        // The Windows Hello prompt runs without the vault lock held, as in `unlock_hello`.
        let key = confirm_with_hello(hwnd, &saved).map_err(|error| {
            activity::log(Level::Warning, Category::Security, "New master password with Windows Hello: not confirmed");
            hello_failure(error)
        })?;
        // Held for the checks and the new key file (up to three Argon2id runs), so a lock and unlock
        // can't read the key file in between.
        let mut guard = state.lock().map_err(|_| "Vault state is unavailable")?;
        let app = &mut *guard;
        let vault = app.unlocked.as_mut().ok_or("Unlock the vault first")?;
        save_after_hello(&app.store, vault, &key, &saved, &replacement)
    })
    .await
    .map_err(|_| "Setting a new master password stopped unexpectedly".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hello_window::{DAY_MS, WEEK_MS, Window};

    const NOW: i64 = 1_800_000_000_000;
    const NEW: &str = "a new password here";

    fn open_window() -> Window {
        Window { interval_ms: DAY_MS, password_at: NOW - 3_600_000, last_seen_at: NOW - 60_000 }
    }

    #[test]
    fn goes_ahead_only_while_windows_hello_could_open_the_vault() {
        assert_eq!(refusal(false, true, &open_window(), NOW, NEW), None);
        let week = Window { interval_ms: WEEK_MS, password_at: NOW - 6 * DAY_MS, last_seen_at: NOW - DAY_MS };
        assert_eq!(refusal(false, true, &week, NOW, NEW), None);

        let closed = Window { password_at: NOW - DAY_MS - 1, ..open_window() };
        assert_eq!(refusal(false, true, &closed, NOW, NEW), Some(HELLO_CLOSED));
        let never_typed = Window::default();
        assert_eq!(refusal(false, true, &never_typed, NOW, NEW), Some(HELLO_CLOSED));
        let clock_set_back = Window { last_seen_at: NOW + 60_000, ..open_window() };
        assert_eq!(refusal(false, true, &clock_set_back, NOW, NEW), Some(HELLO_CLOSED));
        let every_unlock = Window { interval_ms: 0, ..open_window() };
        assert_eq!(refusal(false, true, &every_unlock, NOW, NEW), Some(HELLO_EVERY_UNLOCK));
        assert_eq!(refusal(false, false, &open_window(), NOW, NEW), Some(HELLO_OFF));
    }

    #[test]
    fn a_pc_that_shares_its_vault_is_refused_as_change_master_password_refuses_it() {
        assert_eq!(refusal(true, true, &open_window(), NOW, NEW), Some(PAIRED_PASSWORD_CHANGE));
        // Before any other reason, so a paired PC always hears that the phone changes it.
        assert_eq!(refusal(true, false, &Window::default(), NOW, "short"), Some(PAIRED_PASSWORD_CHANGE));
    }

    #[test]
    fn the_new_password_needs_twelve_characters() {
        assert_eq!(refusal(false, true, &open_window(), NOW, "elevenchars"), Some(TOO_SHORT));
        assert_eq!(refusal(false, true, &open_window(), NOW, "twelve chars"), None);
        // Characters, not bytes, as in vault.rs.
        assert_eq!(refusal(false, true, &open_window(), NOW, "ééééééééééé"), Some(TOO_SHORT));
        assert_eq!(refusal(false, true, &open_window(), NOW, ""), Some(TOO_SHORT));
    }

    #[test]
    fn hello_errors_never_send_the_person_to_the_master_password() {
        assert_eq!(hello_failure(hello::CANCELED.to_owned()), hello::CANCELED, "a cancel stays a cancel");
        assert_eq!(hello_failure(hello::LOCKED_OUT.to_owned()), HELLO_LOCKED_OUT);
        for broken in [hello::ENABLE_AGAIN, hello::INVALID_FILE, hello::NEWER_VERSION] {
            assert_eq!(hello_failure(broken.to_owned()), HELLO_SAVED_UNLOCK);
        }
        assert_eq!(hello_failure(hello::NOT_VERIFIED.to_owned()), HELLO_NOT_CONFIRMED);
        assert_eq!(hello_failure("Windows Hello could not open".to_owned()), HELLO_NOT_CONFIRMED);
        for message in [HELLO_NOT_CONFIRMED, HELLO_LOCKED_OUT, HELLO_SAVED_UNLOCK] {
            assert!(!message.contains("Use your master password"), "{message}");
        }
    }

    #[test]
    fn keys_compare_whole() {
        let key = [7u8; 32];
        assert!(same_key(&key, &[7u8; 32]));
        let mut last = key;
        last[31] ^= 1;
        assert!(!same_key(&key, &last));
        let mut first = key;
        first[0] ^= 0x80;
        assert!(!same_key(&key, &first));
    }

    #[test]
    fn the_key_from_windows_hello_wraps_under_the_new_password_and_hello_keeps_working() {
        const OLD: &str = "old master password";
        let directory = std::env::temp_dir().join(format!("nuvori-forgot-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create(OLD).unwrap();
        let sealed = hello::seal(vault.key_for_hello(), hello::test_signer(1)).unwrap();
        store.enable_hello(&sealed).unwrap();
        // What `confirm_with_hello` returns after the prompt.
        let saved = store.hello_file().unwrap();
        let key = hello::open(&saved, hello::test_signer(1)).unwrap();
        // Wrong passwords on the unlock screen before the person gave up on the old one.
        let throttle = store.unlock_throttle();
        let now = activity::now_millis() as i64;
        for _ in 0..7 {
            throttle.record_failure(now).unwrap();
        }
        assert!(throttle.wait(now) > 0);

        // Refused, and nothing changes: another key, another saved unlock, the same password, too short.
        assert_eq!(save_after_hello(&store, &mut vault, &[1; 32], &saved, NEW).unwrap_err(), HELLO_CHANGED);
        assert_eq!(save_after_hello(&store, &mut vault, &key, b"another saved unlock", NEW).unwrap_err(), HELLO_CHANGED);
        assert_eq!(save_after_hello(&store, &mut vault, &key, &saved, OLD).unwrap_err(), SAME_PASSWORD);
        assert_eq!(save_after_hello(&store, &mut vault, &key, &saved, "too short").unwrap_err(), TOO_SHORT);
        assert!(store.verify_password(OLD).is_ok());
        assert!(throttle.wait(now) > 0, "the count is cleared only after a change is saved");

        save_after_hello(&store, &mut vault, &key, &saved, NEW).unwrap();
        assert!(store.verify_password(NEW).is_ok());
        assert!(matches!(store.verify_password(OLD), Err(VaultError::WrongPasswordOrCorruptKey)));
        assert_eq!(throttle.load(), (0, 0), "the next unlock with the new password doesn't wait");
        drop(vault);

        // The new password opens the same vault, and the saved Windows Hello unlock still does.
        let reopened = store.unlock(NEW).unwrap();
        assert!(same_key(reopened.key_for_hello(), &key));
        drop(reopened);
        let again = hello::open(&store.hello_file().unwrap(), hello::test_signer(1)).unwrap();
        assert!(same_key(&again, &key));
        assert!(store.unlock_hello(&again).is_ok());
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn a_closed_window_refuses_after_the_prompt_too() {
        let directory = std::env::temp_dir().join(format!("nuvori-forgot-closed-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("old master password").unwrap();
        store.enable_hello(&hello::seal(vault.key_for_hello(), hello::test_signer(1)).unwrap()).unwrap();
        let saved = store.hello_file().unwrap();
        let key = hello::open(&saved, hello::test_signer(1)).unwrap();
        // "Require the master password again" changed while the prompt was open: the window ends.
        assert!(store.set_master_password_interval(&vault, WEEK_MS).unwrap());
        assert_eq!(save_after_hello(&store, &mut vault, &key, &saved, NEW).unwrap_err(), HELLO_CLOSED);
        assert!(store.verify_password("old master password").is_ok());
        drop(vault);
        let _ = std::fs::remove_dir_all(directory);
    }
}
