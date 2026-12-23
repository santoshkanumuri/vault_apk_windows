//! Protocol `lock-code-v1` ([FEATURE]), shared with Android: one short code for the whole vault that opens the
//! notes, security questions and PINs the owner locked. The shared vectors are `fixtures/lock-code-v1.json`
//! (also `docs/lock/`), byte-identical with Android's.
//!
//! - **The mark**: a locked item's `network` field is [MARK]. Only the types in [LOCKABLE] can carry it; on any
//!   other type the field means what it always meant. It travels with the item like every other field.
//! - **The record**: entity type [ENTITY_TYPE], entity ID = the vault ID, always an upsert, plaintext
//!   `{"lockCode":{…}}`, encrypted like every other change. It holds no code: a random salt and a check value,
//!   HMAC-SHA256 of [LABEL] under an Argon2id key of the digits (64 MiB). The vault ID is not part of it, so the
//!   code outlives a change of group. A code has 10,000 or a million values, so whoever reads the open database
//!   can find it: what protects it is the vault's own encryption and the five tries ([WRONG_TRIES]).
//! - Only the current managing device's record counts ([current]). Each device keeps the last one that counted
//!   (`locked_items.rs`), which stays in force until the next managing device writes its own ([state]).
//! - An invalid change is stored and applied like a valid one and ignored when it is read, never set aside, as
//!   with `sync_schedule.rs`.
//!
//! Nothing here logs. `Debug` of a record leaves out its salt and check value.

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use serde_json::{Map, Value, json};
use sha2::Sha256;
use zeroize::Zeroizing;

pub const FEATURE: &str = "lock-code-v1";
pub const ENTITY_TYPE: &str = "lock_code";
/// The item types a lock can go on. The one list: nothing else names them.
pub const LOCKABLE: [&str; 3] = ["NOTE", "QUESTION", crate::item_types::PIN];
/// The item field that carries the mark, and its one value. Anything else there is no mark.
pub const MARK_FIELD: &str = "network";
pub const MARK: &str = "LOCKED";
/// Wrong codes in a row, on one device and for all items together, until only the master password opens them.
pub const WRONG_TRIES: u32 = 5;

const BODY: &str = "lockCode";
const LABEL: &str = "nuvori-lock-code-v1";
const MEMORY_KIB: u32 = 65_536;
const PARALLELISM: u32 = 1;
/// What this PC writes; it reads up to [MAX_ITERATIONS].
const ITERATIONS: u32 = 3;
const MAX_ITERATIONS: u32 = 64;
/// Times stay below 2^53, so that every platform reads them exactly.
pub(crate) const MAX_SET_AT_MS: u64 = (1 << 53) - 1;

/// The lock code as its record holds it.
#[derive(Clone, PartialEq, Eq)]
pub struct Code {
    pub digits: usize,
    pub scramble: bool,
    pub set_at_ms: u64,
    salt: [u8; 16],
    iterations: u32,
    check: [u8; 32],
}

#[derive(Clone, PartialEq, Eq)]
pub enum Record {
    On(Code),
    /// Turned off: marked items open like any other.
    Off { set_at_ms: u64 },
}

impl std::fmt::Debug for Record {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Record").field("on", &self.is_on()).field("set_at_ms", &self.set_at_ms()).finish_non_exhaustive()
    }
}

impl Code {
    /// The record of a new code; `None` when `code` isn't 4 or 6 digits 0-9.
    pub fn create(code: &str, scramble: bool, set_at_ms: u64, salt: [u8; 16]) -> Option<Self> {
        if !valid_code(code) {
            return None;
        }
        let check = keyed(code, &salt, ITERATIONS)?.finalize().into_bytes().into();
        Some(Self { digits: code.len(), scramble, set_at_ms: set_at_ms.min(MAX_SET_AT_MS), salt, iterations: ITERATIONS, check })
    }

    /// The same code, with its keypad scrambled or not.
    pub fn with_scramble(&self, scramble: bool, set_at_ms: u64) -> Self {
        Self { scramble, set_at_ms, ..self.clone() }
    }

    /// True when `typed` is this code. One Argon2id run (64 MiB); the values compare in constant time.
    pub fn matches(&self, typed: &str) -> bool {
        valid_code(typed) && typed.len() == self.digits
            && keyed(typed, &self.salt, self.iterations).is_some_and(|mac| mac.verify_slice(&self.check).is_ok())
    }
}

impl Record {
    pub fn is_on(&self) -> bool {
        matches!(self, Self::On(_))
    }

    pub fn set_at_ms(&self) -> u64 {
        match self {
            Self::On(code) => code.set_at_ms,
            Self::Off { set_at_ms } => *set_at_ms,
        }
    }

    /// The record in a decrypted payload, or `None` when it breaks the protocol: a `lockCode` object with `on` true
    /// or false and `setAtMs` a whole number from 0 to 2^53 - 1; when on also `digits` 4 or 6, `scramble`, the
    /// fixed Argon2id memory and lanes, 3 to 64 passes, and salt and check in canonical padded base64. A fraction or
    /// a text is not a whole number. Extra keys are ignored, and so is a code left in a record that is off.
    pub fn parse(payload: &Value) -> Option<Self> {
        let body = payload.as_object()?.get(BODY)?.as_object()?;
        let set_at_ms = body.get("setAtMs")?.as_u64().filter(|at| *at <= MAX_SET_AT_MS)?;
        if !body.get("on")?.as_bool()? {
            return Some(Self::Off { set_at_ms });
        }
        if body.get("memoryKib")?.as_u64()? != u64::from(MEMORY_KIB) || body.get("parallelism")?.as_u64()? != u64::from(PARALLELISM) {
            return None;
        }
        Some(Self::On(Code {
            digits: match body.get("digits")?.as_u64()? {
                4 => 4,
                6 => 6,
                _ => return None,
            },
            scramble: body.get("scramble")?.as_bool()?,
            set_at_ms,
            salt: bytes(body, "salt")?,
            iterations: u32::try_from(body.get("iterations")?.as_u64()?).ok().filter(|passes| (ITERATIONS..=MAX_ITERATIONS).contains(passes))?,
            check: bytes(body, "check")?,
        }))
    }

    /// [Self::parse] from the exact bytes: anything that isn't one whole JSON text is no record.
    pub fn parse_bytes(plaintext: &[u8]) -> Option<Self> {
        Self::parse(&serde_json::from_slice(plaintext).ok()?)
    }

    pub fn payload(&self) -> Value {
        match self {
            Self::Off { set_at_ms } => json!({BODY: {"on": false, "setAtMs": set_at_ms}}),
            Self::On(code) => json!({BODY: {
                "on": true, "digits": code.digits, "scramble": code.scramble, "setAtMs": code.set_at_ms,
                "salt": STANDARD.encode(code.salt), "memoryKib": MEMORY_KIB, "iterations": code.iterations,
                "parallelism": PARALLELISM, "check": STANDARD.encode(code.check),
            }}),
        }
    }
}

fn valid_code(code: &str) -> bool {
    matches!(code.len(), 4 | 6) && code.bytes().all(|digit| digit.is_ascii_digit())
}

fn keyed(code: &str, salt: &[u8; 16], iterations: u32) -> Option<Hmac<Sha256>> {
    let params = Params::new(MEMORY_KIB, iterations, PARALLELISM, Some(32)).ok()?;
    let mut key = Zeroizing::new([0_u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params).hash_password_into(code.as_bytes(), salt, &mut *key).ok()?;
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&*key).ok()?;
    mac.update(LABEL.as_bytes());
    Some(mac)
}

fn bytes<const N: usize>(body: &Map<String, Value>, key: &str) -> Option<[u8; N]> {
    let text = body.get(key)?.as_str()?;
    let decoded = STANDARD.decode(text).ok()?;
    // Only the one canonical spelling, padding included.
    (STANDARD.encode(&decoded) == text).then_some(())?;
    decoded.try_into().ok()
}

/// A valid stored record, with its author and change hash.
#[derive(Clone, Debug)]
pub struct Candidate {
    pub author: String,
    pub hash: String,
    pub record: Record,
}

/// The record that counts: among those written by `manager` (the managing device now, if any) the greatest `setAtMs`,
/// then the greatest change hash in UTF-8 byte order. Every other device's is ignored, a former managing device's too.
pub fn current<'a>(candidates: &'a [Candidate], manager: Option<&str>) -> Option<&'a Candidate> {
    let manager = manager?;
    candidates
        .iter()
        .filter(|candidate| candidate.author == manager)
        .max_by(|a, b| (a.record.set_at_ms(), a.hash.as_bytes()).cmp(&(b.record.set_at_ms(), b.hash.as_bytes())))
}

/// The time a new record carries: now, but always after the one before it, so a clock set back loses nothing. A record from
/// far ahead is no exception, and a new managing device signs it unchanged: with an earlier time, a code turned off here would
/// stay on where the old record is still kept ([effective]). The same rule as Android's.
pub fn next_set_at(now_ms: u64, previous: Option<&Record>) -> u64 {
    now_ms.max(previous.map_or(0, |record| record.set_at_ms().saturating_add(1))).min(MAX_SET_AT_MS)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    On,
    Off,
    /// No code is known here. Locked items never count as open then: the master password opens them.
    Unknown,
}

/// The managing device's record wins; until there is one, the one this device kept.
pub fn state(current: Option<&Record>, kept: Option<&Record>) -> State {
    match current.or(kept) {
        Some(Record::On(_)) => State::On,
        Some(Record::Off { .. }) => State::Off,
        None => State::Unknown,
    }
}

pub fn is_lockable(item_type: &str) -> bool {
    LOCKABLE.contains(&item_type)
}

/// True when an item of `item_type` whose [MARK_FIELD] holds `mark` is locked.
pub fn is_marked(item_type: &str, mark: &str) -> bool {
    is_lockable(item_type) && mark == MARK
}

/// [is_marked] of an item in the JSON it is stored and synced in.
pub fn is_locked(entry: &Value) -> bool {
    is_marked(entry["type"].as_str().unwrap_or_default(), entry[MARK_FIELD].as_str().unwrap_or_default())
}

/// What opening an item takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Needs {
    Nothing,
    Code,
    MasterPassword,
}

pub fn opens(item_type: &str, mark: &str, state: State, wrong: u32) -> Needs {
    match state {
        _ if !is_marked(item_type, mark) => Needs::Nothing,
        State::Off => Needs::Nothing,
        State::On if wrong < WRONG_TRIES => Needs::Code,
        State::On | State::Unknown => Needs::MasterPassword,
    }
}

/// Whether the managing device writes the record it kept as its own, by itself: after it took the role over it has
/// none yet, and a device paired later would know no code; one of its own ([own]) that is older than the kept record is from
/// before it was alone, or before another device managed in between. Only with another active device, once all announced
/// [FEATURE], and not while a handover is still open. The same rule as Android's `LockCodeRules.inherits`.
pub fn inherits(manages: bool, transfer_pending: bool, others: usize, all_announced: bool, own: Option<&Record>, kept: Option<&Record>) -> bool {
    manages && !transfer_pending && others > 0 && all_announced && waits(own, kept)
}

/// Whether the kept record is newer than the one in the group.
fn waits(current: Option<&Record>, kept: Option<&Record>) -> bool {
    kept.is_some_and(|kept| current.is_none_or(|current| kept.set_at_ms() > current.set_at_ms()))
}

/// The record this device goes by: the group's `current` one, else the one it `kept`. On the managing device a kept record
/// that is newer wins, and waits to be signed ([inherits]). On the others only an "off" gives way to a newer kept code: the
/// role came back to a device that had turned the code off long ago, and until it hears of the later one its old "off"
/// opens nothing here. The same rule as Android's `LockCodeRules.effective`.
pub fn effective<'a>(current: Option<&'a Record>, kept: Option<&'a Record>, manages: bool) -> Option<&'a Record> {
    let Some(record) = current else { return kept };
    let stays_locked = !record.is_on() && kept.is_some_and(Record::is_on);
    if waits(current, kept) && (manages || stays_locked) { kept } else { current }
}

/// The mark of an item made from two copies: locked when either is.
pub fn merged_mark<'a>(mine: &'a str, theirs: &'a str) -> &'a str {
    if theirs == MARK { theirs } else { mine }
}

/// Why turning on, changing or locking waits, worded like `item_types::pins_waiting_line`.
pub fn waiting_line(devices: &[String]) -> String {
    match devices {
        [one] => format!("Update Nuvori on {one} to use the lock code."),
        [first, second] => format!("Update Nuvori on {first} and {second} to use the lock code."),
        _ => format!("Update Nuvori on your other {} devices to use the lock code.", devices.len()),
    }
}

/// What a locked item without a name of its own is called while it is closed ([own_name]).
pub fn cover_name(item_type: &str) -> &'static str {
    match item_type {
        "NOTE" => "Note",
        "QUESTION" => "Security question",
        _ => "PIN",
    }
}

/// Whether `title` is a name of its own, or only the first words of what the item holds (`content`): a question
/// saved without a name is named after its question, up to 120 characters of it (`itemForm.ts`), and a copy of it adds
/// " copy" (`item_copy.rs`). List marks, quote marks and the dots of a cut text make no name of it either. A title that
/// holds the whole question is none, as on Android ([holds_question]).
pub fn own_name(title: &str, content: &str) -> bool {
    /// From this many characters on, or when it ends with dots, a title that the content starts with was cut from it.
    const CUT: usize = 60;
    fn fold(text: &str) -> String {
        const MARKS: [char; 14] = ['"', '\'', '“', '”', '„', '‘', '’', '«', '»', '#', '*', '-', '•', '>'];
        text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
            .trim_start_matches(MARKS.as_slice()).trim_start()
            .trim_end_matches(|end| MARKS.contains(&end) || ['.', '…', '?', ' '].contains(&end)).to_owned()
    }
    let mut title = title.trim();
    while let Some((at, _)) = title.char_indices().rev().nth(4).filter(|(at, _)| title[*at..].eq_ignore_ascii_case(" copy")) {
        title = title[..at].trim_end();
    }
    let dots = title.ends_with('…') || title.ends_with("...");
    let (title, content) = (fold(title), fold(content));
    let cut = (dots || title.encode_utf16().count() >= CUT) && content.starts_with(&title);
    title.is_empty() || !(content == title || cut)
}

/// Whether `title` holds all of `question`, whatever stands around it (`LockRules.namedByItself` on Android).
pub fn holds_question(title: &str, question: &str) -> bool {
    let question = question.trim().to_lowercase();
    !question.is_empty() && title.to_lowercase().contains(&question)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Byte-identical with Android's copy and with `docs/lock/lock-code-v1.json`.
    const VECTORS: &str = include_str!("../fixtures/lock-code-v1.json");

    fn vectors() -> Value {
        serde_json::from_str(VECTORS).unwrap()
    }

    fn cases<'a>(vectors: &'a Value, key: &str) -> &'a Vec<Value> {
        let cases = vectors[key].as_array().unwrap();
        assert!(!cases.is_empty(), "{key}");
        cases
    }

    fn text(value: &Value) -> &str {
        value.as_str().unwrap()
    }

    /// "on" and "off" of the state and inherit cases.
    fn record(value: &Value) -> Option<Record> {
        match value.as_str()? {
            "on" => Some(Record::On(Code { digits: 4, scramble: true, set_at_ms: 1, salt: [0; 16], iterations: 3, check: [0; 32] })),
            "off" => Some(Record::Off { set_at_ms: 1 }),
            other => panic!("{other}"),
        }
    }

    #[test]
    fn the_shared_vectors_describe_this_protocol() {
        assert_eq!(VECTORS, include_str!("../../docs/lock/lock-code-v1.json"));
        let vectors = vectors();
        for (key, value) in [("feature", FEATURE), ("entityType", ENTITY_TYPE), ("label", LABEL), ("mark", MARK), ("markField", MARK_FIELD)] {
            assert_eq!(text(&vectors[key]), value);
        }
        assert_eq!(vectors["lockableTypes"], json!(LOCKABLE));
        assert_eq!(vectors["wrongTries"], WRONG_TRIES);
        assert_eq!(vectors["maxSetAtMs"], MAX_SET_AT_MS);
        assert!(crate::protocol::SYNC_FEATURES.contains(&FEATURE), "this build announces it");
        // Every section is used below; `easy` is a hint of the setup page (`src/lib/lock.test.mjs`).
        let sections: Vec<&String> = vectors.as_object().unwrap().iter().filter(|(_, value)| value.as_array().is_some_and(|list| list[0].is_object())).map(|(key, _)| key).collect();
        assert_eq!(sections, ["check", "current", "easy", "inherit", "merge", "opens", "parse", "state"]);
    }

    #[test]
    fn records_parse_as_the_vectors_say() {
        for case in cases(&vectors(), "parse") {
            let read = Record::parse_bytes(text(&case["plaintext"]).as_bytes());
            assert_eq!(read.is_some(), case["valid"] == true, "{}", case["name"]);
            if let Some(read) = read {
                assert_eq!((Some(read.is_on()), Some(read.set_at_ms())), (case["on"].as_bool(), case["setAtMs"].as_u64()), "{}", case["name"]);
                // Written again it is the same record, and one that is off holds nothing of a code.
                assert_eq!(Record::parse(&read.payload()), Some(read.clone()));
                if !read.is_on() {
                    assert_eq!(read.payload()["lockCode"].as_object().unwrap().len(), 2);
                }
            }
        }
    }

    #[test]
    fn codes_match_as_the_vectors_say() {
        for case in cases(&vectors(), "check") {
            let Some(Record::On(code)) = Record::parse(&json!({"lockCode": case["record"]})) else { panic!("{}", case["name"]) };
            assert_eq!(code.matches(text(&case["code"])), case["matches"] == true, "{}", case["name"]);
            if case["matches"] == true {
                // Written here, the same code and salt give the same record.
                let made = Code::create(text(&case["code"]), code.scramble, code.set_at_ms, code.salt).unwrap();
                assert_eq!(Record::On(made).payload()["lockCode"], case["record"], "{}", case["name"]);
            }
        }
        for refused in ["", "123", "12345", "1234567", "12a4", " 1234", "１２３４"] {
            assert!(Code::create(refused, true, 0, [0; 16]).is_none(), "{refused}");
        }
    }

    #[test]
    fn only_the_managing_devices_newest_record_counts() {
        for case in cases(&vectors(), "current") {
            let candidates: Vec<Candidate> = case["candidates"].as_array().unwrap().iter().map(|row| Candidate {
                author: text(&row[0]).to_owned(),
                hash: text(&row[1]).to_owned(),
                record: Record::Off { set_at_ms: row[2].as_u64().unwrap() },
            }).collect();
            assert_eq!(current(&candidates, case["manager"].as_str()).map(|found| found.hash.as_str()), case["current"].as_str(), "{}", case["name"]);
        }
        assert_eq!(next_set_at(50, Some(&Record::Off { set_at_ms: 100 })), 101, "a clock set back");
        assert_eq!(next_set_at(500, Some(&Record::Off { set_at_ms: 100 })), 500);
        assert_eq!(next_set_at(u64::MAX, None), MAX_SET_AT_MS);
    }

    #[test]
    fn the_state_and_what_opens_an_item() {
        let vectors = vectors();
        let named = |name: &Value| match text(name) { "on" => State::On, "off" => State::Off, "unknown" => State::Unknown, other => panic!("{other}") };
        for case in cases(&vectors, "state") {
            assert_eq!(state(record(&case["current"]).as_ref(), record(&case["kept"]).as_ref()), named(&case["state"]), "{}", case["name"]);
        }
        for case in cases(&vectors, "opens") {
            let needs = match text(&case["needs"]) { "nothing" => Needs::Nothing, "code" => Needs::Code, "masterPassword" => Needs::MasterPassword, other => panic!("{other}") };
            let wrong = case["wrong"].as_u64().unwrap_or(0) as u32;
            assert_eq!(opens(text(&case["type"]), text(&case["mark"]), named(&case["state"]), wrong), needs, "{}", case["name"]);
        }
        // Every type this build reads: only the three in the list can be locked, and then never without a check.
        for kind in crate::item_types::every_known() {
            let needs = opens(kind, MARK, State::Unknown, 0);
            assert_eq!(needs, if is_lockable(kind) { Needs::MasterPassword } else { Needs::Nothing }, "{kind}");
            assert_eq!(is_locked(&json!({"type": kind, "network": MARK})), is_lockable(kind));
        }
        assert!(!is_locked(&json!({"type": "NOTE"})) && !is_locked(&json!({"type": "NOTE", "network": 1})));
    }

    #[test]
    fn a_new_managing_device_writes_the_record_it_kept() {
        for case in cases(&vectors(), "inherit") {
            let flag = |key: &str| case[key].as_bool().unwrap();
            assert_eq!(
                inherits(flag("manages"), flag("transferPending"), case["others"].as_u64().unwrap() as usize, flag("allAnnounced"),
                    record(&case["own"]).as_ref(), record(&case["kept"]).as_ref()),
                flag("write"), "{}", case["name"]);
        }
    }

    #[test]
    fn an_old_off_opens_nothing_after_the_role_came_back() {
        let on = |at| Record::On(Code::create("4907", true, at, [9; 16]).unwrap());
        let off = |at| Record::Off { set_at_ms: at };
        assert_eq!(effective(Some(&off(5)), Some(&on(9)), false), Some(&on(9)), "a later code holds until the device signs it again");
        assert_eq!(effective(Some(&off(9)), Some(&on(5)), false), Some(&off(9)), "turned off by the managing device");
        assert_eq!(effective(Some(&on(5)), Some(&on(9)), false), Some(&on(5)), "between two codes the group's counts");
        assert_eq!(effective(Some(&on(5)), Some(&off(9)), false), Some(&on(5)), "nothing kept here opens anything");
        assert_eq!(effective(Some(&on(5)), Some(&off(9)), true), Some(&off(9)), "its own later choice");
        assert_eq!((effective(None, Some(&on(9)), false), effective(None, None, true)), (Some(&on(9)), None));
        assert!(inherits(true, false, 1, true, Some(&off(5)), Some(&on(9))) && !inherits(true, false, 1, true, Some(&on(9)), Some(&on(9))));
    }

    #[test]
    fn an_item_made_from_two_copies_is_locked_when_either_is() {
        for case in cases(&vectors(), "merge") {
            assert_eq!(merged_mark(text(&case["mine"]), text(&case["theirs"])), text(&case["result"]));
        }
    }

    #[test]
    fn a_record_says_nothing_of_its_code_when_it_is_printed() {
        let record = Record::On(Code::create("4907", true, 7, [9; 16]).unwrap());
        let printed = format!("{record:?} {:?}", Candidate { author: "a".into(), hash: "h".into(), record: record.clone() });
        let payload = record.payload();
        for secret in [text(&payload["lockCode"]["salt"]), text(&payload["lockCode"]["check"]), "4907"] {
            assert!(!printed.contains(secret), "{printed}");
        }
    }

    #[test]
    fn a_name_that_only_repeats_the_content_is_no_name() {
        let question = "What was the name of the street where you lived when you were eleven years old and went to the school with the green roof on the hill?";
        assert!(own_name("Bank", question) && own_name("What was", question), "a short name may start like it");
        assert!(!own_name(question, question));
        assert!(!own_name(&question.chars().take(120).collect::<String>(), question));
        assert!(!own_name(" first  pet ", "First pet?"));
        assert!(own_name("Old mail account", "Favorite teacher?"));
        // A copy, a cut text and a list or quote mark add no name.
        for title in ["First pet? copy", "first pet copy copy", "\"First pet?\"", "First p…", "First pe..."] {
            assert!(!own_name(title, "First pet?"), "{title}");
        }
        assert!(!own_name(&format!("{} copy", question.chars().take(120).collect::<String>()), question));
        assert!(!own_name("Wifi is swordfish", "# Wifi is swordfish") && !own_name("Wifi is swordfish", "- Wifi is swordfish"));
        for title in ["Copy", " copy", "Bank copy", "First", "é copy"] {
            assert!(own_name(title, "First pet?"), "{title}");
        }
        assert!(holds_question("Bank: first pet?", " First pet? ") && !holds_question("Bank: first pet", "First pet?") && !holds_question("Bank", " "));
        assert_eq!(cover_name("QUESTION"), "Security question");
    }

    #[test]
    fn the_waiting_line_names_the_devices() {
        let names = |count: usize| ["Pixel", "Tablet", "Laptop"][..count].iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
        assert_eq!(waiting_line(&names(1)), "Update Nuvori on Pixel to use the lock code.");
        assert_eq!(waiting_line(&names(2)), "Update Nuvori on Pixel and Tablet to use the lock code.");
        assert_eq!(waiting_line(&names(3)), "Update Nuvori on your other 3 devices to use the lock code.");
    }
}
