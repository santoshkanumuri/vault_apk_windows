//! "Start Nuvori when you sign in to Windows" in Settings > App (WIN-3). Off by default.
//!
//! - Installer build (MSI or setup EXE): a `Nuvori` value under HKCU `...\CurrentVersion\Run`
//!   holds `"<folder>\nuvori.exe" --startup`. The setting reads that value back, so it never
//!   shows on while the value is missing. When the running exe is not the one the value names
//!   (Nuvori was installed to another folder), the value is pointed at it again at launch.
//! - Store build (MSIX): a Run value would start the exe without its package identity, so the
//!   package declares a `windows.startupTask` (`NuvoriStartup` in `scripts/package-msix.ps1`),
//!   off until the user turns it on. `StartupTask.RequestEnableAsync` turns it on without a
//!   dialog for a packaged desktop app. Windows starts the app with no arguments;
//!   `AppInstance.GetActivatedEventArgs` tells that start apart. Once the user turns the task off
//!   in Windows (`DisabledByUser`), `RequestEnableAsync` leaves it off: only Windows Settings >
//!   Apps > Startup or Task Manager can turn it on again. A policy can also decide either way.
//!
//! A start at sign-in opens no window and decrypts nothing. The tray icon, the shortcuts, the
//! browser connection, the Wi-Fi listener and the sync and backup threads come up as in any
//! start, and the vault stays locked: sync and backups wait for it to be unlocked, as they do
//! after any start.
//!
//! In the installer build too, Settings > Apps > Startup and Task Manager can turn the value off
//! without deleting it. They keep that switch under `Explorer\StartupApproved\Run`, and Nuvori
//! reports it as turned off in Windows, which only Windows can undo.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{
    ManagedState,
    activity::{self, Category, Level},
    passkey_plugin::packaged,
};

/// The switch Windows passes at sign-in: the tray only, no window.
pub const STARTUP_ARG: &str = "--startup";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const VALUE_NAME: &str = "Nuvori";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StartState {
    Off,
    On,
    /// Turned off in Windows (Settings > Apps > Startup or Task Manager). Nuvori can't undo it.
    DisabledByUser,
    /// Store build: an organization's policy decides.
    DisabledByPolicy,
    EnabledByPolicy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: StartState,
}

/// True when the command line (program name first) has [`STARTUP_ARG`].
pub fn launched_with_switch(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().skip(1).any(|arg| arg.eq_ignore_ascii_case(STARTUP_ARG))
}

/// This process was started at sign-in: by the Run value, by the installer build handing over
/// to the Store build, or by the Store build's startup task.
pub fn launched_at_sign_in() -> bool {
    launched_with_switch(std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()))
        || (packaged() && store_task::activated_at_sign_in())
}

/// The Run value for `exe`: the path in quotes, since it may hold spaces, then the switch.
pub fn run_command(exe: &str) -> String {
    format!("\"{exe}\" {STARTUP_ARG}")
}

/// Windows paths ignore case, so a value that differs only in case needs no rewrite.
pub fn same_command(stored: &str, expected: &str) -> bool {
    stored.trim().eq_ignore_ascii_case(expected.trim())
}

/// Windows' own switch for the value (undocumented): its first byte is even while the entry may
/// run (2) and odd once the user turned it off (3). No switch means it may run.
pub fn approved(flags: Option<&[u8]>) -> bool {
    flags.and_then(|bytes| bytes.first()).is_none_or(|first| first & 1 == 0)
}

pub fn installer_state(command: Option<&str>, approved: bool) -> StartState {
    match command.map(str::trim) {
        None | Some("") => StartState::Off,
        Some(_) if !approved => StartState::DisabledByUser,
        Some(_) => StartState::On,
    }
}

/// `StartupTaskState` as Windows reports it. A value this build doesn't know counts as off.
pub fn task_state(value: i32) -> StartState {
    match value {
        1 => StartState::DisabledByUser,
        2 => StartState::On,
        3 => StartState::DisabledByPolicy,
        4 => StartState::EnabledByPolicy,
        _ => StartState::Off,
    }
}

/// The Run value this exe should have, or `None` when its path can't be written as text.
fn expected_command() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    Some(run_command(exe.to_str()?))
}

fn current() -> Result<Status, String> {
    if packaged() {
        return store_task::state().map(|state| Status { state });
    }
    let command = registry::read_text(RUN_KEY, VALUE_NAME);
    let flags = registry::read_bytes(APPROVED_KEY, VALUE_NAME);
    Ok(Status { state: installer_state(command.as_deref(), approved(flags.as_deref())) })
}

fn change(enabled: bool) -> Result<Status, String> {
    if packaged() {
        let state = store_task::set(enabled)?;
        log(state);
        return Ok(Status { state });
    }
    if enabled {
        let command = expected_command().ok_or("Nuvori couldn't find its own program file.")?;
        registry::write_text(RUN_KEY, VALUE_NAME, &command).map_err(|error| {
            activity::diagnostic(Category::Vault, "Could not add Nuvori to the startup apps", error);
            "Windows didn't let Nuvori add itself to the startup apps.".to_owned()
        })?;
    } else {
        registry::delete(RUN_KEY, VALUE_NAME).map_err(|error| {
            activity::diagnostic(Category::Vault, "Could not remove Nuvori from the startup apps", error);
            "Windows didn't let Nuvori remove itself from the startup apps.".to_owned()
        })?;
    }
    let status = current()?;
    log(status.state);
    Ok(status)
}

fn log(state: StartState) {
    activity::log(
        Level::Info,
        Category::Vault,
        match state {
            StartState::On | StartState::EnabledByPolicy => "Nuvori starts when you sign in to Windows",
            StartState::Off | StartState::DisabledByPolicy => "Nuvori no longer starts when you sign in to Windows",
            StartState::DisabledByUser => "Nuvori is turned off in Windows' startup apps",
        },
    );
}

/// At launch: points the value at this exe if it names another one. Only when the user turned
/// the setting on, never in the Store build, and never from a development build, which would
/// take the entry over from the installed copy.
pub fn refresh() {
    if cfg!(debug_assertions) || packaged() {
        return;
    }
    let (Some(stored), Some(expected)) = (registry::read_text(RUN_KEY, VALUE_NAME), expected_command()) else { return };
    if stored.trim().is_empty() || same_command(&stored, &expected) {
        return;
    }
    if let Err(error) = registry::write_text(RUN_KEY, VALUE_NAME, &expected) {
        activity::diagnostic(Category::Vault, "Could not update the start-at-sign-in entry", error);
    }
}

#[tauri::command]
pub async fn start_at_sign_in_status() -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(current).await.map_err(|_| "The startup setting is unavailable".to_owned())?
}

/// Turning it on needs the vault unlocked, as other Settings changes do. Turning it off is
/// always allowed.
#[tauri::command]
pub async fn set_start_at_sign_in(enabled: bool, app: AppHandle) -> Result<Status, String> {
    let state = app.state::<ManagedState>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if enabled && state.lock().map_err(|_| "Vault state is unavailable")?.unlocked.is_none() {
            return Err("Unlock the vault first".to_owned());
        }
        change(enabled)
    })
    .await
    .map_err(|_| "The startup setting is unavailable".to_owned())?
}

/// Store build: the package's startup task. Each call blocks, so it runs off the UI thread.
mod store_task {
    use windows::{
        ApplicationModel::{Activation::ActivationKind, AppInstance, StartupTask},
        core::HSTRING,
    };

    use super::{StartState, task_state};
    use crate::activity::{self, Category};

    /// `TaskId` of the `uap5:StartupTask` in `scripts/package-msix.ps1`.
    pub const TASK_ID: &str = "NuvoriStartup";

    fn task() -> windows::core::Result<StartupTask> {
        StartupTask::GetAsync(&HSTRING::from(TASK_ID))?.get()
    }

    /// Fails for a package built before the task was declared; the setting is hidden then.
    pub fn state() -> Result<StartState, String> {
        task().and_then(|task| task.State()).map(|state| task_state(state.0)).map_err(|error| {
            activity::diagnostic(Category::Vault, "Could not read the startup task", error);
            "This copy of Nuvori can't start when you sign in".to_owned()
        })
    }

    /// Turns the task on or off and returns the state Windows reports afterwards: a task the
    /// user or a policy turned off stays off.
    pub fn set(enabled: bool) -> Result<StartState, String> {
        let changed = task().and_then(|task| {
            if enabled {
                task.RequestEnableAsync()?.get().map(|state| task_state(state.0))
            } else {
                task.Disable()?;
                task.State().map(|state| task_state(state.0))
            }
        });
        changed.map_err(|error| {
            activity::diagnostic(Category::Vault, "Could not change the startup task", error);
            "Windows didn't let Nuvori change its startup setting.".to_owned()
        })
    }

    /// True when Windows started this process through the startup task. COM runs on its own
    /// thread, so the main thread's apartment stays free for the window code.
    pub fn activated_at_sign_in() -> bool {
        std::thread::spawn(|| {
            AppInstance::GetActivatedEventArgs()
                .and_then(|args| args.Kind())
                .is_ok_and(|kind| kind == ActivationKind::StartupTask)
        })
        .join()
        .unwrap_or(false)
    }
}

/// HKCU values. Every function opens and closes its own key.
mod registry {
    use windows::{
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
            System::Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ, REG_ROUTINE_FLAGS, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW},
        },
        core::PCWSTR,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }

    fn read(key: &str, name: &str, kind: REG_ROUTINE_FLAGS) -> Option<Vec<u8>> {
        let (key, name) = (wide(key), wide(name));
        let mut size = 0_u32;
        let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), kind, None, None, Some(&mut size)) };
        if status != ERROR_SUCCESS || size > 65_536 {
            return None;
        }
        let mut buffer = vec![0_u8; size as usize];
        let status = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), kind, None, Some(buffer.as_mut_ptr().cast()), Some(&mut size))
        };
        (status == ERROR_SUCCESS).then(|| {
            buffer.truncate(size as usize);
            buffer
        })
    }

    /// A REG_SZ value, or `None` when it is missing or of another type.
    pub fn read_text(key: &str, name: &str) -> Option<String> {
        let bytes = read(key, name, RRF_RT_REG_SZ)?;
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        let end = units.iter().position(|&unit| unit == 0).unwrap_or(units.len());
        Some(String::from_utf16_lossy(&units[..end]))
    }

    pub fn read_bytes(key: &str, name: &str) -> Option<Vec<u8>> {
        read(key, name, RRF_RT_REG_BINARY)
    }

    pub fn write_text(key: &str, name: &str, value: &str) -> std::io::Result<()> {
        let (key, name, value) = (wide(key), wide(name), wide(value));
        let status = unsafe {
            RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), REG_SZ.0, Some(value.as_ptr().cast()), (value.len() * 2) as u32)
        };
        if status == ERROR_SUCCESS { Ok(()) } else { Err(std::io::Error::from_raw_os_error(status.0 as i32)) }
    }

    /// Deleting a value that is already gone succeeds.
    pub fn delete(key: &str, name: &str) -> std::io::Result<()> {
        let (key, name) = (wide(key), wide(name));
        let status = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr())) };
        if status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(std::io::Error::from_raw_os_error(status.0 as i32))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn the_run_value_quotes_the_path_and_adds_the_switch() {
        assert_eq!(
            run_command(r"C:\Users\Ana Lima\AppData\Local\Nuvori\nuvori.exe"),
            r#""C:\Users\Ana Lima\AppData\Local\Nuvori\nuvori.exe" --startup"#
        );
        assert_eq!(run_command(r"C:\Program Files\Nuvori\nuvori.exe"), r#""C:\Program Files\Nuvori\nuvori.exe" --startup"#);
        // What Windows runs: the quoted path is the program and the switch is its one argument.
        let command = run_command(r"C:\Program Files\Nuvori\nuvori.exe");
        let program = command.strip_prefix('"').and_then(|rest| rest.split_once('"')).map(|(path, rest)| (path, rest.trim()));
        assert_eq!(program, Some((r"C:\Program Files\Nuvori\nuvori.exe", STARTUP_ARG)));
    }

    #[test]
    fn only_a_value_for_another_exe_is_rewritten() {
        let expected = run_command(r"C:\Users\ana\AppData\Local\Nuvori\nuvori.exe");
        assert!(same_command(&expected, &expected));
        assert!(same_command(r#" "c:\users\ana\appdata\local\nuvori\NUVORI.EXE" --startup "#, &expected));
        assert!(!same_command(&run_command(r"C:\Program Files\Nuvori\nuvori.exe"), &expected), "moved from the MSI to the setup EXE");
        assert!(!same_command(r"C:\Users\ana\AppData\Local\Nuvori\nuvori.exe", &expected), "no switch: it would open the window");
    }

    #[test]
    fn the_switch_is_read_from_the_arguments_only() {
        assert!(launched_with_switch(args(&["nuvori.exe", "--startup"])));
        assert!(launched_with_switch(args(&["nuvori.exe", "--STARTUP"])));
        assert!(!launched_with_switch(args(&["nuvori.exe"])));
        assert!(!launched_with_switch(args(&["nuvori.exe", "--background"])));
        assert!(!launched_with_switch(args(&["--startup"])), "the program name is not an argument");
        assert!(!launched_with_switch(args(&["nuvori.exe", "--startup=1"])));
    }

    #[test]
    fn the_setting_shows_on_only_while_the_value_is_there_and_windows_allows_it() {
        assert_eq!(installer_state(None, true), StartState::Off);
        assert_eq!(installer_state(Some("  "), true), StartState::Off);
        assert_eq!(installer_state(Some(r#""C:\n\nuvori.exe" --startup"#), true), StartState::On);
        assert_eq!(installer_state(Some(r#""C:\n\nuvori.exe" --startup"#), false), StartState::DisabledByUser);
        assert_eq!(installer_state(None, false), StartState::Off, "a leftover switch alone starts nothing");
    }

    #[test]
    fn windows_switch_is_odd_when_the_user_turned_the_entry_off() {
        assert!(approved(None));
        assert!(approved(Some(&[])));
        assert!(approved(Some(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
        assert!(approved(Some(&[6, 0, 0, 0])));
        assert!(!approved(Some(&[3, 0, 0, 0, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x01])));
        assert!(!approved(Some(&[7])));
    }

    #[test]
    fn the_store_builds_task_states_map_to_what_the_row_shows() {
        // StartupTaskState: Disabled 0, DisabledByUser 1, Enabled 2, DisabledByPolicy 3, EnabledByPolicy 4.
        assert_eq!(task_state(0), StartState::Off);
        assert_eq!(task_state(1), StartState::DisabledByUser);
        assert_eq!(task_state(2), StartState::On);
        assert_eq!(task_state(3), StartState::DisabledByPolicy);
        assert_eq!(task_state(4), StartState::EnabledByPolicy);
        assert_eq!(task_state(9), StartState::Off, "a newer state is never shown as on");
        use windows::ApplicationModel::StartupTaskState;
        for (state, value) in [(StartupTaskState::Disabled, 0), (StartupTaskState::DisabledByUser, 1), (StartupTaskState::Enabled, 2), (StartupTaskState::DisabledByPolicy, 3), (StartupTaskState::EnabledByPolicy, 4)] {
            assert_eq!(state.0, value);
        }
        assert_eq!(serde_json::to_string(&StartState::DisabledByPolicy).unwrap(), r#""disabledByPolicy""#);
    }

    #[test]
    fn a_test_process_is_not_packaged() {
        assert!(!packaged(), "the Store-only branch is not taken here");
    }
}
