//! What someone at the unlocked PC can get out of a locked item, or do to it, without the lock code: nothing.
//! And that nothing is lost: marks, the code and the content outlive a restart, a leave, a removal, a restore and a join.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use uuid::Uuid;

use super::*;
use crate::vault::{EntryPhoto, NoteMarks, VaultStore, tests::{enroll_this_pc, store_received_change, transfer_to_this_pc}};

const PASSWORD: &str = "synthetic-test-password";
/// In every content field of the test items. Whatever leaves the vault for a window is searched for it.
const SECRET: &str = "marker-7f3a";
/// With characters no ID or time has.
const PIN: &str = "44#90*";
const PIXEL: &str = "iVBORw0KGgo=";

struct Test {
    directory: std::path::PathBuf,
    vault: Option<UnlockedVault>,
}

impl Test {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!("nuvori-locked-{}", Uuid::new_v4()));
        let vault = VaultStore::new(&directory).create(PASSWORD).unwrap();
        Self { directory, vault: Some(vault) }
    }

    fn vault(&mut self) -> &mut UnlockedVault {
        self.vault.as_mut().unwrap()
    }

    fn restart(&mut self) {
        self.vault = None;
        self.vault = Some(VaultStore::new(&self.directory).unlock(PASSWORD).unwrap());
    }

    fn note(&mut self, title: &str) -> String {
        let rich = json!({"text": SECRET}).to_string();
        self.vault().save_marked_note(None, title, &format!("{SECRET} body\nsecond line"), Some(&rich), None,
            NoteMarks { tags: Some("home".into()), ..Default::default() }).unwrap().id
    }

    fn question(&mut self, title: &str) -> String {
        id_of(&self.vault().save_entry(json!({"type": "QUESTION", "title": title, "primaryValue": format!("{SECRET} question"),
            "secondaryValue": format!("{SECRET} answer"), "notes": SECRET, "tertiaryValue": SECRET, "fourthValue": SECRET})).unwrap())
    }

    fn pin(&mut self, title: &str) -> String {
        id_of(&self.vault().save_pin_entry(json!({"type": "PIN", "title": title, "secondaryValue": PIN})).unwrap())
    }

    /// A locked note, question and PIN, the first two with a photo that is their cover.
    fn locked(&mut self) -> [String; 3] {
        let ids = [self.note("House"), self.question("Bank"), self.pin("Front door")];
        for id in &ids[..2] {
            let photo = self.vault().add_entry_photo_with_id(id, "image/png", PIXEL, None).unwrap();
            self.vault().set_cover_photo(&photo).unwrap();
        }
        self.vault().set_lock_code("4907").unwrap();
        assert_eq!(self.vault().lock_items(&ids).unwrap(), 3);
        ids
    }

    fn photo_of(&mut self, id: &str) -> String {
        self.vault().connection.query_row("SELECT id FROM local_entry_photos WHERE entry_id = ?1", [id], |row| row.get(0)).unwrap()
    }

    /// Everything stored about items, as text: equal before and after means that nothing changed.
    fn stored(&mut self) -> String {
        let vault = self.vault();
        let mut rows = Vec::new();
        for sql in [
            "SELECT id || data_json || updated_at FROM local_entries ORDER BY id",
            "SELECT id || title || body || updated_at FROM local_notes ORDER BY id",
            "SELECT id || data_json FROM local_note_details ORDER BY id",
            "SELECT id || entry_id || is_cover || hex(data) FROM local_entry_photos ORDER BY id",
            "SELECT entry_id || group_id FROM entry_groups ORDER BY 1",
            "SELECT id || data_json FROM local_trash ORDER BY id",
            "SELECT CAST(count(*) AS TEXT) FROM sync_operations",
        ] {
            rows.extend(vault.connection.prepare(sql).unwrap().query_map([], |row| row.get::<_, String>(0)).unwrap().map(Result::unwrap));
        }
        rows.join("\n")
    }

    /// Opens `id` as the command does after a right code.
    fn open(&mut self, id: &str) {
        let ticket = self.vault().lock_gate().ticket();
        assert!(self.vault().open_item(id, Some(ticket)).unwrap().is_some());
    }

    fn mark(&mut self, id: &str) -> bool {
        self.vault().mark_of(id).unwrap().is_some_and(|(kind, mark)| rules::is_marked(&kind, &mark))
    }
}

impl Drop for Test {
    fn drop(&mut self) {
        self.vault = None;
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

fn id_of(entry: &Value) -> String {
    entry["id"].as_str().unwrap().to_owned()
}

fn refused<T>(result: Result<T, VaultError>, what: &str) {
    assert!(matches!(result, Err(VaultError::ItemLocked)), "{what} went through");
}

fn payload_of(code: &str, at: u64) -> Vec<u8> {
    serde_json::to_vec(&Record::On(rules::Code::create(code, true, at, [at as u8; 16]).unwrap()).payload()).unwrap()
}

fn announce(vault: &mut UnlockedVault, device: &str) {
    crate::appearance::record_peer_features(&vault.connection, "android-vault", device, &[rules::FEATURE.to_owned(), crate::item_types::PINS_FEATURE.to_owned()]).unwrap();
}

// ---------- Covered copies ----------

/// Whatever fields an item has or gets, a covered copy holds none of their content: only the list in `KEPT`.
#[test]
fn a_covered_copy_keeps_no_field_with_content() {
    for kind in rules::LOCKABLE {
        // Every field of an item, and one that a newer version may add, filled with the marker.
        let mut entry = crate::vault::default_entry("the-id", 7);
        let fields: Vec<String> = entry.as_object().unwrap().keys().cloned().chain(["laterField".to_owned()]).collect();
        for field in &fields {
            if entry[field].is_string() || entry[field].is_null() {
                entry[field] = SECRET.into();
            }
        }
        entry["nested"] = json!({"text": SECRET});
        entry["list"] = json!([SECRET]);
        // What a list may show: the ID, type, name, tags, groups and the mark.
        for (field, value) in [("id", "the-id"), ("type", kind), ("title", "Its name"), ("tags", "home"), ("network", rules::MARK), ("cardKind", "CREDIT"), ("totpAlgorithm", "SHA1")] {
            entry[field] = value.into();
        }
        entry["groupIds"] = json!(["group"]);
        let covered = cover_entry(&entry, 3);
        assert!(!covered.to_string().contains(SECRET), "{covered}");
        assert_eq!((covered["title"].as_str(), covered["tags"].as_str(), covered["groupIds"][0].as_str()), (Some("Its name"), Some("home"), Some("group")));
        assert_eq!((covered["covered"].as_bool(), covered["photoCount"].as_u64(), covered["primaryValue"].as_str()), (Some(true), Some(3), Some("")));
    }
    let note = LocalNote { id: "n".into(), title: "Its name".into(), body: SECRET.into(), rich: SECRET.into(), locked: true, ..Default::default() };
    let covered = serde_json::to_string(&cover_note(&note, 2)).unwrap();
    assert!(!covered.contains(SECRET) && covered.contains("\"covered\":true") && covered.contains("\"photoCount\":2"), "{covered}");
}

/// A question saved without a name is named after itself; a note may be named after its first line.
#[test]
fn a_name_made_of_the_content_is_covered_too() {
    let mut test = Test::new();
    let question = id_of(&test.vault().save_entry(json!({"type": "QUESTION", "title": format!("{SECRET} question"),
        "primaryValue": format!("{SECRET} question"), "secondaryValue": "answer"})).unwrap());
    let note = test.vault().save_note(None, &format!("{SECRET} line"), &format!("\n{SECRET} line\nmore"), None).unwrap().id;
    test.vault().set_lock_code("4907").unwrap();
    test.vault().lock_items(&[question.clone(), note.clone()]).unwrap();
    let vault = test.vault();
    let entries = vault.list_entries().unwrap();
    let notes = vault.list_notes().unwrap();
    assert_eq!((entries[0]["title"].as_str(), notes[0].title.as_str()), (Some("Security question"), "Note"));
    assert!(!serde_json::to_string(&(entries, notes)).unwrap().contains(SECRET));
    // Its page has its real name again once it is open, and a save keeps it.
    test.open(&question);
    let whole = test.vault().read_locked_item(&question).unwrap().entry.unwrap();
    assert_eq!(whole["title"], format!("{SECRET} question"));
    // In Recently deleted as well.
    test.vault().delete_entry(&question).unwrap();
    test.open(&note);
    test.vault().delete_note(&note).unwrap();
    let trash = test.vault().trashed_items().unwrap();
    assert!(!serde_json::to_string(&trash).unwrap().contains(SECRET), "{trash:?}");
    assert!(trash.iter().all(|item| item.locked));
}

#[test]
fn no_list_or_answer_holds_the_content_of_a_locked_item() {
    let mut test = Test::new();
    let ids = test.locked();
    let folder = test.vault().save_group(None, "Family", "", "").unwrap().id;
    for opened in [None, Some(&ids[0]), Some(&ids[1])] {
        if let Some(id) = opened {
            test.open(id);
        }
        let vault = test.vault();
        assert_eq!(vault.set_group_items(&folder, &ids, &[]).unwrap(), if opened.is_none() { 2 } else { 0 }, "a group needs no code; a PIN is in none");
        let lists = serde_json::to_string(&(vault.list_notes().unwrap(), vault.list_entries().unwrap(),
            crate::pins::list(&vault.connection).unwrap(), vault.trashed_items().unwrap(), vault.lock_view().unwrap())).unwrap();
        assert!(!lists.contains(SECRET) && !lists.contains(PIN), "lists stay covered while an item is open: {lists}");
        assert!(lists.contains("House") && lists.contains("Bank") && lists.contains("Front door"), "names stay");
        assert!(vault.cover_thumbnails().unwrap().is_empty(), "no picture of one in a list");
    }
    // The answers to saves, too, although the item is open while it is saved.
    let secret = |value: &dyn erased::Json| value.json().contains(SECRET);
    test.open(&ids[0]);
    let vault = test.vault();
    let saved = vault.save_rich_note(Some(&ids[0]), "House", &format!("{SECRET} changed"), None, None).unwrap();
    assert!(!secret(&saved) && saved.covered && saved.locked);
    let copy = vault.duplicate_note(&ids[0]).unwrap();
    assert!(!secret(&copy) && copy.covered && copy.id != ids[0]);
    test.open(&ids[1]);
    let vault = test.vault();
    let saved = vault.save_entry(json!({"id": ids[1], "type": "QUESTION", "secondaryValue": format!("{SECRET} new")})).unwrap();
    assert!(!secret(&saved) && saved["covered"] == true);
    let copy = vault.duplicate_entry(&ids[1]).unwrap();
    assert!(!secret(&copy) && copy["covered"] == true);
}

/// `serde_json::to_string` of either answer.
mod erased {
    pub trait Json {
        fn json(&self) -> String;
    }
    impl<T: serde::Serialize> Json for T {
        fn json(&self) -> String {
            serde_json::to_string(self).unwrap()
        }
    }
}

// ---------- Writes ----------

/// Every function that reads or changes one item, as a changed page could call it: refused, and nothing is different after.
#[test]
fn nothing_reads_or_changes_a_locked_item_without_the_code() {
    let mut test = Test::new();
    let ids = test.locked();
    let other = test.note("Other");
    let (note, question, pin) = (ids[0].as_str(), ids[1].as_str(), ids[2].as_str());
    let photos = [test.photo_of(note), test.photo_of(question)];
    // Another item is open: that opens these no more than none does.
    test.open(&other);
    let before = test.stored();
    // The code on, and then not known at all.
    for forget in [false, true] {
        if forget {
            forget_record(&test.vault().connection).unwrap();
            assert_eq!(test.vault().lock_state().unwrap(), State::Unknown);
        }
        let vault = test.vault();
        for id in [note, question, pin] {
            refused(vault.read_locked_item(id), "reading");
            refused(vault.open_item(id, None), "opening without a check");
            refused(vault.remove_locks(&[id.to_owned()], None), "taking the lock off");
            refused(vault.remove_locks(&[other.clone(), id.to_owned()], None), "taking the lock off with an open item");
            let gate = vault.lock_gate();
            let old = gate.ticket();
            gate.close();
            assert!(vault.open_item(id, Some(old)).unwrap().is_none(), "a check that something closed meanwhile");
            assert!(vault.remove_locks(&[id.to_owned()], Some(old)).unwrap().is_none());
            assert!(gate.open(gate.ticket(), &other, revision(&vault.connection)));
            refused(vault.delete_entry(id).map_err(|error| if matches!(error, VaultError::EntryNotFound) && id == note { VaultError::ItemLocked } else { error }), "deleting");
        }
        refused(vault.save_note(Some(note), "House", "replaced", None), "a note's text");
        refused(vault.save_marked_note(Some(note), "House", "replaced", Some(""), Some(vec![]), NoteMarks { favorite: Some(true), ..Default::default() }), "a note");
        refused(vault.delete_note(note), "deleting a note");
        refused(vault.duplicate_note(note), "copying a note");
        refused(vault.duplicate_entry(question), "copying a question");
        for draft in [
            json!({"id": question, "secondaryValue": "replaced"}),
            json!({"id": question, "network": ""}),
            json!({"id": question, "favorite": true}),
            json!({"id": question, "groupIds": []}),
        ] {
            refused(vault.save_entry(draft.clone()), &draft.to_string());
        }
        assert!(vault.save_entry(json!({"id": pin, "secondaryValue": "1111"})).is_err());
        let draft = |linked: &str| serde_json::from_value(json!({"id": pin, "title": "Front door", "linkedId": linked, "pin": "1111"})).unwrap();
        assert!(crate::pins::save(vault, draft("")).unwrap_err().contains("locked"), "a PIN could be replaced unseen");
        for photo in &photos {
            refused(vault.replace_entry_photo(photo, "image/png", PIXEL), "replacing a photo");
            refused(vault.delete_entry_photo(photo), "deleting a photo");
            refused(vault.set_cover_photo(photo), "a cover");
            refused(vault.require_photo_open(photo), "a cover in lists");
            assert!(!vault.may_be_cover(photo).unwrap());
        }
        for id in [note, question] {
            refused(vault.list_entry_photos(id), "photos");
            refused(vault.add_entry_photo(id, "image/png", PIXEL), "adding a photo");
        }
        assert_eq!(test.stored(), before, "nothing changed");
    }
    // Neither did the item that is open lose its rights.
    test.vault().save_note(Some(&other), "Other", "changed", None).unwrap();
}

/// A list's copy sent back would blank the item. It is refused even while the item is open.
#[test]
fn a_covered_copy_never_goes_back_into_the_vault() {
    let mut test = Test::new();
    let ids = test.locked();
    let covered = test.vault().list_entries().unwrap().remove(0);
    assert_eq!(covered["id"], ids[1].as_str());
    test.open(&ids[1]);
    let before = test.stored();
    refused(test.vault().save_entry(covered.clone()), "a covered copy");
    let mut copy = covered;
    copy["primaryValue"] = "typed over it".into();
    copy["secondaryValue"] = "x".into();
    refused(test.vault().save_entry(copy.clone()), "a covered copy typed over");
    copy.as_object_mut().unwrap().remove("id");
    refused(test.vault().save_entry(copy), "a covered copy as a new item");
    let note = test.vault().list_notes().unwrap().remove(0);
    test.open(&ids[0]);
    assert!(matches!(test.vault().save_rich_note(Some(&ids[0]), &note.title, &note.body, Some(&note.rich), None), Err(VaultError::InvalidNote)));
    assert_eq!(test.stored(), before);
    // Turned off meanwhile: the old copy is still no item.
    test.vault().turn_off_lock_code().unwrap();
    refused(test.vault().save_entry(json!({"id": ids[1], "covered": true, "secondaryValue": "x"})), "an old copy");
}

/// The window can neither put a lock on nor take one off with a save, whatever it sends.
#[test]
fn only_the_lock_function_writes_the_mark() {
    let mut test = Test::new();
    let ids = test.locked();
    let open_question = test.question("Mail");
    test.open(&ids[1]);
    let vault = test.vault();
    for network in ["", "Visa", "locked"] {
        vault.save_entry(json!({"id": ids[1], "network": network, "favorite": true})).unwrap();
    }
    vault.save_entry(json!({"id": open_question, "network": rules::MARK, "secondaryValue": "x"})).unwrap();
    let new = id_of(&vault.save_entry(json!({"type": "QUESTION", "title": "New", "primaryValue": "q", "secondaryValue": "a", "network": rules::MARK})).unwrap());
    assert!(test.mark(&ids[1]) && !test.mark(&open_question) && !test.mark(&new));
    test.open(&ids[0]);
    test.vault().save_note(Some(&ids[0]), "House", "changed", None).unwrap();
    test.open(&ids[2]);
    crate::pins::save(test.vault(), serde_json::from_value(json!({"id": ids[2], "title": "Back door", "linkedId": "", "pin": "7777"})).unwrap()).unwrap();
    assert!(test.mark(&ids[0]) && test.mark(&ids[2]));
    // A card's network is still a card's network.
    let card = test.vault().save_entry(json!({"type": "CARD", "title": "Card", "primaryValue": "4111111111111111", "network": "Visa"})).unwrap();
    assert_eq!(card["network"], "Visa");
}

/// Star, pin and groups go on without the code: that one field changes, on the stored item.
#[test]
fn a_star_and_a_group_change_nothing_else_of_a_locked_item() {
    let mut test = Test::new();
    let ids = test.locked();
    for id in &ids[..2] {
        let whole = |test: &mut Test| test.vault().stored_item_with_pins(id).unwrap().unwrap();
        let mut before = whole(&mut test);
        test.vault().set_item_favorite(id, true).unwrap();
        let after = whole(&mut test);
        assert_eq!(after["favorite"], true);
        before["favorite"] = true.into();
        assert_eq!(after, before, "the content and the edit time stay");
    }
    assert!(matches!(test.vault().set_item_favorite(&ids[2], true), Err(VaultError::EntryNotFound)), "a PIN has no star");
    let notes = test.vault().list_notes().unwrap();
    assert!(notes[0].favorite && notes[0].covered);
}

#[test]
fn locking_writes_one_ordinary_change_each_and_keeps_the_edit_time() {
    let mut test = Test::new();
    let ids = [test.note("House"), test.question("Bank"), test.pin("Door")];
    let login = id_of(&test.vault().save_entry(json!({"type": "PASSWORD", "title": "Mail", "secondaryValue": "pw"})).unwrap());
    let all: Vec<String> = ids.iter().cloned().chain([login.clone(), "gone".to_owned(), ids[0].clone()]).collect();
    assert!(matches!(test.vault().lock_items(&all), Err(VaultError::LockCodeOff)), "there is no code yet");
    test.vault().set_lock_code("048163").unwrap();
    let times = |test: &mut Test| -> Vec<i64> {
        test.vault().connection.prepare("SELECT updated_at FROM local_notes UNION ALL SELECT updated_at FROM local_entries ORDER BY 1").unwrap()
            .query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect()
    };
    let changes = |test: &mut Test| -> i64 { test.vault().connection.query_row("SELECT count(*) FROM sync_operations", [], |row| row.get(0)).unwrap() };
    let (time, count) = (times(&mut test), changes(&mut test));
    std::thread::sleep(std::time::Duration::from_millis(5));
    assert_eq!(test.vault().lock_items(&all).unwrap(), 3, "a login and an item that isn't here are left alone");
    assert_eq!((times(&mut test), changes(&mut test)), (time.clone(), count + 3));
    assert_eq!(test.vault().lock_items(&all).unwrap(), 0, "once");
    assert!(ids.iter().all(|id| test.mark(id)) && !test.mark(&login));
    // The pairing copy of this PC still reads: rows and their JSON agree.
    crate::migration_inventory::read(&test.vault().connection).unwrap();
    assert_eq!(test.vault().lock_view().unwrap().locked_items, 3);
    let ticket = test.vault().lock_gate().ticket();
    assert_eq!(test.vault().remove_locks(&all, Some(ticket)).unwrap(), Some(3));
    assert_eq!((times(&mut test), changes(&mut test)), (time, count + 6));
    assert!(!test.vault().list_notes().unwrap()[0].covered);
}

// ---------- The grant ----------

#[test]
fn an_open_item_closes_with_everything_that_should_close_it() {
    let mut test = Test::new();
    let ids = test.locked();
    let readable = |test: &mut Test, id: &str| test.vault().read_locked_item(id).is_ok();
    test.open(&ids[0]);
    let note = test.vault().read_locked_item(&ids[0]).unwrap().note.unwrap();
    assert!(note.body.contains(SECRET) && note.rich.contains(SECRET) && !note.covered && note.locked);
    let photos: Vec<EntryPhoto> = test.vault().list_entry_photos(&ids[0]).unwrap();
    assert_eq!(photos.len(), 1);
    assert!(!readable(&mut test, &ids[1]), "one item, not the next");
    assert!(test.vault().open_item(&ids[2], None).is_err());

    test.vault().lock_gate().leave(&ids[0]);
    assert!(!readable(&mut test, &ids[0]), "left");
    test.open(&ids[0]);
    test.vault().lock_gate().close();
    assert!(!readable(&mut test, &ids[0]), "the window was hidden or minimized");
    test.open(&ids[0]);
    test.restart();
    assert!(!readable(&mut test, &ids[0]), "the vault was locked");
    test.open(&ids[0]);
    test.vault().set_lock_code("6071").unwrap();
    assert!(!readable(&mut test, &ids[0]), "the code changed");
    test.open(&ids[1]);
    test.vault().delete_entry(&ids[1]).unwrap();
    assert!(!test.vault().is_open(&ids[1]), "deleted");
    test.open(&ids[0]);
    test.vault().lock_items(&ids[..1]).unwrap();
    assert!(!readable(&mut test, &ids[0]), "locked again");
    // A PIN that is open says nothing of its number here, and its page gets none.
    test.open(&ids[2]);
    assert!(matches!(test.vault().open_item(&ids[2], None), Ok(Some(None))));
    assert!(matches!(test.vault().read_locked_item(&ids[2]), Err(VaultError::EntryNotFound)));
}

// ---------- Tries ----------

#[test]
fn the_sixth_try_is_refused_even_when_it_is_right_and_after_a_restart() {
    let mut test = Test::new();
    test.locked();
    for left in (1..5).rev() {
        assert_eq!(test.vault().try_lock_code("1111").unwrap(), Tried::Wrong { left });
    }
    assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::Right, "the fifth may be right");
    assert_eq!(test.vault().try_lock_code("1111").unwrap(), Tried::Wrong { left: 4 }, "and then it counts anew");
    for _ in 0..3 {
        test.restart();
        test.vault().try_lock_code("2222").unwrap();
    }
    assert_eq!(test.vault().try_lock_code("3333").unwrap(), Tried::PasswordOnly, "a restart gives no try back");
    for _ in 0..2 {
        assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::PasswordOnly, "the right code is too late");
        assert!(test.vault().lock_view().unwrap().password_only);
        test.restart();
    }
    // A new code doesn't reset the count; only the master password does.
    test.vault().set_lock_code("6071").unwrap();
    assert_eq!(test.vault().try_lock_code("6071").unwrap(), Tried::PasswordOnly);
    test.vault().forget_wrong_codes().unwrap();
    assert_eq!(test.vault().try_lock_code("6071").unwrap(), Tried::Right);
    assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::Wrong { left: 4 }, "the old code is gone");
}

/// Twelve tries at once get no more answers than five in a row.
#[test]
fn tries_at_the_same_time_take_turns() {
    let mut test = Test::new();
    test.locked();
    let vault = Arc::new(Mutex::new(test.vault.take().unwrap()));
    let answers: Vec<Tried> = (0..12)
        .map(|_| {
            let vault = vault.clone();
            std::thread::spawn(move || vault.lock().unwrap().try_lock_code("1111").unwrap())
        })
        .collect::<Vec<_>>()
        .into_iter()
        .map(|thread| thread.join().unwrap())
        .collect();
    assert_eq!(answers.iter().filter(|answer| matches!(answer, Tried::Wrong { .. })).count(), 4);
    assert_eq!(answers.iter().filter(|answer| **answer == Tried::PasswordOnly).count(), 8, "the fifth, and every one after it");
    test.vault = Some(Arc::into_inner(vault).unwrap().into_inner().unwrap());
    assert_eq!(test.vault().wrong_codes().unwrap(), 5);
}

/// The count is in the database before the code is compared, so an app that is ended in between saved a wrong try.
#[test]
fn a_try_is_counted_before_it_is_answered() {
    let mut test = Test::new();
    test.locked();
    // Nothing can be saved: then nothing is answered either, the right code included.
    test.vault().connection.execute_batch("CREATE TRIGGER no_count BEFORE UPDATE OF wrong_count ON local_lock_code BEGIN SELECT RAISE(ABORT, 'full'); END;").unwrap();
    assert!(test.vault().try_lock_code("4907").is_err());
    // It can be raised, but not taken back: the right code was counted first.
    test.vault().connection.execute_batch("DROP TRIGGER no_count; CREATE TRIGGER no_reset BEFORE UPDATE OF wrong_count ON local_lock_code WHEN NEW.wrong_count = 0 BEGIN SELECT RAISE(ABORT, 'full'); END;").unwrap();
    assert!(test.vault().try_lock_code("4907").is_err());
    assert_eq!(test.vault().wrong_codes().unwrap(), 1);
    // A count somebody made senseless is no fresh start.
    test.vault().connection.execute_batch("DROP TRIGGER no_reset; UPDATE local_lock_code SET wrong_count = -3;").unwrap();
    assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::PasswordOnly);
}

/// No record: locked items stay shut for every code, and nothing counts as "turned off".
#[test]
fn without_a_known_code_only_the_master_password_opens() {
    let mut test = Test::new();
    let ids = test.locked();
    for broken in ["", "{}", "null", "{\"lockCode\":{\"on\":1}}", "not json"] {
        test.vault().connection.execute("UPDATE local_lock_code SET record_json = ?1", [broken]).unwrap();
        assert_eq!(test.vault().lock_state().unwrap(), State::Unknown, "{broken}");
        assert_eq!(test.vault().lock_needs(&ids[0]).unwrap(), Needs::MasterPassword);
        assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::PasswordOnly);
        assert_eq!(test.vault().wrong_codes().unwrap(), 0, "there was nothing to try");
        assert!(test.vault().list_notes().unwrap()[0].covered);
        assert!(matches!(test.vault().lock_items(&ids), Err(VaultError::LockCodeOff)));
        let view = test.vault().lock_view().unwrap();
        assert!(view.state == State::Unknown && view.password_only && view.manages && view.locked_items == 3);
    }
}

#[test]
fn turned_off_marked_items_open_like_others_and_lock_again_later() {
    let mut test = Test::new();
    let ids = test.locked();
    let revision = test.vault().change_revision().unwrap();
    test.vault().turn_off_lock_code().unwrap();
    assert!(test.vault().change_revision().unwrap() > revision, "the lists are read again");
    let note = test.vault().list_notes().unwrap().remove(0);
    assert!(note.locked && !note.covered && note.body.contains(SECRET));
    assert_eq!(test.vault().remove_locks(&ids[1..2], None).unwrap(), Some(1), "no code needed while it is off");
    test.vault().save_note(Some(&ids[0]), "House", "edited while off", None).unwrap();
    assert!(test.mark(&ids[0]), "the lock stays on it");
    test.vault().set_lock_code("6071").unwrap();
    assert!(test.vault().list_notes().unwrap()[0].covered);
    // The keypad's order is a choice of its own and outlives a new code.
    assert!(test.vault().lock_view().unwrap().scramble);
    test.vault().set_lock_scramble(false).unwrap();
    assert_eq!(test.vault().try_lock_code("6071").unwrap(), Tried::Right, "the same code");
    test.vault().set_lock_code("048163").unwrap();
    let view = test.vault().lock_view().unwrap();
    assert_eq!((view.scramble, view.digits, view.password_only), (false, Some(6), false));
    for refused in ["", "12345", "abcd", "٢٥٨٠"] {
        assert!(matches!(test.vault().set_lock_code(refused), Err(VaultError::InvalidLockCode)));
    }
}

// ---------- Where secrets may not be ----------

/// The database file, the changes that travel and a backup hold no salt, no check value and no content in clear.
#[test]
fn nothing_of_the_code_or_the_content_is_readable_on_disk_or_in_a_change() {
    let mut test = Test::new();
    let (pc, _) = enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
    announce(test.vault(), "host");
    transfer_to_this_pc(test.vault(), &pc);
    let ids = test.locked();
    let record: Value = serde_json::to_value(test.vault().lock_record().unwrap().unwrap().payload()).unwrap();
    let (salt, check) = (record["lockCode"]["salt"].as_str().unwrap().to_owned(), record["lockCode"]["check"].as_str().unwrap().to_owned());
    let raw = |text: &str| base64::Engine::decode(&base64::engine::general_purpose::STANDARD, text).unwrap();
    let needles: Vec<Vec<u8>> = vec![salt.clone().into_bytes(), check.clone().into_bytes(), raw(&salt), raw(&check), SECRET.into(), b"lockCode".to_vec(), b"House".to_vec()];
    // The signed changes, as they leave this PC.
    let changes: Vec<String> = test.vault().connection.prepare("SELECT entity_type || entity_id || payload_ciphertext || payload_nonce || record_version_json || hash FROM sync_operations").unwrap()
        .query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(changes.iter().any(|change| change.starts_with(rules::ENTITY_TYPE)), "the managing PC wrote its record");
    let mut places: Vec<(String, Vec<u8>)> = changes.into_iter().map(|change| ("a change".to_owned(), change.into_bytes())).collect();
    // A backup's parts before they are encrypted: the items whole and with their lock, and nothing of the code.
    let contents = test.vault().backup_contents(None).unwrap();
    let backup = serde_json::to_string(&contents.entries).unwrap();
    assert!(backup.contains(SECRET) && backup.matches("\"network\":\"LOCKED\"").count() == 3);
    let backup = format!("{backup}{:?}", (contents.groups.len(), &contents.links, contents.photos.len(), &contents.passkeys, &contents.appearance));
    assert!(!backup.contains(&salt) && !backup.contains(&check) && !backup.contains("lockCode"));
    test.vault = None;
    let mut folders = vec![test.directory.clone()];
    while let Some(folder) = folders.pop() {
        for file in std::fs::read_dir(folder).unwrap().map(|file| file.unwrap().path()) {
            if file.is_dir() { folders.push(file) } else { places.push((file.display().to_string(), std::fs::read(&file).unwrap())) }
        }
    }
    assert!(places.iter().any(|(name, bytes)| name.ends_with("vault.db") && bytes.len() > 10_000));
    for (place, bytes) in &places {
        for needle in &needles {
            assert!(!bytes.windows(needle.len()).any(|window| window == &needle[..]), "{place} holds {}", String::from_utf8_lossy(needle));
        }
    }
    drop(ids);
}

// ---------- Whose record counts ----------

#[test]
fn only_the_managing_phones_record_counts_and_it_is_kept() {
    let mut test = Test::new();
    enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
    let vault = test.vault();
    let works = |vault: &mut UnlockedVault, code: &str| {
        vault.refresh_lock_code().unwrap();
        vault.forget_wrong_codes().unwrap();
        vault.try_lock_code(code).unwrap() == Tried::Right
    };
    let view = vault.lock_view().unwrap();
    assert!(view.shared && !view.manages && view.state == State::Unknown && view.waiting.is_some());
    // Another member's, one that waits or was set aside, one under another ID, and one that isn't valid.
    store_received_change(vault, rules::ENTITY_TYPE, "tablet", 1, "android-vault", &payload_of("1111", 90), true);
    store_received_change(vault, rules::ENTITY_TYPE, "host", 1, "android-vault", &payload_of("2222", 80), false);
    store_received_change(vault, rules::ENTITY_TYPE, "host", 2, "another-id", &payload_of("3333", 70), true);
    store_received_change(vault, rules::ENTITY_TYPE, "host", 3, "android-vault", b"{\"lockCode\":{\"on\":true}}", true);
    for code in ["1111", "2222", "3333"] {
        assert!(!works(vault, code), "{code}");
    }
    assert_eq!(vault.lock_state().unwrap(), State::Unknown);
    store_received_change(vault, rules::ENTITY_TYPE, "host", 4, "android-vault", &payload_of("4907", 50), true);
    assert!(works(vault, "4907") && !works(vault, "1111"));
    store_received_change(vault, rules::ENTITY_TYPE, "host", 5, "android-vault", &payload_of("6071", 40), true);
    assert!(works(vault, "4907") && !works(vault, "6071"), "the newest set, not the last to arrive");
    // This PC may not decide while the phone manages.
    assert!(matches!(vault.set_lock_code("5555"), Err(VaultError::LockCodeManaged)));
    assert!(matches!(vault.turn_off_lock_code(), Err(VaultError::LockCodeManaged)));
    assert!(matches!(vault.set_lock_scramble(false), Err(VaultError::LockCodeManaged)));
    // Locking waits for the phone's update; opening never does.
    let note = vault.save_note(None, "House", SECRET, None).unwrap().id;
    let waiting = vault.lock_items(&[note.clone()]).unwrap_err().to_string();
    assert_eq!(waiting, "Update Nuvori on a paired device to use the lock code.");
    announce(vault, "host");
    assert_eq!(vault.lock_items(&[note.clone()]).unwrap(), 1);
    // Turned off by the phone, and on again.
    store_received_change(vault, rules::ENTITY_TYPE, "host", 6, "android-vault", b"{\"lockCode\":{\"on\":false,\"setAtMs\":60}}", true);
    vault.refresh_lock_code().unwrap();
    assert!(vault.lock_state().unwrap() == State::Off && !vault.list_notes().unwrap()[0].covered);
    store_received_change(vault, rules::ENTITY_TYPE, "host", 7, "android-vault", &payload_of("7777", 70), true);
    vault.refresh_lock_code().unwrap();
    assert!(vault.list_notes().unwrap()[0].covered && works(vault, "7777"));
    // Without the record (a new managing device that wrote none yet) the kept one stays in force.
    vault.connection.execute_batch("DELETE FROM sync_applied_operations WHERE mutation_id LIKE '%lock_code%';
        DELETE FROM sync_received_operations WHERE mutation_id LIKE '%lock_code%'; DELETE FROM sync_operations WHERE entity_type = 'lock_code';").unwrap();
    assert!(works(vault, "7777"));
    test.restart();
    assert_eq!(test.vault().try_lock_code("7777").unwrap(), Tried::Right);
}

/// After a takeover the former managing device's record counts nowhere, and the new one signs the code it kept.
#[test]
fn a_new_managing_pc_signs_the_code_it_kept_and_the_old_phones_no_longer_counts() {
    let mut test = Test::new();
    let (pc, _) = enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
    let vault = test.vault();
    store_received_change(vault, rules::ENTITY_TYPE, "host", 1, "android-vault", &payload_of("4907", 50), true);
    vault.refresh_lock_code().unwrap();
    transfer_to_this_pc(vault, &pc);
    let own = |vault: &UnlockedVault| -> i64 {
        vault.connection.query_row("SELECT count(*) FROM sync_operations WHERE entity_type = 'lock_code' AND device_id = ?1", [&pc], |row| row.get(0)).unwrap()
    };
    vault.refresh_lock_code().unwrap();
    assert_eq!(own(vault), 0, "the phone doesn't read it yet");
    assert_eq!(vault.set_lock_code("5555").unwrap_err().to_string(), "Update Nuvori on a paired device to use the lock code.");
    announce(vault, "host");
    vault.refresh_lock_code().unwrap();
    vault.refresh_lock_code().unwrap();
    assert_eq!(own(vault), 1, "once, by itself");
    assert_eq!(vault.try_lock_code("4907").unwrap(), Tried::Right);
    // The phone that managed before sets another code, later on every clock: ignored.
    store_received_change(vault, rules::ENTITY_TYPE, "host", 2, "android-vault", &payload_of("1111", 1 << 50), true);
    vault.refresh_lock_code().unwrap();
    assert_eq!(vault.try_lock_code("1111").unwrap(), Tried::Wrong { left: 4 });
    vault.set_lock_code("6071").unwrap();
    assert_eq!(own(vault), 2);
    vault.refresh_lock_code().unwrap();
    assert_eq!(vault.try_lock_code("6071").unwrap(), Tried::Right);
}

/// Turned off by a device that managed long ago, on again by the one after it, and then the role comes back: until the first
/// one signs the later code again, its old "off" opens nothing here.
#[test]
fn an_old_off_of_a_role_that_came_back_opens_nothing() {
    let mut test = Test::new();
    test.locked();
    let vault = test.vault();
    enroll_this_pc(vault, "android-vault", [7; 32], None);
    let off = |at: u64| serde_json::to_vec(&Record::Off { set_at_ms: at }.payload()).unwrap();
    store_received_change(vault, rules::ENTITY_TYPE, "host", 1, "android-vault", &off(50), true);
    vault.refresh_lock_code().unwrap();
    assert_eq!(vault.lock_state().unwrap(), State::On);
    assert_eq!(vault.try_lock_code("4907").unwrap(), Tried::Right);
    // A new one, from now, does turn it off.
    store_received_change(vault, rules::ENTITY_TYPE, "host", 2, "android-vault", &off(1 << 50), true);
    vault.refresh_lock_code().unwrap();
    assert_eq!(vault.lock_state().unwrap(), State::Off);
}

/// Chosen here while no other device was in the group: the group hears of it once one is.
#[test]
fn a_code_changed_while_alone_is_signed_again_for_the_next_device() {
    let mut test = Test::new();
    let (pc, _) = enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
    let vault = test.vault();
    announce(vault, "host");
    transfer_to_this_pc(vault, &pc);
    vault.set_lock_code("4907").unwrap();
    let signed = |vault: &UnlockedVault| -> i64 {
        vault.connection.query_row("SELECT count(*) FROM sync_operations WHERE entity_type = 'lock_code'", [], |row| row.get(0)).unwrap()
    };
    assert_eq!(signed(vault), 1);
    let at = vault.lock_record().unwrap().unwrap().set_at_ms();
    vault.keep_lock_record(&Record::parse_bytes(&payload_of("6071", at + 5)).unwrap()).unwrap();
    vault.refresh_lock_code().unwrap();
    vault.refresh_lock_code().unwrap();
    assert_eq!(signed(vault), 2, "once");
    assert_eq!(vault.try_lock_code("6071").unwrap(), Tried::Right);
}

/// A former managing device can write a time that nothing comes after. A change made here counts all the same.
#[test]
fn a_record_from_the_end_of_time_does_not_bring_an_old_code_back() {
    for round in 0..4 {
        let mut test = Test::new();
        let (pc, _) = enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
        let vault = test.vault();
        announce(vault, "host");
        store_received_change(vault, rules::ENTITY_TYPE, "host", 1, "android-vault", &payload_of("1111", rules::MAX_SET_AT_MS), true);
        vault.refresh_lock_code().unwrap();
        transfer_to_this_pc(vault, &pc);
        vault.refresh_lock_code().unwrap();
        for code in ["4907", "6071", "1928", "3370", "4907", "6071", "1928", "3370", "4907"] {
            vault.set_lock_code(code).unwrap();
            vault.refresh_lock_code().unwrap();
            assert_eq!(vault.try_lock_code(code).unwrap(), Tried::Right, "round {round}");
        }
        vault.turn_off_lock_code().unwrap();
        vault.refresh_lock_code().unwrap();
        assert_eq!(vault.lock_state().unwrap(), State::Off, "round {round}");
        // A device that still keeps the old record, and hears of this one alone, turns it off too.
        let off = vault.lock_record().unwrap().unwrap();
        let old = Record::parse_bytes(&payload_of("1111", rules::MAX_SET_AT_MS)).unwrap();
        assert_eq!(rules::effective(Some(&off), Some(&old), false), Some(&off));
    }
}

/// Pairing gives this PC the phone's master password, which opens every locked item: this PC's own is asked first then.
#[test]
fn a_vault_with_anything_locked_asks_before_it_takes_another_master_password() {
    let mut test = Test::new();
    let note = test.note("House");
    assert!(!test.vault().guards_items().unwrap(), "as easy as ever without a lock code");
    test.vault().set_lock_code("4907").unwrap();
    assert!(test.vault().guards_items().unwrap(), "a code is on");
    test.vault().turn_off_lock_code().unwrap();
    assert!(!test.vault().guards_items().unwrap());
    test.vault().set_lock_code("4907").unwrap();
    test.vault().lock_items(&[note.clone()]).unwrap();
    test.vault().turn_off_lock_code().unwrap();
    assert!(test.vault().guards_items().unwrap(), "off, but the note is marked");
    test.vault().delete_note(&note).unwrap();
    assert!(test.vault().guards_items().unwrap() && test.vault().lock_view().unwrap().guards_items, "in Recently deleted too");
    test.vault().empty_trash().unwrap();
    assert!(!test.vault().guards_items().unwrap());
    // Nothing known of a code, and something marked.
    let ids = test.locked();
    forget_record(&test.vault().connection).unwrap();
    assert!(!ids.is_empty() && test.vault().guards_items().unwrap());
}

// ---------- What survives ----------

#[test]
fn the_code_the_tries_the_locks_and_the_content_survive_leaving_and_a_removal() {
    for removed in [false, true] {
        let mut test = Test::new();
        enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
        announce(test.vault(), "host");
        store_received_change(test.vault(), rules::ENTITY_TYPE, "host", 1, "android-vault", &payload_of("4907", 50), true);
        test.vault().refresh_lock_code().unwrap();
        let ids = [test.note("House"), test.question("Bank"), test.pin("Door")];
        test.vault().lock_items(&ids).unwrap();
        test.vault().try_lock_code("1111").unwrap();
        // The phone changed the code just now, and this PC hasn't looked yet.
        store_received_change(test.vault(), rules::ENTITY_TYPE, "host", 2, "android-vault", &payload_of("6071", 60), true);
        if removed {
            test.vault().leave_after_removal("host", 1).unwrap();
        } else {
            test.vault().leave_group(true).unwrap();
        }
        test.restart();
        assert!(ids.iter().all(|id| test.mark(id)));
        assert_eq!(test.vault().wrong_codes().unwrap(), 1);
        assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::Wrong { left: 3 });
        assert_eq!(test.vault().try_lock_code("6071").unwrap(), Tried::Right, "the phone's last code");
        // The PC decides for itself now, before and after.
        let view = test.vault().lock_view().unwrap();
        assert!(view.manages && !view.shared && view.waiting.is_none());
        test.vault().set_lock_code("5838").unwrap();
        assert_eq!(test.vault().try_lock_code("5838").unwrap(), Tried::Right);

        // The history it signed for the next group holds the items whole and locked: a list's copies would have emptied them.
        let key = *test.vault().key_for_hello();
        for (id, field) in [(&ids[0], "notes"), (&ids[1], "secondaryValue"), (&ids[2], "secondaryValue")] {
            let change = crate::conflicts::operations_for(&test.vault().connection, "entry", id).unwrap().pop().unwrap();
            let payload: Value = serde_json::from_slice(&crate::payload::decrypt(&key, &change).unwrap()).unwrap();
            let content = payload["entry"][field].as_str().unwrap();
            assert!(content.contains(SECRET) || content == PIN, "{field} of {} is {content:?}", payload["entry"]["type"]);
            assert_eq!(payload["entry"]["network"], rules::MARK);
        }
        test.open(&ids[0]);
        assert!(test.vault().read_locked_item(&ids[0]).unwrap().note.unwrap().body.contains(SECRET));
    }
}

#[test]
fn an_emptied_vault_forgets_the_code_and_a_restore_keeps_it() {
    let mut test = Test::new();
    enroll_this_pc(test.vault(), "android-vault", [7; 32], None);
    store_received_change(test.vault(), rules::ENTITY_TYPE, "host", 1, "android-vault", &payload_of("4907", 50), true);
    test.vault().refresh_lock_code().unwrap();
    test.vault().try_lock_code("1111").unwrap();
    test.vault().leave_group(false).unwrap();
    assert_eq!((test.vault().lock_state().unwrap(), test.vault().wrong_codes().unwrap()), (State::Unknown, 0));

    let mut test = Test::new();
    let ids = test.locked();
    test.vault().try_lock_code("1111").unwrap();
    let contents = test.vault().backup_contents(None).unwrap();
    test.open(&ids[0]);
    test.vault().delete_note(&ids[0]).unwrap();
    // The backup's items come back as a restore writes them, with their locks; the code and the tries are this PC's.
    let vault = test.vault();
    vault.connection.execute_batch("DELETE FROM local_entries; DELETE FROM local_notes; DELETE FROM local_note_details; DELETE FROM local_entry_photos;").unwrap();
    for entry in &contents.entries {
        if entry["type"] == "NOTE" {
            vault.connection.execute("INSERT INTO local_notes VALUES (?1, ?2, ?3, 1, 1)", params![entry["id"].as_str(), entry["title"].as_str(), entry["notes"].as_str()]).unwrap();
            vault.connection.execute("INSERT INTO local_note_details VALUES (?1, ?2)", params![entry["id"].as_str(), entry.to_string()]).unwrap();
        } else {
            vault.connection.execute("INSERT INTO local_entries VALUES (?1, ?2, ?3, 1)", params![entry["id"].as_str(), entry["type"].as_str(), entry.to_string()]).unwrap();
        }
    }
    assert!(ids.iter().all(|id| test.mark(id)));
    assert_eq!(test.vault().wrong_codes().unwrap(), 1);
    refused(test.vault().read_locked_item(&ids[0]), "a restored item");
    assert_eq!(test.vault().try_lock_code("4907").unwrap(), Tried::Right);
}

#[test]
fn a_locked_item_comes_back_locked_from_recently_deleted_and_copies_are_locked() {
    let mut test = Test::new();
    let ids = test.locked();
    test.open(&ids[0]);
    let copy = test.vault().duplicate_note(&ids[0]).unwrap().id;
    assert!(test.mark(&copy) && test.vault().stored_note(&copy).unwrap().unwrap().body.contains(SECRET));
    test.vault().delete_note(&ids[0]).unwrap();
    test.open(&ids[1]);
    let copy = id_of(&test.vault().duplicate_entry(&ids[1]).unwrap());
    assert!(test.mark(&copy));
    test.vault().delete_entry(&ids[1]).unwrap();
    test.open(&ids[2]);
    test.vault().delete_entry(&ids[2]).unwrap();
    let trash = test.vault().trashed_items().unwrap();
    assert!(trash.len() == 3 && trash.iter().all(|item| item.locked));
    for item in trash {
        let restored = test.vault().restore_trashed(&item.id).unwrap();
        assert!(!restored.to_string().contains(SECRET));
        let id = restored["id"].as_str().unwrap().to_owned();
        assert!(test.mark(&id), "{}", item.item_type);
        refused(test.vault().read_locked_item(&id), "a restored item");
    }
    // One that wasn't locked comes back as it was.
    let open = test.note("Open");
    test.vault().delete_note(&open).unwrap();
    let item = test.vault().trashed_items().unwrap().remove(0);
    let restored = test.vault().restore_trashed(&item.id).unwrap();
    assert!(!test.mark(restored["id"].as_str().unwrap()));
}

/// What was open doesn't stay open for an item that went away and came back, was locked again elsewhere, or after a join.
#[test]
fn an_item_that_changed_elsewhere_asks_again() {
    let mut test = Test::new();
    let ids = test.locked();
    // Deleted on another device, and brought back there.
    test.open(&ids[1]);
    let row: String = test.vault().connection.query_row("SELECT data_json FROM local_entries WHERE id = ?1", [&ids[1]], |row| row.get(0)).unwrap();
    test.vault().connection.execute("DELETE FROM local_entries WHERE id = ?1", [&ids[1]]).unwrap();
    test.vault().refresh_lock_code().unwrap();
    test.vault().connection.execute("INSERT INTO local_entries VALUES (?1, 'QUESTION', ?2, 1)", params![ids[1], row]).unwrap();
    refused(test.vault().read_locked_item(&ids[1]), "an item that came back");
    // Its lock taken off here while it is open, and put on again elsewhere.
    test.open(&ids[0]);
    test.vault().remove_locks(&ids[..1], None).unwrap();
    lock_row(&test.vault().connection, &ids[0]).unwrap();
    refused(test.vault().read_locked_item(&ids[0]), "an item that was locked again");
    // A join: another lock code counts from here on.
    test.open(&ids[1]);
    forget_record(&test.vault().connection).unwrap();
    refused(test.vault().read_locked_item(&ids[1]), "an item opened under the code of before");
}

/// A PIN that was changed before the lock went on: the one it replaced, in Recently deleted, is locked with it.
#[test]
fn a_lock_covers_the_copies_in_recently_deleted_too() {
    let mut test = Test::new();
    let pin = test.pin("Door");
    test.vault().save_pin_entry(json!({"id": pin, "secondaryValue": "55#1"})).unwrap();
    test.vault().set_lock_code("4907").unwrap();
    test.vault().lock_items(&[pin]).unwrap();
    let trash = test.vault().trashed_items().unwrap();
    assert!(trash.len() == 1 && trash[0].locked);
    let restored = test.vault().restore_trashed(&trash[0].id).unwrap();
    assert!(test.mark(restored["id"].as_str().unwrap()));
}

/// A copy of a question that is named after itself is locked with it, and its name says no more than the original's.
#[test]
fn the_copy_of_an_item_without_a_name_shows_nothing_of_it() {
    let mut test = Test::new();
    let text = format!("{SECRET} was the name of your first pet");
    let question = id_of(&test.vault().save_entry(json!({"type": "QUESTION", "title": text, "primaryValue": format!("{text}?"), "secondaryValue": "Rex"})).unwrap());
    let note = test.vault().save_note(None, &format!("{SECRET} first line"), &format!("{SECRET} first line\nmore"), None).unwrap().id;
    test.vault().set_lock_code("4907").unwrap();
    test.vault().lock_items(&[question.clone(), note.clone()]).unwrap();
    test.open(&question);
    test.vault().duplicate_entry(&question).unwrap();
    test.open(&note);
    test.vault().duplicate_note(&note).unwrap();
    let vault = test.vault();
    let shown = serde_json::to_string(&(vault.list_notes().unwrap(), vault.list_entries().unwrap())).unwrap();
    assert!(!shown.contains(SECRET) && vault.list_notes().unwrap().len() == 2, "{shown}");
}

/// A note from a version that kept no details gets its lock too, and nothing else of it changes.
#[test]
fn the_other_version_of_a_conflict_locks_the_one_shown_here() {
    let mut test = Test::new();
    let ids = [test.note("House"), test.question("Bank"), test.pin("Door")];
    let login = id_of(&test.vault().save_entry(json!({"type": "PASSWORD", "title": "Shop", "secondaryValue": "x", "tertiaryValue": "https://shop.example"})).unwrap());
    let old = test.note("Old");
    test.vault().connection.execute("DELETE FROM local_note_details WHERE id = ?1", [&old]).unwrap();
    test.vault().set_lock_code("4907").unwrap();
    for id in ids.iter().chain([&login, &old]) {
        lock_row(&test.vault().connection, id).unwrap();
    }
    assert!(ids.iter().chain([&old]).all(|id| test.mark(id)) && !test.mark(&login));
    test.open(&ids[0]);
    let note = test.vault().read_locked_item(&ids[0]).unwrap().note.unwrap();
    assert!(note.body.contains(SECRET) && note.rich.contains(SECRET) && note.tags == "home");
    test.open(&old);
    assert!(test.vault().read_locked_item(&old).unwrap().note.unwrap().body.contains(SECRET));
    test.vault().save_note(Some(&old), "Old", "edited", None).unwrap();
}
