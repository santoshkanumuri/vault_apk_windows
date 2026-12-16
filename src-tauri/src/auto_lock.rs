//! Auto-lock (H-03). The backend decides when the vault locks, so it locks even when no window
//! is open: Nuvori keeps running in the tray, the small unlock window closes after an unlock, and
//! the browser extension can start the app with `--background`.
//!
//! - Idle: a background thread locks the vault once nothing has counted as user activity for the
//!   configured minutes. Activity is the app's windows reporting input (`note_user_activity`,
//!   throttled by the page) and browser requests that a user started (a fill, a save).
//! - Windows: with a delay chosen, or with "When Windows locks", the vault also locks when the
//!   Windows session locks (Win+L, lid, screen lock) and when the PC goes to sleep or hibernates.
//!   "Never" (0 minutes, not with Windows) never locks by itself: only Lock, Quit or a restart do.
//!
//! The choice is a device-only preference in `auto-lock.json` next to the vault. Older builds
//! kept it in the main window's localStorage; until this file exists, the main window sends that
//! value once (`saved` is false until then). The main window's own timer still runs as a second,
//! weaker path.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

use serde::Serialize;

const SETTINGS_FILE: &str = "auto-lock.json";
/// The main window's default before this setting moved to the backend.
pub const DEFAULT_MINUTES: u32 = 15;
/// The longest delay accepted (one day). 0 turns idle locking off.
pub const MAX_MINUTES: u32 = 24 * 60;
const TICK: Duration = Duration::from_secs(5);

/// Why the backend locked the vault.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Idle,
    SessionLocked,
    Suspend,
}

impl Reason {
    pub fn message(self) -> &'static str {
        match self {
            Reason::Idle => "Vault locked after inactivity",
            Reason::SessionLocked => "Vault locked because Windows was locked",
            Reason::Suspend => "Vault locked because the PC went to sleep",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub minutes: u32,
    /// Also locks when Windows locks or the PC sleeps. Always true with a delay; with 0 minutes,
    /// true is "When Windows locks" and false is "Never".
    pub with_windows: bool,
    /// False until a value was saved in the backend: the main window then sends its old one.
    pub saved: bool,
}

/// A delay always locks with Windows too; only 0 minutes can leave it out.
pub fn normalize(minutes: u32, with_windows: Option<bool>) -> (u32, bool) {
    (minutes, minutes > 0 || with_windows.unwrap_or(false))
}

/// `{"minutes": n, "withWindows": b}`. Without `withWindows` (older builds), 0 minutes is Never:
/// the user chose Never, and Settings said it stays unlocked until they lock it. Anything else
/// (or a value over `MAX_MINUTES`) is `None`.
pub fn parse_settings(text: &str) -> Option<(u32, bool)> {
    let value = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let minutes = u32::try_from(value.get("minutes")?.as_u64()?).ok()?;
    let with_windows = match value.get("withWindows") {
        None => None,
        Some(flag) => Some(flag.as_bool()?),
    };
    (minutes <= MAX_MINUTES).then(|| normalize(minutes, with_windows))
}

pub fn settings_json(minutes: u32, with_windows: bool) -> String {
    serde_json::json!({ "minutes": minutes, "withWindows": with_windows }).to_string()
}

/// Idle time since the last activity. The larger of the monotonic and the wall-clock time, so time
/// the PC spent asleep counts even where the monotonic clock stops during sleep.
pub fn idle_for(last: (Instant, SystemTime), now: (Instant, SystemTime)) -> Duration {
    let monotonic = now.0.saturating_duration_since(last.0);
    let wall = now.1.duration_since(last.1).unwrap_or_default();
    monotonic.max(wall)
}

/// True when `minutes` of idle time are up. 0 never locks.
pub fn idle_expired(minutes: u32, idle: Duration) -> bool {
    minutes > 0 && idle >= Duration::from_secs(u64::from(minutes) * 60)
}

struct Inner {
    minutes: u32,
    with_windows: bool,
    saved: bool,
    last_activity: (Instant, SystemTime),
}

pub struct AutoLock {
    file: Option<PathBuf>,
    inner: Mutex<Inner>,
}

fn now() -> (Instant, SystemTime) {
    (Instant::now(), SystemTime::now())
}

impl AutoLock {
    /// Reads `auto-lock.json` from `directory`; without it, the default applies until the main
    /// window sends its old value.
    pub fn new(directory: PathBuf) -> Arc<Self> {
        let file = directory.join(SETTINGS_FILE);
        let saved = std::fs::read_to_string(&file).ok().and_then(|text| parse_settings(&text));
        let (minutes, with_windows) = saved.unwrap_or(normalize(DEFAULT_MINUTES, None));
        Arc::new(Self {
            file: Some(file),
            inner: Mutex::new(Inner { minutes, with_windows, saved: saved.is_some(), last_activity: now() }),
        })
    }

    #[cfg(test)]
    fn in_memory(minutes: u32, with_windows: Option<bool>) -> Self {
        let (minutes, with_windows) = normalize(minutes, with_windows);
        Self { file: None, inner: Mutex::new(Inner { minutes, with_windows, saved: false, last_activity: now() }) }
    }

    pub fn status(&self) -> Status {
        let inner = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        Status { minutes: inner.minutes, with_windows: inner.with_windows, saved: inner.saved }
    }

    /// True when a Windows lock or sleep should lock the vault: never with "Never".
    pub fn locks_with_windows(&self) -> bool {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).with_windows
    }

    /// Saves a new choice. `with_windows` left out keeps the older meaning: a delay locks with
    /// Windows, 0 is Never. A value that can't be saved still applies until the app closes.
    pub fn set_minutes(&self, minutes: u32, with_windows: Option<bool>) -> Result<Status, String> {
        if minutes > MAX_MINUTES {
            return Err("Choose a shorter auto-lock delay".to_owned());
        }
        let (minutes, with_windows) = normalize(minutes, with_windows);
        {
            let mut inner = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            inner.minutes = minutes;
            inner.with_windows = with_windows;
            inner.saved = true;
            inner.last_activity = now();
        }
        if let Some(file) = &self.file {
            file.parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|()| std::fs::write(file, settings_json(minutes, with_windows)))
                .map_err(|_| "The auto-lock setting could not be saved".to_owned())?;
        }
        Ok(self.status())
    }

    /// Counts user activity now.
    pub fn touch(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        inner.last_activity = now();
    }

    fn expired_at(&self, at: (Instant, SystemTime)) -> bool {
        let inner = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        idle_expired(inner.minutes, idle_for(inner.last_activity, at))
    }

    /// One timer step. `unlocked` is `None` while the vault state is busy. While locked, the idle
    /// time starts over, so it counts from the unlock. Returns true when the vault should lock.
    fn step(&self, unlocked: Option<bool>, at: (Instant, SystemTime)) -> bool {
        match unlocked {
            Some(false) => {
                self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).last_activity = at;
                false
            }
            Some(true) => self.expired_at(at),
            None => false,
        }
    }

    /// Starts the idle timer, and on Windows the session lock and sleep watcher, which locks only
    /// while `locks_with_windows`. `is_unlocked` answers `None` when it can't tell right now;
    /// `lock` locks the vault (and may block).
    pub fn start(
        self: &Arc<Self>,
        is_unlocked: impl Fn() -> Option<bool> + Send + 'static,
        lock: impl Fn(Reason) + Send + Sync + 'static,
    ) {
        let lock = Arc::new(lock);
        let timer = Arc::clone(self);
        let timer_lock = Arc::clone(&lock);
        let _ = thread::Builder::new().name("nuvori-auto-lock".to_owned()).spawn(move || loop {
            thread::sleep(TICK);
            if timer.step(is_unlocked(), now()) {
                timer_lock(Reason::Idle);
                timer.touch();
            }
        });
        #[cfg(windows)]
        {
            let watcher = Arc::clone(self);
            session::watch(move |reason| {
                if watcher.locks_with_windows() {
                    lock(reason);
                }
            });
        }
        #[cfg(not(windows))]
        drop(lock);
    }
}

/// Windows: a hidden top-level window (never shown) that hears session changes
/// (`WTSRegisterSessionNotification`) and power broadcasts. A message-only window would miss
/// `WM_POWERBROADCAST`, which Windows broadcasts to top-level windows.
#[cfg(windows)]
mod session {
    use std::{
        sync::{OnceLock, mpsc},
        thread,
        time::Duration,
    };

    use windows::{
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            System::{
                LibraryLoader::GetModuleHandleW,
                RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification},
            },
            UI::WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, MSG, PBT_APMSUSPEND,
                RegisterClassW, TranslateMessage, WINDOW_STYLE, WM_POWERBROADCAST,
                WM_WTSSESSION_CHANGE, WNDCLASSW, WS_EX_TOOLWINDOW, WTS_SESSION_LOCK,
            },
        },
        core::w,
    };

    use super::Reason;

    type Handler = Box<dyn Fn(Reason) + Send + Sync>;
    static HANDLER: OnceLock<Handler> = OnceLock::new();
    /// Sleep gives a program about two seconds; the lock waits at most this long.
    const SUSPEND_WAIT: Duration = Duration::from_millis(1500);

    pub fn watch(handler: impl Fn(Reason) + Send + Sync + 'static) {
        if HANDLER.set(Box::new(handler)).is_err() {
            return;
        }
        let _ = thread::Builder::new().name("nuvori-session-watch".to_owned()).spawn(run);
    }

    /// Locks on its own thread and waits up to `SUSPEND_WAIT`, so a vault held by a sync for a
    /// moment never stalls this window's messages for long.
    fn lock_now(reason: Reason) {
        let (done, finished) = mpsc::channel();
        let started = thread::Builder::new().name("nuvori-session-lock".to_owned()).spawn(move || {
            if let Some(handler) = HANDLER.get() {
                handler(reason);
            }
            let _ = done.send(());
        });
        if started.is_ok() {
            let _ = finished.recv_timeout(SUSPEND_WAIT);
        }
    }

    unsafe extern "system" fn window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        match message {
            WM_WTSSESSION_CHANGE if wparam.0 as u32 == WTS_SESSION_LOCK => {
                lock_now(Reason::SessionLocked);
                LRESULT(0)
            }
            WM_POWERBROADCAST => {
                if wparam.0 as u32 == PBT_APMSUSPEND {
                    lock_now(Reason::Suspend);
                }
                LRESULT(1)
            }
            _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
        }
    }

    fn run() {
        unsafe {
            let Ok(module) = GetModuleHandleW(None) else { return };
            let class = w!("NuvoriSessionWatch");
            let description = WNDCLASSW { lpfnWndProc: Some(window_proc), hInstance: module.into(), lpszClassName: class, ..Default::default() };
            if RegisterClassW(&description) == 0 {
                return;
            }
            let Ok(window) = CreateWindowExW(WS_EX_TOOLWINDOW, class, w!("Nuvori"), WINDOW_STYLE(0), 0, 0, 0, 0,
                None, None, Some(module.into()), None)
            else {
                return;
            };
            // Without session notifications, sleep and the idle timer still lock.
            let _ = WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION);
            let mut message = MSG::default();
            while GetMessageW(&mut message, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_parse_and_reject_bad_values() {
        assert_eq!(parse_settings(&settings_json(5, true)), Some((5, true)));
        assert_eq!(parse_settings(&settings_json(0, true)), Some((0, true)), "When Windows locks");
        assert_eq!(parse_settings(&settings_json(0, false)), Some((0, false)), "Never");
        // Older files had no withWindows: a delay locks with Windows, 0 is Never.
        assert_eq!(parse_settings(r#"{"minutes":0}"#), Some((0, false)));
        assert_eq!(parse_settings(r#"{"minutes":15}"#), Some((15, true)));
        assert_eq!(parse_settings(r#"{"minutes":1440}"#), Some((1440, true)));
        // A delay can't leave Windows locks out.
        assert_eq!(parse_settings(r#"{"minutes":30,"withWindows":false}"#), Some((30, true)));
        for text in ["", "not json", "{}", r#"{"minutes":-1}"#, r#"{"minutes":1441}"#, r#"{"minutes":"5"}"#, r#"{"minutes":2.5}"#,
            r#"{"minutes":0,"withWindows":"yes"}"#, r#"{"minutes":0,"withWindows":null}"#] {
            assert_eq!(parse_settings(text), None, "{text}");
        }
    }

    #[test]
    fn idle_time_counts_the_larger_clock_and_zero_minutes_never_expires() {
        let start = (Instant::now(), SystemTime::now());
        let later = (start.0 + Duration::from_secs(30), start.1 + Duration::from_secs(600));
        assert_eq!(idle_for(start, later), Duration::from_secs(600), "time asleep counts");
        let clock_back = (start.0 + Duration::from_secs(30), start.1 - Duration::from_secs(600));
        assert_eq!(idle_for(start, clock_back), Duration::from_secs(30));
        assert!(idle_expired(1, Duration::from_secs(60)));
        assert!(!idle_expired(1, Duration::from_secs(59)));
        assert!(!idle_expired(0, Duration::from_secs(1_000_000)));
    }

    #[test]
    fn the_timer_locks_only_an_unlocked_vault_after_the_delay_and_activity_resets_it() {
        let auto = AutoLock::in_memory(1, None);
        let start = now();
        let after = |seconds: u64| (start.0 + Duration::from_secs(seconds), start.1 + Duration::from_secs(seconds));
        auto.inner.lock().unwrap().last_activity = start;
        assert!(!auto.step(Some(true), after(59)));
        assert!(auto.step(Some(true), after(60)));
        assert!(!auto.step(None, after(120)), "a busy vault is checked again on the next tick");
        // While locked, the idle time starts over.
        assert!(!auto.step(Some(false), after(200)));
        assert!(!auto.step(Some(true), after(230)));
        assert!(auto.step(Some(true), after(260)));
        auto.touch();
        assert!(!auto.step(Some(true), now()));
    }

    #[test]
    fn a_new_delay_is_saved_and_read_back() {
        let directory = std::env::temp_dir().join(format!("nuvori-auto-lock-{}", uuid::Uuid::new_v4()));
        let auto = AutoLock::new(directory.clone());
        assert_eq!(auto.status(), Status { minutes: DEFAULT_MINUTES, with_windows: true, saved: false });
        assert_eq!(auto.set_minutes(5, None).unwrap(), Status { minutes: 5, with_windows: true, saved: true });
        assert!(auto.set_minutes(MAX_MINUTES + 1, None).is_err());
        assert_eq!(AutoLock::new(directory.clone()).status(), Status { minutes: 5, with_windows: true, saved: true });
        auto.set_minutes(480, Some(false)).unwrap();
        assert_eq!(AutoLock::new(directory.clone()).status(), Status { minutes: 480, with_windows: true, saved: true });
        auto.set_minutes(0, Some(true)).unwrap();
        assert_eq!(AutoLock::new(directory.clone()).status(), Status { minutes: 0, with_windows: true, saved: true });
        auto.set_minutes(0, Some(false)).unwrap();
        assert_eq!(AutoLock::new(directory.clone()).status(), Status { minutes: 0, with_windows: false, saved: true });
        // The main window's one-time move of an older value sends minutes only.
        auto.set_minutes(0, None).unwrap();
        assert_eq!(AutoLock::new(directory.clone()).status(), Status { minutes: 0, with_windows: false, saved: true });
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn never_ignores_windows_locks_and_sleep_and_never_times_out() {
        let start = now();
        let after = |seconds: u64| (start.0 + Duration::from_secs(seconds), start.1 + Duration::from_secs(seconds));
        let never = AutoLock::in_memory(0, Some(false));
        never.inner.lock().unwrap().last_activity = start;
        assert!(!never.locks_with_windows(), "Never: Win+L and sleep leave the vault unlocked");
        // A night, and a week, with no input.
        assert!(!never.step(Some(true), after(12 * 60 * 60)));
        assert!(!never.step(Some(true), after(7 * 24 * 60 * 60)));

        let with_windows = AutoLock::in_memory(0, Some(true));
        with_windows.inner.lock().unwrap().last_activity = start;
        assert!(with_windows.locks_with_windows(), "When Windows locks");
        assert!(!with_windows.step(Some(true), after(7 * 24 * 60 * 60)), "but no idle timer");

        for minutes in [1, 5, 15, 30, 60, 120, 240, 480] {
            let timed = AutoLock::in_memory(minutes, Some(false));
            timed.inner.lock().unwrap().last_activity = start;
            assert!(timed.locks_with_windows(), "{minutes} min also locks with Windows");
            let seconds = u64::from(minutes) * 60;
            assert!(!timed.step(Some(true), after(seconds - 1)), "{minutes} min");
            assert!(timed.step(Some(true), after(seconds)), "{minutes} min");
        }
    }
}
