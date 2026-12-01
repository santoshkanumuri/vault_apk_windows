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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// True when the user allowed screenshots: the windows are not protected.
    pub allowed: bool,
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

pub struct ScreenCapture {
    file: Option<PathBuf>,
    allowed: AtomicBool,
}

impl ScreenCapture {
    /// Reads `screen-capture.json` from `directory`; without it, the windows are protected.
    pub fn new(directory: &Path) -> Self {
        let file = directory.join(SETTINGS_FILE);
        let allowed = std::fs::read_to_string(&file).map(|text| parse_settings(&text)).unwrap_or(false);
        Self { file: Some(file), allowed: AtomicBool::new(allowed) }
    }

    #[cfg(test)]
    fn in_memory(allowed: bool) -> Self {
        Self { file: None, allowed: AtomicBool::new(allowed) }
    }

    pub fn status(&self) -> Status {
        Status { allowed: self.allowed.load(Ordering::SeqCst) }
    }

    /// True when windows should be hidden from capture.
    pub fn protects(&self) -> bool {
        !self.allowed.load(Ordering::SeqCst)
    }

    /// Saves the choice. It applies at once even when the file can't be written; then it lasts
    /// until Nuvori closes.
    fn set_allowed(&self, allowed: bool) -> Result<Status, String> {
        self.allowed.store(allowed, Ordering::SeqCst);
        if let Some(file) = &self.file {
            file.parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|()| std::fs::write(file, settings_json(allowed)))
                .map_err(|_| "The screenshot setting could not be saved".to_owned())?;
        }
        Ok(self.status())
    }
}

/// Whether a window opened now should be hidden from capture. Protected until the setting is
/// loaded, so a window opened early in start-up is never shown unprotected.
pub fn protect(app: &AppHandle) -> bool {
    app.try_state::<ScreenCapture>().is_none_or(|capture| capture.protects())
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

    #[test]
    fn a_missing_file_protects() {
        let directory = std::env::temp_dir().join(format!("nuvori-screen-capture-{}", uuid::Uuid::new_v4()));
        let capture = ScreenCapture::new(&directory);
        assert!(capture.protects());
        assert_eq!(capture.status(), Status { allowed: false });
    }

    #[test]
    fn the_choice_is_saved_and_read_back() {
        let directory = std::env::temp_dir().join(format!("nuvori-screen-capture-{}", uuid::Uuid::new_v4()));
        let capture = ScreenCapture::new(&directory);
        assert_eq!(capture.set_allowed(true), Ok(Status { allowed: true }));
        assert!(!capture.protects());
        assert!(!ScreenCapture::new(&directory).protects(), "allowed after a restart");
        assert_eq!(capture.set_allowed(false), Ok(Status { allowed: false }));
        assert!(ScreenCapture::new(&directory).protects(), "protected again after a restart");
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn in_memory_applies_without_a_file() {
        let capture = ScreenCapture::in_memory(false);
        assert_eq!(capture.set_allowed(true), Ok(Status { allowed: true }));
        assert!(!capture.protects());
    }
}
