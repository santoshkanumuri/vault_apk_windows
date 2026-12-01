//! Backup health (SYNC-1): two small additions to Google Drive backup (`drive_backup.rs`), so a PC
//! that is lost or reset isn't found to have a backup weeks old.
//!
//! - Every unlock asks for a backup that is due, whichever way the vault was opened: the main
//!   window, Windows Hello, or the small unlock window that quick search, auto-type and the browser
//!   extension show. They all end in `vault_changed`, which calls [`after_unlock`]. Before this the
//!   backup thread only looked once a minute, so an unlock shorter than that could pass with no
//!   backup.
//! - It counts the backups that failed in a row, so Home and the Backups page can say so after 3,
//!   as Android does (`BackupHealthRules`). Having no network neither counts nor resets the count:
//!   it isn't something to fix, and a long time offline still makes the backup overdue. A good
//!   backup, or turning backups off, starts the count again.
//!
//! The count lives in the vault database beside the backup settings, local to this PC like them.
//! It holds two numbers and no account, file or vault data. The rule for what Home shows is in
//! `src/lib/backupHealth.ts`.

use std::{
    sync::{Condvar, Mutex},
    thread,
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::{
    ManagedState,
    activity::{self, Category},
};

/// After an unlock the backup thread waits this long before it looks, so the app's own first
/// reads of the vault go first. A backup that is due starts then.
const AFTER_UNLOCK: Duration = Duration::from_secs(3);

/// Set by an unlock, cleared by the backup thread when it wakes.
static ASKED: Mutex<bool> = Mutex::new(false);
static WAKE: Condvar = Condvar::new();

/// Called on every unlock: the backup thread looks for a due backup now, not at its next tick.
pub fn after_unlock() {
    if let Ok(mut asked) = ASKED.lock() {
        *asked = true;
        WAKE.notify_all();
    }
}

/// The backup thread's pause between looks: `tick`, or until an unlock asks and then
/// [`AFTER_UNLOCK`] more.
pub fn wait(tick: Duration) {
    wait_for(tick, AFTER_UNLOCK);
}

/// [`wait`] with the pause after an unlock given. Returns whether an unlock asked.
fn wait_for(tick: Duration, settle: Duration) -> bool {
    let Ok(asked) = ASKED.lock() else {
        thread::sleep(tick);
        return false;
    };
    let woken = match WAKE.wait_timeout_while(asked, tick, |asked| !*asked) {
        Ok((mut asked, _)) => std::mem::replace(&mut *asked, false),
        Err(_) => false,
    };
    if woken {
        thread::sleep(settle);
    }
    woken
}

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS drive_backup_health (
    id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
    failures_in_a_row INTEGER NOT NULL,
    last_attempt_at INTEGER NOT NULL)";

/// What Home and the Backups page read besides the backup's own status. Times are Unix ms.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    /// Backups that failed one after another since the last good one, not counting no network.
    pub failures_in_a_row: i64,
    /// When the last backup was tried, whatever came of it; 0 before the first.
    pub last_attempt_at: i64,
}

/// Records how one backup that started at `attempted_at` ended. Called by `drive_backup::finish`.
pub fn record(db: &Connection, attempted_at: i64, backed_up: bool, offline: bool) -> rusqlite::Result<()> {
    db.execute_batch(SCHEMA)?;
    db.execute(
        "INSERT OR IGNORE INTO drive_backup_health (id, failures_in_a_row, last_attempt_at) VALUES (1, 0, 0)",
        [],
    )?;
    let update = if backed_up {
        "UPDATE drive_backup_health SET failures_in_a_row = 0, last_attempt_at = ?1 WHERE id = 1"
    } else if offline {
        "UPDATE drive_backup_health SET last_attempt_at = ?1 WHERE id = 1"
    } else {
        "UPDATE drive_backup_health SET failures_in_a_row = MIN(failures_in_a_row + 1, 1000), last_attempt_at = ?1 WHERE id = 1"
    };
    db.execute(update, [attempted_at])?;
    Ok(())
}

/// Starts again when backups are turned off. Called by `drive_backup::turn_off_drive_backup`.
pub fn forget(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(SCHEMA)?;
    db.execute("DELETE FROM drive_backup_health", [])?;
    Ok(())
}

fn read(db: &Connection) -> rusqlite::Result<Health> {
    db.execute_batch(SCHEMA)?;
    Ok(db
        .query_row(
            "SELECT failures_in_a_row, last_attempt_at FROM drive_backup_health WHERE id = 1",
            [],
            |row| Ok(Health { failures_in_a_row: row.get(0)?, last_attempt_at: row.get(1)? }),
        )
        .optional()?
        .unwrap_or_default())
}

#[tauri::command]
pub fn drive_backup_health(state: State<'_, ManagedState>) -> Result<Health, String> {
    let mut app = state.lock().map_err(|_| "Vault state unavailable".to_owned())?;
    let vault = app.unlocked.as_mut().ok_or("Unlock the vault first")?;
    read(vault.connection()).map_err(|error| {
        activity::diagnostic(Category::Vault, "Drive backup health failed", &error);
        "Couldn't read this PC's backup settings.".to_owned()
    })
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    fn database() -> Connection {
        Connection::open_in_memory().unwrap()
    }

    #[test]
    fn nothing_is_counted_before_the_first_backup() {
        assert_eq!(read(&database()).unwrap(), Health::default());
    }

    #[test]
    fn failures_count_in_a_row_until_a_good_backup() {
        let db = database();
        for (at, count) in [(10, 1), (20, 2), (30, 3)] {
            record(&db, at, false, false).unwrap();
            assert_eq!(read(&db).unwrap(), Health { failures_in_a_row: count, last_attempt_at: at });
        }
        record(&db, 40, true, false).unwrap();
        assert_eq!(read(&db).unwrap(), Health { failures_in_a_row: 0, last_attempt_at: 40 });
    }

    #[test]
    fn no_network_neither_counts_nor_resets() {
        let db = database();
        record(&db, 10, false, false).unwrap();
        record(&db, 20, false, false).unwrap();
        record(&db, 30, false, true).unwrap();
        assert_eq!(read(&db).unwrap(), Health { failures_in_a_row: 2, last_attempt_at: 30 });
    }

    #[test]
    fn turning_backups_off_starts_again() {
        let db = database();
        for at in 1..=5 {
            record(&db, at, false, false).unwrap();
        }
        forget(&db).unwrap();
        assert_eq!(read(&db).unwrap(), Health::default());
        record(&db, 9, false, false).unwrap();
        assert_eq!(read(&db).unwrap().failures_in_a_row, 1);
    }

    #[test]
    fn the_count_stops_at_a_thousand() {
        let db = database();
        db.execute_batch(SCHEMA).unwrap();
        db.execute("INSERT INTO drive_backup_health VALUES (1, 1000, 5)", []).unwrap();
        record(&db, 6, false, false).unwrap();
        assert_eq!(read(&db).unwrap().failures_in_a_row, 1000);
    }

    #[test]
    fn an_unlock_wakes_the_backup_thread_before_its_tick() {
        // The only test that uses the shared wake, so tests running side by side can't take it.
        let started = Instant::now();
        let waiter = thread::spawn(|| wait_for(Duration::from_secs(30), Duration::from_millis(10)));
        thread::sleep(Duration::from_millis(50));
        after_unlock();
        assert!(waiter.join().unwrap(), "the unlock woke it");
        assert!(started.elapsed() < Duration::from_secs(10));
        // Asked once, woken once: the next pause runs its full tick.
        assert!(!wait_for(Duration::from_millis(20), Duration::ZERO));
    }
}
