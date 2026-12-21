//! "Zen is new on this PC" (FILL-1). After an unlock that heads for Home, the app names one browser it
//! has not announced yet and offers to add Nuvori to it: the extension's store page opens in that
//! browser. Settings › Browser extension has the same button on each browser.
//!
//! - Device-local: `new-browsers.json` beside the vault lists the browsers already announced. Nothing
//!   syncs and the vault never changes.
//! - The first time (no file yet) every browser already on the PC is recorded quietly, so an update
//!   never greets old browsers. Only browsers installed later are announced.
//! - Once per browser: the notice records its browser when it shows ([announce]), so "Not now" skips
//!   it for good, and a notice that never got to show comes back at the next unlock.
//! - Quiet for a browser that already used Nuvori, one the user turned off, and one whose family
//!   (Chromium or Firefox) Nuvori doesn't know: they are recorded without a notice.
//! - Safety: the store page opens by starting only the program that the browser's own
//!   StartMenuInternet entry names (HKLM or HKCU), with one of the two fixed https store addresses
//!   below as its only argument. No address ever comes from the extension or a page.

use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

use serde::Serialize;

use crate::browsers::{self, Family, Resolved, StartMenuEntry};

const FILE: &str = "new-browsers.json";
/// Browser ids kept in the file, so it never grows without limit.
const MAX_ANNOUNCED: usize = 128;

/// The same store pages as the website, README.md and `src/lib/extensionStores.ts`.
pub const CHROME_WEB_STORE: &str = "https://chromewebstore.google.com/detail/lpohaakdindhljdhpofnfmggbfllgdil";
pub const FIREFOX_ADD_ONS: &str = "https://addons.mozilla.org/en-US/firefox/addon/nuvori-password-fill/";

/// The notice after unlock: which browser, and which store it gets the extension from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewBrowser {
    pub id: String,
    pub name: String,
    /// "chrome" (Chrome Web Store) or "firefox" (Firefox Add-ons).
    pub store: &'static str,
}

/// The store for a browser family; none while the family isn't known.
pub fn store_of(family: Family) -> Option<&'static str> {
    match family {
        Family::Chromium => Some("chrome"),
        Family::Firefox => Some("firefox"),
        Family::Unknown => None,
    }
}

/// The fixed store address for `store`.
pub fn store_url(store: &str) -> Option<&'static str> {
    match store {
        "chrome" => Some(CHROME_WEB_STORE),
        "firefox" => Some(FIREFOX_ADD_ONS),
        _ => None,
    }
}

/// What to announce now, and the announced list after it, without that browser (it is recorded when
/// its notice shows). `announced` is `None` before the first run: every browser found then is
/// recorded and nothing is announced.
pub fn next(resolved: &[Resolved], announced: Option<&BTreeSet<String>>) -> (Option<NewBrowser>, BTreeSet<String>) {
    let Some(announced) = announced else {
        return (None, resolved.iter().map(|browser| browser.id.clone()).take(MAX_ANNOUNCED).collect());
    };
    let mut after = announced.clone();
    let mut notice = None;
    for browser in resolved.iter().filter(|browser| !announced.contains(&browser.id)) {
        let store = store_of(browser.family);
        let quiet = browser.last_seen.is_some() || !browser.connected || store.is_none();
        if !quiet {
            // One notice per unlock; another new browser waits for the next one.
            if notice.is_none() && let Some(store) = store {
                notice = Some(NewBrowser { id: browser.id.clone(), name: browser.name.clone(), store });
            }
            continue;
        }
        if after.len() >= MAX_ANNOUNCED {
            break;
        }
        after.insert(browser.id.clone());
    }
    (notice, after)
}

/// The program that browser `id`'s StartMenuInternet entry starts, or `None` when it has none.
pub fn program_for(entries: &[StartMenuEntry], id: &str) -> Option<PathBuf> {
    entries
        .iter()
        .filter_map(|entry| browsers::command_program(&entry.command))
        .find(|program| crate::browser_ipc::browser_id_from_exe(&program.to_string_lossy()).as_deref() == Some(id))
}

/// Only a browser's own program: a full path to an existing `.exe` (never a script or a shortcut).
fn runnable(program: &Path) -> bool {
    program.is_absolute()
        && program.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        && program.is_file()
}

/// Reads the announced list; `None` when there is no file yet (or it can't be read as a list).
pub fn parse(text: &str) -> Option<BTreeSet<String>> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let list = value["announced"].as_array()?;
    Some(
        list.iter()
            .filter_map(|id| id.as_str())
            .filter(|id| crate::browser_ipc::valid_browser_id(id))
            .take(MAX_ANNOUNCED)
            .map(str::to_owned)
            .collect(),
    )
}

pub fn to_json(announced: &BTreeSet<String>) -> String {
    serde_json::json!({ "announced": announced }).to_string()
}

struct Store {
    file: PathBuf,
    lock: Mutex<()>,
}

static STORE: OnceLock<Store> = OnceLock::new();

/// Where the list lives: the vault folder. Call once at startup.
pub fn install(directory: &Path) {
    let _ = STORE.set(Store { file: directory.join(FILE), lock: Mutex::new(()) });
}

fn read(file: &Path) -> std::io::Result<Option<BTreeSet<String>>> {
    match std::fs::read_to_string(file) {
        // An unreadable list starts again like a first run, so it never greets every browser.
        Ok(text) => Ok(parse(&text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// The browser to announce after this unlock, if any. Records the first run and the quiet browsers.
pub fn take(resolved: &[Resolved]) -> std::io::Result<Option<NewBrowser>> {
    let Some(store) = STORE.get() else { return Ok(None) };
    let _guard = store.lock.lock().map_err(|_| std::io::Error::other("busy"))?;
    let announced = read(&store.file)?;
    let (notice, after) = next(resolved, announced.as_ref());
    if announced.as_ref() != Some(&after) {
        std::fs::write(&store.file, to_json(&after))?;
    }
    Ok(notice)
}

/// The notice for browser `id` showed: it never shows again.
pub fn announce(id: &str) -> std::io::Result<()> {
    let Some(store) = STORE.get() else { return Ok(()) };
    if !crate::browser_ipc::valid_browser_id(id) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "Unknown browser"));
    }
    let _guard = store.lock.lock().map_err(|_| std::io::Error::other("busy"))?;
    let mut announced = read(&store.file)?.unwrap_or_default();
    if announced.len() < MAX_ANNOUNCED && announced.insert(id.to_owned()) {
        std::fs::write(&store.file, to_json(&announced))?;
    }
    Ok(())
}

/// Opens the store page for browser `id` in that browser. False when the browser has no program to
/// start (the caller then opens the page in the default browser). Starts nothing but the program
/// the browser's StartMenuInternet entry names, with the fixed store address.
pub fn open_store(resolved: &[Resolved], entries: &[StartMenuEntry], id: &str) -> std::io::Result<bool> {
    let Some(browser) = resolved.iter().find(|browser| browser.id == id) else {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "Unknown browser"));
    };
    let Some(url) = store_of(browser.family).and_then(store_url) else {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "Unknown browser family"));
    };
    let Some(program) = program_for(entries, id).filter(|program| runnable(program)) else {
        return Ok(false);
    };
    std::process::Command::new(program).arg(url).spawn()?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browsers::Key;

    fn browser(id: &str, family: Family, connected: bool, last_seen: Option<i64>) -> Resolved {
        Resolved {
            id: id.into(), name: format!("{id} browser"), family,
            keys: if family == Family::Firefox { vec![Key::Mozilla] } else { vec![Key::Chrome] },
            connected, ask_at_start: true, last_seen,
        }
    }

    #[test]
    fn the_first_run_records_every_browser_quietly() {
        let found = [browser("chrome", Family::Chromium, true, None), browser("firefox", Family::Firefox, true, None)];
        let (notice, after) = next(&found, None);
        assert_eq!(notice, None);
        assert_eq!(after, BTreeSet::from(["chrome".to_owned(), "firefox".to_owned()]));
    }

    #[test]
    fn a_browser_installed_later_is_announced_once() {
        let announced = BTreeSet::from(["chrome".to_owned()]);
        let found = [browser("chrome", Family::Chromium, true, None), browser("zen", Family::Firefox, true, None)];
        let (notice, mut after) = next(&found, Some(&announced));
        assert_eq!(notice, Some(NewBrowser { id: "zen".into(), name: "zen browser".into(), store: "firefox" }));
        // Recorded when the notice shows: until then it comes back.
        assert!(!after.contains("zen"));
        assert_eq!(next(&found, Some(&after)).0.map(|notice| notice.id), Some("zen".into()));
        after.insert("zen".into());
        // Shown once: the next unlock has nothing, "Not now" or not.
        assert_eq!(next(&found, Some(&after)).0, None);
    }

    #[test]
    fn two_new_browsers_take_two_unlocks() {
        let found = [browser("brave", Family::Chromium, true, None), browser("zen", Family::Firefox, true, None)];
        let (first, mut after) = next(&found, Some(&BTreeSet::new()));
        assert_eq!(first.map(|notice| notice.id), Some("brave".into()));
        after.insert("brave".into());
        let (second, mut after) = next(&found, Some(&after));
        assert_eq!(second.map(|notice| (notice.id, notice.store)), Some(("zen".into(), "firefox")));
        after.insert("zen".into());
        assert_eq!(next(&found, Some(&after)).0, None);
    }

    #[test]
    fn browsers_that_used_nuvori_were_turned_off_or_are_unknown_stay_quiet() {
        let found = [
            browser("vivaldi", Family::Chromium, true, Some(5)),
            browser("opera", Family::Chromium, false, None),
            browser("odd", Family::Unknown, false, None),
        ];
        let (notice, after) = next(&found, Some(&BTreeSet::new()));
        assert_eq!(notice, None);
        assert_eq!(after.len(), 3, "recorded, so they never come up later");
    }

    #[test]
    fn the_program_comes_from_the_browsers_own_start_menu_entry() {
        let entries = [
            StartMenuEntry { name: "Zen".into(), command: r#""C:\Program Files\Zen Browser\zen.exe" -osint -url "%1""#.into() },
            StartMenuEntry { name: "Brave".into(), command: r"C:\Brave\brave.exe --single-argument %1".into() },
        ];
        assert_eq!(program_for(&entries, "zen"), Some(PathBuf::from(r"C:\Program Files\Zen Browser\zen.exe")));
        assert_eq!(program_for(&entries, "brave"), Some(PathBuf::from(r"C:\Brave\brave.exe")));
        assert_eq!(program_for(&entries, "chrome"), None);
        // A script or a relative name never runs.
        assert!(!runnable(Path::new(r"C:\Brave\brave.cmd")));
        assert!(!runnable(Path::new("brave.exe")));
    }

    #[test]
    fn only_the_two_fixed_https_store_pages_open() {
        assert_eq!(store_url("chrome"), Some(CHROME_WEB_STORE));
        assert_eq!(store_url("firefox"), Some(FIREFOX_ADD_ONS));
        assert_eq!(store_url("https://evil.example"), None);
        assert!(CHROME_WEB_STORE.starts_with("https://chromewebstore.google.com/") && FIREFOX_ADD_ONS.starts_with("https://addons.mozilla.org/"));
        let found = [browser("odd", Family::Unknown, true, None)];
        assert_eq!(open_store(&found, &[], "odd").unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
        assert_eq!(open_store(&found, &[], "missing").unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
        // A known browser with no Start menu program: the caller falls back to the default browser.
        assert!(!open_store(&[browser("zen", Family::Firefox, true, None)], &[], "zen").unwrap());
    }

    #[test]
    fn the_file_keeps_valid_ids_and_a_missing_list_reads_as_none() {
        assert_eq!(parse(r#"{"announced":["zen","chrome","bad id!",4]}"#), Some(BTreeSet::from(["chrome".to_owned(), "zen".to_owned()])));
        assert_eq!(parse("not json"), None);
        assert_eq!(parse(&to_json(&BTreeSet::from(["brave".to_owned()]))), Some(BTreeSet::from(["brave".to_owned()])));
    }
}
