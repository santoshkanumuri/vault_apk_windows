//! One Google account for Drive sync: the pure rules both apps share (spec `drive-account` phase 1;
//! vectors in `fixtures/drive-account-v1.json`, the same file as Android's
//! `app/src/test/resources/sync-vectors/drive-account-v1.json` and `DriveAccountRules.kt`).
//!
//! Each device tells the group which Google account it syncs Drive with: a claim in the
//! `driveAccount` key of its own `device_name` payload, `{"v":1,"email","id","since"}`. The group's
//! account is computed from the claims, never stored: the managing device's account, or, when the
//! managing device is connected to no Drive, the account of the device that connected first.
//!
//! Nothing here logs anything. An email, an account id, `since` or a claim never goes to a log.

use serde_json::{Value, json};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};

/// The key in the `device_name` payload. Every released build ignores it and relays the change.
pub const KEY: &str = "driveAccount";

/// A Google account as a claim carries it. `email` is shown as stored, never normalized; `id` is
/// Drive's `user.permissionId` or ""; `since` is when that device connected this account, or "".
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Account {
    pub email: String,
    pub id: String,
    pub since: String,
}

/// What a device told the group about its Drive account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Claim {
    /// No readable claim: an older build, nothing published yet, or a malformed claim.
    Absent,
    /// Connected to no Drive (or to one whose email Google didn't report).
    Off,
    Usable(Account),
}

impl Claim {
    pub fn account(&self) -> Option<&Account> {
        match self {
            Claim::Usable(account) => Some(account),
            _ => None,
        }
    }
}

/// Trim, then ASCII-lowercase only (A to Z), so Kotlin and Rust agree byte for byte. No Gmail dot
/// or plus folding.
pub fn normalize(email: &str) -> String {
    email.trim().to_ascii_lowercase()
}

/// 1 to 254 characters, no whitespace or control characters, exactly one `@` with text on both sides.
pub fn valid_email(email: &str) -> bool {
    let count = email.chars().count();
    let mut parts = email.split('@');
    (1..=254).contains(&count)
        && !email.chars().any(|character| character.is_whitespace() || character.is_control())
        && matches!((parts.next(), parts.next(), parts.next()), (Some(local), Some(domain), None) if !local.is_empty() && !domain.is_empty())
}

/// Drive's `permissionId`: 1 to 128 characters of `[A-Za-z0-9._-]`.
pub fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

/// Same account: equal ids when both have one, otherwise equal normalized emails, both non-empty.
pub fn same_account(a: &Account, b: &Account) -> bool {
    if !a.id.is_empty() && !b.id.is_empty() {
        return a.id == b.id;
    }
    let email = normalize(&a.email);
    !email.is_empty() && email == normalize(&b.email)
}

/// The claim in a decrypted `device_name` payload. Never fails: anything malformed is [Claim::Absent].
/// `v` and unknown keys are ignored; a missing `email`, `id` or `since` reads as "".
pub fn parse_claim(payload: &Value) -> Claim {
    let Some(object) = payload.get(KEY).and_then(Value::as_object) else {
        return Claim::Absent;
    };
    let field = |key: &str| match object.get(key) {
        None => Some(""),
        Some(Value::String(text)) => Some(text.as_str()),
        Some(_) => None,
    };
    let (Some(email), Some(id), Some(since)) = (field("email"), field("id"), field("since")) else {
        return Claim::Absent;
    };
    if email.is_empty() {
        return if id.is_empty() { Claim::Off } else { Claim::Absent };
    }
    if !valid_email(email) || (!id.is_empty() && !valid_id(id)) {
        return Claim::Absent;
    }
    Claim::Usable(Account { email: email.to_owned(), id: id.to_owned(), since: since.to_owned() })
}

/// The `driveAccount` object this device publishes: its account, or "not connected".
pub fn claim_json(account: Option<&Account>) -> Value {
    match account {
        Some(account) => json!({"v": 1, "email": account.email, "id": account.id, "since": account.since}),
        None => json!({"v": 1, "email": "", "id": "", "since": ""}),
    }
}

/// `since` as claims carry it: RFC 3339 UTC, whole seconds, `Z`. "" when `stored` is unreadable.
pub fn since_text(stored: &str) -> String {
    let Ok(at) = OffsetDateTime::parse(stored.trim(), &Rfc3339) else {
        return String::new();
    };
    let at = at.to_offset(UtcOffset::UTC);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", at.year(), u8::from(at.month()), at.day(), at.hour(), at.minute(), at.second())
}

/// A readable `since`, in the one shape writers use. Anything else sorts last.
fn since_instant(since: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(since, &Rfc3339).ok().filter(|_| since_text(since) == since)
}

/// The group's account (spec 4.1). `members` are the active members only, each with its claim; the
/// caller puts this device's live connection in place of its own published claim. Returns the
/// device whose claim it is, with the account.
pub fn group_account<'a>(manager: &str, members: &'a [(String, Claim)]) -> Option<(&'a str, &'a Account)> {
    let (manager, claim) = members.iter().find(|(device, _)| device == manager)?;
    match claim {
        Claim::Absent => None,
        Claim::Usable(account) => Some((manager.as_str(), account)),
        Claim::Off => members
            .iter()
            .filter(|(device, _)| device != manager)
            .filter_map(|(device, claim)| Some((device.as_str(), claim.account()?)))
            .min_by(|(left_device, left), (right_device, right)| {
                let key = |since: &str| {
                    let at = since_instant(since);
                    (at.is_none(), at)
                };
                key(&left.since).cmp(&key(&right.since)).then_with(|| left_device.as_bytes().cmp(right_device.as_bytes()))
            }),
    }
}

/// Spec 4.2: the active members with a usable claim that is not the group's account, in `members` order.
pub fn differing<'a>(members: &'a [(String, Claim)], group: &Account) -> Vec<&'a str> {
    members
        .iter()
        .filter(|(_, claim)| claim.account().is_some_and(|account| !same_account(account, group)))
        .map(|(device, _)| device.as_str())
        .collect()
}

/// Spec 4.3: the account Connect on `device` expects, if any. The managing device keeps its own
/// current account; otherwise it is the group's account computed with `device` not connected.
pub fn expected_account(manager: &str, members: &[(String, Claim)], device: &str) -> Option<Account> {
    if device == manager
        && let Some(account) = members.iter().find(|(id, _)| id == device).and_then(|(_, claim)| claim.account())
    {
        return Some(account.clone());
    }
    let without: Vec<(String, Claim)> = members
        .iter()
        .map(|(id, claim)| (id.clone(), if id == device { Claim::Off } else { claim.clone() }))
        .collect();
    group_account(manager, &without).map(|(_, account)| account.clone())
}

/// Spec 3.5: write a new claim when the published one is absent or differs in (normalized email,
/// id, connected). `since` alone never triggers a write. `desired` is never [Claim::Absent].
pub fn needs_publish(published: &Claim, desired: &Claim) -> bool {
    match (published, desired) {
        (Claim::Off, Claim::Off) => false,
        (Claim::Usable(old), Claim::Usable(new)) => normalize(&old.email) != normalize(&new.email) || old.id != new.id,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../fixtures/drive-account-v1.json")).unwrap()
    }

    fn account(value: &Value) -> Account {
        let text = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
        Account { email: text("email"), id: text("id"), since: text("since") }
    }

    /// `A`, `B`, `OFF` or an inline account, as the vectors name a claim.
    fn named(value: &Value) -> Claim {
        match value.as_str() {
            Some("A") => parse_claim(&json!({"driveAccount": {"v": 1, "email": "ada@example.com", "id": "111", "since": "2026-12-01T10:00:00Z"}})),
            Some("B") => parse_claim(&json!({"driveAccount": {"v": 1, "email": "bob@example.com", "id": "222", "since": "2026-11-30T09:00:00Z"}})),
            Some("OFF") => parse_claim(&json!({"driveAccount": {"v": 1, "email": "", "id": "", "since": ""}})),
            Some(other) => panic!("unknown claim name {other}"),
            None => {
                let mut object = value.clone();
                object["v"] = 1.into();
                parse_claim(&json!({"driveAccount": object}))
            }
        }
    }

    /// Devices `p`, `c1`, `c2`; a missing claim is absent; `removed` devices are not active.
    fn members(case: &Value) -> Vec<(String, Claim)> {
        let removed: Vec<&str> = case["removed"].as_array().map(|list| list.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        ["p", "c1", "c2"]
            .into_iter()
            .filter(|device| !removed.contains(device))
            .map(|device| (device.to_owned(), case["claims"].get(device).map_or(Claim::Absent, named)))
            .collect()
    }

    #[test]
    fn emails_are_normalized_the_same_way_as_on_android() {
        for case in vectors()["normalize"].as_array().unwrap() {
            assert_eq!(normalize(case["in"].as_str().unwrap()), case["out"].as_str().unwrap());
        }
        assert_eq!(normalize("ÄDA@Example.com"), "Äda@example.com", "ASCII letters only, so both apps agree byte for byte");
    }

    #[test]
    fn same_account_lets_ids_decide_when_both_have_one() {
        for case in vectors()["same"].as_array().unwrap() {
            let (a, b) = (account(&case["a"]), account(&case["b"]));
            assert_eq!(same_account(&a, &b), case["same"].as_bool().unwrap(), "{case}");
            assert_eq!(same_account(&b, &a), case["same"].as_bool().unwrap(), "symmetric: {case}");
        }
        let empty = Account::default();
        assert!(!same_account(&empty, &empty), "two empty emails are not an account");
    }

    #[test]
    fn a_malformed_claim_counts_as_absent_and_never_fails() {
        for case in vectors()["claims"].as_array().unwrap() {
            let kind = match parse_claim(case) {
                Claim::Absent => "absent",
                Claim::Off => "off",
                Claim::Usable(_) => "usable",
            };
            assert_eq!(kind, case["kind"].as_str().unwrap(), "{case}");
        }
        for bad in [
            json!({"driveAccount": {"email": "ada@example.com", "id": 111}}),
            json!({"driveAccount": {"email": "ada@example.com", "since": null}}),
            json!({"driveAccount": {"email": "ada@ex@ample.com"}}),
            json!({"driveAccount": {"email": "@example.com"}}),
            json!({"driveAccount": {"email": "ada@"}}),
            json!({"driveAccount": {"email": " ada@example.com"}}),
            json!({"driveAccount": {"email": "ada\u{7}@example.com"}}),
            json!({"driveAccount": {"email": format!("{}@example.com", "a".repeat(250))}}),
            json!({"driveAccount": {"email": "ada@example.com", "id": "has space"}}),
            json!({"driveAccount": {"email": "ada@example.com", "id": "x".repeat(129)}}),
            json!({"driveAccount": []}),
            json!({"driveAccount": null}),
        ] {
            assert_eq!(parse_claim(&bad), Claim::Absent, "{bad}");
        }
        assert_eq!(
            parse_claim(&json!({"name": "Studio PC", "driveAccount": {"v": 9, "email": "Ada@Example.com", "id": "a.b_c-1", "since": "later", "x": 1}})),
            Claim::Usable(Account { email: "Ada@Example.com".into(), id: "a.b_c-1".into(), since: "later".into() }),
            "shown as stored; an unreadable since still makes a usable claim"
        );
    }

    #[test]
    fn the_groups_account_and_who_differs_match_the_vectors() {
        for case in vectors()["group"].as_array().unwrap() {
            let members = members(case);
            let manager = case["manager"].as_str().unwrap();
            let group = group_account(manager, &members);
            assert_eq!(group.map(|(device, _)| device), case["group"].as_str(), "{case}");
            let differs: Vec<&str> = group.map(|(_, account)| differing(&members, account)).unwrap_or_default();
            let expected: Vec<&str> = case["differs"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
            assert_eq!(differs, expected, "{case}");
        }
    }

    #[test]
    fn connect_expects_the_account_in_the_vectors() {
        for case in vectors()["expected"].as_array().unwrap() {
            let members = members(case);
            let expected = expected_account(case["manager"].as_str().unwrap(), &members, case["device"].as_str().unwrap());
            let wanted = case["expected"].as_str().map(|name| named(&json!(name)).account().cloned().unwrap());
            assert_eq!(expected, wanted, "{case}");
        }
    }

    #[test]
    fn a_claim_is_written_again_only_when_the_account_changed() {
        let ada = Account { email: "ada@example.com".into(), id: "111".into(), since: "2026-12-01T10:00:00Z".into() };
        let usable = |email: &str, id: &str, since: &str| Claim::Usable(Account { email: email.into(), id: id.into(), since: since.into() });
        assert!(needs_publish(&Claim::Absent, &Claim::Off), "nothing published yet");
        assert!(needs_publish(&Claim::Absent, &Claim::Usable(ada.clone())));
        assert!(!needs_publish(&Claim::Off, &Claim::Off));
        assert!(needs_publish(&Claim::Off, &Claim::Usable(ada.clone())), "connected");
        assert!(needs_publish(&Claim::Usable(ada.clone()), &Claim::Off), "disconnected");
        assert!(!needs_publish(&Claim::Usable(ada.clone()), &usable("ADA@example.com ", "111", "2026-12-03T00:00:00Z")), "since alone never writes");
        assert!(needs_publish(&Claim::Usable(ada.clone()), &usable("ada@example.com", "", "")), "the id went away");
        assert!(needs_publish(&usable("ada@example.com", "", ""), &Claim::Usable(ada.clone())), "the id was read once");
        assert!(needs_publish(&Claim::Usable(ada), &usable("bob@example.com", "111", "")), "Google's new email wins");
    }

    #[test]
    fn the_published_claim_has_the_shared_shape() {
        let ada = Account { email: "ada@example.com".into(), id: "111".into(), since: "2026-12-01T10:00:00Z".into() };
        assert_eq!(claim_json(Some(&ada)), json!({"v": 1, "email": "ada@example.com", "id": "111", "since": "2026-12-01T10:00:00Z"}));
        assert_eq!(claim_json(None), json!({"v": 1, "email": "", "id": "", "since": ""}));
        assert_eq!(parse_claim(&json!({"name": "PC", KEY: claim_json(Some(&ada))})), Claim::Usable(ada));
        assert_eq!(parse_claim(&json!({"name": "PC", KEY: claim_json(None)})), Claim::Off);
    }

    #[test]
    fn since_is_whole_seconds_in_utc_and_odd_times_sort_last() {
        assert_eq!(since_text("2026-12-03T04:05:06.789123Z"), "2026-12-03T04:05:06Z");
        assert_eq!(since_text("2026-12-03T05:05:06+01:00"), "2026-12-03T04:05:06Z");
        assert_eq!(since_text(""), "");
        assert_eq!(since_text("yesterday"), "");
        let claim = |since: &str| Claim::Usable(Account { email: format!("{since}x@example.com").replace(':', ""), id: String::new(), since: since.into() });
        let members = vec![
            ("p".to_owned(), Claim::Off),
            ("a".to_owned(), claim("2026-12-01T10:00:00.5Z")),
            ("b".to_owned(), claim("2026-12-02T10:00:00Z")),
        ];
        assert_eq!(group_account("p", &members).unwrap().0, "b", "a since in another shape is unreadable and sorts last");
        assert_eq!(group_account("x", &members), None, "a manager that isn't an active member defines nothing");
    }
}
