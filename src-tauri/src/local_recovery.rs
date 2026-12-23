//! Previous passwords and recently deleted items.
//!
//! Each device records what it observes:
//! - its own edits and deletes;
//! - incoming changes from paired devices, just before they are applied.
//!
//! Previous passwords also sync, once every device in the group reads them
//! (`password_history_sync.rs`, protocol `password-history-v1`): a password replaced here, a clear
//! here and a restore wait in `local_password_history_sync` to be written. Recently deleted stays
//! on this PC.
//!
//! A restored item is a new item with a new ID, so it syncs as an ordinary new item. The deleted
//! ID keeps its tombstone everywhere. The Android app has the same rules (`PasswordHistory` and
//! `TrashedEntry` in `data/VaultDatabase.kt`). A passkey is the exception: it comes back under its
//! own credential ID, with a change that wins over its delete (`passkey_trash.rs`).
//!
//! Both tables live in the encrypted vault database, so they have the same protection as the
//! items themselves. Photos are not kept in the trash.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use uuid::Uuid;

/// Recently deleted items stay this long, then they are gone for good.
pub const TRASH_DAYS: i64 = 30;
const TRASH_MILLIS: i64 = TRASH_DAYS * 24 * 60 * 60 * 1000;
/// Previous passwords kept per login, newest first. KeePassXC keeps 10 by default.
pub const HISTORY_LIMIT: i64 = 10;

pub fn initialize(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_password_history (
            entry_id TEXT NOT NULL,
            password TEXT NOT NULL,
            replaced_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS local_password_history_entry ON local_password_history (entry_id, replaced_at);
        CREATE TABLE IF NOT EXISTS local_trash (
            id TEXT NOT NULL PRIMARY KEY,
            item_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            item_type TEXT NOT NULL,
            title TEXT NOT NULL,
            data_json TEXT NOT NULL,
            group_ids TEXT NOT NULL,
            deleted_at INTEGER NOT NULL,
            deleted_elsewhere INTEGER NOT NULL
        );",
    )?;
    // Added with `password-history-v1`: each login's last clear and whether its list waits to be
    // written. The lists this PC kept before of logins in the vault wait once, so the group gets them;
    // logins in Recently deleted or gone are left out.
    let has_sync = connection
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_password_history_sync'")?
        .exists([])?;
    if !has_sync {
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS local_password_history_sync (
                entry_id TEXT NOT NULL PRIMARY KEY,
                cleared_at INTEGER NOT NULL DEFAULT 0,
                dirty INTEGER NOT NULL DEFAULT 1
            );",
        )?;
        // A connection without the vault's tables (a test fixture) has no logins to write.
        let has_entries = connection
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_entries'")?
            .exists([])?;
        if has_entries {
            connection.execute(
                "INSERT OR IGNORE INTO local_password_history_sync (entry_id, cleared_at, dirty)
                     SELECT DISTINCT entry_id, 0, 1 FROM local_password_history WHERE entry_id IN (SELECT id FROM local_entries)",
                [],
            )?;
        }
    }
    // Added later: why an item is here. "" = deleted; [`REASON_JOIN`] = kept aside at a join.
    let has_reason = connection
        .prepare("SELECT 1 FROM pragma_table_info('local_trash') WHERE name = 'reason'")?
        .exists([])?;
    if !has_reason {
        connection.execute("ALTER TABLE local_trash ADD COLUMN reason TEXT NOT NULL DEFAULT ''", [])?;
    }
    Ok(())
}

/// A PC's version that the group already had in another version, kept aside when this PC joined
/// the group (`join_match.rs`). It stays until the person restores or deletes it.
pub const REASON_JOIN: &str = "join";

/// A version received from a paired device that had not applied when this PC learned it was
/// removed (`UnlockedVault::leave_after_removal`). The leave drops the group's key, so the change
/// could never apply later. It stays [`TRASH_DAYS`] like a deleted item, as on Android
/// (`RemovalArchive`), and the person can restore it as a new item.
pub const REASON_REMOVAL: &str = "removal";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousPassword {
    pub password: String,
    pub replaced_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedItem {
    pub id: String,
    /// The deleted item's ID: the item page's Undo finds its copy by it.
    pub item_id: String,
    /// "entry", "note" or "passkey".
    pub kind: String,
    /// The entry type ("PASSWORD", "CARD", ...), "NOTE" or "PASSKEY".
    pub item_type: String,
    /// The title; a passkey's site.
    pub title: String,
    /// A passkey's account: its display name, else its user name. Empty for other items.
    pub account: String,
    pub deleted_at: i64,
    /// Deleted on a paired device; this PC kept its copy.
    pub deleted_elsewhere: bool,
    /// When the item is deleted for good. A join copy ([`REASON_JOIN`]) never expires: 0.
    pub expires_at: i64,
    /// "" (deleted) or [`REASON_JOIN`].
    pub reason: String,
    /// It carries the lock and comes back with it (`lock_code.rs`).
    pub locked: bool,
}

/// Before an entry is written here: keeps a replaced password, stamped after the login's last clear
/// (`password_history_sync::stamp_replaced`), and it waits to be synced. A replaced PIN goes to
/// Recently deleted ([`keep_replaced_pin`]).
pub fn note_local_entry_write(connection: &Connection, id: &str, new_entry: &serde_json::Value, now: i64) -> rusqlite::Result<()> {
    keep_replaced_pin(connection, id, new_entry, now)?;
    if keep_replaced(connection, id, new_entry, |cleared_at| Some(crate::password_history_sync::stamp_replaced(now, cleared_at)))? {
        crate::password_history_sync::mark_dirty(connection, id)?;
    }
    Ok(())
}

/// Before an entry from a paired device is written: when a login's password changes, keeps the old
/// one, replaced at `now`, that change's own time, so a clear made after it on any device removes it.
/// It is kept only after the login's clear and not too far ahead of this clock
/// (`password_history_sync::keeps_received`). Returns true when a password was kept.
pub fn note_entry_write(connection: &Connection, id: &str, new_entry: &serde_json::Value, now: i64) -> rusqlite::Result<bool> {
    let clock = crate::password_history_sync::now_millis();
    keep_replaced(connection, id, new_entry, |cleared_at| {
        crate::password_history_sync::keeps_received(now, cleared_at, clock).then_some(now)
    })
}

/// When a PIN is replaced here, keeps the old one in this PC's Recently deleted, as "<name> (old)", for
/// [`TRASH_DAYS`]. PINs have no history of their own, and a mistyped new one would otherwise lose the old.
fn keep_replaced_pin(connection: &Connection, id: &str, new_entry: &serde_json::Value, now: i64) -> rusqlite::Result<()> {
    if new_entry["type"] != crate::item_types::PIN {
        return Ok(());
    }
    initialize(connection)?;
    let old: Option<String> = connection
        .query_row("SELECT data_json FROM local_entries WHERE id = ?1 AND type = 'PIN'", [id], |row| row.get(0))
        .optional()?;
    let old = old.map(zeroize::Zeroizing::new);
    let Some(old) = old.and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok()) else {
        return Ok(());
    };
    let replaced = old["secondaryValue"].as_str().is_some_and(|pin| !pin.is_empty() && new_entry["secondaryValue"] != pin);
    if !replaced {
        return Ok(());
    }
    insert_old_pin(connection, id, old, now)
}

/// A conflict over PIN `id` was settled for the other side: the PIN that wasn't chosen (`lost`) goes to this PC's
/// Recently deleted, like one replaced here. The review names no values, so the person chose without seeing them,
/// and no other device keeps it. `kept`: the chosen PIN, `None` when the delete was chosen; the copy that delete
/// left here is enough when it holds the same PIN.
pub fn keep_lost_pin(connection: &Connection, id: &str, lost: serde_json::Value, kept: Option<&str>, now: i64) -> rusqlite::Result<()> {
    let value = lost["secondaryValue"].as_str().unwrap_or_default();
    if lost["type"] != crate::item_types::PIN || value.is_empty() || kept == Some(value) {
        return Ok(());
    }
    initialize(connection)?;
    let here: bool = kept.is_none()
        && connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM local_trash WHERE item_id = ?1 AND item_type = 'PIN'
                 AND CASE WHEN json_valid(data_json) THEN json_extract(data_json, '$.secondaryValue') = ?2 ELSE 0 END)",
            params![id, value],
            |row| row.get(0),
        )?;
    if here { Ok(()) } else { insert_old_pin(connection, id, lost, now) }
}

/// Adds PIN `old` to Recently deleted as "<name> (old)", cut so that the whole name can be saved again (as on
/// Android, `PinRules.oldName`).
fn insert_old_pin(connection: &Connection, id: &str, mut old: serde_json::Value, now: i64) -> rusqlite::Result<()> {
    const OLD: &str = " (old)";
    let name = old["title"].as_str().unwrap_or_default().trim();
    let name: String = name.chars().take(crate::pins::pin_grant::NAME_MAX - OLD.len()).collect();
    let title = format!("{}{OLD}", name.trim_end());
    old["title"] = title.as_str().into();
    let data = zeroize::Zeroizing::new(old.to_string());
    if let serde_json::Value::String(pin) = &mut old["secondaryValue"] {
        zeroize::Zeroize::zeroize(pin);
    }
    connection.execute(
        "INSERT INTO local_trash (id, item_id, kind, item_type, title, data_json, group_ids, deleted_at, deleted_elsewhere)
         VALUES (?1, ?2, 'entry', ?3, ?4, ?5, '[]', ?6, 0)",
        params![Uuid::new_v4().to_string(), id, crate::item_types::PIN, title, data.as_str(), now],
    )?;
    Ok(())
}

/// The copies of PINs in Recently deleted follow the cards and logins that got a new ID, as the saved PINs do
/// (`pins::move_links`, a join): `moved` maps the old IDs to the new ones. All in one pass, so an ID that is one
/// item's old and another's new is followed once. This PC only: Recently deleted never syncs.
pub fn move_trashed_pin_links(connection: &Connection, moved: &std::collections::HashMap<String, String>) -> rusqlite::Result<()> {
    initialize(connection)?;
    let linked: Vec<(String, String)> = connection
        .prepare(
            "SELECT id, CASE WHEN json_valid(data_json) THEN CAST(json_extract(data_json, '$.tertiaryValue') AS TEXT) END
             FROM local_trash WHERE item_type = 'PIN'",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get::<_, Option<String>>(1)?.unwrap_or_default())))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, from) in linked {
        if let Some(to) = moved.get(&from).filter(|to| **to != from) {
            connection.execute("UPDATE local_trash SET data_json = json_set(data_json, '$.tertiaryValue', ?2) WHERE id = ?1", params![id, to])?;
        }
    }
    Ok(())
}

/// When a login's password changes, keeps the old one at the time `at` gives for the login's last clear
/// (`None`: not kept). Returns true when a password was kept.
fn keep_replaced(
    connection: &Connection,
    id: &str,
    new_entry: &serde_json::Value,
    at: impl FnOnce(i64) -> Option<i64>,
) -> rusqlite::Result<bool> {
    // A connection that skipped the vault's setup (an older vault mid-sync, a test fixture) must
    // never fail a sync because of this local extra.
    initialize(connection)?;
    let old: Option<String> = connection
        .query_row("SELECT data_json FROM local_entries WHERE id = ?1", [id], |row| row.get(0))
        .optional()?;
    let Some(old) = old.and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok()) else {
        return Ok(false);
    };
    let old_password = old["secondaryValue"].as_str().unwrap_or_default();
    let new_password = new_entry["secondaryValue"].as_str().unwrap_or_default();
    if old["type"] != "PASSWORD" || old_password.is_empty() || old_password == new_password {
        return Ok(false);
    }
    let cleared_at: i64 = connection
        .query_row("SELECT cleared_at FROM local_password_history_sync WHERE entry_id = ?1", [id], |row| row.get(0))
        .optional()?
        .unwrap_or(0);
    let Some(at) = at(cleared_at) else { return Ok(false) };
    connection.execute(
        "INSERT INTO local_password_history (entry_id, password, replaced_at) VALUES (?1, ?2, ?3)",
        params![id, old_password, at],
    )?;
    connection.execute(
        "DELETE FROM local_password_history WHERE entry_id = ?1 AND rowid NOT IN (
             SELECT rowid FROM local_password_history WHERE entry_id = ?1
             ORDER BY replaced_at DESC, rowid DESC LIMIT ?2)",
        params![id, HISTORY_LIMIT],
    )?;
    Ok(true)
}

/// Before an entry or a note is deleted: keeps a copy in the trash. Does nothing when the item
/// is not here (a delete for an item this PC never had).
pub fn keep_deleted(connection: &Connection, id: &str, now: i64, elsewhere: bool) -> rusqlite::Result<()> {
    initialize(connection)?;
    let group_ids: Vec<String> = connection
        .prepare("SELECT group_id FROM entry_groups WHERE entry_id = ?1 ORDER BY group_id")?
        .query_map([id], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let groups = serde_json::to_string(&group_ids).unwrap_or_else(|_| "[]".to_owned());
    let entry: Option<(String, String)> = connection
        .query_row("SELECT type, data_json FROM local_entries WHERE id = ?1", [id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let (kind, item_type, title, data) = if let Some((item_type, data)) = entry {
        // unknown-types-v1: an item of a type this version doesn't read was never shown here; its delete leaves no copy.
        if crate::item_types::is_set_aside(&item_type) {
            return Ok(());
        }
        let title = serde_json::from_str::<serde_json::Value>(&data).ok()
            .and_then(|value| value["title"].as_str().map(str::to_owned))
            .unwrap_or_default();
        ("entry", item_type, title, data)
    } else {
        let note: Option<(String, String, Option<String>)> = connection
            .query_row(
                "SELECT n.title, n.body, CASE WHEN json_valid(d.data_json) THEN CAST(json_extract(d.data_json, '$.network') AS TEXT) END
                 FROM local_notes n LEFT JOIN local_note_details d ON d.id = n.id WHERE n.id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((title, body, mark)) = note else { return Ok(()) };
        let data = crate::vault::locked_items::trashed_note(&title, &body, mark.as_deref()).to_string();
        ("note", "NOTE".to_owned(), title, data)
    };
    connection.execute(
        "INSERT INTO local_trash (id, item_id, kind, item_type, title, data_json, group_ids, deleted_at, deleted_elsewhere)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![Uuid::new_v4().to_string(), id, kind, item_type, title, data, groups, now, elsewhere],
    )?;
    Ok(())
}

/// Keeps this PC's version of an item that the group holds in another version (a join). The
/// person compares it with the group's version and restores it (as a new item) or deletes it.
#[allow(clippy::too_many_arguments)]
pub fn keep_join_copy(
    connection: &Connection,
    item_id: &str,
    kind: &str,
    item_type: &str,
    title: &str,
    data: &serde_json::Value,
    group_ids: &[String],
    now: i64,
) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute(
        "INSERT INTO local_trash (id, item_id, kind, item_type, title, data_json, group_ids, deleted_at, deleted_elsewhere, reason)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
        params![Uuid::new_v4().to_string(), item_id, kind, item_type, title, data.to_string(),
            serde_json::to_string(group_ids).unwrap_or_else(|_| "[]".to_owned()), now, REASON_JOIN],
    )?;
    Ok(())
}

/// Keeps a version that could not apply before this PC left after a removal ([`REASON_REMOVAL`]).
/// `trash_id` comes from the change, so a retried leave adds no second copy. True when it added one.
#[allow(clippy::too_many_arguments)]
pub fn keep_removal_copy(
    connection: &Connection,
    trash_id: &str,
    item_id: &str,
    kind: &str,
    item_type: &str,
    title: &str,
    data: &serde_json::Value,
    group_ids: &[String],
    now: i64,
) -> rusqlite::Result<bool> {
    initialize(connection)?;
    Ok(connection.execute(
        "INSERT OR IGNORE INTO local_trash (id, item_id, kind, item_type, title, data_json, group_ids, deleted_at, deleted_elsewhere, reason)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
        params![trash_id, item_id, kind, item_type, title, data.to_string(),
            serde_json::to_string(group_ids).unwrap_or_else(|_| "[]".to_owned()), now, REASON_REMOVAL],
    )? == 1)
}

/// Removes trash older than [`TRASH_DAYS`], and the previous passwords of logins that are gone.
/// Join copies stay: nobody chose to delete them. Removal copies go after [`TRASH_DAYS`].
pub fn purge(connection: &Connection, now: i64) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute("DELETE FROM local_trash WHERE deleted_at < ?1 AND reason IN ('', ?2)",
        params![now - TRASH_MILLIS, REASON_REMOVAL])?;
    forget_gone(connection)
}

/// The previous passwords of logins that are gone (deleted for good). A login with passwords here, or
/// with a change that waits, keeps only its clear (`password_history_sync::stamp_clear`), which waits:
/// the next flush writes it with an empty list, so paired devices drop its passwords too, and then
/// forgets the login. Notes of a login with nothing to clear go now.
fn forget_gone(connection: &Connection) -> rusqlite::Result<()> {
    let gone: Vec<String> = connection
        .prepare(
            "SELECT entry_id FROM local_password_history WHERE entry_id NOT IN (SELECT id FROM local_entries)
                 AND entry_id NOT IN (SELECT item_id FROM local_trash)
             UNION SELECT entry_id FROM local_password_history_sync WHERE entry_id NOT IN (SELECT id FROM local_entries)
                 AND entry_id NOT IN (SELECT item_id FROM local_trash)",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for entry_id in gone {
        let passwords = previous_passwords(connection, &entry_id)?;
        let state: Option<(i64, bool)> = connection
            .query_row("SELECT cleared_at, dirty FROM local_password_history_sync WHERE entry_id = ?1", [&entry_id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        if !passwords.is_empty() {
            let cleared_at = crate::password_history_sync::stamp_clear(state.map_or(0, |(at, _)| at), &passwords);
            connection.execute("DELETE FROM local_password_history WHERE entry_id = ?1", [&entry_id])?;
            connection.execute(
                "INSERT INTO local_password_history_sync (entry_id, cleared_at, dirty) VALUES (?1, ?2, 1)
                 ON CONFLICT(entry_id) DO UPDATE SET cleared_at = excluded.cleared_at, dirty = 1",
                params![entry_id, cleared_at],
            )?;
        } else if state.is_some_and(|(_, dirty)| !dirty) {
            connection.execute("DELETE FROM local_password_history_sync WHERE entry_id = ?1", [&entry_id])?;
        }
    }
    Ok(())
}

pub fn previous_passwords(connection: &Connection, entry_id: &str) -> rusqlite::Result<Vec<PreviousPassword>> {
    connection
        .prepare(
            "SELECT password, replaced_at FROM local_password_history WHERE entry_id = ?1
             ORDER BY replaced_at DESC, rowid DESC",
        )?
        .query_map([entry_id], |row| Ok(PreviousPassword { password: row.get(0)?, replaced_at: row.get(1)? }))?
        .collect()
}

/// Clears a login's previous passwords, at the newest of them (`password_history_sync::stamp_clear`).
/// The clear waits to be synced: a paired device drops every password replaced at or before it, also
/// one it has not sent yet, and keeps one replaced later.
pub fn clear_previous_passwords(connection: &Connection, entry_id: &str) -> rusqlite::Result<()> {
    initialize(connection)?;
    let cleared_at = crate::password_history_sync::stamp_clear(
        crate::password_history_sync::local(connection, entry_id)?.cleared_at,
        &previous_passwords(connection, entry_id)?,
    );
    connection.execute("DELETE FROM local_password_history WHERE entry_id = ?1", [entry_id])?;
    connection.execute(
        "INSERT INTO local_password_history_sync (entry_id, cleared_at, dirty) VALUES (?1, ?2, 1)
         ON CONFLICT(entry_id) DO UPDATE SET cleared_at = max(cleared_at, excluded.cleared_at), dirty = 1",
        params![entry_id, cleared_at],
    )?;
    Ok(())
}

pub fn trashed_items(connection: &Connection) -> rusqlite::Result<Vec<TrashedItem>> {
    connection
        .prepare(
            "SELECT id, kind, item_type, title, deleted_at, deleted_elsewhere, item_id, reason,
                 CASE WHEN kind = 'passkey' AND json_valid(data_json) THEN COALESCE(
                     NULLIF(CAST(json_extract(data_json, '$.displayName') AS TEXT), ''),
                     CAST(json_extract(data_json, '$.username') AS TEXT), '') ELSE '' END
             FROM local_trash ORDER BY deleted_at DESC, rowid DESC",
        )?
        .query_map([], |row| {
            let deleted_at: i64 = row.get(4)?;
            let reason: String = row.get(7)?;
            Ok(TrashedItem {
                id: row.get(0)?,
                kind: row.get(1)?,
                item_type: row.get(2)?,
                title: row.get(3)?,
                deleted_at,
                deleted_elsewhere: row.get(5)?,
                item_id: row.get(6)?,
                account: row.get(8)?,
                expires_at: if reason == REASON_JOIN { 0 } else { deleted_at + TRASH_MILLIS },
                reason,
                // Read with its data where a window gets the list (`UnlockedVault::cover_trash`).
                locked: false,
            })
        })?
        .collect::<rusqlite::Result<Vec<TrashedItem>>>()
        // unknown-types-v1: a copy of an item of a type this version doesn't read isn't shown.
        .map(|items| items.into_iter().filter(|item| item.kind != "entry" || !crate::item_types::is_set_aside(&item.item_type)).collect())
}

/// A trashed item, as stored: (item ID, kind, data JSON, folder IDs).
pub fn trashed(connection: &Connection, id: &str) -> rusqlite::Result<Option<(String, String, serde_json::Value, Vec<String>)>> {
    connection
        .query_row("SELECT item_id, kind, data_json, group_ids FROM local_trash WHERE id = ?1", [id], |row| {
            let data: String = row.get(2)?;
            let groups: String = row.get(3)?;
            Ok((
                row.get(0)?,
                row.get(1)?,
                serde_json::from_str(&data).unwrap_or(serde_json::Value::Null),
                serde_json::from_str(&groups).unwrap_or_default(),
            ))
        })
        .optional()
}

/// After a restore or a match at a join: the new item keeps the old item's previous passwords,
/// merged with its own, and the list waits to be synced.
pub fn move_history(connection: &Connection, from: &str, to: &str) -> rusqlite::Result<()> {
    use crate::password_history_sync as sync;
    initialize(connection)?;
    let moved = sync::local(connection, from)?;
    let merged = sync::merge(&sync::local(connection, to)?, &moved);
    connection.execute("DELETE FROM local_password_history WHERE entry_id = ?1", [from])?;
    connection.execute("DELETE FROM local_password_history_sync WHERE entry_id = ?1", [from])?;
    if !moved.passwords.is_empty() {
        sync::store_local(connection, to, &merged, Some(true))?;
    }
    Ok(())
}

/// Deletes one trashed item for good, with its previous passwords.
pub fn forget(connection: &Connection, id: &str) -> rusqlite::Result<bool> {
    let item_id: Option<String> = connection
        .query_row("SELECT item_id FROM local_trash WHERE id = ?1", [id], |row| row.get(0))
        .optional()?;
    if item_id.is_none() {
        return Ok(false);
    }
    connection.execute("DELETE FROM local_trash WHERE id = ?1", [id])?;
    initialize(connection)?;
    forget_gone(connection)?;
    Ok(true)
}

pub fn empty(connection: &Connection) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute("DELETE FROM local_trash", [])?;
    forget_gone(connection)
}
