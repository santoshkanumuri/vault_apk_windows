//! Items behind the lock code, inside the vault (`lock_code.rs` has the rules, `lock_gate.rs` which one is open).
//!
//! - **Covered copies.** Every list a window gets ([`UnlockedVault::list_notes`], [`UnlockedVault::list_entries`]) and every
//!   answer to a save holds a locked item without its content ([`cover_entry`], [`cover_note`]). The whole item comes
//!   from [`UnlockedVault::read_locked_item`] only, while it is open. What keeps the whole vault (sync, backups, a join, this
//!   PC's history) reads the database itself.
//! - **Writes.** [`UnlockedVault::require_open`] stands in front of every command that changes, deletes or reads the content of
//!   one item. The mark itself is written in one place, [`UnlockedVault::write_marks`]; every other save keeps the stored
//!   one whatever it was given. An item's groups and favorite change on the stored item, so they need no check.
//! - **The kept record** (`local_lock_code`): the last lock code record that counted, whatever group it came from. It
//!   stays when this PC leaves, is removed or restores a backup; it goes when this PC joins another group (the
//!   group's counts then) and when the vault is emptied. A PC in no group is its own managing device and writes only this one.
//! - **Wrong codes** are counted in the same row, before the answer is given, so neither a restart nor a crash in
//!   between gives a try back.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use zeroize::Zeroizing;

use crate::{
    change_store::ChangeStore,
    lock_code::{self as rules, Needs, Record, State},
    lock_gate::Ticket,
    sync::ChangeKind,
};

use super::{LocalNote, UnlockedVault, VaultError};

pub(crate) fn initialize(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_lock_code (
            id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
            record_json TEXT NOT NULL DEFAULT '',
            wrong_count INTEGER NOT NULL DEFAULT 0,
            revision INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO local_lock_code (id) VALUES (1);
        CREATE TABLE IF NOT EXISTS local_lock_waiting (entry_id TEXT NOT NULL PRIMARY KEY);",
    )
}

/// This PC joins a group: the group's lock code counts from now on, not the one kept here. The wrong tries stay.
pub(crate) fn forget_record(connection: &Connection) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute("UPDATE local_lock_code SET record_json = '', revision = revision + 1 WHERE id = 1", [])?;
    Ok(())
}

/// The vault was emptied: nothing is left to lock.
pub(crate) fn clear(connection: &Connection) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute("UPDATE local_lock_code SET record_json = '', wrong_count = 0, revision = revision + 1 WHERE id = 1", [])?;
    connection.execute("DELETE FROM local_lock_waiting", [])?;
    Ok(())
}

/// Item `id` of the group is the same as a locked one of this PC that a join dropped: it gets the lock too, as an
/// ordinary change of this PC, once the join is done ([`UnlockedVault::refresh_lock_code`]).
pub(crate) fn lock_after_join(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute("INSERT OR IGNORE INTO local_lock_waiting (entry_id) VALUES (?1)", [id])?;
    Ok(())
}

/// Item `id` counts as locked on this PC from now on, without a change of its own: another version of it is locked, and a
/// conflict between the two waits for the person. Whatever settles it carries the lock (`conflicts::resolve`).
pub(crate) fn lock_row(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    let field = format!("$.{}", rules::MARK_FIELD);
    connection.execute(
        &format!("UPDATE local_entries SET data_json = json_set(data_json, ?2, ?3) WHERE id = ?1 AND type IN ({}) AND json_valid(data_json)", lockable_sql()),
        params![id, field, rules::MARK],
    )?;
    // A note from before details were kept gets them now.
    let note = connection.query_row("SELECT title, body, created_at, updated_at FROM local_notes WHERE id = ?1", [id], |row| {
        Ok(LocalNote { id: id.to_owned(), title: row.get(0)?, body: row.get(1)?, created_at: row.get(2)?, updated_at: row.get(3)?, ..LocalNote::default() })
    }).optional()?;
    if let Some(note) = note {
        let mut details = super::note_sync_json(&note);
        details[rules::MARK_FIELD] = rules::MARK.into();
        connection.execute(
            "INSERT INTO local_note_details (id, data_json) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data_json =
                CASE WHEN json_valid(data_json) THEN json_set(data_json, ?3, ?4) ELSE excluded.data_json END",
            params![id, Zeroizing::new(details.to_string()).as_str(), field, rules::MARK],
        )?;
    }
    Ok(())
}

/// The copies of item `id` in Recently deleted, such as a PIN that was replaced before the lock went on, are locked with it.
pub(crate) fn lock_trashed(connection: &Connection, id: &str) -> rusqlite::Result<()> {
    crate::local_recovery::initialize(connection)?;
    connection.execute(
        &format!("UPDATE local_trash SET data_json = json_set(data_json, '$.{}', ?2) WHERE item_id = ?1 AND item_type IN ({}) AND json_valid(data_json)",
            rules::MARK_FIELD, lockable_sql()),
        params![id, rules::MARK],
    )?;
    Ok(())
}

/// Counts every change of the kept record, for `UnlockedVault::change_revision`: the windows read their lists again.
pub(crate) fn revision(connection: &Connection) -> i64 {
    connection.query_row("SELECT revision FROM local_lock_code WHERE id = 1", [], |row| row.get(0)).unwrap_or(0)
}

/// A note in Recently deleted: its name and text, and its lock.
pub(crate) fn trashed_note(title: &str, body: &str, mark: Option<&str>) -> serde_json::Value {
    let mut note = serde_json::json!({"title": title, "body": body});
    if mark == Some(rules::MARK) {
        note[rules::MARK_FIELD] = rules::MARK.into();
    }
    note
}

/// The name a locked item goes by while it is closed. `entry`: the item as it is stored, or a note of Recently deleted.
pub(crate) fn covered_title(item_type: &str, entry: &serde_json::Value) -> String {
    let title = entry["title"].as_str().unwrap_or_default();
    let content = match item_type {
        "NOTE" => {
            let body = entry["notes"].as_str().or(entry["body"].as_str()).unwrap_or_default();
            body.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default()
        }
        "QUESTION" => entry["primaryValue"].as_str().unwrap_or_default(),
        _ => "",
    };
    let own = rules::own_name(title, content) && !(item_type == "QUESTION" && rules::holds_question(title, content));
    if own { title.to_owned() } else { rules::cover_name(item_type).to_owned() }
}

/// The fields a covered copy keeps. Everything else goes, also a field a newer version adds.
const KEPT: [&str; 17] = [
    "id", "type", "tags", "favorite", "color", "cardKind", "totpAlgorithm", "totpDigits", "totpPeriod", rules::MARK_FIELD,
    "lastOpenedAt", "sortOrder", "createdAt", "updatedAt", "groupIds", "covered", "photoCount",
];

/// Item `entry` without its content: every text field that isn't in [KEPT] is blank, and its name is [covered_title].
pub(crate) fn cover_entry(entry: &serde_json::Value, photos: u32) -> serde_json::Value {
    let mut covered = serde_json::Map::new();
    for (key, value) in entry.as_object().into_iter().flatten() {
        if KEPT.contains(&key.as_str()) {
            covered.insert(key.clone(), value.clone());
        } else if value.is_string() {
            covered.insert(key.clone(), "".into());
        }
    }
    covered.insert("title".into(), covered_title(entry["type"].as_str().unwrap_or_default(), entry).into());
    covered.insert("covered".into(), true.into());
    covered.insert("photoCount".into(), photos.into());
    serde_json::Value::Object(covered)
}

pub(crate) fn cover_note(note: &LocalNote, photos: u32) -> LocalNote {
    // Named one by one, without `..`: a new field of a note has to be decided here.
    LocalNote {
        id: note.id.clone(),
        title: covered_title("NOTE", &serde_json::json!({"title": note.title, "body": note.body})),
        body: String::new(),
        created_at: note.created_at,
        updated_at: note.updated_at,
        group_ids: note.group_ids.clone(),
        rich: String::new(),
        favorite: note.favorite,
        tags: note.tags.clone(),
        locked: note.locked,
        covered: true,
        photo_count: photos,
    }
}

/// One open item, whole.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenItem {
    pub note: Option<LocalNote>,
    pub entry: Option<serde_json::Value>,
}

/// What trying a code did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tried {
    Right,
    /// Wrong; this many tries are left before only the master password opens items.
    Wrong { left: u32 },
    /// Not tried: five were wrong before it, or no code is known here.
    PasswordOnly,
}

/// What the settings page and the windows know of the lock code. No salt, no check value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub state: State,
    /// 4 or 6 while it is on.
    pub digits: Option<usize>,
    pub scramble: bool,
    /// True while this PC is an active member of a sync group.
    pub shared: bool,
    /// This PC decides on the lock code: it manages the group, or it is in none.
    pub manages: bool,
    pub manager_name: Option<String>,
    /// "Update Nuvori on … to use the lock code.", while turning on, changing and locking wait.
    pub waiting: Option<String>,
    /// How many items carry the lock, also while the code is off.
    pub locked_items: u32,
    /// Only the master password opens items now.
    pub password_only: bool,
    /// Pairing asks for this PC's own master password first ([`UnlockedVault::guards_items`]).
    pub guards_items: bool,
}

/// How the group stands, as far as the lock code cares.
struct Group {
    vault_id: String,
    local: String,
    manager: String,
    key: Zeroizing<[u8; 32]>,
    /// The names of the other active devices that don't read the lock code yet, and how many others there are.
    without: Vec<String>,
    others: usize,
    transfer_pending: bool,
}

impl UnlockedVault {
    /// The record in force: the managing device's newest, else the last one that counted. [`Self::refresh_lock_code`]
    /// keeps it up to date after every change that arrives. One that can't be read is no record.
    fn lock_record(&self) -> Result<Option<Record>, VaultError> {
        let kept: String = self.connection.query_row("SELECT record_json FROM local_lock_code WHERE id = 1", [], |row| row.get(0))?;
        Ok(Record::parse_bytes(Zeroizing::new(kept).as_bytes()))
    }

    fn keep_lock_record(&self, record: &Record) -> Result<(), VaultError> {
        let json = Zeroizing::new(serde_json::to_string(&record.payload())?);
        self.connection.execute("UPDATE local_lock_code SET record_json = ?1, revision = revision + 1 WHERE id = 1", [json.as_str()])?;
        // The code changed, or went on or off: whatever is open closes.
        self.lock_gate.close();
        Ok(())
    }

    pub(crate) fn lock_state(&self) -> Result<State, VaultError> {
        Ok(rules::state(None, self.lock_record()?.as_ref()))
    }

    fn wrong_codes(&self) -> Result<u32, VaultError> {
        let count: i64 = self.connection.query_row("SELECT wrong_count FROM local_lock_code WHERE id = 1", [], |row| row.get(0))?;
        // A count that makes no sense counts as too many.
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// This PC's group, or `None` outside one. A membership that doesn't verify is an error: nothing may be written then.
    fn lock_group(&self) -> Result<Option<Group>, VaultError> {
        if !self.is_enrolled()? {
            return Ok(None);
        }
        let (Some(local), Some(key)) = (self.local_device_id(), self.sync_content_key()?) else { return Err(VaultError::NotSharing) };
        let verified = crate::membership::verify(&self.stored_membership()?).map_err(|_| VaultError::NotSharing)?;
        if !verified.members.get(&local).is_some_and(|member| member.active) {
            return Err(VaultError::NotSharing);
        }
        let others: Vec<&str> = verified.members.values()
            .filter(|member| member.active && member.device_id != local)
            .map(|member| member.device_id.as_str())
            .collect();
        // A managing phone marked as lost will never be updated, so nothing waits for it (`devices_without_item_type`).
        let lost = self.manager_lost()?.then_some(verified.manager_device_id.as_str());
        let without = others.iter()
            .filter(|device| Some(**device) != lost)
            .filter(|device| !crate::appearance::peer_features(&self.connection, &verified.vault_id, device)
                .is_some_and(|features| features.iter().any(|feature| feature == rules::FEATURE)))
            .map(|device| self.display_name_of(device).unwrap_or_else(|| "a paired device".to_owned()))
            .collect();
        Ok(Some(Group {
            others: others.len(),
            without,
            local,
            manager: verified.manager_device_id.clone(),
            transfer_pending: verified.pending_transfer.is_some(),
            vault_id: verified.vault_id.clone(),
            key,
        }))
    }

    /// The managing device's records held here that count (`UnlockedVault::managers_payloads`).
    fn lock_candidates(&self, group: &Group) -> Result<Vec<rules::Candidate>, VaultError> {
        Ok(self.managers_payloads(rules::ENTITY_TYPE, &group.vault_id, &group.manager, &group.key[..])?
            .into_iter()
            .filter(|change| change.upsert && change.entity_id == group.vault_id)
            .filter_map(|change| Some(rules::Candidate {
                author: group.manager.clone(),
                hash: change.hash,
                record: Record::parse_bytes(&change.plaintext)?,
            }))
            .collect())
    }

    /// Reads which record is in force now, keeps it, and as the managing device writes the one it inherited. Runs
    /// after an unlock, after changes arrived, and before a leave. Nothing here ever opens an item: without a record,
    /// or on an error, the one kept before stays.
    pub(crate) fn refresh_lock_code(&mut self) -> Result<(), VaultError> {
        // An item that is gone, or was unlocked, on another device: should it come back locked, it asks again.
        if let Some(id) = self.lock_gate.open_id() {
            self.needs_opening(&id)?;
        }
        // Whether or not those marks could be written, the record is read.
        let marked = self.lock_waiting_items();
        self.read_managers_lock_code()?;
        marked
    }

    fn read_managers_lock_code(&mut self) -> Result<(), VaultError> {
        let Some(group) = self.lock_group()? else { return Ok(()) };
        let current = self.group_lock_record(&group)?;
        let kept = self.lock_record()?;
        // The managing device may have chosen again while no other device was here, or another one managed in between.
        if let Some(record) = rules::effective(current.as_ref(), kept.as_ref(), group.manager == group.local) && kept.as_ref() != Some(record) {
            self.keep_lock_record(record)?;
        }
        if let Some(kept) = &kept
            && rules::inherits(group.manager == group.local, group.transfer_pending, group.others, group.without.is_empty(),
                current.as_ref(), Some(kept))
        {
            // Unchanged, its time too, as Android does.
            self.write_lock_record(&group, kept)?;
        }
        Ok(())
    }

    /// Items a join found on both sides, locked only here ([lock_after_join]).
    fn lock_waiting_items(&mut self) -> Result<(), VaultError> {
        let waiting: Vec<String> = self.connection.prepare("SELECT entry_id FROM local_lock_waiting")?
            .query_map([], |row| row.get(0))?.collect::<Result<_, _>>()?;
        if waiting.is_empty() {
            return Ok(());
        }
        self.write_marks(&waiting, true)?;
        self.connection.execute("DELETE FROM local_lock_waiting", [])?;
        Ok(())
    }

    pub fn lock_view(&self) -> Result<View, VaultError> {
        let record = self.lock_record()?;
        let group = self.lock_group();
        let (shared, manages, manager_name, waiting) = match &group {
            Ok(None) => (false, true, None, None),
            Ok(Some(group)) => {
                let manages = group.manager == group.local;
                let name = if manages { None } else { self.display_name_of(&group.manager) };
                (true, manages, name, (!group.without.is_empty()).then(|| rules::waiting_line(&group.without)))
            }
            // Removed from the group, or a membership that doesn't verify: read only until that is settled.
            Err(_) => (true, false, None, None),
        };
        let locked: i64 = self.connection.query_row(
            &format!("SELECT (SELECT count(*) FROM local_note_details d JOIN local_notes n ON n.id = d.id WHERE {})
                          + (SELECT count(*) FROM local_entries WHERE type IN ({}) AND {})",
                marked_sql("d.data_json"), lockable_sql(), marked_sql("data_json")),
            [], |row| row.get(0))?;
        Ok(View {
            state: rules::state(None, record.as_ref()),
            digits: match &record { Some(Record::On(code)) => Some(code.digits), _ => None },
            scramble: match &record { Some(Record::On(code)) => code.scramble, _ => true },
            shared,
            manages,
            manager_name,
            waiting,
            locked_items: u32::try_from(locked).unwrap_or(u32::MAX),
            guards_items: self.guards_items()?,
            password_only: record.as_ref().is_none_or(Record::is_on) && (record.is_none() || self.wrong_codes()? >= rules::WRONG_TRIES),
        })
    }

    /// Whether the master password here protects more than the vault: a lock code is on, or something carries a lock, in
    /// Recently deleted too.
    pub(crate) fn guards_items(&self) -> Result<bool, VaultError> {
        if self.lock_record()?.is_some_and(|record| record.is_on()) {
            return Ok(true);
        }
        Ok(self.connection.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM local_note_details WHERE {0}) OR EXISTS(SELECT 1 FROM local_entries WHERE type IN ({1}) AND {0})
                OR EXISTS(SELECT 1 FROM local_trash WHERE item_type IN ({1}) AND {0})", marked_sql("data_json"), lockable_sql()),
            [], |row| row.get(0))?)
    }

    // ---------- Setting the code ----------

    /// Writes `record` as this PC's choice: only as the managing device or outside a group. `waits`: not while another
    /// active device doesn't read it. The caller asked for the master password.
    fn set_lock_record(&mut self, waits: bool, make: impl FnOnce(u64, Option<&Record>) -> Result<Record, VaultError>) -> Result<(), VaultError> {
        let group = self.lock_group()?;
        if group.as_ref().is_some_and(|group| group.manager != group.local || group.transfer_pending) {
            return Err(VaultError::LockCodeManaged);
        }
        if waits && let Some(group) = &group && !group.without.is_empty() {
            return Err(VaultError::ItemTypeWaiting(rules::waiting_line(&group.without)));
        }
        let previous = self.lock_record()?;
        let now = u64::try_from(crate::activity::now_millis()).map_err(|_| VaultError::Clock)?;
        let own = group.as_ref().map(|group| self.group_lock_record(group)).transpose()?.flatten();
        // Later than everything known here, so that it wins on every device.
        let known = own.iter().chain(&previous).max_by_key(|record| record.set_at_ms());
        let record = make(rules::next_set_at(now, known), previous.as_ref())?;
        if let Some(group) = &group && (group.others > 0 || own.as_ref().is_some_and(|own| own.set_at_ms() >= record.set_at_ms())) {
            self.write_lock_record(group, &record)?;
        }
        self.keep_lock_record(&record)
    }

    /// Signs `record` as this PC's, and stores it only when it counts from then on. A former managing device may have left the
    /// latest possible time. Every later change has the same one then, and the greater change hash decides ([`rules::current`]): of
    /// many signatures the lowest that still counts is stored, which leaves room for the changes after it.
    fn write_lock_record(&mut self, group: &Group, record: &Record) -> Result<(), VaultError> {
        let candidates = self.lock_candidates(group)?;
        let current = rules::current(&candidates, Some(&group.manager)).map(|current| (current.record.set_at_ms(), current.hash.as_str()));
        let tries = if record.set_at_ms() < rules::MAX_SET_AT_MS { 1 } else { 256 };
        let mut chosen: Option<super::PreparedChange> = None;
        for _ in 0..tries {
            let change = self.prepare_change(rules::ENTITY_TYPE, &group.vault_id, ChangeKind::Upsert, record.payload(), None)?;
            let hash = change.operation.hash.as_str();
            if current.is_none_or(|current| (record.set_at_ms(), hash) > current) && chosen.as_ref().is_none_or(|chosen| hash < chosen.operation.hash.as_str()) {
                chosen = Some(change);
            }
        }
        // Never say "changed" while an older record still counts.
        let change = chosen.ok_or(VaultError::LockCodeNotChanged)?;
        ChangeStore::save_record_and_operation_with(&mut self.connection, &change.record()?, &change.operation, &change.identity, |_| Ok(()))?;
        Ok(())
    }

    /// The record of `group` that counts, if it has one ([`rules::current`]).
    fn group_lock_record(&self, group: &Group) -> Result<Option<Record>, VaultError> {
        let candidates = self.lock_candidates(group)?;
        Ok(rules::current(&candidates, Some(&group.manager)).map(|found| found.record.clone()))
    }

    /// Turns the lock code on, or changes it. The keypad is scrambled unless that was turned off before.
    pub fn set_lock_code(&mut self, code: &str) -> Result<(), VaultError> {
        self.set_lock_record(true, |at, previous| {
            let mut salt = [0_u8; 16];
            getrandom::fill(&mut salt).map_err(|error| VaultError::Random(error.to_string()))?;
            let scramble = match previous { Some(Record::On(code)) => code.scramble, _ => true };
            rules::Code::create(code, scramble, at, salt).map(Record::On).ok_or(VaultError::InvalidLockCode)
        })
    }

    /// Marked items open like any other from now on. Their marks stay, so turning it on locks them again.
    pub fn turn_off_lock_code(&mut self) -> Result<(), VaultError> {
        self.set_lock_record(false, |at, _| Ok(Record::Off { set_at_ms: at }))
    }

    pub fn set_lock_scramble(&mut self, on: bool) -> Result<(), VaultError> {
        self.set_lock_record(false, |at, previous| match previous {
            Some(Record::On(code)) => Ok(Record::On(code.with_scramble(on, at))),
            _ => Err(VaultError::LockCodeOff),
        })
    }

    // ---------- Trying a code ----------

    /// Tries `code`. The try is saved as a wrong one before anything is compared, and taken back only when it was
    /// right. `&mut self`: tries sent at the same time take turns.
    pub fn try_lock_code(&mut self, code: &str) -> Result<Tried, VaultError> {
        let Some(Record::On(record)) = self.lock_record()? else { return Ok(Tried::PasswordOnly) };
        let wrong = self.wrong_codes()?;
        if wrong >= rules::WRONG_TRIES {
            return Ok(Tried::PasswordOnly);
        }
        self.save_wrong_codes(wrong + 1)?;
        if record.matches(code) {
            self.save_wrong_codes(0)?;
            return Ok(Tried::Right);
        }
        Ok(match rules::WRONG_TRIES - (wrong + 1) {
            0 => Tried::PasswordOnly,
            left => Tried::Wrong { left },
        })
    }

    fn save_wrong_codes(&self, count: u32) -> Result<(), VaultError> {
        self.connection.execute("UPDATE local_lock_code SET wrong_count = ?1 WHERE id = 1", [count])?;
        Ok(())
    }

    /// The right master password at a locked item: the code works again.
    pub(crate) fn forget_wrong_codes(&self) -> Result<(), VaultError> {
        self.save_wrong_codes(0)
    }

    // ---------- What is locked ----------

    /// The stored type and mark of item `id`, or `None` when it isn't here.
    fn mark_of(&self, id: &str) -> Result<Option<(String, String)>, VaultError> {
        let entry: Option<(String, Option<String>)> = self.connection
            .query_row("SELECT type, CASE WHEN json_valid(data_json) THEN CAST(json_extract(data_json, '$.network') AS TEXT) END FROM local_entries WHERE id = ?1", [id],
                |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some((kind, mark)) = entry {
            return Ok(Some((kind, mark.unwrap_or_default())));
        }
        let note: Option<Option<String>> = self.connection
            .query_row("SELECT CASE WHEN json_valid(d.data_json) THEN CAST(json_extract(d.data_json, '$.network') AS TEXT) END FROM local_notes n LEFT JOIN local_note_details d ON d.id = n.id
                WHERE n.id = ?1", [id], |row| row.get(0))
            .optional()?;
        Ok(note.map(|mark| ("NOTE".to_owned(), mark.unwrap_or_default())))
    }

    /// Whether item `id` carries the lock, also while the code is off.
    pub(crate) fn is_marked(&self, id: &str) -> Result<bool, VaultError> {
        Ok(self.mark_of(id)?.is_some_and(|(kind, mark)| rules::is_marked(&kind, &mark)))
    }

    /// What opening item `id` takes now. One that isn't here needs nothing: there is nothing to open.
    pub(crate) fn lock_needs(&self, id: &str) -> Result<Needs, VaultError> {
        let Some((kind, mark)) = self.mark_of(id)? else { return Ok(Needs::Nothing) };
        if !rules::is_marked(&kind, &mark) {
            return Ok(Needs::Nothing);
        }
        Ok(rules::opens(&kind, &mark, self.lock_state()?, self.wrong_codes()?))
    }

    fn needs_opening(&self, id: &str) -> Result<bool, VaultError> {
        let needs = self.lock_needs(id)? != Needs::Nothing;
        if !needs {
            // Gone, unlocked, or the code is off: what was opened ends here, so an item that is locked later asks again.
            self.lock_gate.leave(id);
        }
        Ok(needs)
    }

    fn is_open(&self, id: &str) -> bool {
        self.lock_gate.is_open(id, revision(&self.connection))
    }

    /// Refuses with `ItemLocked` unless item `id` needs no check or is open now. In front of everything that reads or
    /// changes the content of one item.
    pub(crate) fn require_open(&self, id: &str) -> Result<(), VaultError> {
        if !self.needs_opening(id)? || self.is_open(id) { Ok(()) } else { Err(VaultError::ItemLocked) }
    }

    /// The same for the item a photo belongs to. A photo that isn't here is for the caller to miss.
    pub(crate) fn require_photo_open(&self, photo_id: &str) -> Result<(), VaultError> {
        match self.photo_owner(photo_id)? {
            Some(owner) => self.require_open(&owner),
            None => Ok(()),
        }
    }

    fn photo_owner(&self, photo_id: &str) -> Result<Option<String>, VaultError> {
        Ok(self.connection.query_row("SELECT entry_id FROM local_entry_photos WHERE id = ?1", [photo_id], |row| row.get(0)).optional()?)
    }

    fn photo_count(&self, id: &str) -> Result<u32, VaultError> {
        Ok(self.connection.query_row("SELECT count(*) FROM local_entry_photos WHERE entry_id = ?1", [id], |row| row.get(0))?)
    }

    /// The copy of `note` a list or an answer carries.
    pub(crate) fn covered_note(&self, note: LocalNote) -> Result<LocalNote, VaultError> {
        if !note.locked || self.lock_state()? == State::Off {
            return Ok(note);
        }
        Ok(cover_note(&note, self.photo_count(&note.id)?))
    }

    /// The copy of `entry` a list or an answer carries.
    pub(crate) fn covered_entry(&self, entry: serde_json::Value) -> Result<serde_json::Value, VaultError> {
        if !rules::is_locked(&entry) || self.lock_state()? == State::Off {
            return Ok(entry);
        }
        Ok(cover_entry(&entry, self.photo_count(entry["id"].as_str().unwrap_or_default())?))
    }

    pub(crate) fn lock_gate(&self) -> std::sync::Arc<crate::lock_gate::LockGate> {
        self.lock_gate.clone()
    }

    /// Opens item `id` for its page. `passed`: the ticket from before a check of the code or the master password that
    /// passed, and nothing else ever; without one, only an item that needs no check, or is open already, is handed out.
    /// `None` when something closed while the check ran. The inner `None` is a PIN: it has nothing to show here, its own
    /// check comes next (`pins.rs`).
    #[allow(clippy::type_complexity)]
    pub(crate) fn open_item(&self, id: &str, passed: Option<Ticket>) -> Result<Option<Option<OpenItem>>, VaultError> {
        if self.needs_opening(id)?
            && let Some(ticket) = passed
            && !self.lock_gate.open(ticket, id, revision(&self.connection))
        {
            return Ok(None);
        }
        self.require_open(id)?;
        match self.mark_of(id)? {
            Some((kind, _)) if kind == crate::item_types::PIN => Ok(Some(None)),
            _ => self.read_locked_item(id).map(|item| Some(Some(item))),
        }
    }

    /// Item `id`, whole: only while it is open, or when it needs no check. A PIN's number is never part of it (`pins.rs`).
    pub fn read_locked_item(&self, id: &str) -> Result<OpenItem, VaultError> {
        self.require_open(id)?;
        match self.mark_of(id)? {
            None => Err(VaultError::EntryNotFound),
            Some((kind, _)) if kind == crate::item_types::PIN || !rules::is_lockable(&kind) => Err(VaultError::EntryNotFound),
            Some((kind, _)) if kind == "NOTE" => Ok(OpenItem { note: self.stored_note(id)?, entry: None }),
            Some(_) => Ok(OpenItem { note: None, entry: self.stored_entry(id)? }),
        }
    }

    // ---------- The mark ----------

    /// Locks items: no check, but the lock code has to be on, and every other device has to know it. Returns how many
    /// were locked now. IDs that aren't here or of a type without a lock are left alone.
    pub fn lock_items(&mut self, ids: &[String]) -> Result<usize, VaultError> {
        if self.lock_state()? != State::On {
            return Err(VaultError::LockCodeOff);
        }
        if let Some(group) = self.lock_group()? && !group.without.is_empty() {
            return Err(VaultError::ItemTypeWaiting(rules::waiting_line(&group.without)));
        }
        let locked = self.write_marks(ids, true)?;
        for id in ids {
            self.lock_gate.leave(id);
        }
        Ok(locked)
    }

    /// Takes the lock off exactly these items, all or none. `passed` as in [Self::open_item]: one check for the lot.
    /// Without one, each has to need no check (the lock code is off) or be the one that is open. Returns how many changed,
    /// `None` when something closed while the check ran.
    pub(crate) fn remove_locks(&mut self, ids: &[String], passed: Option<Ticket>) -> Result<Option<usize>, VaultError> {
        match passed {
            Some(ticket) if !self.lock_gate.is_current(ticket) => return Ok(None),
            Some(_) => {}
            None => {
                for id in ids {
                    self.require_open(id)?;
                }
            }
        }
        let changed = self.write_marks(ids, false)?;
        for id in ids {
            self.lock_gate.leave(id);
        }
        Ok(Some(changed))
    }

    /// The one place that writes the mark: each item once more exactly as it is stored, as an ordinary signed change,
    /// all of them or none. The edit time stays, as with groups (`set_group_items`).
    fn write_marks(&mut self, ids: &[String], locked: bool) -> Result<usize, VaultError> {
        let mark = if locked { rules::MARK } else { "" };
        let transaction = self.connection.unchecked_transaction()?;
        let mut changed = 0;
        for id in ids.iter().collect::<BTreeSet<_>>() {
            let Some(mut entry) = self.stored_item_with_pins(id)? else { continue };
            let kind = entry["type"].as_str().unwrap_or_default().to_owned();
            if locked && rules::is_lockable(&kind) {
                lock_trashed(&transaction, id)?;
            }
            if !rules::is_lockable(&kind) || rules::is_locked(&entry) == locked {
                continue;
            }
            entry[rules::MARK_FIELD] = mark.into();
            let json = Zeroizing::new(serde_json::to_string(&entry)?);
            let payload = serde_json::json!({"entry": entry, "groupIds": self.group_ids(id)?});
            let prepared = self.prepare_change("entry", id, ChangeKind::Upsert, payload, None)?;
            ChangeStore::save_record_and_operation_in(&transaction, &prepared.record()?, &prepared.operation, &prepared.identity, |transaction| {
                if kind == "NOTE" {
                    transaction.execute(
                        "INSERT INTO local_note_details (id, data_json) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json",
                        params![id, json.as_str()],
                    )?;
                } else {
                    transaction.execute("UPDATE local_entries SET data_json = ?2 WHERE id = ?1", params![id, json.as_str()])?;
                }
                // Its cover shows in no list any more.
                transaction.execute("DELETE FROM local_photo_thumbs WHERE photo_id IN (SELECT id FROM local_entry_photos WHERE entry_id = ?1)", [id])?;
                Ok(())
            })?;
            changed += 1;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// Star or pin: that one field of the stored item, so a covered copy never travels back. Its edit time stays.
    pub fn set_item_favorite(&mut self, id: &str, favorite: bool) -> Result<(), VaultError> {
        let mut entry = self.stored_item(id)?.ok_or(VaultError::EntryNotFound)?;
        if entry["favorite"] == favorite {
            return Ok(());
        }
        entry["favorite"] = favorite.into();
        let json = Zeroizing::new(serde_json::to_string(&entry)?);
        let note = entry["type"] == "NOTE";
        let payload = serde_json::json!({"entry": entry, "groupIds": self.group_ids(id)?});
        self.write_change("entry", id, ChangeKind::Upsert, payload, |transaction| {
            transaction.execute(
                if note {
                    "INSERT INTO local_note_details (id, data_json) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json"
                } else {
                    "UPDATE local_entries SET data_json = ?2 WHERE id = ?1"
                },
                params![id, json.as_str()],
            )?;
            Ok(())
        })
    }

    // ---------- Covers in lists ----------

    /// The locked items that need a check now, also the one that is open: a list never shows more of it.
    fn closed_items(&self) -> Result<BTreeSet<String>, VaultError> {
        if self.lock_state()? == State::Off {
            return Ok(BTreeSet::new());
        }
        Ok(self.connection
            .prepare(&format!("SELECT id FROM local_note_details WHERE {} UNION SELECT id FROM local_entries WHERE type IN ({}) AND {}",
                marked_sql("data_json"), lockable_sql(), marked_sql("data_json")))?
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?)
    }

    pub(crate) fn cover_thumbnails(&self) -> Result<Vec<crate::cover_thumbs::CoverThumb>, VaultError> {
        let closed = self.closed_items()?;
        let mut covers = crate::cover_thumbs::list(&self.connection)?;
        for cover in covers.iter().filter(|cover| cover.thumb.is_some() && closed.contains(&cover.entry_id)) {
            self.connection.execute("DELETE FROM local_photo_thumbs WHERE photo_id = ?1", [&cover.photo_id])?;
        }
        covers.retain(|cover| !closed.contains(&cover.entry_id));
        Ok(covers)
    }

    /// False for the photo of a locked item: it is no cover of a list.
    pub(crate) fn may_be_cover(&self, photo_id: &str) -> Result<bool, VaultError> {
        Ok(match self.photo_owner(photo_id)? {
            Some(owner) => !self.needs_opening(&owner)?,
            None => true,
        })
    }

    // ---------- Recently deleted and conflicts ----------

    /// Recently deleted with locked items named as in the lists: a question's own text is no name to show.
    pub(crate) fn cover_trash(&self, mut items: Vec<crate::local_recovery::TrashedItem>) -> Result<Vec<crate::local_recovery::TrashedItem>, VaultError> {
        let locked: BTreeMap<String, String> = self.connection
            .prepare(&format!("SELECT id, data_json FROM local_trash WHERE item_type IN ({}) AND {}", lockable_sql(), marked_sql("data_json")))?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?;
        for item in &mut items {
            if let Some(json) = locked.get(&item.id) {
                item.title = covered_title(&item.item_type, &serde_json::from_str(json)?);
                item.locked = true;
            }
        }
        Ok(items)
    }
}

/// The test that the item JSON in `column` carries the mark. Never fails on a row that isn't JSON.
fn marked_sql(column: &str) -> String {
    format!("CASE WHEN json_valid({column}) THEN json_extract({column}, '$.{}') = '{}' ELSE 0 END", rules::MARK_FIELD, rules::MARK)
}

fn lockable_sql() -> String {
    rules::LOCKABLE.map(|kind| format!("'{kind}'")).join(", ")
}

#[cfg(test)]
#[path = "locked_items_tests.rs"]
mod tests;
