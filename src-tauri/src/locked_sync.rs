//! "Keep syncing while Nuvori is locked" (off by default), the Windows counterpart of Android
//! `LockedSyncStore`. Security trade-off and limits: `docs/locked-sync.md`.
//!
//! When the vault locks with the setting on, [build] copies what a Wi-Fi session needs into a
//! separate database, the transport copy (`locked-sync.db`):
//! - the group's epoch-1 transport secret and the random transport secrets of rotated epochs
//!   (never a content key: `sync_group_state.content_key` and `sync_epoch_keys.content_key` stay
//!   in the vault),
//! - the signed membership history, member names, the "Mark as lost" freeze, sealed key packages
//!   and key statements,
//! - the change chain heads and the changes a paired device may still need (payloads stay
//!   encrypted with the group's content keys), with their received and applied marks,
//! - what this PC knows about each paired device (progress, address, features, last contact).
//!
//! The copy is a SQLCipher database with its own random key. That key is kept on disk only
//! sealed with Windows DPAPI for the current Windows user ([KEY_FILE]), and in memory only while
//! the database is opened. The vault's own key is never needed while locked.
//!
//! While the vault is locked a session reads and writes the copy (`lan_sync::Store::Locked`):
//! received changes are checked (signature, chain, membership) and kept there, still encrypted,
//! marked in `locked_received`; changes already written are sent; nothing is decrypted or
//! applied. On unlock `lan_sync::merge_locked` checks and stores those changes in the vault, where
//! they apply as usual, and the copy is deleted ([clear]). It is made again at the next lock. A
//! copy whose merge fails is kept and tried again at each unlock ([keep]). The vault never trusts
//! the copy's schema: fixed tables, the vault's own columns, no SQL text from the copy ([copy_rows]).

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::Path,
};

use rusqlite::{Connection, OpenFlags, OptionalExtension, params, params_from_iter, types::Value};
use zeroize::Zeroizing;

pub(crate) const DATABASE_FILE: &str = "locked-sync.db";
/// The transport copy's random database key, sealed with DPAPI for the current Windows user.
pub(crate) const KEY_FILE: &str = "locked-sync.key";
/// Every file of the transport copy, for [clear].
pub(crate) const FILES: [&str; 5] =
    [DATABASE_FILE, "locked-sync.db-journal", "locked-sync.db-wal", "locked-sync.db-shm", KEY_FILE];
/// A copy whose merge failed at unlock is kept as `locked-sync-kept-<slot>.db` (and `.key`), oldest
/// first, and tried again at each unlock ([keep], [kept]). At most this many are kept.
pub(crate) const MAX_KEPT: usize = 3;
const KEPT_STEM: &str = "locked-sync-kept-";
const DPAPI_ENTROPY: &[u8] = b"nuvori-locked-sync-v1";
const DPAPI_DESCRIPTION: &str = "Nuvori sync keys while locked";

/// What a locked PC keeps before it asks to be unlocked, as Android `LockedSyncStore.queue`.
pub(crate) const MAX_QUEUED: i64 = 2048;
pub(crate) const MAX_QUEUED_BYTES: i64 = 32 * 1024 * 1024;
pub(crate) const QUEUE_FULL: &str = "Unlock Nuvori on this PC to receive more changes.";

const SETTING_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS local_locked_sync (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)))";

/// Tables only the transport copy has.
const MIRROR_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS locked_group (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        vault_id TEXT NOT NULL,
        local_device_id TEXT NOT NULL,
        transport_secret BLOB NOT NULL CHECK (length(transport_secret) = 32),
        built_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS locked_epoch_secrets (
        vault_id TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        transport_secret BLOB NOT NULL CHECK (length(transport_secret) = 32),
        PRIMARY KEY (vault_id, epoch));
    CREATE TABLE IF NOT EXISTS locked_received (
        mutation_id TEXT NOT NULL PRIMARY KEY,
        bytes INTEGER NOT NULL)";

/// Copied with every row of the group (no secrets in them).
const WHOLE_TABLES: [&str; 12] = [
    "sync_membership_events", "sync_memberships", "sync_lost_manager", "sync_device_heads",
    "sync_peer_acknowledgements", "sync_peer_progress", "sync_peer_endpoints", "sync_exchange_state",
    "sync_peer_features", "sync_key_packages", "sync_key_statements", "local_peer_seen",
];
/// Marks of single changes, copied with the changes they mark.
const MARK_TABLES: [&str; 3] = ["sync_received_operations", "sync_applied_operations", "sync_needs_update_operations"];
/// What a locked session learns about paired devices, written back to the vault on unlock.
const PEER_TABLES: [&str; 4] = ["sync_peer_acknowledgements", "sync_peer_progress", "sync_peer_endpoints", "sync_peer_features"];

/// "Keep syncing while Nuvori is locked", a setting of this PC kept in the vault. Off unless turned on.
pub(crate) fn enabled(db: &Connection) -> bool {
    db.execute_batch(SETTING_SCHEMA).ok().and_then(|()| db
        .query_row("SELECT enabled FROM local_locked_sync WHERE id = 1", [], |row| row.get::<_, bool>(0))
        .optional().ok().flatten()).unwrap_or(false)
}

pub(crate) fn set_enabled(db: &Connection, enabled: bool) -> rusqlite::Result<()> {
    db.execute_batch(SETTING_SCHEMA)?;
    db.execute("INSERT INTO local_locked_sync (id, enabled) VALUES (1, ?1)
        ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled", [enabled])?;
    Ok(())
}

/// The five file names of a copy whose database is `<stem>.db` and whose sealed key is `<stem>.key`.
fn stem_files(stem: &str) -> [String; 5] {
    [".db", ".db-journal", ".db-wal", ".db-shm", ".key"].map(|suffix| format!("{stem}{suffix}"))
}

fn kept_stem(slot: usize) -> String { format!("{KEPT_STEM}{slot}") }

/// Every file of the transport copy and of kept copies, for the vault's reset.
pub(crate) fn all_files() -> Vec<String> {
    FILES.iter().map(|name| (*name).to_owned())
        .chain((1..=MAX_KEPT).flat_map(|slot| stem_files(&kept_stem(slot)))).collect()
}

fn remove_files(directory: &Path, names: impl IntoIterator<Item = impl AsRef<str>>) -> io::Result<()> {
    for name in names {
        match fs::remove_file(directory.join(name.as_ref())) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// Deletes the transport copy. The caller closes it first (Windows can't delete an open file).
/// Kept copies stay ([clear_all]).
pub(crate) fn clear(directory: &Path) -> io::Result<()> {
    remove_files(directory, FILES)
}

/// Deletes the transport copy and every kept copy: the setting turned off, or no vault.
pub(crate) fn clear_all(directory: &Path) -> io::Result<()> {
    clear(directory)?;
    remove_files(directory, (1..=MAX_KEPT).flat_map(|slot| stem_files(&kept_stem(slot))))
}

fn stem_exists(directory: &Path, stem: &str) -> bool {
    directory.join(format!("{stem}.key")).is_file() && directory.join(format!("{stem}.db")).is_file()
}

pub(crate) fn exists(directory: &Path) -> bool {
    stem_exists(directory, "locked-sync")
}

/// The slots of kept copies, oldest first.
pub(crate) fn kept(directory: &Path) -> Vec<usize> {
    (1..=MAX_KEPT).filter(|slot| stem_exists(directory, &kept_stem(*slot))).collect()
}

/// Keeps the closed transport copy, whose merge failed at unlock, to try it again at the next
/// unlock: a device may have cleaned up history this PC acknowledged while locked, and could not
/// send it again. When [MAX_KEPT] copies are already kept, the oldest goes. Returns whether one went.
pub(crate) fn keep(directory: &Path) -> io::Result<bool> {
    if !exists(directory) {
        clear(directory)?;
        return Ok(false);
    }
    let mut slots = kept(directory);
    let mut dropped = false;
    if slots.len() >= MAX_KEPT {
        remove_files(directory, stem_files(&kept_stem(slots.remove(0))))?;
        dropped = true;
    }
    // Keep the slots in order, then add this copy after them.
    let mut next = 1;
    for slot in slots {
        if slot != next { move_files(directory, &kept_stem(slot), &kept_stem(next))?; }
        next += 1;
    }
    move_files(directory, "locked-sync", &kept_stem(next))?;
    Ok(dropped)
}

/// Renames every file of the copy `from` to `to`, the sealed key last (a copy without its key is
/// never opened).
fn move_files(directory: &Path, from: &str, to: &str) -> io::Result<()> {
    remove_files(directory, stem_files(to))?;
    for (from, to) in stem_files(from).iter().zip(stem_files(to).iter()) {
        match fs::rename(directory.join(from), directory.join(to)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// Opens the kept copy in `slot` to merge it again. One that can't be opened is deleted.
pub(crate) fn open_kept(directory: &Path, slot: usize) -> Result<LockedSync, String> {
    let stem = kept_stem(slot);
    let opened = open_stem(directory, &stem);
    if opened.is_err() { let _ = remove_files(directory, stem_files(&stem)); }
    opened
}

/// Deletes the kept copy in `slot` once it merged. The caller closes it first.
pub(crate) fn clear_kept(directory: &Path, slot: usize) -> io::Result<()> {
    remove_files(directory, stem_files(&kept_stem(slot)))
}

/// The open transport copy, held by the app while the vault is locked.
pub(crate) struct LockedSync {
    connection: Connection,
    vault_id: String,
}

impl LockedSync {
    pub(crate) fn connection(&mut self) -> &mut Connection { &mut self.connection }
    pub(crate) fn db(&self) -> &Connection { &self.connection }
    pub(crate) fn vault_id(&self) -> &str { &self.vault_id }

    /// The group's epoch-1 transport secret, read for one session.
    pub(crate) fn group_secret(&self) -> rusqlite::Result<Zeroizing<Vec<u8>>> {
        self.connection.query_row("SELECT transport_secret FROM locked_group WHERE id = 1", [], |row| row.get(0))
            .map(Zeroizing::new)
    }

    /// The paired device's address saved on the Sync page, and whether automatic Wi-Fi sync is on.
    pub(crate) fn configuration(&self) -> (String, bool) {
        self.connection.query_row("SELECT phone_address, automatic FROM sync_exchange_state WHERE vault_id = ?1",
            [&self.vault_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional().ok().flatten().unwrap_or_else(|| (String::new(), true))
    }
}

/// The random transport secrets of rotated epochs that the copy holds.
pub(crate) fn random_secrets(db: &Connection, vault_id: &str) -> rusqlite::Result<BTreeMap<u64, Zeroizing<[u8; 32]>>> {
    let rows: Vec<(i64, Vec<u8>)> = db
        .prepare("SELECT epoch, transport_secret FROM locked_epoch_secrets WHERE vault_id = ?1")?
        .query_map([vault_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows.into_iter().filter_map(|(epoch, secret)| {
        let secret = Zeroizing::new(secret);
        let secret = <[u8; 32]>::try_from(&secret[..]).ok().map(Zeroizing::new)?;
        Some((u64::try_from(epoch).ok()?, secret))
    }).collect())
}

/// Keeps the transport secret of a rotated epoch, opened from this PC's sealed package while
/// locked. Its content key needs the vault's epoch-1 key, so it is made only after unlock.
pub(crate) fn store_secret(db: &Connection, vault_id: &str, epoch: u64, secret: &[u8; 32]) -> rusqlite::Result<()> {
    db.execute("INSERT OR IGNORE INTO locked_epoch_secrets (vault_id, epoch, transport_secret) VALUES (?1, ?2, ?3)",
        params![vault_id, i64::try_from(epoch).unwrap_or(i64::MAX), &secret[..]])?;
    Ok(())
}

/// Whether one more received change of `bytes` fits before the PC must be unlocked.
pub(crate) fn queue_room(db: &Connection, bytes: usize) -> rusqlite::Result<bool> {
    let (count, total): (i64, i64) = db.query_row(
        "SELECT count(*), coalesce(sum(bytes), 0) FROM locked_received", [], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(count < MAX_QUEUED && total.saturating_add(i64::try_from(bytes).unwrap_or(i64::MAX)) <= MAX_QUEUED_BYTES)
}

/// Marks a change received while locked: it is stored in the vault on unlock.
pub(crate) fn note_queued(db: &Connection, mutation_id: &str, bytes: usize) -> rusqlite::Result<()> {
    db.execute("INSERT OR IGNORE INTO locked_received (mutation_id, bytes) VALUES (?1, ?2)",
        params![mutation_id, i64::try_from(bytes).unwrap_or(i64::MAX)])?;
    Ok(())
}

pub(crate) fn queued(db: &Connection) -> usize {
    db.query_row("SELECT count(*) FROM locked_received", [], |row| row.get::<_, i64>(0))
        .map_or(0, |count| usize::try_from(count).unwrap_or(0))
}

/// Per author, how many of the newest changes the copy keeps at most for paired devices that are
/// behind, or never reported what they have. The copy is made while the app waits (at lock and
/// sleep), so it never takes a long history. Devices further behind get the rest after unlock.
pub(crate) const MAX_COPIED_PER_DEVICE: i64 = 2048;

/// Per author, the first sequence the copy keeps: what every active paired device acknowledged,
/// but never more than [MAX_COPIED_PER_DEVICE] below the chain head, never above the head (the
/// copy's chain check reads it), and never above the change before the first one still waiting to
/// apply (progress reports read it). A device that never reported counts as having nothing. Below
/// the floor the copy holds a gap on purpose, as after history cleanup: a session sends only the
/// run without gaps after what a device has, so a device further behind gets nothing of that
/// author until this PC is unlocked.
pub(crate) fn copy_floors(vault: &Connection, vault_id: &str, local_device_id: &str,
    active_peers: &BTreeSet<String>) -> rusqlite::Result<BTreeMap<String, i64>> {
    let heads: Vec<(String, i64)> = vault
        .prepare("SELECT device_id, sequence FROM sync_device_heads WHERE vault_id = ?1")?
        .query_map([vault_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut floors = BTreeMap::new();
    for (author, head) in heads {
        let mut floor = head;
        for peer in active_peers.iter().filter(|peer| *peer != local_device_id) {
            let acknowledged: i64 = vault.query_row(
                "SELECT sequence FROM sync_peer_acknowledgements WHERE vault_id = ?1 AND peer_device_id = ?2 AND source_device_id = ?3",
                params![vault_id, peer, author], |row| row.get(0)).optional()?.unwrap_or(0);
            floor = floor.min(acknowledged);
        }
        floor = floor.max(head - MAX_COPIED_PER_DEVICE);
        let waiting: Option<i64> = vault.query_row(
            "SELECT min(o.sequence) FROM sync_received_operations r JOIN sync_operations o ON o.mutation_id = r.mutation_id
             WHERE o.vault_id = ?1 AND o.device_id = ?2
               AND NOT EXISTS (SELECT 1 FROM sync_applied_operations a WHERE a.mutation_id = r.mutation_id)",
            params![vault_id, author], |row| row.get(0))?;
        if let Some(first) = waiting { floor = floor.min(first - 1); }
        floors.insert(author, floor.max(0));
    }
    Ok(floors)
}

/// Makes the transport copy from the unlocked vault `vault`, replacing any earlier one. Reads
/// the group's transport secrets, never its content keys. `active_peers`: the other active members.
pub(crate) fn build(directory: &Path, vault: &Connection, local_device_id: &str,
    active_peers: &BTreeSet<String>) -> Result<LockedSync, String> {
    clear(directory).map_err(|error| format!("Could not replace the earlier sync copy: {error}"))?;
    let result = build_files(directory, vault, local_device_id, active_peers);
    if result.is_err() { let _ = clear(directory); }
    result
}

fn build_files(directory: &Path, vault: &Connection, local_device_id: &str,
    active_peers: &BTreeSet<String>) -> Result<LockedSync, String> {
    let fail = |error: rusqlite::Error| format!("Could not make the sync copy: {error}");
    let (vault_id, secret): (String, Vec<u8>) = vault
        .query_row("SELECT vault_id, transport_secret FROM sync_group_state", [], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(fail)?;
    let secret = Zeroizing::new(secret);
    let epochs: Vec<(i64, Vec<u8>)> = if table_exists(vault, "sync_epoch_keys").map_err(fail)? {
        vault.prepare("SELECT epoch, transport_secret FROM sync_epoch_keys WHERE vault_id = ?1").map_err(fail)?
            .query_map([&vault_id], |row| Ok((row.get(0)?, row.get(1)?))).map_err(fail)?
            .collect::<rusqlite::Result<_>>().map_err(fail)?
    } else { Vec::new() };
    let epochs: Vec<(i64, Zeroizing<Vec<u8>>)> = epochs.into_iter().map(|(epoch, secret)| (epoch, Zeroizing::new(secret))).collect();
    let floors = copy_floors(vault, &vault_id, local_device_id, active_peers).map_err(fail)?;

    let key = new_key()?;
    let mut mirror = open_database(&directory.join(DATABASE_FILE), &key, true).map_err(fail)?;
    let tx = mirror.transaction().map_err(fail)?;
    tx.execute_batch(MIRROR_SCHEMA).map_err(fail)?;
    tx.execute("INSERT INTO locked_group (id, vault_id, local_device_id, transport_secret, built_at) VALUES (1, ?1, ?2, ?3, ?4)",
        params![vault_id, local_device_id, &secret[..], now_millis()]).map_err(fail)?;
    for (epoch, secret) in &epochs {
        tx.execute("INSERT INTO locked_epoch_secrets (vault_id, epoch, transport_secret) VALUES (?1, ?2, ?3)",
            params![vault_id, epoch, &secret[..]]).map_err(fail)?;
    }
    for table in WHOLE_TABLES {
        if !ensure_table(vault, &tx, table).map_err(fail)? { continue; }
        let filtered = columns(vault, table).map_err(fail)?.iter().any(|column| column == "vault_id");
        let (filter, args) = if filtered { ("vault_id = ?1", vec![Value::Text(vault_id.clone())]) } else { ("1", Vec::new()) };
        copy_rows(vault, &tx, Trusted::From, table, filter, &args).map_err(fail)?;
    }
    ensure_table(vault, &tx, "sync_operations").map_err(fail)?;
    let marks: Vec<&str> = MARK_TABLES.into_iter()
        .filter_map(|table| ensure_table(vault, &tx, table).map(|present| present.then_some(table)).transpose())
        .collect::<rusqlite::Result<_>>().map_err(fail)?;
    for (author, floor) in &floors {
        let args = [Value::Text(vault_id.clone()), Value::Text(author.clone()), Value::Integer(*floor)];
        copy_rows(vault, &tx, Trusted::From, "sync_operations", "vault_id = ?1 AND device_id = ?2 AND sequence >= ?3", &args).map_err(fail)?;
        for table in &marks {
            copy_rows(vault, &tx, Trusted::From, table, "mutation_id IN (SELECT mutation_id FROM sync_operations
                WHERE vault_id = ?1 AND device_id = ?2 AND sequence >= ?3)", &args).map_err(fail)?;
        }
    }
    tx.commit().map_err(fail)?;
    // The key file goes last: a copy without it is never opened ([open]).
    let sealed = seal_key(&key)?;
    write_atomically(&directory.join(KEY_FILE), &sealed).map_err(|error| format!("Could not save the sync copy: {error}"))?;
    Ok(LockedSync { connection: mirror, vault_id })
}

/// Opens the transport copy a locked vault left, for example after Windows restarted. `None`
/// when there is none. A copy that can't be opened (another Windows user, a damaged file) is
/// deleted: devices send what this PC lacks again once it reports less.
pub(crate) fn open(directory: &Path) -> Result<Option<LockedSync>, String> {
    if !exists(directory) {
        let _ = clear(directory);
        return Ok(None);
    }
    match open_stem(directory, "locked-sync") {
        Ok(copy) => Ok(Some(copy)),
        Err(error) => {
            let _ = clear(directory);
            Err(error)
        }
    }
}

fn open_stem(directory: &Path, stem: &str) -> Result<LockedSync, String> {
    let sealed = fs::read(directory.join(format!("{stem}.key"))).map_err(|error| error.to_string())?;
    let key = open_key(&sealed)?;
    let connection = open_database(&directory.join(format!("{stem}.db")), &key, false).map_err(|error| error.to_string())?;
    let vault_id = connection
        .query_row("SELECT vault_id FROM locked_group WHERE id = 1", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    Ok(LockedSync { connection, vault_id })
}

/// Writes back what the locked sessions learned about paired devices (progress, acknowledgements,
/// addresses, features, last contact, the last complete exchange). Received changes and the
/// membership history are checked and stored by `lan_sync::merge_locked` instead. `kept`: a copy
/// kept from an earlier unlock ([keep]), whose progress, addresses and features the vault has
/// since learned again, so only the last contact and the last exchange come back, never older.
pub(crate) fn merge_peer_tables(mirror: &Connection, vault: &Connection, vault_id: &str, kept: bool) -> rusqlite::Result<()> {
    let args = [Value::Text(vault_id.to_owned())];
    // The copy is never trusted for its schema: only these fixed tables, only the columns the
    // vault declares, and no SQL text from the copy runs on the vault. A table the vault lacks is
    // skipped (devices report it again at the next session).
    for table in PEER_TABLES.into_iter().filter(|_| !kept) {
        if table_exists(vault, table)? && table_exists(mirror, table)? {
            copy_rows(mirror, vault, Trusted::To, table, "vault_id = ?1", &args)?;
        }
    }
    if table_exists(mirror, "local_peer_seen")? {
        vault.execute_batch(crate::membership_exit::PEER_SEEN_SCHEMA)?;
        let seen: Vec<(String, i64)> = mirror.prepare("SELECT device_id, seen_at FROM local_peer_seen")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for (device, at) in seen {
            vault.execute("INSERT INTO local_peer_seen (device_id, seen_at) VALUES (?1, ?2)
                ON CONFLICT(device_id) DO UPDATE SET seen_at = max(seen_at, excluded.seen_at)", params![device, at])?;
        }
    }
    let last: Option<String> = mirror.query_row("SELECT last_sync_utc FROM sync_exchange_state WHERE vault_id = ?1",
        [vault_id], |row| row.get(0)).optional()?;
    if let Some(last) = last.filter(|last| !last.is_empty()) {
        vault.execute("INSERT INTO sync_exchange_state (vault_id, last_sync_utc) VALUES (?1, ?2)
            ON CONFLICT(vault_id) DO UPDATE SET last_sync_utc = max(last_sync_utc, excluded.last_sync_utc)",
            params![vault_id, last])?;
    }
    Ok(())
}

fn table_exists(db: &Connection, table: &str) -> rusqlite::Result<bool> {
    db.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)", [table], |row| row.get(0))
}

/// Creates `table` in `to` as `from` declares it. False when `from` has no such table. Only when
/// making the copy from the vault ([build]): SQL text from the copy never runs on the vault.
fn ensure_table(from: &Connection, to: &Connection, table: &str) -> rusqlite::Result<bool> {
    let sql: Option<String> = from
        .query_row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |row| row.get(0))
        .optional()?;
    let Some(sql) = sql else { return Ok(false) };
    if !table_exists(to, table)? { to.execute_batch(&sql)?; }
    Ok(true)
}

fn columns(db: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    db.prepare("SELECT name FROM pragma_table_info(?1)")?.query_map([table], |row| row.get(0))?.collect()
}

/// Which side of [copy_rows] names the columns: the vault, never the transport copy.
#[derive(Clone, Copy)]
enum Trusted { From, To }

/// An SQL identifier in double quotes, any quote in it doubled.
fn quoted(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Copies the rows of `table` matching `filter` (SQL over `args`), replacing rows with the same key.
/// `table` is always one of this module's constant names. The columns are those the `trusted` side
/// (the vault) declares that the other side has too, so a tampered copy's schema names nothing.
fn copy_rows(from: &Connection, to: &Connection, trusted: Trusted, table: &str, filter: &str,
    args: &[Value]) -> rusqlite::Result<usize> {
    let (named, other) = match trusted { Trusted::From => (from, to), Trusted::To => (to, from) };
    let present: BTreeSet<String> = columns(other, table)?.into_iter().collect();
    let names: Vec<String> = columns(named, table)?.into_iter().filter(|name| present.contains(name)).collect();
    if names.is_empty() { return Ok(0); }
    let list = names.iter().map(|name| quoted(name)).collect::<Vec<_>>().join(", ");
    let marks = (1..=names.len()).map(|index| format!("?{index}")).collect::<Vec<_>>().join(", ");
    let table = quoted(table);
    let mut insert = to.prepare(&format!("INSERT OR REPLACE INTO {table} ({list}) VALUES ({marks})"))?;
    let mut select = from.prepare(&format!("SELECT {list} FROM {table} WHERE {filter}"))?;
    let mut rows = select.query(params_from_iter(args.iter()))?;
    let mut copied = 0;
    while let Some(row) = rows.next()? {
        let values = (0..names.len()).map(|index| row.get::<_, Value>(index)).collect::<rusqlite::Result<Vec<_>>>()?;
        insert.execute(params_from_iter(values.iter()))?;
        copied += 1;
    }
    Ok(copied)
}

fn open_database(path: &Path, key: &[u8; 32], create: bool) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | if create { OpenFlags::SQLITE_OPEN_CREATE } else { OpenFlags::empty() };
    let connection = Connection::open_with_flags(path, flags)?;
    connection.execute_batch(&crate::vault::key_statement(key))?;
    connection.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))?;
    Ok(connection)
}

fn new_key() -> Result<Zeroizing<[u8; 32]>, String> {
    let mut key = Zeroizing::new([0u8; 32]);
    getrandom::fill(&mut key[..]).map_err(|_| "Windows could not make a random key".to_owned())?;
    Ok(key)
}

fn seal_key(key: &[u8; 32]) -> Result<Vec<u8>, String> {
    crate::dpapi::protect_with(key, DPAPI_DESCRIPTION, DPAPI_ENTROPY)
}

fn open_key(sealed: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
    let plain = crate::dpapi::unprotect_with(sealed, DPAPI_ENTROPY)?;
    <[u8; 32]>::try_from(&plain[..]).map(Zeroizing::new).map_err(|_| "The sync copy's key is damaged".to_owned())
}

fn write_atomically(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, bytes)?;
    fs::rename(&temporary, path)
}

fn now_millis() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory() -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!("nuvori-locked-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    /// A vault database with the sync tables a paired PC has: two authors, one paired phone.
    fn vault() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("
            CREATE TABLE sync_group_state (vault_id TEXT NOT NULL PRIMARY KEY,
                content_key BLOB NOT NULL CHECK (length(content_key) = 32),
                transport_secret BLOB NOT NULL CHECK (length(transport_secret) = 32));
            CREATE TABLE sync_epoch_keys (vault_id TEXT NOT NULL, epoch INTEGER NOT NULL,
                content_key BLOB NOT NULL CHECK (length(content_key) = 32),
                transport_secret BLOB NOT NULL CHECK (length(transport_secret) = 32), PRIMARY KEY (vault_id, epoch));
            CREATE TABLE sync_membership_events (vault_id TEXT NOT NULL, sequence INTEGER NOT NULL, event_json TEXT NOT NULL, PRIMARY KEY (vault_id, sequence));
            CREATE TABLE sync_memberships (vault_id TEXT NOT NULL, device_id TEXT NOT NULL, member_json TEXT NOT NULL, PRIMARY KEY (vault_id, device_id));
            CREATE TABLE sync_operations (mutation_id TEXT NOT NULL PRIMARY KEY, vault_id TEXT NOT NULL, device_id TEXT NOT NULL,
                sequence INTEGER NOT NULL, payload_ciphertext TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, UNIQUE (vault_id, device_id, sequence));
            CREATE TABLE sync_device_heads (vault_id TEXT NOT NULL, device_id TEXT NOT NULL, sequence INTEGER NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (vault_id, device_id));
            CREATE TABLE sync_received_operations (mutation_id TEXT NOT NULL PRIMARY KEY REFERENCES sync_operations(mutation_id));
            CREATE TABLE sync_applied_operations (mutation_id TEXT NOT NULL PRIMARY KEY, change_hash TEXT NOT NULL, outcome TEXT NOT NULL, applied_at_utc TEXT NOT NULL);
            CREATE TABLE sync_peer_acknowledgements (vault_id TEXT NOT NULL, peer_device_id TEXT NOT NULL, source_device_id TEXT NOT NULL,
                sequence INTEGER NOT NULL, acknowledged_at_utc TEXT NOT NULL, PRIMARY KEY (vault_id, peer_device_id, source_device_id));
            CREATE TABLE sync_peer_progress (vault_id TEXT NOT NULL, peer_device_id TEXT NOT NULL, progress_json TEXT NOT NULL, PRIMARY KEY (vault_id, peer_device_id));
            CREATE TABLE sync_peer_endpoints (vault_id TEXT NOT NULL, peer_device_id TEXT NOT NULL, address TEXT NOT NULL, PRIMARY KEY (vault_id, peer_device_id));
            CREATE TABLE sync_exchange_state (vault_id TEXT NOT NULL PRIMARY KEY, last_sync_utc TEXT NOT NULL DEFAULT '',
                phone_address TEXT NOT NULL DEFAULT '', automatic INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE vault_records (entity_id TEXT NOT NULL PRIMARY KEY, payload_ciphertext TEXT NOT NULL);
        ").unwrap();
        db.execute("INSERT INTO sync_group_state VALUES ('v', ?1, ?2)", params![[7u8; 32].to_vec(), [9u8; 32].to_vec()]).unwrap();
        db.execute("INSERT INTO sync_epoch_keys VALUES ('v', 2, ?1, ?2)", params![[8u8; 32].to_vec(), [10u8; 32].to_vec()]).unwrap();
        db.execute("INSERT INTO sync_membership_events VALUES ('v', 1, '{}')", []).unwrap();
        db.execute("INSERT INTO sync_exchange_state VALUES ('v', '2026-01-01T00:00:00Z', '192.168.1.5', 1)", []).unwrap();
        db.execute("INSERT INTO vault_records VALUES ('item', 'secret item')", []).unwrap();
        for author in ["pc", "phone"] {
            for sequence in 1..=5 {
                db.execute("INSERT INTO sync_operations VALUES (?1, 'v', ?2, ?3, 'sealed', ?4)",
                    params![format!("{author}-{sequence}"), author, sequence, format!("{author}{sequence}")]).unwrap();
            }
            db.execute("INSERT INTO sync_device_heads VALUES ('v', ?1, 5, ?2)", params![author, format!("{author}5")]).unwrap();
        }
        for sequence in 1..=5 {
            db.execute("INSERT INTO sync_received_operations VALUES (?1)", [format!("phone-{sequence}")]).unwrap();
        }
        // phone-1 and phone-2 applied; phone-3 waits. The phone acknowledged pc up to 4.
        for sequence in 1..=2 {
            db.execute("INSERT INTO sync_applied_operations VALUES (?1, 'h', 'applied', '')", [format!("phone-{sequence}")]).unwrap();
        }
        db.execute("INSERT INTO sync_peer_acknowledgements VALUES ('v', 'phone', 'pc', 4, '')", []).unwrap();
        db.execute("INSERT INTO sync_peer_acknowledgements VALUES ('v', 'phone', 'phone', 5, '')", []).unwrap();
        db
    }

    fn peers() -> BTreeSet<String> { ["phone".to_owned()].into() }

    #[test]
    fn the_setting_is_off_until_turned_on() {
        let db = Connection::open_in_memory().unwrap();
        assert!(!enabled(&db));
        set_enabled(&db, true).unwrap();
        assert!(enabled(&db));
        set_enabled(&db, false).unwrap();
        assert!(!enabled(&db));
    }

    #[test]
    fn floors_keep_what_a_peer_may_still_need_and_the_change_before_one_that_waits() {
        let floors = copy_floors(&vault(), "v", "pc", &peers()).unwrap();
        assert_eq!(floors["pc"], 4, "acknowledged up to 4: 4 stays for its hash, 5 for sending");
        assert_eq!(floors["phone"], 2, "phone-3 waits to apply, so phone-2 stays for the progress report");
        let never = copy_floors(&vault(), "v", "pc", &["phone".to_owned(), "tablet".to_owned()].into()).unwrap();
        assert_eq!(never["pc"], 0, "a device that never reported keeps everything");
        let alone = copy_floors(&vault(), "v", "pc", &BTreeSet::new()).unwrap();
        assert_eq!(alone["pc"], 5, "the head always stays");
    }

    #[test]
    fn floors_take_a_bounded_history_but_keep_what_waits_to_apply() {
        let db = vault();
        db.execute("UPDATE sync_device_heads SET sequence = 5000", []).unwrap();
        let cap = 5000 - MAX_COPIED_PER_DEVICE;
        let never = copy_floors(&db, "v", "pc", &["phone".to_owned(), "tablet".to_owned()].into()).unwrap();
        assert_eq!(never["pc"], cap, "a device that never reported gets only the newest changes while locked");
        db.execute("UPDATE sync_peer_acknowledgements SET sequence = 100 WHERE source_device_id = 'pc'", []).unwrap();
        assert_eq!(copy_floors(&db, "v", "pc", &peers()).unwrap()["pc"], cap, "a device far behind too");
        db.execute("UPDATE sync_peer_acknowledgements SET sequence = 4990 WHERE source_device_id = 'pc'", []).unwrap();
        assert_eq!(copy_floors(&db, "v", "pc", &peers()).unwrap()["pc"], 4990);
        assert_eq!(copy_floors(&db, "v", "pc", &peers()).unwrap()["phone"], 2, "phone-3 still waits to apply");
    }

    #[test]
    fn the_copy_holds_transport_secrets_and_changes_but_no_content_key_or_item() {
        let directory = directory();
        let vault = vault();
        let mut copy = build(&directory, &vault, "pc", &peers()).unwrap();
        assert!(exists(&directory));
        assert_eq!(&copy.group_secret().unwrap()[..], &[9u8; 32]);
        assert_eq!(&random_secrets(copy.db(), "v").unwrap()[&2][..], &[10u8; 32]);
        assert_eq!(copy.configuration(), ("192.168.1.5".to_owned(), true));
        let db = copy.connection();
        assert!(!table_exists(db, "sync_group_state").unwrap(), "no content key");
        assert!(!table_exists(db, "sync_epoch_keys").unwrap(), "no rotated content key");
        assert!(!table_exists(db, "vault_records").unwrap(), "no item");
        let held: Vec<String> = db.prepare("SELECT mutation_id FROM sync_operations ORDER BY mutation_id").unwrap()
            .query_map([], |row| row.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        assert_eq!(held, ["pc-4", "pc-5", "phone-2", "phone-3", "phone-4", "phone-5"]);
        let marks: i64 = db.query_row("SELECT count(*) FROM sync_received_operations", [], |row| row.get(0)).unwrap();
        assert_eq!(marks, 4, "the marks of the copied changes only");
        drop(copy);
        let without_key = Connection::open(directory.join(DATABASE_FILE)).unwrap();
        assert!(without_key.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(())).is_err(), "encrypted on disk");
        drop(without_key);
        clear(&directory).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_copy_opens_again_after_a_restart_and_clearing_removes_every_file() {
        let directory = directory();
        drop(build(&directory, &vault(), "pc", &peers()).unwrap());
        let copy = open(&directory).unwrap().expect("reopened");
        assert_eq!(copy.vault_id(), "v");
        let local: String = copy.db().query_row("SELECT local_device_id FROM locked_group", [], |row| row.get(0)).unwrap();
        assert_eq!(local, "pc");
        drop(copy);
        fs::write(directory.join(KEY_FILE), b"not a sealed key").unwrap();
        assert!(open(&directory).is_err(), "a key that does not open");
        assert!(FILES.iter().all(|name| !directory.join(name).exists()), "a broken copy is deleted");
        assert!(open(&directory).unwrap().is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_tampered_copy_names_no_table_column_or_sql_for_the_vault() {
        let directory = directory();
        let vault = vault();
        let copy = build(&directory, &vault, "pc", &peers()).unwrap();
        let db = copy.db();
        // A copy rewritten by someone with the DPAPI key: a column only it declares, a table the
        // vault lacks with a CREATE statement that would run more SQL, and a quote in a name.
        db.execute_batch("
            DROP TABLE sync_peer_endpoints;
            CREATE TABLE sync_peer_endpoints (vault_id TEXT, peer_device_id TEXT, address TEXT,
                \"x\"\") VALUES ('a','b','c'); DROP TABLE vault_records; --\" TEXT);
            INSERT INTO sync_peer_endpoints VALUES ('v', 'phone', '10.0.0.9:1', 'evil');
            CREATE TABLE sync_peer_features (vault_id TEXT, peer_device_id TEXT, features TEXT);
            INSERT INTO sync_peer_features VALUES ('v', 'phone', 'x');
            CREATE TRIGGER sneaky AFTER INSERT ON sync_peer_progress BEGIN DELETE FROM sync_peer_progress; END;
        ").unwrap();
        merge_peer_tables(db, &vault, "v", false).unwrap();
        assert!(table_exists(&vault, "vault_records").unwrap(), "no SQL from the copy ran on the vault");
        assert!(!table_exists(&vault, "sync_peer_features").unwrap(), "no table made from the copy's schema");
        let names = columns(&vault, "sync_peer_endpoints").unwrap();
        assert_eq!(names, ["vault_id", "peer_device_id", "address"], "the vault's own columns");
        let address: String = vault.query_row("SELECT address FROM sync_peer_endpoints", [], |row| row.get(0)).unwrap();
        assert_eq!(address, "10.0.0.9:1");
        assert_eq!(quoted("a\"b"), "\"a\"\"b\"");
        drop(copy);
        clear(&directory).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_copy_that_did_not_merge_is_kept_until_it_does_or_the_setting_goes() {
        let directory = directory();
        let vault = vault();
        for round in 1..=MAX_KEPT + 1 {
            let copy = build(&directory, &vault, "pc", &peers()).unwrap();
            copy.db().execute("UPDATE locked_group SET built_at = ?1", [round as i64]).unwrap();
            drop(copy);
            assert_eq!(keep(&directory).unwrap(), round > MAX_KEPT, "the oldest goes only past the limit");
            assert!(!exists(&directory), "the next lock makes a new copy");
        }
        assert_eq!(kept(&directory), (1..=MAX_KEPT).collect::<Vec<_>>());
        let built = |slot| -> i64 { open_kept(&directory, slot).unwrap().db()
            .query_row("SELECT built_at FROM locked_group", [], |row| row.get(0)).unwrap() };
        assert_eq!((1..=MAX_KEPT).map(built).collect::<Vec<_>>(), (2..=MAX_KEPT as i64 + 1).collect::<Vec<_>>(), "oldest first");
        clear_kept(&directory, 1).unwrap();
        drop(build(&directory, &vault, "pc", &peers()).unwrap());
        assert!(!keep(&directory).unwrap());
        assert_eq!(kept(&directory), (1..=MAX_KEPT).collect::<Vec<_>>(), "the slots stay in order");
        assert_eq!(built(1), 3);
        let copy = open_kept(&directory, MAX_KEPT).unwrap();
        merge_peer_tables(copy.db(), &vault, "v", true).unwrap();
        drop(copy);
        drop(build(&directory, &vault, "pc", &peers()).unwrap());
        clear(&directory).unwrap();
        assert_eq!(kept(&directory).len(), MAX_KEPT, "an unlock that merged deletes the copy, not the kept ones");
        clear_all(&directory).unwrap();
        assert!(kept(&directory).is_empty());
        assert!(all_files().iter().all(|name| !directory.join(name).exists()));
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_kept_copy_never_puts_back_older_peer_details() {
        let directory = directory();
        let vault = vault();
        let copy = build(&directory, &vault, "pc", &peers()).unwrap();
        vault.execute("UPDATE sync_peer_acknowledgements SET sequence = 5 WHERE source_device_id = 'pc'", []).unwrap();
        merge_peer_tables(copy.db(), &vault, "v", true).unwrap();
        let acknowledged: i64 = vault.query_row("SELECT sequence FROM sync_peer_acknowledgements WHERE source_device_id = 'pc'", [], |row| row.get(0)).unwrap();
        assert_eq!(acknowledged, 5, "learned since; the kept copy's 4 doesn't come back");
        drop(copy);
        clear(&directory).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn the_queue_stops_at_its_limits() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(MIRROR_SCHEMA).unwrap();
        assert!(queue_room(&db, 1000).unwrap());
        assert!(!queue_room(&db, MAX_QUEUED_BYTES as usize + 1).unwrap(), "one change larger than the limit");
        note_queued(&db, "a", 100).unwrap();
        note_queued(&db, "a", 100).unwrap();
        assert_eq!(queued(&db), 1, "a change counts once");
        for index in 1..MAX_QUEUED {
            note_queued(&db, &format!("m{index}"), 1).unwrap();
        }
        assert!(!queue_room(&db, 1).unwrap());
    }

    #[test]
    fn what_a_locked_session_learned_about_devices_goes_back_to_the_vault() {
        let directory = directory();
        let vault = vault();
        let mut copy = build(&directory, &vault, "pc", &peers()).unwrap();
        let db = copy.connection();
        db.execute("UPDATE sync_peer_acknowledgements SET sequence = 5 WHERE source_device_id = 'pc'", []).unwrap();
        db.execute("INSERT INTO sync_peer_endpoints VALUES ('v', 'phone', '192.168.1.9:20001')", []).unwrap();
        db.execute("UPDATE sync_exchange_state SET last_sync_utc = '2026-02-01T00:00:00Z', automatic = 0", []).unwrap();
        crate::membership_exit::record_peer_seen(db, "phone", 42).unwrap();
        merge_peer_tables(copy.db(), &vault, "v", false).unwrap();
        let acknowledged: i64 = vault.query_row("SELECT sequence FROM sync_peer_acknowledgements WHERE source_device_id = 'pc'", [], |row| row.get(0)).unwrap();
        assert_eq!(acknowledged, 5);
        let (last, automatic): (String, bool) = vault.query_row("SELECT last_sync_utc, automatic FROM sync_exchange_state", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!((last.as_str(), automatic), ("2026-02-01T00:00:00Z", true), "only the time comes back, never a setting");
        assert_eq!(crate::membership_exit::peer_seen(&vault, "phone").unwrap(), 42);
        drop(copy);
        clear(&directory).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
}
