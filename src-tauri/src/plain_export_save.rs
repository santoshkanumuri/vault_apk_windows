//! The commands behind Settings > Backup's unencrypted exports (plain_export.rs builds the files).
//!
//! Each export asks for the master password every time; Windows Hello never stands in for it.
//! Only then does the Save dialog open, without the vault lock held. A folder that looks synced
//! with OneDrive gets a warning first. The file is built and written here, so passwords and setup
//! keys never reach the web view, which only learns the file's name and how many items it holds.
//! Nothing is logged and nothing goes to the clipboard.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{Manager, State};
use windows::{
    Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{IDNO, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNOCANCEL, MessageBoxW},
    },
    core::HSTRING,
};
use zeroize::Zeroizing;

use crate::plain_export::{self, Written};

/// What the message after the export reports.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub file_name: String,
    /// Logins or codes in the file.
    pub count: usize,
    /// Codes left out because their setup couldn't be written as a link.
    pub skipped: usize,
}

#[derive(Clone, Copy)]
enum Kind {
    Logins { include_codes: bool },
    Codes,
}

impl Kind {
    fn item_type(self) -> &'static str {
        match self {
            Kind::Logins { .. } => "PASSWORD",
            Kind::Codes => "AUTHENTICATOR",
        }
    }

    fn nothing_to_export(self) -> &'static str {
        match self {
            Kind::Logins { .. } => "There are no logins to export.",
            Kind::Codes => "There are no 2FA codes to export.",
        }
    }

    fn dialog_title(self) -> &'static str {
        match self {
            Kind::Logins { .. } => "Save unencrypted logins",
            Kind::Codes => "Save unencrypted 2FA codes",
        }
    }

    /// The Save dialog's file type: its name, pattern and extension.
    fn file_type(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Kind::Logins { .. } => ("CSV file (*.csv)", "*.csv", "csv"),
            Kind::Codes => ("Text file (*.txt)", "*.txt", "txt"),
        }
    }

    fn file_name(self, today: &str) -> String {
        match self {
            Kind::Logins { .. } => plain_export::file_name("Nuvori logins", "csv", today),
            Kind::Codes => plain_export::file_name("Nuvori 2FA codes", "txt", today),
        }
    }

    fn build(self, entries: &[serde_json::Value], folders: &[(String, String)]) -> Written {
        match self {
            Kind::Logins { include_codes } => plain_export::logins_csv(entries, folders, include_codes),
            Kind::Codes => plain_export::codes_text(entries),
        }
    }
}

/// "Export logins (unencrypted CSV)": every login in Bitwarden's CSV layout, with each login's
/// 2FA code as an `otpauth://` link only when `include_codes` is set. `None` when the user cancels.
#[tauri::command]
pub async fn export_logins_csv(
    password: String,
    include_codes: bool,
    today: String,
    window: tauri::WebviewWindow,
    state: State<'_, crate::ManagedState>,
) -> Result<Option<Saved>, String> {
    export(Kind::Logins { include_codes }, password, today, window, state.inner().clone()).await
}

/// "Export codes (unencrypted)": every 2FA code as an `otpauth://totp` link, one per line. `None`
/// when the user cancels.
#[tauri::command]
pub async fn export_codes_text(
    password: String,
    today: String,
    window: tauri::WebviewWindow,
    state: State<'_, crate::ManagedState>,
) -> Result<Option<Saved>, String> {
    export(Kind::Codes, password, today, window, state.inner().clone()).await
}

async fn export(kind: Kind, password: String, today: String, window: tauri::WebviewWindow, state: crate::ManagedState) -> Result<Option<Saved>, String> {
    let owner = window.hwnd().map_err(|_| "The export needs an app window")?.0 as isize;
    let app_handle = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::pins::require_master_password(&app_handle, &state, &Zeroizing::new(password), "Export")?;
        {
            let app = state.lock().map_err(|_| "Vault state is unavailable")?;
            let vault = app.unlocked.as_ref().ok_or("Unlock the vault first")?;
            let entries = vault.list_entries().map_err(crate::public_vault_error)?;
            if !entries.iter().any(|entry| entry["type"] == kind.item_type()) {
                return Err(kind.nothing_to_export().to_owned());
            }
        }
        let Some(path) = choose_location(owner, kind, &today)? else {
            return Ok(None);
        };
        let written = {
            let app = state.lock().map_err(|_| "Vault state is unavailable")?;
            let vault = app.unlocked.as_ref().ok_or("The vault locked before the file was saved. Unlock it and try again.")?;
            let folders: Vec<(String, String)> = vault.list_groups().map_err(crate::public_vault_error)?
                .into_iter().map(|folder| (folder.id, folder.name)).collect();
            kind.build(&vault.list_entries().map_err(crate::public_vault_error)?, &folders)
        };
        plain_export::write_file(&path, written.contents.as_bytes())
            .map_err(|_| "Couldn't save the file there. Check the folder and free space, then try again.".to_owned())?;
        let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_owned();
        Ok(Some(Saved { file_name, count: written.count, skipped: written.skipped }))
    })
    .await
    .map_err(|_| "The export stopped unexpectedly.".to_owned())?
}

/// The Save dialog, again with the same name when the user turns down a OneDrive folder.
fn choose_location(owner: isize, kind: Kind, today: &str) -> Result<Option<PathBuf>, String> {
    let synced = plain_export::onedrive_folders();
    let mut file_name = kind.file_name(today);
    loop {
        let Some(path) = crate::backup_export::choose_save_path(owner, &file_name, kind.dialog_title(), kind.file_type())? else {
            return Ok(None);
        };
        let folder = path.parent().map(|folder| folder.to_string_lossy().into_owned()).unwrap_or_default();
        if !plain_export::looks_synced(&folder, &synced) {
            return Ok(Some(path));
        }
        let text = HSTRING::from(format!(
            "This folder looks like it's synced with OneDrive:\n\n{folder}\n\nOneDrive would upload the unencrypted file to the cloud. \
             Save it here anyway?\n\nYes saves it here. No lets you choose another folder."
        ));
        // SAFETY: a modal message box over the app's own window; the strings outlive the call.
        let answer = unsafe { MessageBoxW(Some(HWND(owner as *mut _)), &text, &HSTRING::from("Nuvori"), MB_YESNOCANCEL | MB_ICONWARNING | MB_DEFBUTTON2) };
        if answer == IDYES {
            return Ok(Some(path));
        }
        if answer != IDNO {
            return Ok(None);
        }
        if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
            file_name = name.to_owned();
        }
    }
}
