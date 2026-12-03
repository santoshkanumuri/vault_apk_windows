//! Password health (PWD-1): reused, weak and old passwords, worked out on this PC.
//!
//! Everything here runs on demand from the decrypted vault and keeps nothing: no password, hash or
//! result is stored, logged or cached, so there is nothing to drop when the vault locks (the page
//! drops its own copy of the result). The page gets item ids, titles, sites, group ids and dates,
//! never a password or anything worked out from one. Nothing here uses the network.
//!
//! - Reused: logins with the same password whose sites differ. A site is the registrable domain of
//!   the saved website, read as the shared login matching reads it (`login_match::saved_site_origin`:
//!   https, a bare host, or http upgraded to https), so `mail.example.com`, `http://example.com` and
//!   `example.com/login` are one site. Two accounts on one site with one
//!   password are not reuse on their own; a group is reported once its logins span two sites.
//! - Weak: [is_weak], the one rule to swap when a stronger estimator is chosen.
//! - Old: not changed in over a year, by the newest previous password this PC kept
//!   (`local_recovery`, replaced time) or else when the login was saved. No synced field is added.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde::Serialize;
use tauri::State;

/// Older than this counts as "Not changed in over a year".
pub const OLD_AFTER_MS: i64 = 365 * 24 * 60 * 60 * 1000;

/// Words that cost a password 25 bits, as in `src/lib/strength.ts`.
const COMMON: [&str; 11] = [
    "password", "123456", "qwerty", "letmein", "welcome", "admin", "iloveyou", "monkey", "dragon", "abc123", "nuvori",
];

/// The score of the strength meter in the login editor and on the master password screens
/// (`passwordStrength` in `src/lib/strength.ts`): 0 Weak, 1 Fair, 2 Good, 3 Strong, 4 Very strong.
/// A line-by-line port, so a password reads the same here as in the editor's meter. Lengths count
/// UTF-16 units and distinct characters count code points, as JavaScript does; the shared vectors
/// in `fixtures/password-strength-v1.json` keep both in step.
pub fn strength_score(password: &str) -> u8 {
    if password.is_empty() {
        return 0;
    }
    let lower = password.to_lowercase();
    let mut pool: u32 = 0;
    if password.bytes().any(|byte| byte.is_ascii_lowercase()) {
        pool += 26;
    }
    if password.bytes().any(|byte| byte.is_ascii_uppercase()) {
        pool += 26;
    }
    if password.bytes().any(|byte| byte.is_ascii_digit()) {
        pool += 10;
    }
    if password.chars().any(|c| !c.is_ascii_alphanumeric()) {
        pool += 33;
    }
    let length = password.encode_utf16().count() as f64;
    let unique = password.chars().collect::<HashSet<char>>().len() as f64;
    let mut bits = f64::from(pool.max(1)).log2() * length * f64::min(1.0, unique / f64::max(4.0, length * 0.6));
    if COMMON.iter().any(|word| lower.contains(word)) {
        bits -= 25.0;
    }
    if three_in_a_row(password) {
        bits -= 10.0;
    }
    if password.chars().all(|c| c.is_ascii_alphabetic()) || password.chars().all(|c| c.is_ascii_digit()) {
        bits -= 8.0;
    }
    if bits < 35.0 {
        0
    } else if bits < 50.0 {
        1
    } else if bits < 65.0 {
        2
    } else if bits < 85.0 {
        3
    } else {
        4
    }
}

/// JavaScript's `/(.)\1{2,}/`: one UTF-16 unit three times in a row, other than a line break.
fn three_in_a_row(password: &str) -> bool {
    let units: Vec<u16> = password.encode_utf16().collect();
    units
        .windows(3)
        .any(|run| run[0] == run[1] && run[1] == run[2] && !matches!(run[0], 0x0A | 0x0D | 0x2028 | 0x2029))
}

/// The weak rule, in one place so a stronger estimator can replace it later: the meter's two lowest
/// scores, which it labels Weak and Fair.
pub fn is_weak(password: &str) -> bool {
    strength_score(password) < 2
}

fn text<'a>(entry: &'a serde_json::Value, field: &str) -> &'a str {
    entry[field].as_str().unwrap_or_default()
}

/// A saved website as an address with a scheme: a bare host or an http address counts as https,
/// as for website icons and sign-ins.
fn as_https(website: &str) -> String {
    match website.split_once("://") {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("http") => format!("https://{rest}"),
        Some(_) => website.to_owned(),
        None => format!("https://{website}"),
    }
}

/// The host of a saved website that has no registrable domain (an IP address, a name on the local
/// network), without "www.".
fn host_of(website: &str) -> Option<String> {
    let parsed = url::Url::parse(&as_https(website)).ok()?;
    let host = parsed.host_str()?.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    let host = host.strip_prefix("www.").map(str::to_owned).unwrap_or(host);
    (!host.is_empty()).then_some(host)
}

/// The site a login is for, as the page shows it: the registrable domain of its website, or its
/// host, or "" when it has no website.
fn display_site(website: &str) -> String {
    let website = website.trim();
    if website.is_empty() {
        return String::new();
    }
    registrable_site(website).or_else(|| host_of(website)).unwrap_or_default()
}

/// The registrable domain of a saved website, read by the shared login matching's rule
/// (`login_match::saved_site_origin`), so the page and autofill agree on what a website is.
fn registrable_site(website: &str) -> Option<String> {
    crate::browser::registrable_site(&crate::login_match::saved_site_origin(website)?)
}

/// What "different sites" compares, as on Android (`loginSiteKey`): the registrable domain of the
/// website, or the login's name when the website has none (no website, an IP address, a word). So a
/// copy of one login is not counted as reuse, but two services with no website are.
fn site_key(entry: &serde_json::Value) -> String {
    match registrable_site(text(entry, "tertiaryValue")) {
        Some(site) => format!("site:{site}"),
        None => format!("name:{}", name_key(entry)),
    }
}

/// A login's name for sorting and for [site_key]: trimmed, in lower case.
fn name_key(entry: &serde_json::Value) -> String {
    text(entry, "title").trim().to_lowercase()
}

/// The address "Change password" opens for a login's saved website, or `None` when it isn't a web
/// address. http and https only, with a host and no user name or password; a bare host
/// ("netflix.com") opens as https and needs a dot, so a word like "Netflix" never opens. The
/// result passes the same check as a link in a note.
pub fn openable_website(website: &str) -> Option<String> {
    let value = website.trim();
    if value.is_empty() || value.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') {
        return None;
    }
    let bare = !value.contains("://");
    let parsed = url::Url::parse(&if bare { format!("https://{value}") } else { value.to_owned() }).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?;
    if host.is_empty() || (bare && !host.contains('.')) {
        return None;
    }
    let address = parsed.as_str().to_owned();
    crate::note_link_allowed(&address).then_some(address)
}

/// One login the page lists.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthLogin {
    pub id: String,
    pub title: String,
    /// The site, as [display_site] gives it.
    pub site: String,
    /// The saved website can open in the browser ("Change password").
    pub can_open: bool,
}

/// Logins that share one password across sites. The password itself is never part of it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReusedGroup {
    /// The smallest login id in the group: stable while the group lasts, and not taken from the password.
    pub id: String,
    /// The logins, by title.
    pub logins: Vec<String>,
    /// How many different sites they are for (2 or more).
    pub sites: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OldLogin {
    pub id: String,
    /// When the password last changed, or when the login was saved (Unix ms).
    pub changed_at: i64,
    /// True when [OldLogin::changed_at] is a change this PC saw; false when it is when the login was saved.
    pub changed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    /// Logins with a password that were checked.
    pub checked: usize,
    /// Every login named in the lists below, once.
    pub logins: Vec<HealthLogin>,
    /// Largest group first.
    pub reused: Vec<ReusedGroup>,
    /// Login ids, by title.
    pub weak: Vec<String>,
    /// Oldest first.
    pub old: Vec<OldLogin>,
}

/// Logins with a password, the ones every list draws from.
fn logins(entries: &[serde_json::Value]) -> impl Iterator<Item = &serde_json::Value> {
    entries
        .iter()
        .filter(|entry| text(entry, "type") == "PASSWORD" && !text(entry, "id").is_empty() && !text(entry, "secondaryValue").is_empty())
}

/// Orders login ids by title, then id, so every list reads the same way each time.
fn by_title(ids: &mut [&serde_json::Value]) {
    ids.sort_by_cached_key(|entry| (name_key(entry), text(entry, "id").to_owned()));
}

/// The three lists for `entries` (as `list_entries` returns them). `newest_replaced` holds, per
/// login id, when this PC last saw its password replaced; `now` is Unix ms.
pub fn report(entries: &[serde_json::Value], newest_replaced: &HashMap<String, i64>, now: i64) -> HealthReport {
    let checked: Vec<&serde_json::Value> = logins(entries).collect();

    let mut by_password: HashMap<&str, Vec<&serde_json::Value>> = HashMap::new();
    for &entry in &checked {
        by_password.entry(text(entry, "secondaryValue")).or_default().push(entry);
    }
    let mut reused: Vec<(usize, String, ReusedGroup)> = Vec::new();
    for (_, mut members) in by_password {
        let sites: BTreeSet<String> = members.iter().map(|entry| site_key(entry)).collect();
        if members.len() < 2 || sites.len() < 2 {
            continue;
        }
        by_title(&mut members);
        let first_title = name_key(members[0]);
        let id = members.iter().map(|entry| text(entry, "id")).min().unwrap_or_default().to_owned();
        reused.push((
            members.len(),
            first_title,
            ReusedGroup { id, logins: members.iter().map(|entry| text(entry, "id").to_owned()).collect(), sites: sites.len() },
        ));
    }
    reused.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)).then_with(|| left.2.id.cmp(&right.2.id)));
    let reused: Vec<ReusedGroup> = reused.into_iter().map(|(.., group)| group).collect();

    let mut weak: Vec<&serde_json::Value> = checked.iter().copied().filter(|entry| is_weak(text(entry, "secondaryValue"))).collect();
    by_title(&mut weak);
    let weak: Vec<String> = weak.iter().map(|entry| text(entry, "id").to_owned()).collect();

    let mut old: Vec<OldLogin> = Vec::new();
    for &entry in &checked {
        let id = text(entry, "id");
        let (changed_at, changed) = match newest_replaced.get(id) {
            Some(&replaced) => (replaced, true),
            None => (entry["createdAt"].as_i64().unwrap_or_default(), false),
        };
        // A time this PC can't place (0, or one from the future) says nothing about age.
        if changed_at > 0 && changed_at <= now && now - changed_at > OLD_AFTER_MS {
            old.push(OldLogin { id: id.to_owned(), changed_at, changed });
        }
    }
    old.sort_by(|left, right| left.changed_at.cmp(&right.changed_at).then_with(|| left.id.cmp(&right.id)));

    let named: BTreeSet<&str> = reused
        .iter()
        .flat_map(|group| group.logins.iter().map(String::as_str))
        .chain(weak.iter().map(String::as_str))
        .chain(old.iter().map(|login| login.id.as_str()))
        .collect();
    let by_id: BTreeMap<&str, &serde_json::Value> = checked.iter().map(|entry| (text(entry, "id"), *entry)).collect();
    let logins = named
        .into_iter()
        .filter_map(|id| by_id.get(id))
        .map(|entry| {
            let website = text(entry, "tertiaryValue");
            HealthLogin {
                id: text(entry, "id").to_owned(),
                title: text(entry, "title").to_owned(),
                site: display_site(website),
                can_open: openable_website(website).is_some(),
            }
        })
        .collect();

    HealthReport { checked: checked.len(), logins, reused, weak, old }
}

/// "Also used by N other logins" in the login editor: how many other logins have `password`, when
/// together with this one (`id`, or a new login when `None`) they span two sites or more; else 0.
pub fn reuse_count(entries: &[serde_json::Value], id: Option<&str>, title: &str, website: &str, password: &str) -> usize {
    if password.is_empty() {
        return 0;
    }
    let draft = serde_json::json!({ "id": id.unwrap_or_default(), "title": title, "tertiaryValue": website });
    let others: Vec<&serde_json::Value> = logins(entries)
        .filter(|entry| Some(text(entry, "id")) != id && text(entry, "secondaryValue") == password)
        .collect();
    let mine = site_key(&draft);
    if others.iter().any(|entry| site_key(entry) != mine) {
        others.len()
    } else {
        0
    }
}

/// Async, so a large vault is read off the window's thread.
#[tauri::command]
pub async fn password_health(state: State<'_, crate::ManagedState>) -> Result<HealthReport, String> {
    let app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let vault = app.unlocked.as_ref().ok_or("Unlock the vault first".to_owned())?;
    let entries = vault.list_entries().map_err(crate::public_vault_error)?;
    let mut newest_replaced = HashMap::new();
    for entry in logins(&entries) {
        let id = text(entry, "id");
        // Newest first; only the time is kept.
        if let Some(previous) = vault.previous_passwords(id).map_err(crate::public_vault_error)?.first() {
            newest_replaced.insert(id.to_owned(), previous.replaced_at);
        }
    }
    drop(app);
    Ok(report(&entries, &newest_replaced, crate::activity::now_millis() as i64))
}

/// Async, like [password_health]: the editor asks again each time typing pauses.
#[tauri::command]
pub async fn password_reuse_count(
    id: Option<String>,
    title: String,
    website: String,
    password: String,
    state: State<'_, crate::ManagedState>,
) -> Result<usize, String> {
    if password.is_empty() {
        return Ok(0);
    }
    let app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let entries = app.unlocked.as_ref().ok_or("Unlock the vault first".to_owned())?.list_entries().map_err(crate::public_vault_error)?;
    drop(app);
    Ok(reuse_count(&entries, id.as_deref(), &title, &website, &password))
}

/// "Change password" on the Password health page: opens the login's own saved website. The page
/// sends only the id, so it can't ask for any other address.
#[tauri::command]
pub fn open_login_website(id: String, state: State<'_, crate::ManagedState>) -> Result<(), String> {
    let address = {
        let app = state.lock().map_err(|_| "Vault state is unavailable")?;
        let entries = app.unlocked.as_ref().ok_or("Unlock the vault first".to_owned())?.list_entries().map_err(crate::public_vault_error)?;
        entries
            .iter()
            .find(|entry| text(entry, "id") == id && text(entry, "type") == "PASSWORD")
            .and_then(|entry| openable_website(text(entry, "tertiaryValue")))
            .ok_or_else(|| "This login has no website to open.".to_owned())?
    };
    if crate::open_address(&address) { Ok(()) } else { Err("Couldn't open the website.".to_owned()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1000;
    const NOW: i64 = 1_800_000_000_000;

    /// A saved login, as `list_entries` returns one.
    fn login(id: &str, title: &str, website: &str, password: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id, "type": "PASSWORD", "title": title, "primaryValue": "me@example.com",
            "secondaryValue": password, "tertiaryValue": website, "notes": "", "tags": "",
            "favorite": false, "createdAt": NOW - DAY, "updatedAt": NOW - DAY, "groupIds": []
        })
    }

    fn none() -> HashMap<String, i64> {
        HashMap::new()
    }

    #[test]
    fn the_score_matches_the_editors_meter() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../fixtures/password-strength-v1.json")).unwrap();
        let vectors = vectors["vectors"].as_array().unwrap();
        assert!(vectors.len() > 100);
        for vector in vectors {
            let password = vector["password"].as_str().unwrap();
            assert_eq!(u64::from(strength_score(password)), vector["score"].as_u64().unwrap(), "{password:?}");
        }
    }

    #[test]
    fn weak_is_the_meters_weak_and_fair() {
        // Weak (0) and Fair (1) are weak; Good (2) and up are not.
        for (password, score) in [("123456", 0), ("qwertyuiop", 0), ("Letmein2024", 1), ("pw-1-xyz", 1)] {
            assert_eq!(strength_score(password), score, "{password}");
            assert!(is_weak(password), "{password}");
        }
        for (password, score) in [("Sunshine1", 2), ("Aa1!Bb2@Cc3#", 3), ("correct-horse-battery-staple", 4)] {
            assert_eq!(strength_score(password), score, "{password}");
            assert!(!is_weak(password), "{password}");
        }
    }

    #[test]
    fn a_password_shared_across_sites_is_one_group() {
        let entries = vec![
            login("b", "Mail", "https://mail.example.com", "synthetic-shared-1"),
            login("a", "Shop", "shop.example.net", "synthetic-shared-1"),
            login("c", "Bank", "https://bank.example.org/login", "synthetic-shared-1"),
            login("d", "Forum", "https://forum.example.io", "synthetic-unique-1"),
        ];
        let report = report(&entries, &none(), NOW);
        assert_eq!(report.checked, 4);
        assert_eq!(report.reused, vec![ReusedGroup { id: "a".into(), logins: vec!["c".into(), "b".into(), "a".into()], sites: 3 }]);
    }

    #[test]
    fn one_site_with_one_password_is_not_reuse() {
        // Two accounts on one site (subdomains and www count as the site), and an http address.
        let entries = vec![
            login("a", "Mail", "https://mail.example.com", "synthetic-shared-2"),
            login("b", "Mail work", "http://www.example.com/login", "synthetic-shared-2"),
            login("c", "Example", "example.com", "synthetic-shared-2"),
        ];
        assert_eq!(report(&entries, &none(), NOW).reused, Vec::new());
        // A third site makes all three one group.
        let mut more = entries.clone();
        more.push(login("d", "Other", "https://other.example.net", "synthetic-shared-2"));
        let reused = report(&more, &none(), NOW).reused;
        assert_eq!(reused.len(), 1);
        assert_eq!(reused[0].logins.len(), 4);
        assert_eq!(reused[0].sites, 2);
    }

    #[test]
    fn logins_without_a_website_are_told_apart_by_title() {
        let entries = vec![
            login("a", "Router", "", "synthetic-shared-3"),
            login("b", "router ", "", "synthetic-shared-3"),
        ];
        assert_eq!(report(&entries, &none(), NOW).reused, Vec::new(), "a copy of one login is not reuse");
        let entries = vec![
            login("a", "Router", "", "synthetic-shared-3"),
            login("b", "Printer", "", "synthetic-shared-3"),
            login("c", "", "", "synthetic-shared-4"),
            login("d", " ", "", "synthetic-shared-4"),
        ];
        let reused = report(&entries, &none(), NOW).reused;
        assert_eq!(reused, vec![ReusedGroup { id: "a".into(), logins: vec!["b".into(), "a".into()], sites: 2 }]);
    }

    #[test]
    fn a_website_without_a_registrable_domain_counts_as_the_name() {
        for website in ["http://192.168.1.1", "localhost", "Home router", "android://com.example.app"] {
            let entries = vec![
                login("a", "Router", website, "synthetic-shared-5"),
                login("b", " router", "", "synthetic-shared-5"),
            ];
            assert_eq!(report(&entries, &none(), NOW).reused, Vec::new(), "{website}");
            let entries = vec![
                login("a", "Router", website, "synthetic-shared-5"),
                login("b", "NAS", website, "synthetic-shared-5"),
            ];
            assert_eq!(report(&entries, &none(), NOW).reused.len(), 1, "{website}");
        }
        // A real site and a name are two sites.
        let entries = vec![
            login("a", "example.com", "", "synthetic-shared-5"),
            login("b", "Example", "https://example.com", "synthetic-shared-5"),
        ];
        assert_eq!(report(&entries, &none(), NOW).reused.len(), 1);
    }

    #[test]
    fn a_website_is_read_as_login_matching_reads_it() {
        // Same reading as `login_match::saved_site_origin`: https, a bare host, or http upgraded.
        for (website, site) in [
            ("https://accounts.example.com/login?next=1", Some("example.com")),
            ("HTTP://Example.COM:80/path", Some("example.com")),
            ("www.example.co.uk:8443", Some("example.co.uk")),
            ("  example.com  ", Some("example.com")),
            ("a.github.io", Some("a.github.io")),
            ("ftp://example.com", None),
            ("https://exa mple.com", None),
            ("example.com\\login", None),
            ("https://user@example.com", None),
            ("localhost", None),
            ("", None),
        ] {
            assert_eq!(registrable_site(website).as_deref(), site, "{website}");
        }
    }

    #[test]
    fn groups_are_largest_first_and_only_logins_with_a_password_count() {
        let mut card = login("z", "Card", "https://a.example", "synthetic-shared-6");
        card["type"] = "CARD".into();
        let entries = vec![
            login("a", "Alpha", "https://a.example", "synthetic-shared-6"),
            login("b", "Beta", "https://b.example", "synthetic-shared-6"),
            login("c", "Gamma", "https://c.example", "synthetic-shared-7"),
            login("d", "Delta", "https://d.example", "synthetic-shared-7"),
            login("e", "Epsilon", "https://e.example", "synthetic-shared-7"),
            login("f", "Empty", "https://f.example", ""),
            login("g", "Empty too", "https://g.example", ""),
            card,
        ];
        let report = report(&entries, &none(), NOW);
        assert_eq!(report.checked, 5);
        assert_eq!(report.reused.iter().map(|group| group.id.as_str()).collect::<Vec<_>>(), vec!["c", "a"]);
        assert_eq!(report.reused[0].logins, vec!["d", "e", "c"]);
    }

    #[test]
    fn weak_logins_are_listed_by_title() {
        let entries = vec![
            login("a", "Zoo", "https://zoo.example", "123456"),
            login("b", "apple", "https://apple.example", "letmein"),
            login("c", "Strong", "https://strong.example", "correct-horse-battery-staple"),
        ];
        assert_eq!(report(&entries, &none(), NOW).weak, vec!["b", "a"]);
    }

    #[test]
    fn old_means_over_a_year_since_the_last_change_this_pc_saw() {
        let mut saved_long_ago = login("a", "Saved long ago", "https://a.example", "correct-horse-battery-staple-1");
        saved_long_ago["createdAt"] = (NOW - 400 * DAY).into();
        let mut changed_recently = login("b", "Changed recently", "https://b.example", "correct-horse-battery-staple-2");
        changed_recently["createdAt"] = (NOW - 900 * DAY).into();
        let mut changed_long_ago = login("c", "Changed long ago", "https://c.example", "correct-horse-battery-staple-3");
        changed_long_ago["createdAt"] = (NOW - 900 * DAY).into();
        let mut exactly_a_year = login("d", "A year", "https://d.example", "correct-horse-battery-staple-4");
        exactly_a_year["createdAt"] = (NOW - 365 * DAY).into();
        let mut unknown = login("e", "Unknown", "https://e.example", "correct-horse-battery-staple-5");
        unknown["createdAt"] = 0.into();
        let mut future = login("f", "Future", "https://f.example", "correct-horse-battery-staple-6");
        future["createdAt"] = (NOW + DAY).into();
        let history = HashMap::from([("b".to_owned(), NOW - 10 * DAY), ("c".to_owned(), NOW - 500 * DAY)]);
        let report = report(&[saved_long_ago, changed_recently, changed_long_ago, exactly_a_year, unknown, future], &history, NOW);
        assert_eq!(
            report.old,
            vec![
                OldLogin { id: "c".into(), changed_at: NOW - 500 * DAY, changed: true },
                OldLogin { id: "a".into(), changed_at: NOW - 400 * DAY, changed: false },
            ]
        );
    }

    #[test]
    fn the_page_gets_ids_titles_and_sites_but_never_a_password() {
        let entries = vec![
            login("a", "Mail", "https://mail.example.com/login", "synthetic-shared-8"),
            login("b", "Shop", "shop.example.net", "synthetic-shared-8"),
            login("c", "Router", "http://192.168.1.1", "synthetic-unique-strong-enough-2"),
            login("d", "App", "android://com.example.app", "123456"),
        ];
        let report = report(&entries, &none(), NOW);
        assert_eq!(
            report.logins,
            vec![
                HealthLogin { id: "a".into(), title: "Mail".into(), site: "example.com".into(), can_open: true },
                HealthLogin { id: "b".into(), title: "Shop".into(), site: "example.net".into(), can_open: true },
                HealthLogin { id: "d".into(), title: "App".into(), site: "com.example.app".into(), can_open: false },
            ]
        );
        let json = serde_json::to_string(&report).unwrap();
        for secret in ["synthetic-shared-8", "123456", "me@example.com"] {
            assert!(!json.contains(secret), "{json}");
        }
    }

    #[test]
    fn the_editor_counts_other_logins_on_other_sites() {
        let entries = vec![
            login("a", "Mail", "https://mail.example.com", "synthetic-shared-9"),
            login("b", "Shop", "https://shop.example.net", "synthetic-shared-9"),
            login("c", "Mail 2", "https://example.com", "synthetic-shared-10"),
        ];
        // An existing login: the others, itself left out.
        assert_eq!(reuse_count(&entries, Some("a"), "Mail", "https://mail.example.com", "synthetic-shared-9"), 1);
        // A new login typed with that password, for a third site.
        assert_eq!(reuse_count(&entries, None, "Forum", "forum.example.io", "synthetic-shared-9"), 2);
        // The same site only: not reuse.
        assert_eq!(reuse_count(&entries, None, "Mail 3", "https://www.example.com", "synthetic-shared-10"), 0);
        assert_eq!(reuse_count(&entries, Some("c"), "Mail 2", "https://example.com", "synthetic-shared-10"), 0);
        // The draft's own website decides: typed for another site, it is reuse.
        assert_eq!(reuse_count(&entries, Some("c"), "Mail 2", "https://other.example", "synthetic-shared-9"), 2);
        assert_eq!(reuse_count(&entries, None, "New", "https://new.example", ""), 0);
        assert_eq!(reuse_count(&entries, None, "New", "https://new.example", "synthetic-unused"), 0);
    }

    #[test]
    fn change_password_opens_web_addresses_only() {
        for (website, address) in [
            ("https://github.com/login", "https://github.com/login"),
            ("netflix.com", "https://netflix.com/"),
            (" example.com/account ", "https://example.com/account"),
            ("http://192.168.1.1/admin", "http://192.168.1.1/admin"),
            ("HTTPS://EXAMPLE.COM", "https://example.com/"),
        ] {
            assert_eq!(openable_website(website).as_deref(), Some(address), "{website}");
        }
        for website in [
            "", "Netflix", "localhost", "mailto:me@example.com", "javascript:alert(1)", "file:///C:/Windows/System32/calc.exe",
            "ms-settings:privacy", "android://com.example.app", "\\\\server\\share", "https://", "https://user:pw@example.com",
            "https://bank.example@evil.example/", "https://a b.example", "ftp://example.com",
        ] {
            assert_eq!(openable_website(website), None, "{website}");
        }
    }
}
