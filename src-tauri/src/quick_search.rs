//! The system-wide quick search shortcut. Pressing it shows Nuvori and asks the main window to
//! open its search palette. It never unlocks, reveals, or copies anything: a locked vault only
//! shows the normal unlock screen, and the palette opens after a normal unlock if that happens
//! soon enough. The choice (on or off, and which key) is a device-only preference in
//! `quick-search.json` next to the vault, because the shortcut must work before any window exists.
//!
//! At the key press it also notes the window in front, its title and app name, as auto-type does
//! (auto_type.rs), so the palette can show that app's logins first. The note is kept in memory only,
//! never saved or logged, handed to the main window once with the request and then forgotten
//! here; the palette drops it when it closes.

use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::{
    activity::{self, Category},
    auto_type::{self, TargetInfo},
    desktop,
};

/// How long after the key press an unlock still opens the palette.
pub const REQUEST_WINDOW: Duration = Duration::from_secs(60);
const SETTINGS_FILE: &str = "quick-search.json";
/// Sent to the main window. The payload is `true` when the window already had focus.
const EVENT: &str = "quick-search";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Preset {
    CtrlShiftSpace,
    CtrlShiftL,
}

/// Presets that older versions offered, as (saved ID, label, the preset it moves to). Ctrl+Alt is
/// AltGr on many keyboard layouts, so Ctrl+Alt+N took over AltGr+N and a Polish user couldn't
/// type "ń" in any app. Someone who had picked it had already chosen against the default, so it
/// moves to the other letter shortcut.
const RETIRED: [(&str, &str, Preset); 1] = [("ctrl-alt-n", "Ctrl+Alt+N", Preset::CtrlShiftL)];

/// A preset older versions offered, as (saved ID, label, replacement), from its saved ID.
fn retired(id: &str) -> Option<(&'static str, &'static str, Preset)> {
    RETIRED.into_iter().find(|(old, _, _)| *old == id)
}

impl Preset {
    pub const ALL: [Preset; 2] = [Preset::CtrlShiftSpace, Preset::CtrlShiftL];

    pub fn id(self) -> &'static str {
        match self {
            Preset::CtrlShiftSpace => "ctrl-shift-space",
            Preset::CtrlShiftL => "ctrl-shift-l",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Preset::CtrlShiftSpace => "Ctrl+Shift+Space",
            Preset::CtrlShiftL => "Ctrl+Shift+L",
        }
    }

    pub fn parse(id: &str) -> Option<Preset> {
        Preset::ALL.into_iter().find(|preset| preset.id() == id)
    }

    fn shortcut(self) -> Shortcut {
        match self {
            Preset::CtrlShiftSpace => Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space),
            Preset::CtrlShiftL => Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyL),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    pub enabled: bool,
    pub preset: Preset,
    /// The retired preset (its saved ID) this setting moved from, until Settings has shown that once.
    pub moved_from: Option<&'static str>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { enabled: true, preset: Preset::CtrlShiftSpace, moved_from: None }
    }
}

impl Settings {
    /// Reads the file text. Anything unreadable or unknown falls back to the default, field by
    /// field. Also true when the text names a retired preset, so the move is saved at once.
    pub fn load(text: &str) -> (Settings, bool) {
        let defaults = Settings::default();
        let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
            return (defaults, false);
        };
        let saved = value["preset"].as_str().unwrap_or_default();
        let moved = retired(saved);
        let settings = Settings {
            enabled: value["enabled"].as_bool().unwrap_or(defaults.enabled),
            preset: Preset::parse(saved).or(moved.map(|(_, _, to)| to)).unwrap_or(defaults.preset),
            // A move that Settings hasn't shown yet is still shown after a restart.
            moved_from: moved.or_else(|| value["movedFrom"].as_str().and_then(retired)).map(|(id, _, _)| id),
        };
        (settings, moved.is_some())
    }

    pub fn to_json(self) -> String {
        let mut value = serde_json::json!({ "enabled": self.enabled, "preset": self.preset.id() });
        if let Some(id) = self.moved_from {
            value["movedFrom"] = id.into();
        }
        value.to_string()
    }
}

/// True when a key press this long ago may still open the palette after an unlock.
pub fn request_is_fresh(age: Duration) -> bool {
    age <= REQUEST_WINDOW
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Registration {
    Off,
    Active,
    InUse,
}

#[derive(Serialize)]
pub struct PresetInfo {
    id: &'static str,
    label: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    preset: &'static str,
    shortcut: &'static str,
    state: Registration,
    presets: Vec<PresetInfo>,
    /// The label of the retired preset this setting moved from, until Settings has shown that.
    moved_from: Option<&'static str>,
}

struct Inner {
    settings: Settings,
    registered: Option<Shortcut>,
    state: Registration,
    requested_at: Option<Instant>,
    /// The window in front at the last key press, until the main window takes it.
    window: Option<TargetInfo>,
}

pub struct QuickSearch {
    file: PathBuf,
    inner: Mutex<Inner>,
}

impl QuickSearch {
    pub fn new(directory: PathBuf) -> Self {
        let file = directory.join(SETTINGS_FILE);
        let (settings, moved) = std::fs::read_to_string(&file).map(|text| Settings::load(&text)).unwrap_or_default();
        let search = QuickSearch {
            file,
            inner: Mutex::new(Inner { settings, registered: None, state: Registration::Off, requested_at: None, window: None }),
        };
        if moved {
            search.save(settings.to_json());
        }
        search
    }

    fn save(&self, text: String) {
        let saved = self.file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&self.file, text));
        if let Err(error) = saved {
            activity::diagnostic(Category::Vault, "Could not save the quick search setting", error);
        }
    }

    /// Registers or unregisters the shortcut to match the settings. A key that another app owns
    /// is reported in the status, not as a failure.
    pub fn apply(&self, app: &AppHandle) {
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        let manager = app.global_shortcut();
        if let Some(old) = inner.registered.take() {
            let _ = manager.unregister(old);
        }
        inner.state = Registration::Off;
        if !inner.settings.enabled {
            return;
        }
        let shortcut = inner.settings.preset.shortcut();
        let result = manager.on_shortcut(shortcut, |app, _, event| {
            if event.state == ShortcutState::Pressed {
                pressed(app);
            }
        });
        match result {
            Ok(()) => {
                inner.registered = Some(shortcut);
                inner.state = Registration::Active;
            }
            Err(error) => {
                inner.state = Registration::InUse;
                activity::diagnostic(Category::Vault, "Could not register the quick search shortcut", error);
            }
        }
    }

    pub fn status(&self) -> Status {
        let inner = self.inner.lock().expect("quick search state");
        Status {
            enabled: inner.settings.enabled,
            preset: inner.settings.preset.id(),
            shortcut: inner.settings.preset.label(),
            state: inner.state,
            presets: Preset::ALL.into_iter().map(|preset| PresetInfo { id: preset.id(), label: preset.label() }).collect(),
            moved_from: inner.settings.moved_from.and_then(retired).map(|(_, label, _)| label),
        }
    }

    /// The Settings page showed the line about the move, so it isn't shown again.
    pub fn notice_seen(&self) {
        let text = {
            let Ok(mut inner) = self.inner.lock() else { return };
            if inner.settings.moved_from.take().is_none() {
                return;
            }
            inner.settings.to_json()
        };
        self.save(text);
    }

    pub fn change(&self, app: &AppHandle, enabled: bool, preset: Option<&str>) -> Result<Status, String> {
        let preset = match preset {
            Some(id) => Some(Preset::parse(id).ok_or_else(|| "Unknown shortcut".to_owned())?),
            None => None,
        };
        let text = {
            let mut inner = self.inner.lock().map_err(|_| "Quick search is busy".to_owned())?;
            inner.settings.enabled = enabled;
            if let Some(preset) = preset {
                inner.settings.preset = preset;
            }
            // The user has seen the row and made a choice, so the line about the move is done.
            inner.settings.moved_from = None;
            inner.settings.to_json()
        };
        self.save(text);
        self.apply(app);
        Ok(self.status())
    }

    /// A key press or the tray's Quick search. `window` is the window in front at a key press, and
    /// `None` from the tray, so an older note is never shown for a newer request.
    fn mark_requested(&self, window: Option<TargetInfo>) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.requested_at = Some(Instant::now());
            inner.window = window;
        }
    }

    /// True once per key press, and only if the press is recent. The main window calls this when
    /// it is unlocked and ready to show the palette.
    pub fn take_request(&self) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        let fresh = inner.requested_at.take().is_some_and(|at| request_is_fresh(at.elapsed()));
        if !fresh {
            inner.window = None;
        }
        fresh
    }

    /// The window noted at the key press that [`take_request`](Self::take_request) just answered
    /// yes for, once; nothing is kept here after this.
    pub fn take_window(&self) -> Option<TargetInfo> {
        self.inner.lock().ok()?.window.take()
    }
}

/// The tray menu's "Quick search", on the main thread: opens the search as the shortcut does,
/// after the unlock screen when the vault is locked, whether or not the shortcut is on.
pub fn open(app: &AppHandle) {
    app.state::<QuickSearch>().mark_requested(None);
    desktop::show_main(app);
    let _ = app.emit_to(desktop::MAIN_WINDOW, EVENT, false);
}

/// The key press. Runs off the main thread, so window work goes to the main thread.
fn pressed(app: &AppHandle) {
    app.state::<QuickSearch>().mark_requested(auto_type::foreground_window());
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let had_focus = app
            .get_webview_window(desktop::MAIN_WINDOW)
            .is_some_and(|window| window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false));
        if !had_focus {
            desktop::show_main(&app);
        }
        let _ = app.emit_to(desktop::MAIN_WINDOW, EVENT, had_focus);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_round_trip_and_unknown_ids_are_rejected() {
        for preset in Preset::ALL {
            assert_eq!(Preset::parse(preset.id()), Some(preset));
        }
        assert_eq!(Preset::parse("ctrl-alt-delete"), None);
        assert_eq!(Preset::parse(""), None);
    }

    #[test]
    fn settings_default_to_on_with_the_main_shortcut() {
        let defaults = Settings::default();
        assert!(defaults.enabled);
        assert_eq!(defaults.preset.label(), "Ctrl+Shift+Space");
        assert_eq!(Settings::load("").0, defaults);
        assert_eq!(Settings::load("not json").0, defaults);
        assert_eq!(Settings::load("{}").0, defaults);
    }

    #[test]
    fn settings_survive_a_save_and_bad_fields_fall_back_one_by_one() {
        let saved = Settings { enabled: false, preset: Preset::CtrlShiftL, moved_from: None };
        assert_eq!(Settings::load(&saved.to_json()), (saved, false));
        let mixed = Settings::load(r#"{"enabled":false,"preset":"nope"}"#).0;
        assert_eq!(mixed, Settings { enabled: false, preset: Preset::CtrlShiftSpace, moved_from: None });
    }

    #[test]
    fn no_preset_uses_ctrl_alt() {
        // Ctrl+Alt is AltGr on many layouts: Ctrl+Alt+N blocks "ń" in every app.
        for preset in Preset::ALL {
            assert!(!preset.label().contains("Alt"), "{}", preset.label());
        }
        for (id, _, to) in RETIRED {
            assert_eq!(Preset::parse(id), None, "{id} is retired");
            assert!(Preset::ALL.contains(&to));
        }
    }

    #[test]
    fn a_saved_ctrl_alt_n_moves_to_ctrl_shift_l_once_and_its_notice_lasts_until_shown() {
        let (moved, saved_now) = Settings::load(r#"{"enabled":true,"preset":"ctrl-alt-n"}"#);
        assert!(saved_now);
        assert_eq!(moved, Settings { enabled: true, preset: Preset::CtrlShiftL, moved_from: Some("ctrl-alt-n") });
        // Off stays off: only the key moves.
        let (off, _) = Settings::load(r#"{"enabled":false,"preset":"ctrl-alt-n"}"#);
        assert_eq!(off, Settings { enabled: false, preset: Preset::CtrlShiftL, moved_from: Some("ctrl-alt-n") });
        // The saved file names the new key and the notice still to show; loading it moves nothing again.
        let text = moved.to_json();
        assert!(text.contains(r#""preset":"ctrl-shift-l""#) && text.contains(r#""movedFrom":"ctrl-alt-n""#), "{text}");
        assert_eq!(Settings::load(&text), (moved, false));
        let seen = Settings { moved_from: None, ..moved };
        assert!(!seen.to_json().contains("movedFrom"));
        assert_eq!(Settings::load(r#"{"preset":"ctrl-shift-l","movedFrom":"ctrl-shift-space"}"#).0.moved_from, None);
    }

    #[test]
    fn notice_is_shown_once_and_survives_a_restart_until_then() {
        let directory = std::env::temp_dir().join(format!("nuvori-quick-search-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join(SETTINGS_FILE), r#"{"enabled":true,"preset":"ctrl-alt-n"}"#).unwrap();
        let first = QuickSearch::new(directory.clone());
        assert_eq!((first.status().preset, first.status().moved_from), ("ctrl-shift-l", Some("Ctrl+Alt+N")));
        let restarted = QuickSearch::new(directory.clone());
        assert_eq!((restarted.status().preset, restarted.status().moved_from), ("ctrl-shift-l", Some("Ctrl+Alt+N")));
        restarted.notice_seen();
        assert_eq!(restarted.status().moved_from, None);
        let again = QuickSearch::new(directory.clone());
        assert_eq!((again.status().preset, again.status().moved_from, again.status().enabled), ("ctrl-shift-l", None, true));
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn a_key_press_opens_the_palette_after_unlock_only_within_sixty_seconds() {
        assert!(request_is_fresh(Duration::from_secs(0)));
        assert!(request_is_fresh(Duration::from_secs(60)));
        assert!(!request_is_fresh(Duration::from_secs(61)));
    }

    #[test]
    fn a_request_is_used_once() {
        let search = QuickSearch::new(std::env::temp_dir().join("nuvori-quick-search-test-none"));
        assert!(!search.take_request());
        search.mark_requested(None);
        assert!(search.take_request());
        assert!(!search.take_request());
    }

    #[test]
    fn the_window_noted_at_a_key_press_is_handed_over_once() {
        let search = QuickSearch::new(std::env::temp_dir().join("nuvori-quick-search-test-window"));
        let steam = TargetInfo { title: "Steam Sign In".to_owned(), app: "steam.exe".to_owned() };
        search.mark_requested(Some(steam.clone()));
        assert!(search.take_request());
        assert_eq!(search.take_window(), Some(steam.clone()));
        assert_eq!(search.take_window(), None);
        // The tray's Quick search notes no window, and replaces an older note.
        search.mark_requested(Some(steam));
        search.mark_requested(None);
        assert!(search.take_request());
        assert_eq!(search.take_window(), None);
    }
}
