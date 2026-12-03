//! Update reminders for the Microsoft Store build: the screen after unlock, the Settings card,
//! and Settings > About > Check for updates.
//!
//! The Microsoft Store installs Nuvori's updates. This module asks the Store on this PC whether
//! one is waiting for this copy, through `Windows.Services.Store`
//! (`StoreContext::GetAppAndOptionalStorePackageUpdatesAsync`), so Nuvori can say so. The Store
//! answers the way it does for its own update check; Nuvori adds nothing of its own to the
//! question. It asks once a day while Nuvori runs (on by default, with a switch on the Check for
//! updates page; an hour later when the Store didn't answer) and when the user selects Check now. Update opens Nuvori's page in the Microsoft
//! Store app, where the Store's own button installs it. Nuvori never downloads or installs
//! anything itself.
//!
//! The Store doesn't always name the new version. When it names one higher than this copy, that
//! version is shown and remembered; otherwise the update is "a newer version", known by the
//! version it updates. The screen after unlock comes once per update, and "Skip this version" on
//! the Settings card hides the card until another update is waiting.
//!
//! The installer build keeps its own opt-in GitHub check (`update_check.rs`); every command here
//! refuses there. The preference and the last answer live in `store-update.json` next to the
//! vault, on this PC only.

use std::{
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{
    ManagedState,
    activity::{self, Category, Level},
    desktop,
    passkey_plugin::packaged,
    update_check::{due, is_newer, parse_version},
};

/// Nuvori's page in the Microsoft Store app, by its Store ID (README.md, landing page). Fixed,
/// never taken from an answer.
const STORE_PAGE: &str = "ms-windows-store://pdp/?ProductId=9MWN4TC0RWQK";
const SETTINGS_FILE: &str = "store-update.json";
/// How long one question to the Store may take before Nuvori stops waiting for it.
const TIMEOUT: Duration = Duration::from_secs(30);
/// The first look after start, so the question doesn't slow start-up.
const FIRST_LOOK: Duration = Duration::from_secs(10);
/// How often the automatic check looks whether a day has passed since the last question.
const TICK: Duration = Duration::from_secs(15 * 60);
/// After a question got no answer (no network yet just after sign-in), the next try comes sooner.
const RETRY_MS: u64 = 60 * 60 * 1000;
/// Tells the main window that an automatic check changed what Settings shows.
pub const EVENT: &str = "store-update";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    /// The automatic check. On unless the user turned it off: it only asks the Store.
    auto: bool,
    /// Unix ms of the last question, answered or not. The automatic check waits a day from it.
    last_attempt_at: u64,
    /// The last question got no answer, so the automatic check tries again after an hour.
    last_failed: bool,
    /// Unix ms of the last answer from the Store; 0 = never.
    checked_at: u64,
    /// This copy's version when the Store answered. An answer for another version says nothing
    /// about this one.
    checked_version: String,
    /// The Store had an update for that version.
    available: bool,
    /// The update's version, when the Store named one; "" otherwise.
    version: String,
    /// The update the screen after unlock showed last (`Waiting::key`), so it comes once.
    reminded: String,
    /// The update the user skipped on the Settings card.
    skipped: String,
}

impl Default for Saved {
    fn default() -> Self {
        Saved {
            auto: true,
            last_attempt_at: 0,
            last_failed: false,
            checked_at: 0,
            checked_version: String::new(),
            available: false,
            version: String::new(),
            reminded: String::new(),
            skipped: String::new(),
        }
    }
}

/// An update the Store has for this copy.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Waiting {
    /// What the reminder and Skip remember: the new version, or the version it updates.
    key: String,
    version: Option<String>,
}

/// True when both are the same version, with missing parts as 0 ("2.3.3" and "2.3.3.0").
fn same_version(left: &str, right: &str) -> bool {
    parse_version(left).is_some() && parse_version(right).is_some() && !is_newer(left, right) && !is_newer(right, left)
}

impl Saved {
    fn waiting(&self, current: &str) -> Option<Waiting> {
        if !self.available || !same_version(&self.checked_version, current) {
            return None;
        }
        let version = is_newer(&self.version, current).then(|| self.version.clone());
        let key = version.clone().unwrap_or_else(|| format!("after-{current}"));
        Some(Waiting { key, version })
    }

    fn status(&self, current: &str) -> Status {
        let waiting = self.waiting(current);
        Status {
            auto: self.auto,
            // An answer for an older copy doesn't count as a check of this one.
            checked_at: if same_version(&self.checked_version, current) { self.checked_at } else { 0 },
            current: current.to_owned(),
            available: waiting.is_some(),
            skipped: waiting.as_ref().is_some_and(|waiting| waiting.key == self.skipped),
            version: waiting.and_then(|waiting| waiting.version),
        }
    }

    /// Keeps the Store's answer for this copy. `told` marks the update as shown, so the screen
    /// after unlock doesn't repeat what Check now just said.
    fn record(&mut self, answer: &Answer, current: &str, now: u64, told: bool) {
        self.last_failed = false;
        self.checked_at = now;
        self.checked_version = current.to_owned();
        self.available = answer.available;
        self.version = answer.version.clone().unwrap_or_default();
        if told && let Some(waiting) = self.waiting(current) {
            self.reminded = waiting.key;
        }
    }

    /// The update to show after unlock: once per update, and never one the user skipped.
    fn take_reminder(&mut self, current: &str) -> Option<Reminder> {
        let waiting = self.waiting(current)?;
        if waiting.key == self.reminded || waiting.key == self.skipped {
            return None;
        }
        self.reminded = waiting.key;
        Some(Reminder { version: waiting.version, current: current.to_owned() })
    }

    fn skip(&mut self, current: &str) {
        if let Some(waiting) = self.waiting(current) {
            self.skipped = waiting.key;
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    auto: bool,
    /// Unix ms of the Store's last answer for this copy; 0 = not checked yet.
    checked_at: u64,
    current: String,
    /// The Store has an update for this copy.
    available: bool,
    /// Its version, when the Store named one higher than this copy.
    version: Option<String>,
    /// The user skipped this update on the Settings card.
    skipped: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    version: Option<String>,
    current: String,
}

/// What the Store said.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Answer {
    available: bool,
    version: Option<String>,
}

/// A package version as text. The Store's versions end in 0 ("2.3.4.0"); that 0 is left out.
fn version_text([major, minor, build, revision]: [u16; 4]) -> String {
    if revision == 0 { format!("{major}.{minor}.{build}") } else { format!("{major}.{minor}.{build}.{revision}") }
}

/// The Store lists updates for the app and its optional packages (Nuvori has none). Only an
/// update of this app's own package family counts; one whose family can't be read is taken as
/// the app's.
fn answer_from(updates: impl IntoIterator<Item = (Option<String>, Option<[u16; 4]>)>, own_family: Option<&str>) -> Answer {
    let mut answer = Answer::default();
    for (family, version) in updates {
        if own_family.zip(family.as_deref()).is_some_and(|(own, family)| !own.eq_ignore_ascii_case(family)) {
            continue;
        }
        answer.available = true;
        if let Some(version) = version {
            answer.version = Some(version_text(version));
        }
    }
    answer
}

/// Why a check got no answer. The text is what the Check for updates page shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckError {
    Unreachable,
    NoAnswer,
    StillAsking,
}

impl CheckError {
    pub fn message(self) -> String {
        match self {
            CheckError::Unreachable => {
                "Couldn't ask the Microsoft Store. Check your internet connection, or look for updates in the Microsoft Store app.".to_owned()
            }
            CheckError::NoAnswer => "The Microsoft Store didn't answer in time. Try again later.".to_owned(),
            CheckError::StillAsking => "Nuvori is still waiting for the Microsoft Store. Try again in a minute.".to_owned(),
        }
    }
}

/// The one question: the Store's list of updates for this app. No window or dialog is involved.
fn ask_store() -> Result<Answer, CheckError> {
    use windows::Services::Store::StoreContext;

    let context = StoreContext::GetDefault().map_err(|_| CheckError::Unreachable)?;
    let updates = context
        .GetAppAndOptionalStorePackageUpdatesAsync()
        .and_then(|operation| operation.get())
        .map_err(|_| CheckError::Unreachable)?;
    let own_family = crate::store_build::current_family();
    let found = updates.into_iter().map(|update| {
        let id = update.Package().and_then(|package| package.Id()).ok();
        let family = id.as_ref().and_then(|id| id.FamilyName().ok()).map(|name| name.to_string());
        let version = id.as_ref().and_then(|id| id.Version().ok()).map(|version| [version.Major, version.Minor, version.Build, version.Revision]);
        (family, version)
    });
    Ok(answer_from(found, own_family.as_deref()))
}

/// One question at a time, even after Nuvori stopped waiting for a slow one.
static ASKING: AtomicBool = AtomicBool::new(false);

/// Asks the Store on its own thread and waits up to `TIMEOUT`, since its answer can be slow.
fn ask_store_in_time() -> Result<Answer, CheckError> {
    if ASKING.swap(true, Ordering::SeqCst) {
        return Err(CheckError::StillAsking);
    }
    let (sender, receiver) = mpsc::channel();
    let started = thread::Builder::new().name("store-update".into()).spawn(move || {
        let answer = ask_store();
        ASKING.store(false, Ordering::SeqCst);
        let _ = sender.send(answer);
    });
    if started.is_err() {
        ASKING.store(false, Ordering::SeqCst);
        return Err(CheckError::Unreachable);
    }
    receiver.recv_timeout(TIMEOUT).unwrap_or(Err(CheckError::NoAnswer))
}

pub struct StoreUpdate {
    file: PathBuf,
    saved: Mutex<Saved>,
    /// One check at a time: the automatic one and a click don't overlap.
    running: Mutex<()>,
}

impl StoreUpdate {
    pub fn new(directory: &Path) -> Self {
        let file = directory.join(SETTINGS_FILE);
        let saved = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        StoreUpdate { file, saved: Mutex::new(saved), running: Mutex::new(()) }
    }

    fn read<T>(&self, look: impl FnOnce(&Saved) -> T) -> T {
        match self.saved.lock() {
            Ok(saved) => look(&saved),
            Err(_) => look(&Saved::default()),
        }
    }

    fn status(&self, current: &str) -> Status {
        self.read(|saved| saved.status(current))
    }

    fn update<T>(&self, change: impl FnOnce(&mut Saved) -> T) -> Option<T> {
        let mut saved = self.saved.lock().ok()?;
        let before = saved.clone();
        let result = change(&mut saved);
        if *saved != before {
            let written = serde_json::to_vec(&*saved)
                .map_err(std::io::Error::other)
                .and_then(|body| self.file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&self.file, body)));
            if let Err(error) = written {
                activity::diagnostic(Category::Vault, "Could not save the update check", error);
            }
        }
        Some(result)
    }

    /// Asks the Store now (`ask`) and keeps the answer.
    fn run(&self, current: &str, told: bool, ask: impl FnOnce() -> Result<Answer, CheckError>) -> Result<Status, CheckError> {
        let _running = self.running.lock();
        self.update(|saved| saved.last_attempt_at = activity::now_millis());
        let answer = ask().inspect_err(|_| {
            self.update(|saved| saved.last_failed = true);
        })?;
        let found = self.update(|saved| {
            let before = saved.waiting(current);
            saved.record(&answer, current, activity::now_millis(), told);
            let after = saved.waiting(current);
            (after.is_some() && after != before).then_some(())
        });
        if found.flatten().is_some() {
            activity::log(Level::Info, Category::Vault, "A Nuvori update is waiting in the Microsoft Store");
        }
        Ok(self.status(current))
    }

    fn auto_due(&self, now: u64) -> bool {
        self.read(|saved| {
            saved.auto && (due(now, saved.last_attempt_at) || saved.last_failed && now.saturating_sub(saved.last_attempt_at) >= RETRY_MS)
        })
    }
}

fn current_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

fn store_build_only() -> Result<(), String> {
    if packaged() { Ok(()) } else { Err("The installer build checks GitHub instead".to_owned()) }
}

/// Store build: the automatic check, once a day while Nuvori runs, unless the user turned it off.
/// A check that changed what Settings shows tells the main window. Nothing pops up: the screen
/// comes at the next unlock.
pub fn start(app: AppHandle) {
    if !packaged() {
        return;
    }
    thread::spawn(move || {
        thread::sleep(FIRST_LOOK);
        loop {
            let check = app.state::<StoreUpdate>();
            if check.auto_due(activity::now_millis()) {
                let current = current_version(&app);
                let before = check.status(&current);
                // No answer: tried again in a day, and nothing is shown.
                if let Ok(after) = check.run(&current, false, ask_store_in_time)
                    && (after.available, &after.version) != (before.available, &before.version)
                {
                    let _ = app.emit_to(desktop::MAIN_WINDOW, EVENT, ());
                }
            }
            thread::sleep(TICK);
        }
    });
}

#[tauri::command]
pub fn store_update_status(app: AppHandle, check: State<'_, StoreUpdate>) -> Result<Status, String> {
    store_build_only()?;
    Ok(check.status(&current_version(&app)))
}

/// Check now on the Check for updates page. The answer shows on the page, so it counts as told.
#[tauri::command]
pub async fn check_store_for_updates(app: AppHandle) -> Result<Status, String> {
    store_build_only()?;
    let current = current_version(&app);
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<StoreUpdate>().run(&current, true, ask_store_in_time).map_err(CheckError::message)
    })
    .await
    .map_err(|_| "The update check stopped unexpectedly.".to_owned())?
}

/// Turning the automatic check on needs the vault unlocked, as other Settings changes do.
/// Turning it off is always allowed.
#[tauri::command]
pub fn set_store_update_auto(
    enabled: bool,
    app: AppHandle,
    check: State<'_, StoreUpdate>,
    state: State<'_, ManagedState>,
) -> Result<Status, String> {
    store_build_only()?;
    if enabled && state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
        return Err("Unlock the vault first".to_owned());
    }
    check.update(|saved| saved.auto = enabled).ok_or("Couldn't change the update check.")?;
    activity::log(
        Level::Info,
        Category::Vault,
        if enabled { "Nuvori asks the Microsoft Store for updates once a day" } else { "Automatic update check off" },
    );
    Ok(check.status(&current_version(&app)))
}

/// The main window asks right after unlock: the update to show before Home, once per update.
#[tauri::command]
pub fn take_store_update_reminder(app: AppHandle, check: State<'_, StoreUpdate>) -> Result<Option<Reminder>, String> {
    store_build_only()?;
    let current = current_version(&app);
    Ok(check.update(|saved| saved.take_reminder(&current)).flatten())
}

/// "Skip this version" on the Settings card.
#[tauri::command]
pub fn skip_store_update(app: AppHandle, check: State<'_, StoreUpdate>) -> Result<Status, String> {
    store_build_only()?;
    let current = current_version(&app);
    check.update(|saved| saved.skip(&current)).ok_or("Couldn't skip this version.")?;
    Ok(check.status(&current))
}

/// Opens Nuvori's page in the Microsoft Store app, where the Store installs the update.
#[tauri::command]
pub fn open_store_update_page() -> Result<(), String> {
    store_build_only()?;
    if crate::open_address(STORE_PAGE) { Ok(()) } else { Err("Couldn't open the Microsoft Store.".to_owned()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;

    fn answer(available: bool, version: Option<&str>) -> Answer {
        Answer { available, version: version.map(str::to_owned) }
    }

    fn checked(available: bool, version: Option<&str>) -> Saved {
        let mut saved = Saved::default();
        saved.record(&answer(available, version), "2.3.3", NOW, false);
        saved
    }

    #[test]
    fn the_automatic_check_is_on_until_turned_off() {
        assert!(Saved::default().auto);
        let saved: Saved = serde_json::from_slice(b"{}").unwrap();
        assert!(saved.auto, "a file from before the switch keeps it on");
        let saved: Saved = serde_json::from_slice(br#"{"auto":false}"#).unwrap();
        assert!(!saved.auto);
        let status = Saved::default().status("2.3.3");
        assert_eq!(status, Status { auto: true, checked_at: 0, current: "2.3.3".into(), available: false, version: None, skipped: false });
    }

    #[test]
    fn store_versions_drop_the_trailing_zero() {
        assert_eq!(version_text([2, 3, 4, 0]), "2.3.4");
        assert_eq!(version_text([2, 3, 4, 1]), "2.3.4.1");
        assert_eq!(version_text([10, 0, 0, 0]), "10.0.0");
    }

    #[test]
    fn only_this_apps_package_counts() {
        let own = Some("Nuvori_abc123");
        assert_eq!(answer_from(Vec::new(), own), answer(false, None));
        assert_eq!(answer_from(vec![(Some("Nuvori_abc123".into()), Some([2, 3, 4, 0]))], own), answer(true, Some("2.3.4")));
        assert_eq!(answer_from(vec![(Some("nuvori_ABC123".into()), None)], own), answer(true, None), "family names ignore case");
        assert_eq!(answer_from(vec![(Some("Other.Optional_xyz".into()), Some([9, 0, 0, 0]))], own), answer(false, None));
        assert_eq!(answer_from(vec![(None, None)], own), answer(true, None), "an unreadable entry is the app's");
        assert_eq!(answer_from(vec![(Some("Nuvori_abc123".into()), Some([2, 3, 4, 0]))], None), answer(true, Some("2.3.4")));
    }

    #[test]
    fn a_version_the_store_names_shows_only_when_higher() {
        let status = checked(true, Some("2.3.4")).status("2.3.3");
        assert!(status.available);
        assert_eq!(status.version.as_deref(), Some("2.3.4"));
        assert_eq!(status.checked_at, NOW);
        // The Store may name the installed package instead of the update.
        let status = checked(true, Some("2.3.3")).status("2.3.3");
        assert!(status.available);
        assert_eq!(status.version, None);
        assert_eq!(checked(true, Some("2.3.3")).waiting("2.3.3").unwrap().key, "after-2.3.3");
        assert_eq!(checked(true, Some("2.3.4.0")).waiting("2.3.3").unwrap().key, "2.3.4.0");
        let status = checked(false, None).status("2.3.3");
        assert!(!status.available);
        assert_eq!(status.checked_at, NOW, "up to date, checked");
    }

    #[test]
    fn an_answer_for_an_older_copy_says_nothing_after_an_update() {
        let saved = checked(true, Some("2.3.4"));
        let status = saved.status("2.3.4");
        assert!(!status.available, "this copy is the update");
        assert_eq!(status.checked_at, 0, "not checked since the update");
        assert!(saved.status("2.3.3.0").available, "2.3.3.0 is 2.3.3");
        assert!(!checked(true, None).status("2.4.0").available);
    }

    #[test]
    fn the_reminder_comes_once_per_update() {
        let mut saved = checked(true, Some("2.3.4"));
        assert_eq!(saved.take_reminder("2.3.3"), Some(Reminder { version: Some("2.3.4".into()), current: "2.3.3".into() }));
        assert_eq!(saved.take_reminder("2.3.3"), None);
        // A later update comes again.
        saved.record(&answer(true, Some("2.3.5")), "2.3.3", NOW + 1, false);
        assert_eq!(saved.take_reminder("2.3.3").and_then(|reminder| reminder.version).as_deref(), Some("2.3.5"));
        // Nothing waiting, nothing to show.
        let mut saved = checked(false, None);
        assert_eq!(saved.take_reminder("2.3.3"), None);
        let mut saved = Saved::default();
        assert_eq!(saved.take_reminder("2.3.3"), None);
        // An update without a version number comes once too.
        let mut saved = checked(true, None);
        assert_eq!(saved.take_reminder("2.3.3"), Some(Reminder { version: None, current: "2.3.3".into() }));
        assert_eq!(saved.take_reminder("2.3.3"), None);
    }

    #[test]
    fn check_now_counts_as_told() {
        let mut saved = Saved::default();
        saved.record(&answer(true, Some("2.3.4")), "2.3.3", NOW, true);
        assert_eq!(saved.take_reminder("2.3.3"), None, "the page already said so");
        assert!(saved.status("2.3.3").available, "the card still shows it");
    }

    #[test]
    fn skipping_hides_this_update_until_another_one() {
        let mut saved = checked(true, Some("2.3.4"));
        saved.skip("2.3.3");
        let status = saved.status("2.3.3");
        assert!(status.available && status.skipped);
        assert_eq!(saved.take_reminder("2.3.3"), None, "no screen for a skipped update");
        saved.record(&answer(true, Some("2.3.5")), "2.3.3", NOW + 1, false);
        assert!(!saved.status("2.3.3").skipped, "a newer update shows again");
        assert!(saved.take_reminder("2.3.3").is_some());
        // Skipping when nothing waits changes nothing.
        let mut saved = checked(false, None);
        saved.skip("2.3.3");
        assert_eq!(saved.skipped, "");
    }

    #[test]
    fn a_skip_without_a_version_lasts_until_this_copy_updates() {
        let mut saved = checked(true, None);
        saved.skip("2.3.3");
        assert!(saved.status("2.3.3").skipped);
        saved.record(&answer(true, None), "2.3.4", NOW + 1, false);
        assert!(!saved.status("2.3.4").skipped, "the next update over 2.3.4 shows");
    }

    #[test]
    fn checks_are_kept_and_survive_a_restart() {
        let folder = std::env::temp_dir().join(format!("nuvori-store-update-{}", uuid::Uuid::new_v4()));
        let check = StoreUpdate::new(&folder);
        assert!(check.auto_due(NOW), "never asked");
        // A failed question keeps the last answer and tries again after an hour.
        assert_eq!(check.run("2.3.3", false, || Err(CheckError::NoAnswer)), Err(CheckError::NoAnswer));
        let tried = check.read(|saved| saved.last_attempt_at);
        assert!(!check.auto_due(tried + 1));
        assert!(check.auto_due(tried + RETRY_MS), "no answer: again after an hour");
        assert_eq!(check.status("2.3.3").checked_at, 0);
        let status = check.run("2.3.3", false, || Ok(answer(true, Some("2.3.4")))).unwrap();
        assert!(status.available && status.checked_at > 0);
        let asked = check.read(|saved| saved.last_attempt_at);
        assert!(!check.auto_due(asked + RETRY_MS), "an answer waits a day");
        assert!(check.auto_due(asked + 24 * RETRY_MS));
        check.update(|saved| saved.auto = false);
        assert!(!check.auto_due(u64::MAX), "off means no automatic question");
        let reopened = StoreUpdate::new(&folder);
        assert_eq!(reopened.status("2.3.3"), Status { auto: false, ..status.clone() });
        assert!(reopened.update(|saved| saved.take_reminder("2.3.3")).flatten().is_some());
        let reopened = StoreUpdate::new(&folder);
        assert_eq!(reopened.update(|saved| saved.take_reminder("2.3.3")).flatten(), None, "already shown before the restart");
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn a_damaged_file_falls_back_to_the_defaults() {
        let folder = std::env::temp_dir().join(format!("nuvori-store-update-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(SETTINGS_FILE), b"{not json").unwrap();
        let check = StoreUpdate::new(&folder);
        assert!(check.status("2.3.3").auto);
        assert!(!check.status("2.3.3").available);
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn errors_say_what_to_do() {
        assert!(CheckError::Unreachable.message().contains("Microsoft Store app"));
        assert!(CheckError::NoAnswer.message().starts_with("The Microsoft Store didn't answer"));
        assert!(CheckError::StillAsking.message().contains("Try again in a minute"));
    }

    #[test]
    fn update_opens_the_store_app_only() {
        assert!(STORE_PAGE.starts_with("ms-windows-store://pdp/?ProductId="));
        let id = STORE_PAGE.rsplit('=').next().unwrap();
        assert_eq!(id.len(), 12);
        assert!(id.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit()));
    }

    #[test]
    fn a_test_process_is_not_the_store_build() {
        assert!(store_build_only().is_err());
    }
}
