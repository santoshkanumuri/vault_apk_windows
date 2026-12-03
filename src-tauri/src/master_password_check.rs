//! SEC-4 on this PC: every new master password must pass `master_password_rule`, and a master
//! password typed at unlock that fails it brings one prompt to change it.
//!
//! - [require_new] is the check for every path that sets a new master password: vault creation
//!   (`create_vault`, except with the phone's existing password on first run), Change master
//!   password (`change_master_password`) and "Don't remember it?" (`forgot_password.rs`).
//! - [check_master_password] is the same rule for the screens, as the person types.
//! - At a password unlock, [note_unlock] scores the password in memory and keeps only whether it
//!   failed, with the key file's salt. The main window asks [master_password_prompt] once when it
//!   opens unlocked; that takes the note and says whether to show the prompt: only after a
//!   password unlock, only on a PC that may change its password (not in a sync group), only while
//!   the key file is the one that was scored, and at most once every 30 days. Only the time it was
//!   last shown is saved, in the vault's encrypted database (never synced).
//!
//! Nothing here logs the password or what zxcvbn found in it.

use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension};
use tauri::State;
use zeroize::Zeroizing;

use crate::{
    activity::{self, Category},
    master_password_rule::{self, Reason, Verdict},
    vault::{UnlockedVault, VaultStore},
    ManagedState,
};

/// The prompt comes back this long after it was last shown, in milliseconds (30 days).
pub const PROMPT_INTERVAL_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// What a refused new password says when the screen didn't check it first. The screens show the
/// reason themselves (src/text/master-password-check.ts).
const TOO_EASY: &str = "Choose a master password that's harder to guess: four or more random words, or a longer mix of characters.";
const TOO_SHORT: &str = "Use a master password with at least 12 characters.";

/// The words zxcvbn tries first here: "nuvori", the Windows user name, and the Google account this
/// vault uses for Drive when the vault is open.
fn context(vault: Option<&mut UnlockedVault>) -> Vec<String> {
    let user_name = std::env::var("USERNAME").ok();
    let account = vault.and_then(|vault| crate::lan_sync::cloud::account(vault.connection())).map(|account| account.account.clone());
    master_password_rule::context_words(user_name.as_deref(), account.as_deref())
}

fn verdict(password: &str, context: &[String]) -> Verdict {
    let context: Vec<&str> = context.iter().map(String::as_str).collect();
    master_password_rule::check(password, &context)
}

/// The one check before any new master password is saved. Pass the open vault when there is one,
/// so its Google account counts as a known word. The error is the message to show.
pub(crate) fn require_new(password: &str, vault: Option<&mut UnlockedVault>) -> Result<(), String> {
    let verdict = verdict(password, &context(vault));
    match verdict.reason {
        None if verdict.acceptable => Ok(()),
        Some(Reason::TooShort) => Err(TOO_SHORT.to_owned()),
        _ => Err(TOO_EASY.to_owned()),
    }
}

/// The rule for the new-password fields, as the person types. Reads the context under the vault
/// lock, then scores without it.
#[tauri::command]
pub(crate) async fn check_master_password(password: String, state: State<'_, ManagedState>) -> Result<Verdict, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Verdict, String> {
        let password = Zeroizing::new(password);
        let context = {
            let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
            context(app.unlocked.as_mut())
        };
        Ok(verdict(&password, &context))
    })
    .await
    .map_err(|_| "The master password check stopped unexpectedly".to_owned())?
}

/// Whether the master password typed at the last password unlock failed the rule, and the salt of
/// the key file it opened. Memory only.
struct UnlockNote {
    weak: bool,
    salt: String,
}

static AT_UNLOCK: Mutex<Option<UnlockNote>> = Mutex::new(None);

/// At a password unlock, before the password is wiped: scores it against the rule, in memory, and
/// keeps only the result. Takes the unlock's result and gives it back, so the open vault's Google
/// account can count as a known word. A failed unlock changes nothing.
pub(crate) fn note_unlock<E>(store: &VaultStore, mut result: Result<UnlockedVault, E>, password: &str) -> Result<UnlockedVault, E> {
    if let Ok(vault) = result.as_mut() {
        let weak = !verdict(password, &context(Some(vault))).acceptable;
        let note = store.password_salt().ok().map(|salt| UnlockNote { weak, salt });
        if let Ok(mut slot) = AT_UNLOCK.lock() {
            *slot = note;
        }
    }
    result
}

/// Takes the note from the last password unlock: whether that password failed the rule and still
/// opens the vault (no change since: every new key file has a new salt). Taken, so a later unlock
/// with Windows Hello doesn't bring the prompt.
fn take_weak(store: &VaultStore) -> bool {
    let note = AT_UNLOCK.lock().ok().and_then(|mut slot| slot.take());
    note.is_some_and(|note| note.weak && store.password_salt().is_ok_and(|salt| salt == note.salt))
}

/// Due when it was never shown, 30 days or more after it was, or when the clock is now before
/// the saved time (it was moved back).
pub fn prompt_due(last_shown: Option<i64>, now: i64) -> bool {
    match last_shown {
        None => true,
        Some(shown) => now < shown || now - shown >= PROMPT_INTERVAL_MS,
    }
}

const PROMPT_TABLE: &str = "local_master_password_prompt";

/// When the prompt was last shown (Unix milliseconds). Reads only: a vault without the table has
/// never shown it.
pub fn last_shown(connection: &Connection) -> rusqlite::Result<Option<i64>> {
    let exists: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [PROMPT_TABLE],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(None);
    }
    connection.query_row("SELECT last_shown_at FROM local_master_password_prompt WHERE id = 1", [], |row| row.get(0)).optional()
}

/// Saves `now` as the time the prompt was shown. This PC only: the table is never synced.
pub fn record_shown(connection: &Connection, now: i64) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_master_password_prompt (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            last_shown_at INTEGER NOT NULL
        );",
    )?;
    connection.execute(
        "INSERT INTO local_master_password_prompt (id, last_shown_at) VALUES (1, ?1)
         ON CONFLICT (id) DO UPDATE SET last_shown_at = excluded.last_shown_at",
        [now],
    )?;
    Ok(())
}

/// Asked once after each unlock: true when the prompt to change a weak master password shows now.
/// Only the first call after a password unlock can be true.
/// Saying true records the time, so the prompt shows once and then not for 30 days. A paired PC
/// (in a sync group) keeps the managing device's master password and can't change it here, so it
/// never shows there.
#[tauri::command]
pub(crate) async fn master_password_prompt(state: State<'_, ManagedState>) -> Result<bool, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let mut guard = state.lock().map_err(|_| "Vault state is unavailable")?;
        let app = &mut *guard;
        let weak = take_weak(&app.store);
        let Some(vault) = app.unlocked.as_mut() else { return Ok(false) };
        // Settings offers Change master password only on a PC that isn't in a sync group
        // (`snapshot.enrolled`), so the prompt shows only there.
        if !weak || vault.is_enrolled().unwrap_or(true) {
            return Ok(false);
        }
        let now = i64::try_from(activity::now_millis()).unwrap_or(i64::MAX);
        let connection = vault.connection();
        let due = last_shown(connection).map(|shown| prompt_due(shown, now));
        // Shown only when the time can be saved, so a failure never brings it back at every unlock.
        let shown = due.and_then(|due| if due { record_shown(connection, now).map(|()| true) } else { Ok(false) });
        Ok(shown.unwrap_or_else(|error| {
            activity::diagnostic(Category::Security, "Could not read or save when the master password prompt was shown", &error);
            false
        }))
    })
    .await
    .map_err(|_| "The master password check stopped unexpectedly".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1000;

    #[test]
    fn the_prompt_shows_once_then_not_for_30_days() {
        let now = 1_800_000_000_000;
        assert!(prompt_due(None, now));
        assert!(!prompt_due(Some(now), now));
        assert!(!prompt_due(Some(now - 29 * DAY), now));
        assert!(prompt_due(Some(now - 30 * DAY), now));
        assert!(prompt_due(Some(now + DAY), now), "a clock moved back doesn't hide it for good");
    }

    #[test]
    fn only_the_time_it_was_shown_is_saved() {
        let connection = Connection::open_in_memory().unwrap();
        assert_eq!(last_shown(&connection).unwrap(), None);
        // Reading never creates the table.
        let tables: i64 = connection.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get(0)).unwrap();
        assert_eq!(tables, 0);
        record_shown(&connection, 1_000).unwrap();
        record_shown(&connection, 2_000).unwrap();
        assert_eq!(last_shown(&connection).unwrap(), Some(2_000));
        let columns: Vec<String> = connection
            .prepare("SELECT name FROM pragma_table_info('local_master_password_prompt')")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(columns, ["id", "last_shown_at"]);
    }

    #[test]
    fn refusals_name_the_length_or_ask_for_a_harder_password() {
        assert_eq!(require_new("Summer2024!!", None), Err(TOO_EASY.to_owned()));
        assert_eq!(require_new("Short1!", None), Err(TOO_SHORT.to_owned()));
        assert_eq!(require_new("correct horse battery staple", None), Ok(()));
        assert_eq!(require_new("nuvori-nuvori-nuvori", None), Err(TOO_EASY.to_owned()));
    }
}
