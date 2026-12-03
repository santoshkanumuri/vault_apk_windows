//! "Check for updates" in Settings > About, installer build only (WIN-5, first part).
//!
//! The Microsoft Store build updates itself, so every command here refuses there and Settings
//! hides the rows. The installer build (MSI or setup EXE) has no updater. It asks GitHub's
//! latest-release API of the repository it is published from: once each time the user selects
//! Check for updates, and at most once a day while it runs if the user turned that on. That is
//! off by default, because GitHub sees the PC's IP address. Nuvori compares the release's tag
//! with its own version. It never downloads or installs anything; the release page opens in the
//! browser when the user asks.
//!
//! One HTTPS GET to `api.github.com` and nothing else: redirects are not followed, the answer is
//! read up to 1 MB, and only its `tag_name` is used. The release page link is a fixed address,
//! never one taken from the answer.
//!
//! The preference and the last answer live in `update-check.json` next to the vault, on this PC
//! only.

use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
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
};

/// GitHub's latest release of the repository the installer build is published from
/// (README.md and docs/DISTRIBUTION.md). Drafts and pre-releases are never "latest".
const LATEST_URL: &str = "https://api.github.com/repos/santoshkanumuri/vault_apk_windows/releases/latest";
/// The page that link opens: GitHub sends it to the newest release.
const RELEASE_PAGE: &str = "https://github.com/santoshkanumuri/vault_apk_windows/releases/latest";
const SETTINGS_FILE: &str = "update-check.json";
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ANSWER_BYTES: u64 = 1024 * 1024;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// How often the daily check looks whether a day has passed since the last check.
const TICK: Duration = Duration::from_secs(15 * 60);
/// The main window shows a short notice when a daily check found a newer version.
pub const EVENT: &str = "update-available";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    daily: bool,
    /// Unix ms of the last check, answered or not. The daily check waits a day from it.
    last_attempt_at: u64,
    /// Unix ms of the last answer from GitHub; 0 = never.
    checked_at: u64,
    /// The latest release's version in that answer, such as "2.4.0".
    latest: String,
    /// The newer version the user was already told about, so the notice comes once per version.
    noticed: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    daily: bool,
    /// Unix ms of the last answer from GitHub; 0 = never.
    checked_at: u64,
    /// The newer version GitHub named, or `None` when this copy is the newest or never checked.
    newer: Option<String>,
    current: String,
}

/// Why a check got no version. The text is what Settings shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckError {
    Offline,
    Busy,
    NoRelease,
    Unreadable,
    Failed(u16),
}

impl CheckError {
    pub fn message(self) -> String {
        match self {
            CheckError::Offline => "Couldn't reach GitHub. Check your internet connection and try again.".to_owned(),
            CheckError::Busy => "GitHub is busy right now. Try again later.".to_owned(),
            CheckError::NoRelease => "GitHub has no installer release to compare with.".to_owned(),
            CheckError::Unreadable => "GitHub's answer didn't name a version.".to_owned(),
            CheckError::Failed(code) => format!("GitHub answered with an error (HTTP {code}). Try again later."),
        }
    }
}

/// "v2.4.0", "2.4" or "2.4.0.1" as numbers. A pre-release or build suffix ("-beta", "+1") is
/// ignored. Anything else is not a version.
pub fn parse_version(text: &str) -> Option<Vec<u64>> {
    let text = text.trim();
    let text = text.strip_prefix(['v', 'V']).unwrap_or(text);
    let core = text.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<u64> = core
        .split('.')
        .map(|part| (!part.is_empty() && part.len() <= 9 && part.bytes().all(|byte| byte.is_ascii_digit())).then(|| part.parse().ok()).flatten())
        .collect::<Option<_>>()?;
    (1..=4).contains(&parts.len()).then_some(parts)
}

/// True when `latest` is a higher version than `current`; missing parts count as 0, so 2.4
/// equals 2.4.0. A version that can't be read is never newer.
pub fn is_newer(latest: &str, current: &str) -> bool {
    let (Some(latest), Some(current)) = (parse_version(latest), parse_version(current)) else { return false };
    let length = latest.len().max(current.len());
    let pad = |parts: Vec<u64>| parts.into_iter().chain(std::iter::repeat(0)).take(length).collect::<Vec<_>>();
    pad(latest) > pad(current)
}

/// The daily check runs when a day has passed since the last one, or when the clock went back.
pub fn due(now: u64, last_attempt_at: u64) -> bool {
    last_attempt_at == 0 || now < last_attempt_at || now - last_attempt_at >= DAY_MS
}

/// The version in GitHub's answer, written as numbers ("2.4.0").
pub fn version_from_answer(body: &[u8]) -> Result<String, CheckError> {
    let answer: serde_json::Value = serde_json::from_slice(body).map_err(|_| CheckError::Unreadable)?;
    let tag = answer.get("tag_name").and_then(|tag| tag.as_str()).ok_or(CheckError::Unreadable)?;
    let parts = parse_version(tag).ok_or(CheckError::Unreadable)?;
    Ok(parts.iter().map(u64::to_string).collect::<Vec<_>>().join("."))
}

pub fn classify(code: u16) -> CheckError {
    match code {
        404 => CheckError::NoRelease,
        403 | 429 => CheckError::Busy,
        500..=599 => CheckError::Busy,
        _ => CheckError::Failed(code),
    }
}

/// The one request: GET the latest release from api.github.com, with a short timeout.
fn fetch_latest() -> Result<String, CheckError> {
    let agent = ureq::AgentBuilder::new()
        .timeout(TIMEOUT)
        .redirects(0)
        .user_agent("Nuvori")
        .build();
    let response = agent
        .get(LATEST_URL)
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28")
        .call()
        .map_err(|error| match error {
            ureq::Error::Status(code, _) => classify(code),
            ureq::Error::Transport(_) => CheckError::Offline,
        })?;
    // Without redirects, a moved repository answers 301 here.
    if response.status() != 200 {
        return Err(classify(response.status()));
    }
    let mut body = Vec::new();
    response.into_reader().take(MAX_ANSWER_BYTES).read_to_end(&mut body).map_err(|_| CheckError::Offline)?;
    version_from_answer(&body)
}

pub struct UpdateCheck {
    file: PathBuf,
    saved: Mutex<Saved>,
    /// One check at a time: the daily one and a click don't overlap.
    running: Mutex<()>,
}

impl UpdateCheck {
    pub fn new(directory: &Path) -> Self {
        let file = directory.join(SETTINGS_FILE);
        let saved = std::fs::read(&file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        UpdateCheck { file, saved: Mutex::new(saved), running: Mutex::new(()) }
    }

    fn status(&self, current: &str) -> Status {
        let saved = self.saved.lock().map(|saved| saved.clone()).unwrap_or_default();
        Status {
            daily: saved.daily,
            checked_at: saved.checked_at,
            newer: is_newer(&saved.latest, current).then_some(saved.latest),
            current: current.to_owned(),
        }
    }

    fn update(&self, change: impl FnOnce(&mut Saved)) {
        let Ok(mut saved) = self.saved.lock() else { return };
        change(&mut saved);
        let written = serde_json::to_vec(&*saved)
            .map_err(std::io::Error::other)
            .and_then(|body| self.file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&self.file, body)));
        if let Err(error) = written {
            activity::diagnostic(Category::Vault, "Could not save the update check", error);
        }
    }

    /// Asks GitHub now and keeps the answer. `told` marks a newer version as shown to the user.
    fn run(&self, current: &str, told: bool) -> Result<Status, CheckError> {
        let _running = self.running.lock();
        self.update(|saved| saved.last_attempt_at = activity::now_millis());
        let latest = fetch_latest()?;
        let newer = is_newer(&latest, current);
        self.update(|saved| {
            saved.checked_at = activity::now_millis();
            if newer && told {
                saved.noticed = latest.clone();
            }
            saved.latest = latest.clone();
        });
        if newer {
            activity::log(Level::Info, Category::Vault, format!("Nuvori {latest} is available"));
        }
        Ok(self.status(current))
    }

    /// The newer version to tell the user about, once per version.
    fn take_notice(&self, current: &str) -> Option<String> {
        let newer = self.status(current).newer?;
        let mut told = false;
        self.update(|saved| {
            if saved.noticed != newer {
                saved.noticed = newer.clone();
                told = true;
            }
        });
        told.then_some(newer)
    }

    fn daily_due(&self) -> bool {
        self.saved.lock().is_ok_and(|saved| saved.daily && due(activity::now_millis(), saved.last_attempt_at))
    }
}

fn current_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

fn installer_build_only() -> Result<(), String> {
    if packaged() { Err("The Microsoft Store updates this copy of Nuvori".to_owned()) } else { Ok(()) }
}

/// Installer build: the daily check, while Nuvori runs and only when the user turned it on. A
/// check that finds a newer version tells the main window, which shows a short notice.
pub fn start(app: AppHandle) {
    if packaged() {
        return;
    }
    thread::spawn(move || {
        // Not during start-up: the first look comes a minute later.
        thread::sleep(Duration::from_secs(60));
        loop {
            let check = app.state::<UpdateCheck>();
            if check.daily_due() {
                match check.run(&current_version(&app), false) {
                    Ok(status) if status.newer.is_some() => {
                        let _ = app.emit_to(desktop::MAIN_WINDOW, EVENT, ());
                    }
                    Ok(_) => {}
                    // No answer today: tried again in a day, and nothing is shown.
                    Err(_) => {}
                }
            }
            thread::sleep(TICK);
        }
    });
}

#[tauri::command]
pub fn update_check_status(app: AppHandle, check: State<'_, UpdateCheck>) -> Result<Status, String> {
    installer_build_only()?;
    Ok(check.status(&current_version(&app)))
}

/// Settings > About > Check for updates. The answer shows in the row, so it counts as told.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<Status, String> {
    installer_build_only()?;
    let current = current_version(&app);
    tauri::async_runtime::spawn_blocking(move || app.state::<UpdateCheck>().run(&current, true).map_err(CheckError::message))
        .await
        .map_err(|_| "The update check stopped unexpectedly.".to_owned())?
}

/// Turning the daily check on needs the vault unlocked, as other Settings changes do. Turning it
/// off is always allowed.
#[tauri::command]
pub fn set_daily_update_check(
    enabled: bool,
    app: AppHandle,
    check: State<'_, UpdateCheck>,
    state: State<'_, ManagedState>,
) -> Result<Status, String> {
    installer_build_only()?;
    if enabled && state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
        return Err("Unlock the vault first".to_owned());
    }
    check.update(|saved| saved.daily = enabled);
    activity::log(
        Level::Info,
        Category::Vault,
        if enabled { "Nuvori checks GitHub for updates once a day" } else { "Daily update check off" },
    );
    Ok(check.status(&current_version(&app)))
}

/// The main window asks after unlock and when a daily check found something.
#[tauri::command]
pub fn take_update_notice(app: AppHandle, check: State<'_, UpdateCheck>) -> Option<String> {
    installer_build_only().ok()?;
    check.take_notice(&current_version(&app))
}

/// Opens the newest release on GitHub in the default browser.
#[tauri::command]
pub fn open_release_page() -> Result<(), String> {
    installer_build_only()?;
    if crate::open_address(RELEASE_PAGE) { Ok(()) } else { Err("Couldn't open the release page.".to_owned()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_read_from_tags() {
        assert_eq!(parse_version("v2.4.0"), Some(vec![2, 4, 0]));
        assert_eq!(parse_version("V2.4.0"), Some(vec![2, 4, 0]));
        assert_eq!(parse_version(" 2.3.3 "), Some(vec![2, 3, 3]));
        assert_eq!(parse_version("2.4"), Some(vec![2, 4]));
        assert_eq!(parse_version("2.1.9.0"), Some(vec![2, 1, 9, 0]));
        assert_eq!(parse_version("v2.5.0-beta.1"), Some(vec![2, 5, 0]));
        assert_eq!(parse_version("2.5.0+build7"), Some(vec![2, 5, 0]));
        for text in ["", "v", "latest", "2..1", "2.4.x", "1.2.3.4.5", "-2.4", "2.4.", "v 2.4", "１.２", "99999999999.1"] {
            assert_eq!(parse_version(text), None, "{text:?}");
        }
    }

    #[test]
    fn only_a_higher_version_is_newer() {
        assert!(is_newer("2.4.0", "2.3.3"));
        assert!(is_newer("2.3.10", "2.3.9"), "numbers, not text");
        assert!(is_newer("3", "2.9.9"));
        assert!(is_newer("2.3.3.1", "2.3.3"));
        assert!(!is_newer("2.3.3", "2.3.3"));
        assert!(!is_newer("2.3", "2.3.0"));
        assert!(!is_newer("2.2.1", "2.3.3"), "an older release is not offered");
        assert!(!is_newer("2.4.0-beta", "2.4.0"));
        assert!(!is_newer("", "2.3.3"), "never checked");
        assert!(!is_newer("garbage", "2.3.3"));
        assert!(!is_newer("2.4.0", "not a version"));
    }

    #[test]
    fn the_daily_check_waits_a_day_from_the_last_try() {
        let start = 1_800_000_000_000;
        assert!(due(start, 0), "never checked");
        assert!(!due(start + 1, start));
        assert!(!due(start + DAY_MS - 1, start));
        assert!(due(start + DAY_MS, start));
        assert!(due(start - 60_000, start), "the clock went back");
    }

    #[test]
    fn only_the_tag_of_the_answer_is_used() {
        let answer = br#"{"tag_name":"v2.4.0","name":"Nuvori for Windows 2.4.0","html_url":"https://example.com/elsewhere","assets":[]}"#;
        assert_eq!(version_from_answer(answer), Ok("2.4.0".to_owned()));
        assert_eq!(version_from_answer(br#"{"tag_name":"v2.5.0-rc.1"}"#), Ok("2.5.0".to_owned()));
        assert_eq!(version_from_answer(br#"{"name":"2.4.0"}"#), Err(CheckError::Unreadable));
        assert_eq!(version_from_answer(br#"{"tag_name":"nightly"}"#), Err(CheckError::Unreadable));
        assert_eq!(version_from_answer(br#"{"tag_name":7}"#), Err(CheckError::Unreadable));
        assert_eq!(version_from_answer(b"<html>"), Err(CheckError::Unreadable));
    }

    #[test]
    fn errors_say_what_to_do() {
        assert_eq!(classify(404), CheckError::NoRelease);
        assert_eq!(classify(403), CheckError::Busy);
        assert_eq!(classify(429), CheckError::Busy);
        assert_eq!(classify(502), CheckError::Busy);
        assert_eq!(classify(301), CheckError::Failed(301));
        assert!(CheckError::Offline.message().starts_with("Couldn't reach GitHub"));
        assert_eq!(CheckError::Failed(301).message(), "GitHub answered with an error (HTTP 301). Try again later.");
    }

    #[test]
    fn the_request_goes_to_github_only() {
        for address in [LATEST_URL, RELEASE_PAGE] {
            let url = url::Url::parse(address).unwrap();
            assert_eq!(url.scheme(), "https");
            assert!(url.path().starts_with("/repos/santoshkanumuri/vault_apk_windows/") || url.path().starts_with("/santoshkanumuri/vault_apk_windows/"));
        }
        assert_eq!(url::Url::parse(LATEST_URL).unwrap().host_str(), Some("api.github.com"));
        assert_eq!(url::Url::parse(RELEASE_PAGE).unwrap().host_str(), Some("github.com"));
    }

    #[test]
    fn the_notice_comes_once_per_newer_version_and_survives_a_restart() {
        let folder = std::env::temp_dir().join(format!("nuvori-update-{}", uuid::Uuid::new_v4()));
        let check = UpdateCheck::new(&folder);
        assert_eq!(check.status("2.3.3"), Status { daily: false, checked_at: 0, newer: None, current: "2.3.3".into() });
        check.update(|saved| {
            saved.latest = "2.4.0".into();
            saved.checked_at = 5;
        });
        assert_eq!(check.take_notice("2.3.3"), Some("2.4.0".into()));
        assert_eq!(check.take_notice("2.3.3"), None);
        // After updating to 2.4.0 there is nothing to tell.
        assert_eq!(check.status("2.4.0").newer, None);
        assert_eq!(check.take_notice("2.4.0"), None);
        check.update(|saved| saved.daily = true);
        let reopened = UpdateCheck::new(&folder);
        assert_eq!(reopened.status("2.3.3"), Status { daily: true, checked_at: 5, newer: Some("2.4.0".into()), current: "2.3.3".into() });
        assert_eq!(reopened.take_notice("2.3.3"), None, "already told before the restart");
        reopened.update(|saved| saved.latest = "2.5.0".into());
        assert_eq!(reopened.take_notice("2.3.3"), Some("2.5.0".into()));
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn a_damaged_file_falls_back_to_off() {
        let folder = std::env::temp_dir().join(format!("nuvori-update-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(SETTINGS_FILE), b"{not json").unwrap();
        let check = UpdateCheck::new(&folder);
        assert!(!check.status("2.3.3").daily);
        assert!(!check.daily_due());
        let _ = std::fs::remove_dir_all(&folder);
    }
}
