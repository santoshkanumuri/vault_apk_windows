//! Comparing a captured address with the saved ones (SPEC: nuvori-build/shared/profile-merge).
//!
//! The same rule runs in the browser extension (`extension/profiles.js`) and on Android, and all
//! three test against one file, `shared/profile-merge-vectors.json`. It decides whether captured
//! details are already saved (no prompt), can update one saved profile (adding only what it
//! lacks, or replacing the parts the user is shown), or are new. Pure functions over a profile's
//! JSON object (an "AUTOFILL" item's `primaryValue`): nothing here touches the vault.

use serde::Serialize;
use serde_json::{Map, Value};

/// The eleven stored parts of a profile, in their fixed order. A birth date is only filled, never
/// captured from a page: it counts for listing each value once and for "most complete".
pub const PARTS: [&str; 11] = ["name", "email", "phone", "address1", "address2", "unit", "city", "state", "postalCode", "country", "birthDate"];
const IDENTITY: [&str; 4] = ["name", "email", "phone", "address1"];

// --- Tables (SPEC "tables"; tested against the shared vectors file) ---------------------------------

const US_STATES: [(&str, &str); 54] = [
    ("al", "alabama"), ("ak", "alaska"), ("az", "arizona"), ("ar", "arkansas"), ("ca", "california"), ("co", "colorado"),
    ("ct", "connecticut"), ("de", "delaware"), ("dc", "district of columbia"), ("fl", "florida"), ("ga", "georgia"),
    ("hi", "hawaii"), ("id", "idaho"), ("il", "illinois"), ("in", "indiana"), ("ia", "iowa"), ("ks", "kansas"),
    ("ky", "kentucky"), ("la", "louisiana"), ("me", "maine"), ("md", "maryland"), ("ma", "massachusetts"),
    ("mi", "michigan"), ("mn", "minnesota"), ("ms", "mississippi"), ("mo", "missouri"), ("mt", "montana"),
    ("ne", "nebraska"), ("nv", "nevada"), ("nh", "new hampshire"), ("nj", "new jersey"), ("nm", "new mexico"),
    ("ny", "new york"), ("nc", "north carolina"), ("nd", "north dakota"), ("oh", "ohio"), ("ok", "oklahoma"),
    ("or", "oregon"), ("pa", "pennsylvania"), ("ri", "rhode island"), ("sc", "south carolina"), ("sd", "south dakota"),
    ("tn", "tennessee"), ("tx", "texas"), ("ut", "utah"), ("vt", "vermont"), ("va", "virginia"), ("wa", "washington"),
    ("wv", "west virginia"), ("wi", "wisconsin"), ("wy", "wyoming"), ("pr", "puerto rico"), ("gu", "guam"),
    ("vi", "virgin islands"),
];

/// Two-letter code, calling code, names.
const COUNTRIES: [(&str, &str, &[&str]); 46] = [
    ("us", "1", &["united states", "united states of america", "usa", "america"]),
    ("ca", "1", &["canada"]),
    ("gb", "44", &["united kingdom", "uk", "great britain", "britain", "england", "scotland", "wales", "northern ireland"]),
    ("in", "91", &["india", "bharat"]),
    ("au", "61", &["australia"]),
    ("nz", "64", &["new zealand"]),
    ("ie", "353", &["ireland"]),
    ("de", "49", &["germany", "deutschland"]),
    ("fr", "33", &["france"]),
    ("es", "34", &["spain", "espana"]),
    ("it", "39", &["italy", "italia"]),
    ("nl", "31", &["netherlands", "the netherlands", "holland"]),
    ("be", "32", &["belgium"]),
    ("ch", "41", &["switzerland"]),
    ("at", "43", &["austria"]),
    ("se", "46", &["sweden"]),
    ("no", "47", &["norway"]),
    ("dk", "45", &["denmark"]),
    ("fi", "358", &["finland"]),
    ("pt", "351", &["portugal"]),
    ("pl", "48", &["poland"]),
    ("mx", "52", &["mexico"]),
    ("br", "55", &["brazil", "brasil"]),
    ("ar", "54", &["argentina"]),
    ("jp", "81", &["japan"]),
    ("kr", "82", &["south korea", "korea", "republic of korea"]),
    ("cn", "86", &["china"]),
    ("sg", "65", &["singapore"]),
    ("hk", "852", &["hong kong"]),
    ("ae", "971", &["united arab emirates", "uae"]),
    ("za", "27", &["south africa"]),
    ("ph", "63", &["philippines"]),
    ("my", "60", &["malaysia"]),
    ("id", "62", &["indonesia"]),
    ("th", "66", &["thailand"]),
    ("vn", "84", &["vietnam", "viet nam"]),
    ("pk", "92", &["pakistan"]),
    ("bd", "880", &["bangladesh"]),
    ("lk", "94", &["sri lanka"]),
    ("np", "977", &["nepal"]),
    ("ng", "234", &["nigeria"]),
    ("ke", "254", &["kenya"]),
    ("eg", "20", &["egypt"]),
    ("il", "972", &["israel"]),
    ("tr", "90", &["turkey", "turkiye"]),
    ("sa", "966", &["saudi arabia"]),
];
const KEEP_TRUNK_ZERO: [&str; 1] = ["it"];
const STREET_WORDS: [(&str, &str); 8] = [
    ("street", "st"), ("avenue", "ave"), ("road", "rd"), ("drive", "dr"), ("lane", "ln"), ("boulevard", "blvd"),
    ("court", "ct"), ("place", "pl"),
];
const UNIT_WORDS: [&str; 5] = ["apartment", "apt", "unit", "suite", "flat"];

// --- Keys ----------------------------------------------------------------------------------------------

fn is_space(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000D}' | '\u{0020}' | '\u{0085}' | '\u{00A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
        | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

fn is_separator(c: char) -> bool {
    is_space(c)
        || matches!(c, '\u{0021}'..='\u{002F}' | '\u{003A}'..='\u{0040}' | '\u{005B}'..='\u{0060}' | '\u{007B}'..='\u{007E}'
            | '\u{00B7}' | '\u{2010}'..='\u{2015}' | '\u{201C}'..='\u{201F}' | '\u{2026}' | '\u{3001}' | '\u{3002}')
}

fn trim(value: &str) -> &str {
    value.trim_matches(is_space)
}

fn nfkd(value: &str) -> String {
    icu_normalizer::DecomposingNormalizerBorrowed::new_nfkd().normalize(value).into_owned()
}

fn fold(value: &str) -> String {
    nfkd(value).chars().filter(|c| !('\u{0300}'..='\u{036F}').contains(c)).collect::<String>().to_lowercase()
}

fn tokens(value: &str) -> Vec<String> {
    fold(value)
        .chars()
        .filter(|c| !matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{02BC}' | '.'))
        .map(|c| if is_separator(c) { ' ' } else { c })
        .collect::<String>()
        .split(' ')
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .collect()
}

fn country_key(value: &str) -> String {
    let compact = tokens(trim(value)).concat();
    for (code, _, names) in COUNTRIES {
        if compact == code || names.iter().any(|name| tokens(name).concat() == compact) {
            return code.to_owned();
        }
    }
    compact
}

/// A phone's key in a country (SPEC 2.3), or "".
fn phone_key(value: &str, country: &str) -> String {
    let typed = nfkd(trim(value)).replace("(0)", "");
    let mut digits: String = typed.chars().filter(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return String::new();
    }
    if typed.starts_with('+') {
        return format!("+{digits}");
    }
    if let Some(rest) = digits.strip_prefix("00") {
        return format!("+{rest}");
    }
    let code = country_key(country);
    let Some((_, calling, _)) = COUNTRIES.iter().find(|(known, _, _)| *known == code) else {
        return format!("#{digits}");
    };
    if *calling == "1" {
        if digits.len() == 11 && digits.starts_with('1') {
            digits.remove(0);
        }
    } else if digits.starts_with('0') && !KEEP_TRUNK_ZERO.contains(&code.as_str()) {
        digits.remove(0);
    }
    format!("+{calling}{digits}")
}

/// One part of a profile as a person reads it ("" when empty). `country` is the country part of
/// the same profile; only a phone uses it.
pub fn key_of(part: &str, value: &str, country: &str) -> String {
    let typed = trim(value);
    if typed.is_empty() {
        return String::new();
    }
    match part {
        "email" => typed.to_lowercase(),
        "phone" => phone_key(typed, country),
        "postalCode" => {
            let squeezed: String = typed.chars().filter(|c| !is_space(*c)).collect();
            let bytes = squeezed.as_bytes();
            let digits = |range: std::ops::Range<usize>| bytes.get(range).is_some_and(|run| run.iter().all(u8::is_ascii_digit));
            let zip = match bytes.len() {
                5 => digits(0..5),
                9 => digits(0..9),
                10 => digits(0..5) && bytes[5] == b'-' && digits(6..10),
                _ => false,
            };
            if zip { squeezed[..5].to_owned() } else { tokens(typed).concat() }
        }
        "state" => {
            let compact = tokens(typed).concat();
            US_STATES.iter()
                .find(|(code, name)| *code == compact || tokens(name).concat() == compact)
                .map_or(compact, |(code, _)| (*code).to_owned())
        }
        "country" => country_key(typed),
        // A real day, "YYYY-MM-DD" in 1900-2100, as stored; anything else counts as empty.
        "birthDate" => if crate::browser::valid_birth_date(typed) { typed.to_owned() } else { String::new() },
        "address1" | "address2" | "unit" => {
            let words: Vec<String> = tokens(typed).into_iter()
                .map(|word| STREET_WORDS.iter().find(|(long, _)| *long == word).map_or(word, |(_, short)| (*short).to_owned()))
                .collect();
            let kept: Vec<&String> = words.iter().filter(|word| !UNIT_WORDS.contains(&word.as_str())).collect();
            if kept.is_empty() { words.join(" ") } else { kept.into_iter().cloned().collect::<Vec<_>>().join(" ") }
        }
        _ => tokens(typed).join(" "),
    }
}

/// A part's text as stored: a string, or "" for anything else.
fn text<'a>(values: &'a Map<String, Value>, part: &str) -> &'a str {
    values.get(part).and_then(Value::as_str).unwrap_or("")
}

fn own_key(values: &Map<String, Value>, part: &str) -> String {
    key_of(part, text(values, part), text(values, "country"))
}

/// Whether two profiles hold the same value for `part`. A phone is read in its own profile's
/// country, or the other's when its own has none.
pub fn same_part(part: &str, left: &Map<String, Value>, right: &Map<String, Value>) -> bool {
    let (left_key, right_key) = if part == "phone" {
        let (left_country, right_country) = (country_key(text(left, "country")), country_key(text(right, "country")));
        let left_in = if left_country.is_empty() { &right_country } else { &left_country };
        let right_in = if right_country.is_empty() { &left_country } else { &right_country };
        (key_of(part, text(left, part), left_in), key_of(part, text(right, part), right_in))
    } else {
        (key_of(part, text(left, part), ""), key_of(part, text(right, part), ""))
    };
    !left_key.is_empty() && left_key == right_key
}

fn filled(values: &Map<String, Value>) -> usize {
    PARTS.iter().filter(|part| !own_key(values, part).is_empty()).count()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeResult {
    AlreadySaved,
    Update,
    ConflictUpdate,
    New,
}

/// "profile_merge": what applying an update did (`merge_details`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MergeOutcome {
    Updated,
    /// The vault no longer classifies the capture as the prompt showed; nothing changed.
    Changed,
    AlreadySaved,
}

/// SPEC 3: what to do with a captured profile.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Classification {
    pub result: MergeResult,
    pub target: Option<String>,
    pub add: Vec<&'static str>,
    pub replace: Vec<&'static str>,
}

impl Classification {
    fn none(result: MergeResult) -> Self {
        Self { result, target: None, add: Vec::new(), replace: Vec::new() }
    }
}

/// SPEC 3. `saved` is each profile's id and JSON object, in any order.
pub fn classify(capture: &Map<String, Value>, saved: &[(String, Map<String, Value>)]) -> Classification {
    let parts: Vec<&'static str> = PARTS.iter().copied().filter(|part| !own_key(capture, part).is_empty()).collect();
    if parts.is_empty() || parts.iter().all(|part| saved.iter().any(|(_, values)| same_part(part, capture, values))) {
        return Classification::none(MergeResult::AlreadySaved);
    }
    struct Scored<'a> { id: &'a str, agree: Vec<&'static str>, missing: Vec<&'static str>, differ: Vec<&'static str>, filled: usize }
    let scored: Vec<Scored> = saved.iter().map(|(id, values)| {
        let (mut agree, mut missing, mut differ) = (Vec::new(), Vec::new(), Vec::new());
        for part in &parts {
            if same_part(part, capture, values) { agree.push(*part) }
            else if own_key(values, part).is_empty() { missing.push(*part) }
            else { differ.push(*part) }
        }
        Scored { id, agree, missing, differ, filled: filled(values) }
    }).collect();
    let best_update = scored.iter()
        .filter(|entry| entry.differ.is_empty() && entry.agree.iter().any(|part| IDENTITY.contains(part)))
        .min_by(|a, b| b.agree.len().cmp(&a.agree.len()).then(b.filled.cmp(&a.filled)).then(a.id.cmp(b.id)));
    if let Some(best) = best_update {
        return Classification { result: MergeResult::Update, target: Some(best.id.to_owned()), add: best.missing.clone(), replace: Vec::new() };
    }
    let best_conflict = scored.iter()
        .filter(|entry| !entry.differ.is_empty() && (entry.agree.contains(&"email")
            || (entry.agree.contains(&"name") && (entry.agree.contains(&"address1") || entry.agree.contains(&"phone")))))
        .min_by(|a, b| b.agree.len().cmp(&a.agree.len()).then(a.differ.len().cmp(&b.differ.len()))
            .then(b.filled.cmp(&a.filled)).then(a.id.cmp(b.id)));
    match best_conflict {
        Some(best) => Classification {
            result: MergeResult::ConflictUpdate, target: Some(best.id.to_owned()), add: best.missing.clone(), replace: best.differ.clone(),
        },
        None => Classification::none(MergeResult::New),
    }
}

/// SPEC 4: sets the listed parts from the capture. A part in `add` only while it is still empty;
/// nothing is cleared, and keys this app doesn't know stay as they are. True when anything changed.
pub fn merge(saved: &mut Map<String, Value>, capture: &Map<String, Value>, add: &[&str], replace: &[&str]) -> bool {
    let mut changed = false;
    for part in PARTS {
        let value = trim(text(capture, part));
        if value.is_empty() {
            continue;
        }
        let set = (add.contains(&part) && trim(text(saved, part)).is_empty()) || replace.contains(&part);
        if set && text(saved, part) != value {
            saved.insert(part.to_owned(), Value::String(value.to_owned()));
            changed = true;
        }
    }
    changed
}

/// The spec's tables as JSON, for the test against the shared file.
#[cfg(test)]
fn tables_json() -> Value {
    serde_json::json!({
        "usStates": US_STATES.iter().map(|(code, name)| ((*code).to_owned(), Value::from(*name))).collect::<Map<_, _>>(),
        "countries": COUNTRIES.iter().map(|(code, calling, names)| ((*code).to_owned(),
            serde_json::json!({ "callingCode": calling, "names": names }))).collect::<Map<_, _>>(),
        "keepTrunkZero": KEEP_TRUNK_ZERO,
        "streetWords": STREET_WORDS.iter().map(|(long, short)| ((*long).to_owned(), Value::from(*short))).collect::<Map<_, _>>(),
        "unitWords": UNIT_WORDS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const VECTORS: &str = include_str!("../../shared/profile-merge-vectors.json");

    fn vectors() -> Value {
        serde_json::from_str(VECTORS).expect("shared vectors are JSON")
    }

    fn object(value: &Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    fn parts(value: &Value) -> Vec<String> {
        value.as_array().unwrap().iter().map(|part| part.as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn profile_merge_tables_and_parts_match_the_shared_file() {
        let vectors = vectors();
        assert_eq!(vectors["version"], 1);
        assert_eq!(parts(&vectors["parts"]), PARTS.map(str::to_owned).to_vec());
        assert_eq!(tables_json(), vectors["tables"]);
    }

    #[test]
    fn profile_merge_same_vectors() {
        for entry in vectors()["same"].as_array().unwrap() {
            let part = entry["part"].as_str().unwrap();
            let side = |value: &str, country: &Value| {
                let mut values = Map::new();
                values.insert("country".into(), Value::from(country.as_str().unwrap_or("")));
                values.insert(part.into(), Value::from(value));
                values
            };
            let left = side(entry["a"].as_str().unwrap(), &entry["aCountry"]);
            let right = side(entry["b"].as_str().unwrap(), &entry["bCountry"]);
            let expected = entry["same"].as_bool().unwrap();
            assert_eq!(same_part(part, &left, &right), expected, "{}", entry["note"]);
            assert_eq!(same_part(part, &right, &left), expected, "{} (swapped)", entry["note"]);
        }
    }

    #[test]
    fn profile_merge_classify_and_merge_vectors() {
        for entry in vectors()["classify"].as_array().unwrap() {
            let note = &entry["note"];
            let saved: Vec<(String, Map<String, Value>)> = entry["saved"].as_array().unwrap().iter()
                .map(|profile| (profile["id"].as_str().unwrap().to_owned(), object(&profile["values"]))).collect();
            let capture = object(&entry["capture"]);
            let got = classify(&capture, &saved);
            let expected = &entry["expected"];
            assert_eq!(serde_json::to_value(got.result).unwrap(), expected["result"], "{note}");
            assert_eq!(got.target.as_deref(), expected["target"].as_str(), "{note}");
            assert_eq!(got.add.iter().map(|part| (*part).to_owned()).collect::<Vec<_>>(), parts(&expected["add"]), "{note}");
            assert_eq!(got.replace.iter().map(|part| (*part).to_owned()).collect::<Vec<_>>(), parts(&expected["replace"]), "{note}");
            if let Some(merged) = expected.get("merged") {
                let mut target = saved.iter().find(|(id, _)| Some(id.as_str()) == got.target.as_deref()).unwrap().1.clone();
                merge(&mut target, &capture, &got.add, &got.replace);
                target.retain(|_, value| value.as_str().is_some_and(|value| !value.trim().is_empty()));
                assert_eq!(Value::Object(target), *merged, "{note}");
            }
        }
    }

    /// SPEC 5, as the extension lists rows; the app itself lists every profile.
    fn menu(profiles: &[(String, Map<String, Value>)], part: &str) -> Vec<String> {
        let valued: Vec<&(String, Map<String, Value>)> = profiles.iter().filter(|(_, values)| !own_key(values, part).is_empty()).collect();
        let pool: Vec<&(String, Map<String, Value>)> = if valued.is_empty() { profiles.iter().collect() } else { valued.clone() };
        let key = |values: &Map<String, Value>| if valued.is_empty() {
            PARTS.iter().map(|name| own_key(values, name)).collect::<Vec<_>>().join("|")
        } else { own_key(values, part) };
        let mut rows: Vec<(String, &(String, Map<String, Value>))> = Vec::new();
        for profile in pool {
            let group = key(&profile.1);
            match rows.iter_mut().find(|(kept, _)| *kept == group) {
                Some(row) => if filled(&profile.1) > filled(&row.1.1) { row.1 = profile },
                None => rows.push((group, profile)),
            }
        }
        rows.into_iter().map(|(_, profile)| profile.0.clone()).collect()
    }

    #[test]
    fn profile_merge_menu_vectors() {
        for entry in vectors()["menu"].as_array().unwrap() {
            let profiles: Vec<(String, Map<String, Value>)> = entry["profiles"].as_array().unwrap().iter()
                .map(|profile| (profile["id"].as_str().unwrap().to_owned(), object(&profile["values"]))).collect();
            assert_eq!(menu(&profiles, entry["part"].as_str().unwrap()), parts(&entry["expected"]), "{}", entry["note"]);
        }
    }

    #[test]
    fn profile_merge_never_clears_and_keeps_unknown_keys() {
        let mut saved = object(&serde_json::json!({ "name": "Test Person", "phone": "+1 512 555 0100", "extra": 7 }));
        let capture = object(&serde_json::json!({ "name": "", "phone": "+1 512 555 0199", "email": "test@example.com" }));
        assert!(merge(&mut saved, &capture, &["email", "name"], &[]));
        assert_eq!(Value::Object(saved.clone()), serde_json::json!({ "name": "Test Person", "phone": "+1 512 555 0100", "extra": 7, "email": "test@example.com" }));
        assert!(!merge(&mut saved, &capture, &["phone"], &[]), "add never overwrites");
        assert!(merge(&mut saved, &capture, &[], &["phone"]));
        assert_eq!(saved["phone"], "+1 512 555 0199");
    }
}
