//! Protocol `sync-schedule-v1` ([FEATURE]), shared with Android: one background Wi-Fi interval for
//! the whole vault, chosen by the managing device, like its master password. Builds on the sync
//! windows of `sync_windows.rs`: a device on interval N joins window index i only when
//! floorMod(i, N) == 0, so 1, 2 and 4 are every 15, 30 and 60 minutes.
//!
//! - Entity type [ENTITY_TYPE], entity id = the vault ID, always an upsert. Plaintext payload
//!   `{"syncSchedule":{"everyWindows":N,"setAtMs":T}}`, encrypted like every other change. Extra keys
//!   are ignored; anything else makes the change invalid. An invalid change is stored and applied
//!   like a valid one (never set aside, which would hold back its author's later changes), and
//!   ignored when the value is read.
//! - Applying it stores nothing: the value is read from the stored changes ([current]), as
//!   `master_password.rs` reads password checks. Only the current managing device's changes count.
//! - Written only by the managing device, and only while every other active member announced
//!   [FEATURE] (`appearance::gate_open_for`): released builds keep a change of an unknown type
//!   waiting for an update and carry on with the writer's later changes, but they can't show the
//!   choice, and the change would only count once they update.
//! - This PC keeps dialing in every window whatever the value (it is the device phones meet); it
//!   stores, relays and shows the setting, and offers the choice when it is the managing device.
//!
//! The vectors in `fixtures/sync-schedule-v1.json` are byte-identical with Android's.

use serde_json::{Value, json};

pub const FEATURE: &str = "sync-schedule-v1";
pub const ENTITY_TYPE: &str = "sync_schedule";
/// Every window (15 minutes): the value before the managing device chose one.
pub const DEFAULT_EVERY_WINDOWS: u64 = 1;
/// The intervals a managing device may choose, in sync windows.
pub const CHOICES: [u64; 3] = [1, 2, 4];
/// Times stay below 2^53, so that every platform reads them exactly.
const SET_AT_LIMIT: u64 = 1 << 53;

/// One managing device's choice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Schedule {
    pub every_windows: u64,
    pub set_at_ms: u64,
}

/// True for an interval a device may use: 1, 2 or 4 windows.
pub fn valid_every(every_windows: u64) -> bool {
    CHOICES.contains(&every_windows)
}

/// The interval in minutes: 15 per window.
pub fn minutes(every_windows: u64) -> u64 {
    every_windows * 15
}

/// The choice in a decrypted payload, or `None` when it breaks the protocol: `syncSchedule` must be
/// an object with `everyWindows` 1, 2 or 4 and `setAtMs` a whole number from 0 to 2^53 - 1. A
/// fraction, a string or a negative number is not a whole number here. Extra keys are ignored.
pub fn parse_payload(payload: &Value) -> Option<Schedule> {
    let schedule = payload.as_object()?.get("syncSchedule")?.as_object()?;
    let every_windows = schedule.get("everyWindows")?.as_u64().filter(|every| valid_every(*every))?;
    let set_at_ms = schedule.get("setAtMs")?.as_u64().filter(|at| *at < SET_AT_LIMIT)?;
    Some(Schedule { every_windows, set_at_ms })
}

pub fn payload(schedule: Schedule) -> Value {
    json!({"syncSchedule": {"everyWindows": schedule.every_windows, "setAtMs": schedule.set_at_ms}})
}

/// The choice a change holds, or `None` when the change is invalid: a delete, an entity ID other
/// than the vault ID, or a payload outside the protocol. Whether its author may choose is decided
/// by [current].
pub fn read(vault_id: &str, entity_id: &str, upsert: bool, payload: &Value) -> Option<Schedule> {
    if !upsert || entity_id != vault_id {
        return None;
    }
    parse_payload(payload)
}

/// A valid stored choice, with its author and change hash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub author: String,
    pub hash: String,
    pub schedule: Schedule,
}

/// The choice that counts: among the candidates written by `manager` (the managing device after the
/// newest membership event, if any), the greatest `setAtMs`, then the greatest change hash in UTF-8
/// byte order. Every other device's choice is ignored, a former managing device's included.
pub fn current<'a>(candidates: &'a [Candidate], manager: Option<&str>) -> Option<&'a Candidate> {
    let manager = manager?;
    candidates
        .iter()
        .filter(|candidate| candidate.author == manager)
        .max_by(|a, b| (a.schedule.set_at_ms, a.hash.as_bytes()).cmp(&(b.schedule.set_at_ms, b.hash.as_bytes())))
}

/// The interval in force: [current], else the one this device last saw as current (a transfer whose
/// new managing device has not chosen yet), else every window.
pub fn current_every(candidates: &[Candidate], manager: Option<&str>, last_seen: Option<u64>) -> u64 {
    current(candidates, manager)
        .map(|candidate| candidate.schedule.every_windows)
        .or(last_seen.filter(|every| valid_every(*every)))
        .unwrap_or(DEFAULT_EVERY_WINDOWS)
}

/// The other active devices that haven't announced [FEATURE], in the order given. `announced` is what
/// a device last announced, `None` when nothing was recorded. The managing device writes only while
/// this is empty (and, on this PC, only while it has at least one other active device).
pub fn devices_without_feature<'a>(other_active: &[&'a str], announced: impl Fn(&str) -> Option<Vec<String>>) -> Vec<&'a str> {
    other_active
        .iter()
        .copied()
        .filter(|device| !announced(device).is_some_and(|features| features.iter().any(|feature| feature == FEATURE)))
        .collect()
}

/// What the Sync page shows (`sync_schedule` and `set_sync_schedule_every` commands).
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// True while this PC is an active member of a sync group.
    pub shared: bool,
    /// The interval in force, in 15-minute windows: 1, 2 or 4.
    pub every_windows: u64,
    /// True when this PC is the managing device.
    pub is_manager: bool,
    /// True when this PC may write a new choice now.
    pub can_change: bool,
    /// The names of the other active devices that haven't announced [FEATURE] yet.
    pub devices_needing_update: Vec<String>,
    /// The managing device's name, when another device manages and its name is known.
    pub manager_name: Option<String>,
}

/// The time a new choice carries: now, but always after the managing device's previous choice, so
/// that a clock set back never makes the new choice lose to the old one.
pub fn next_set_at(now_ms: u64, previous: Option<&Candidate>) -> u64 {
    let after = previous.map_or(0, |candidate| candidate.schedule.set_at_ms.saturating_add(1));
    now_ms.max(after).min(SET_AT_LIMIT - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Byte-identical with Android's `sync-vectors/sync-schedule-v1.json`.
    fn vectors() -> Value {
        serde_json::from_str(include_str!("../fixtures/sync-schedule-v1.json")).unwrap()
    }

    fn text(value: &Value) -> &str {
        value.as_str().unwrap()
    }

    fn cases<'a>(vectors: &'a Value, key: &str) -> &'a Vec<Value> {
        let cases = vectors[key].as_array().unwrap();
        assert!(!cases.is_empty(), "{key}");
        cases
    }

    /// The plaintext as this PC reads a decrypted payload: strict JSON from the bytes (a byte order
    /// mark, invalid UTF-8, a lone surrogate, nesting deeper than 128 or a number out of range fail
    /// here), then [parse_payload].
    fn parse_bytes(plaintext: &[u8]) -> Option<Schedule> {
        serde_json::from_slice::<Value>(plaintext).ok().and_then(|value| parse_payload(&value))
    }

    /// A case's plaintext bytes: `plaintext` as text, or bytes that aren't valid text as
    /// `plaintextHex` or `plaintextBase64`.
    fn plaintext(case: &Value) -> Vec<u8> {
        if let Some(text) = case["plaintext"].as_str() {
            return text.as_bytes().to_vec();
        }
        if let Some(hex) = case["plaintextHex"].as_str() {
            assert!(hex.len() % 2 == 0, "{}: odd hex", case["name"]);
            return (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap()).collect();
        }
        if let Some(base64) = case["plaintextBase64"].as_str() {
            const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let (mut bytes, mut bits, mut count) = (Vec::new(), 0u32, 0);
            for c in base64.bytes().filter(|c| *c != b'=') {
                let value = ALPHABET.iter().position(|a| *a == c).unwrap_or_else(|| panic!("{}: not base64", case["name"]));
                bits = (bits << 6) | value as u32;
                count += 6;
                if count >= 8 { count -= 8; bytes.push((bits >> count) as u8); }
            }
            return bytes;
        }
        panic!("{}: no plaintext", case["name"]);
    }

    #[test]
    fn the_shared_vectors_describe_this_protocol() {
        let vectors = vectors();
        assert_eq!(vectors["feature"], FEATURE);
        assert_eq!(vectors["entityType"], ENTITY_TYPE);
        assert_eq!(vectors["everyChoices"], json!(CHOICES));
        assert_eq!(vectors["defaultEveryWindows"], DEFAULT_EVERY_WINDOWS);
        assert_eq!(vectors["maxSetAtMs"], SET_AT_LIMIT - 1);
        assert!(crate::protocol::SYNC_FEATURES.contains(&FEATURE));
    }

    #[test]
    fn payloads_parse_as_the_vectors_say() {
        let vectors = vectors();
        // `parseBytes`: plaintexts that aren't valid text, as hex.
        let bytes = vectors.get("parseBytes").and_then(Value::as_array).into_iter().flatten();
        for case in cases(&vectors, "parse").iter().chain(bytes) {
            let name = text(&case["name"]);
            let parsed = parse_bytes(&plaintext(case));
            if case["valid"].as_bool().unwrap() {
                let schedule = parsed.unwrap_or_else(|| panic!("{name}: should be valid"));
                assert_eq!(Some(schedule.every_windows), case["everyWindows"].as_u64(), "{name}");
                assert_eq!(Some(schedule.set_at_ms), case["setAtMs"].as_u64(), "{name}");
                // What this side writes reads back the same.
                assert_eq!(parse_payload(&payload(schedule)), Some(schedule), "{name}");
            } else {
                assert_eq!(parsed, None, "{name}: should be invalid");
            }
        }
    }

    #[test]
    fn changes_are_valid_only_as_upserts_under_the_vault_id() {
        let vectors = vectors();
        for case in cases(&vectors, "read") {
            // An unreadable plaintext is set aside before `read`, as in `incoming_apply.rs`.
            let valid = serde_json::from_slice::<Value>(&plaintext(case)).ok().is_some_and(|payload| {
                read(text(&case["vaultId"]), text(&case["entityId"]), case["upsert"].as_bool().unwrap(), &payload).is_some()
            });
            assert_eq!(valid, case["valid"].as_bool().unwrap(), "{}", case["name"]);
        }
    }

    #[test]
    fn only_the_current_managing_devices_newest_choice_counts() {
        let vectors = vectors();
        for case in cases(&vectors, "current") {
            let name = text(&case["name"]);
            let candidates: Vec<Candidate> = case["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .map(|candidate| Candidate {
                    author: text(&candidate["author"]).to_owned(),
                    hash: text(&candidate["hash"]).to_owned(),
                    schedule: Schedule {
                        every_windows: candidate["everyWindows"].as_u64().unwrap(),
                        set_at_ms: candidate["setAtMs"].as_u64().unwrap(),
                    },
                })
                .collect();
            let manager = case["manager"].as_str();
            assert_eq!(
                current(&candidates, manager).map(|candidate| candidate.hash.as_str()),
                case["expectedHash"].as_str(),
                "{name}"
            );
            assert_eq!(
                current_every(&candidates, manager, case["lastSeen"].as_u64()),
                case["expectedEveryWindows"].as_u64().unwrap(),
                "{name}"
            );
        }
    }

    #[test]
    fn the_gate_names_every_other_device_without_the_feature() {
        let vectors = vectors();
        for case in cases(&vectors, "gate") {
            let others: Vec<&str> = case["otherActive"].as_array().unwrap().iter().map(text).collect();
            let announced = |device: &str| {
                case["announced"].get(device).map(|list| list.as_array().unwrap().iter().map(|f| text(f).to_owned()).collect())
            };
            let expected: Vec<&str> = case["withoutFeature"].as_array().unwrap().iter().map(text).collect();
            assert_eq!(devices_without_feature(&others, announced), expected, "{}", case["name"]);
        }
    }

    #[test]
    fn malformed_plaintexts_are_invalid() {
        let valid = br#"{"syncSchedule":{"everyWindows":2,"setAtMs":5}}"#;
        assert!(parse_bytes(valid).is_some());
        let with_bom = [b"\xEF\xBB\xBF".as_slice(), valid].concat();
        assert_eq!(parse_bytes(&with_bom), None, "a byte order mark");
        let invalid_utf8 = [br#"{"syncSchedule":{"everyWindows":2,"setAtMs":5},"x":""#.as_slice(), &[0xFF], br#""}"#].concat();
        assert_eq!(parse_bytes(&invalid_utf8), None, "invalid UTF-8");
        assert_eq!(parse_bytes(br#"{"syncSchedule":{"everyWindows":2,"setAtMs":5},"x":"\ud800"}"#), None, "a lone surrogate");
        assert_eq!(parse_bytes(br#"{"syncSchedule":{"everyWindows":2,"setAtMs":5},"x":1e400}"#), None, "a number out of range");
        let deep = format!(r#"{{"syncSchedule":{{"everyWindows":2,"setAtMs":5}},"x":{}{}}}"#, "[".repeat(130), "]".repeat(130));
        assert_eq!(parse_bytes(deep.as_bytes()), None, "nesting deeper than 128");
    }

    #[test]
    fn a_new_choice_comes_after_the_previous_one() {
        let previous = Candidate { author: "pc".into(), hash: "h".into(), schedule: Schedule { every_windows: 2, set_at_ms: 1_000 } };
        assert_eq!(next_set_at(5_000, Some(&previous)), 5_000);
        assert_eq!(next_set_at(500, Some(&previous)), 1_001);
        assert_eq!(next_set_at(500, None), 500);
        assert!(next_set_at(u64::MAX, None) < SET_AT_LIMIT);
    }

    #[test]
    fn minutes_follow_the_window_length() {
        assert_eq!(CHOICES.map(minutes), [15, 30, 60]);
        assert!(!valid_every(0) && !valid_every(3) && !valid_every(8));
    }
}
