//! Screen capture protection (SEC-5). Every Nuvori window is hidden from screenshots, screen
//! recording, screen sharing (Teams, Zoom) and Windows Recall: Windows shows it as a black or empty
//! area to them (`SetWindowDisplayAffinity` with `WDA_EXCLUDEFROMCAPTURE`, through Tauri's
//! content protection). Android blocks capture the same way (`FLAG_SECURE`).
//!
//! "Allow screenshots of Nuvori" in Settings turns this off for every window at once, for support
//! screenshots, magnifiers and remote help. It is a device-only preference in
//! `screen-capture.json` next to the vault, off unless that file says otherwise: a missing,
//! unreadable or unknown file keeps the windows protected.
//!
//! Someone who reaches this PC only through a remote-access tool that captures the screen sees a
//! blank window and can't reach the setting. Starting Nuvori with [`ALLOW_ARG`] allows capture
//! until it closes, without saving anything, so the default stays as it is.
//!
//! This is a privacy aid, not a security boundary: Microsoft notes that display affinity does not
//! stop every way of reading the screen, and a camera pointed at the screen still works.

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::{
    ManagedState,
    activity::{self, Category, Level},
};

const SETTINGS_FILE: &str = "screen-capture.json";
/// The start-up switch that allows capture for this run only. Never saved.
pub const ALLOW_ARG: &str = "--allow-screencapture";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// True when screenshots are allowed now: the windows are not protected.
    pub allowed: bool,
    /// Allowed only because of [`ALLOW_ARG`]: protected again at the next start.
    pub this_run_only: bool,
}

/// True when the command line (program name first) has [`ALLOW_ARG`].
pub fn allowed_by_switch(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().skip(1).any(|arg| arg.eq_ignore_ascii_case(ALLOW_ARG))
}

/// `{"allowScreenshots": true}` allows capture. Anything else, including a damaged file, keeps the
/// windows protected.
pub fn parse_settings(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| value.get("allowScreenshots")?.as_bool())
        .unwrap_or(false)
}

pub fn settings_json(allowed: bool) -> String {
    serde_json::json!({ "allowScreenshots": allowed }).to_string()
}

/// Allowing writes the file. Hiding again deletes it, since no file means hidden, and only if the
/// delete fails is it overwritten; a save that fails both ways is reported, never ignored.
fn save(file: &Path, allowed: bool) -> std::io::Result<()> {
    if allowed {
        file.parent().map_or(Ok(()), std::fs::create_dir_all)?;
        return std::fs::write(file, settings_json(true));
    }
    match std::fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => std::fs::write(file, settings_json(false)),
    }
}

pub struct ScreenCapture {
    file: Option<PathBuf>,
    /// The user's choice, as saved.
    allowed: AtomicBool,
    /// Started with [`ALLOW_ARG`]; any change in Settings ends it.
    this_run: AtomicBool,
}

impl ScreenCapture {
    /// Reads `screen-capture.json` from `directory`; without it, the windows are protected. The
    /// start-up switch allows capture until Nuvori closes.
    pub fn new(directory: &Path) -> Self {
        let this_run = allowed_by_switch(std::env::args());
        if this_run {
            activity::log(Level::Warning, Category::Security, "Screenshots of Nuvori allowed until it closes (started with --allow-screencapture)");
        }
        Self::open(directory, this_run)
    }

    fn open(directory: &Path, this_run: bool) -> Self {
        let file = directory.join(SETTINGS_FILE);
        let allowed = std::fs::read_to_string(&file).map(|text| parse_settings(&text)).unwrap_or(false);
        Self { file: Some(file), allowed: AtomicBool::new(allowed), this_run: AtomicBool::new(this_run) }
    }

    #[cfg(test)]
    fn in_memory(allowed: bool) -> Self {
        Self { file: None, allowed: AtomicBool::new(allowed), this_run: AtomicBool::new(false) }
    }

    pub fn status(&self) -> Status {
        let (allowed, this_run) = (self.allowed.load(Ordering::SeqCst), self.this_run.load(Ordering::SeqCst));
        Status { allowed: allowed || this_run, this_run_only: this_run && !allowed }
    }

    /// True when windows should be hidden from capture.
    pub fn protects(&self) -> bool {
        !self.status().allowed
    }

    /// Saves the choice. It applies at once even when the file can't be saved; then it lasts
    /// until Nuvori closes, and a failed "hide" leaves no "allowed" file behind if it can help it.
    fn set_allowed(&self, allowed: bool) -> Result<Status, String> {
        self.this_run.store(false, Ordering::SeqCst);
        self.allowed.store(allowed, Ordering::SeqCst);
        if let Some(file) = &self.file {
            save(file, allowed).map_err(|_| "The screenshot setting could not be saved".to_owned())?;
        }
        Ok(self.status())
    }
}

/// Set while a Recovery Kit key or kit field is on screen (Recovery Kit spec 7.3): every window is
/// hidden from capture then, even when the user allowed screenshots. Not saved.
static KIT_ON_SCREEN: AtomicBool = AtomicBool::new(false);

/// Set while a PIN's dialog or editor is open (`pins.rs`). A flag of its own: closing a PIN never shows a
/// Recovery Kit to a capture, nor the other way round.
static PIN_ON_SCREEN: AtomicBool = AtomicBool::new(false);

/// Set while the lock code's keypad or a locked item that was opened is on screen (`lock_commands.rs`): the keypad shows which
/// key is which digit. Its own flag too, so a PIN's dialog that closes over an open note doesn't end it.
static LOCKED_ITEM_ON_SCREEN: AtomicBool = AtomicBool::new(false);

/// Something on screen hides the windows from capture, whatever the setting says.
fn forced() -> bool {
    [&KIT_ON_SCREEN, &PIN_ON_SCREEN, &LOCKED_ITEM_ON_SCREEN].iter().any(|flag| flag.load(Ordering::SeqCst))
}

/// Whether a window opened now should be hidden from capture. Protected until the setting is
/// loaded, so a window opened early in start-up is never shown unprotected.
pub fn protect(app: &AppHandle) -> bool {
    forced() || app.try_state::<ScreenCapture>().is_none_or(|capture| capture.protects())
}

/// Hides every window from capture while a Recovery Kit is on screen, whatever the setting says;
/// `false` puts the user's choice back. Changes no saved setting.
pub fn force_for_recovery_kit(app: &AppHandle, on: bool) {
    if KIT_ON_SCREEN.swap(on, Ordering::SeqCst) != on {
        apply_to_all(app);
    }
}

/// The same while a PIN may be on screen.
pub fn force_for_pin(app: &AppHandle, on: bool) {
    if PIN_ON_SCREEN.swap(on, Ordering::SeqCst) != on {
        apply_to_all(app);
    }
}

/// The same while the lock code's keypad or an opened locked item may be on screen.
pub fn force_for_locked_item(app: &AppHandle, on: bool) {
    if LOCKED_ITEM_ON_SCREEN.swap(on, Ordering::SeqCst) != on {
        apply_to_all(app);
    }
}

/// Applies the current choice to every open Nuvori window.
fn apply_to_all(app: &AppHandle) {
    let protect = protect(app);
    for (label, window) in app.webview_windows() {
        if let Err(error) = window.set_content_protected(protect) {
            activity::diagnostic(Category::Security, &format!("Could not change screen capture for the {label} window"), error);
        }
    }
}

#[tauri::command]
pub fn screen_capture_status(capture: State<'_, ScreenCapture>) -> Status {
    capture.status()
}

/// Allowing capture needs the vault unlocked, as every other Settings change does. Hiding the
/// windows again is always allowed.
#[tauri::command]
pub fn set_screen_capture(
    allowed: bool,
    app: AppHandle,
    capture: State<'_, ScreenCapture>,
    state: State<'_, ManagedState>,
) -> Result<Status, String> {
    if allowed && state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
        return Err("Unlock the vault first".to_owned());
    }
    let saved = capture.set_allowed(allowed);
    apply_to_all(&app);
    activity::log(
        Level::Info,
        Category::Security,
        if allowed { "Screenshots of Nuvori allowed" } else { "Nuvori hidden from screenshots again" },
    );
    saved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protected_unless_the_file_allows_it() {
        assert!(parse_settings(&settings_json(true)));
        assert!(!parse_settings(&settings_json(false)));
        for text in ["", "{}", "null", "not json", "{\"allowScreenshots\":\"yes\"}", "{\"allowScreenshots\":1}", "[true]"] {
            assert!(!parse_settings(text), "{text:?} keeps the windows protected");
        }
    }

    const HIDDEN: Status = Status { allowed: false, this_run_only: false };
    const ALLOWED: Status = Status { allowed: true, this_run_only: false };

    fn new_directory() -> PathBuf {
        std::env::temp_dir().join(format!("nuvori-screen-capture-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn a_missing_file_protects() {
        let capture = ScreenCapture::open(&new_directory(), false);
        assert!(capture.protects());
        assert_eq!(capture.status(), HIDDEN);
    }

    #[test]
    fn the_choice_is_saved_and_read_back() {
        let directory = new_directory();
        let capture = ScreenCapture::open(&directory, false);
        assert_eq!(capture.set_allowed(true), Ok(ALLOWED));
        assert!(!capture.protects());
        assert!(!ScreenCapture::open(&directory, false).protects(), "allowed after a restart");
        assert_eq!(capture.set_allowed(false), Ok(HIDDEN));
        assert!(!directory.join(SETTINGS_FILE).exists(), "hiding again deletes the file");
        assert!(ScreenCapture::open(&directory, false).protects(), "protected again after a restart");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn a_hide_that_cant_be_saved_still_hides_and_says_so() {
        let directory = new_directory();
        // A folder where the file belongs: it can be neither deleted nor overwritten.
        std::fs::create_dir_all(directory.join(SETTINGS_FILE).join("blocked")).unwrap();
        let capture = ScreenCapture::open(&directory, true);
        assert!(capture.set_allowed(false).is_err(), "the failure is reported");
        assert!(capture.protects(), "and the windows are hidden now anyway");
        assert!(ScreenCapture::open(&directory, false).protects(), "an unreadable setting protects");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn the_start_up_switch_allows_this_run_only() {
        let args = |list: &[&str]| list.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>();
        assert!(allowed_by_switch(args(&["Nuvori.exe", "--background", "--allow-screencapture"])));
        assert!(allowed_by_switch(args(&["Nuvori.exe", "--Allow-ScreenCapture"])));
        assert!(!allowed_by_switch(args(&["Nuvori.exe"])));
        assert!(!allowed_by_switch(args(&["--allow-screencapture"])), "the program's own name doesn't count");
        assert!(!allowed_by_switch(args(&["Nuvori.exe", "--allow-screencapture=no"])));

        let directory = new_directory();
        let capture = ScreenCapture::open(&directory, true);
        assert!(!capture.protects());
        assert_eq!(capture.status(), Status { allowed: true, this_run_only: true });
        assert!(!directory.join(SETTINGS_FILE).exists(), "nothing is saved");
        assert!(ScreenCapture::open(&directory, false).protects(), "the next start is protected");
        assert_eq!(capture.set_allowed(false), Ok(HIDDEN), "turning it off in Settings ends it");
        assert!(capture.protects());
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn a_recovery_kit_a_pin_and_a_locked_item_each_keep_the_windows_hidden() {
        for on in 0..8 {
            let [kit, pin, locked] = [on & 1 != 0, on & 2 != 0, on & 4 != 0];
            KIT_ON_SCREEN.store(kit, Ordering::SeqCst);
            PIN_ON_SCREEN.store(pin, Ordering::SeqCst);
            LOCKED_ITEM_ON_SCREEN.store(locked, Ordering::SeqCst);
            assert_eq!(forced(), kit || pin || locked);
        }
        for flag in [&KIT_ON_SCREEN, &PIN_ON_SCREEN, &LOCKED_ITEM_ON_SCREEN] {
            flag.store(false, Ordering::SeqCst);
        }
    }

    #[test]
    fn in_memory_applies_without_a_file() {
        let capture = ScreenCapture::in_memory(false);
        assert_eq!(capture.set_allowed(true), Ok(ALLOWED));
        assert!(!capture.protects());
    }
}
