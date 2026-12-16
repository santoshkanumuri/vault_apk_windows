//! "Most used": how often this PC used each saved login, and which logins earn the badge.
//!
//! A use is a fill or a copy the user asked for: a fill from the browser extension
//! (`fill_credential`), a password copied from the extension's popup (`copy_secret`), an auto-type,
//! or a password copied in the app (`record_login_use`); copying a username alone doesn't count.
//! Each use adds one to a score that halves every 30 days, and one to a plain count. The record
//! holds ids, scores, counts and times only (no titles, accounts, sites or values) in the encrypted
//! vault database. It is never part of a backup. It syncs with the group (`item_usage_sync.rs`,
//! protocol `item-usage-v1`, like Android's `ItemUsageStore`): the badge, the order and the use
//! counts add up the uses of every device.
//!
//! The rule is Android's `MostUsedRule` (security/MostUsedRule.kt there): a login earns the badge
//! when the devices together used it at least [MIN_USES] times, its score is at least [MIN_SCORE], it is ahead
//! of every other login for the same site, and it is one of the [MAX_BADGES] highest scores. A login
//! that is the only one for its site earns it too. The Passwords list and the extension's lists
//! (the page's own list and the toolbar popup) all show the same set.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
};

use rusqlite::{Connection, OptionalExtension, params};
use tauri::State;

/// A use 30 days ago counts half as much as one today.
pub const HALF_LIFE_MS: f64 = 30.0 * 24.0 * 60.0 * 60.0 * 1000.0;
/// The most ids the record holds; the lowest scores go first.
pub const MAX_ITEMS: i64 = 2000;
/// Uses on this PC before a login can earn the badge, so a click or two never does.
pub const MIN_USES: i64 = 3;
/// About one use today, or three a month and a half ago: a login not used for a few months drops out.
pub const MIN_SCORE: f64 = 1.0;
/// At most this many logins carry the badge at once.
pub const MAX_BADGES: usize = 10;
/// Tauri event after a use: the Passwords list asks for the set again.
pub const EVENT: &str = "item-usage-changed";

static NOTIFY: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

/// Registers what runs after a use is recorded (the app emits [EVENT]).
pub fn install(notify: impl Fn() + Send + Sync + 'static) {
    let _ = NOTIFY.set(Box::new(notify));
}

pub(crate) fn notify_changed() {
    if let Some(notify) = NOTIFY.get() {
        notify();
    }
}

/// The table is made on first use, so an older vault needs no migration and an older build
/// simply ignores it.
fn initialize(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_item_usage (
            id TEXT NOT NULL PRIMARY KEY,
            score REAL NOT NULL,
            use_count INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL
        );",
    )
}

/// `score` as it weighs `elapsed_ms` later.
pub fn decayed(score: f64, elapsed_ms: i64) -> f64 {
    if elapsed_ms <= 0 { score } else { score * 0.5_f64.powf(elapsed_ms as f64 / HALF_LIFE_MS) }
}

/// One use of `id` at `now`. Keeps at most [MAX_ITEMS] ids.
pub fn record(connection: &Connection, id: &str, now: i64) -> rusqlite::Result<()> {
    if id.trim().is_empty() || id.len() > 256 {
        return Ok(());
    }
    initialize(connection)?;
    let previous: Option<(f64, i64, i64)> = connection
        .query_row("SELECT score, use_count, last_used_at FROM local_item_usage WHERE id = ?1", [id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()?;
    let (score, count, last) = match previous {
        Some((score, count, last)) => (decayed(score, now - last) + 1.0, count.saturating_add(1), last.max(now)),
        None => (1.0, 1, now),
    };
    connection.execute(
        "INSERT INTO local_item_usage (id, score, use_count, last_used_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET score = ?2, use_count = ?3, last_used_at = ?4",
        params![id, score, count, last],
    )?;
    trim(connection, now)?;
    crate::item_usage_sync::touch(connection, now)
}

/// Forgets every use on this PC (a reset, `item_usage_sync.rs`).
pub fn forget_all(connection: &Connection) -> rusqlite::Result<()> {
    initialize(connection)?;
    connection.execute("DELETE FROM local_item_usage", [])?;
    Ok(())
}

/// This PC's uses, by id.
pub fn local_uses(connection: &Connection) -> rusqlite::Result<BTreeMap<String, crate::item_usage_sync::Use>> {
    initialize(connection)?;
    connection
        .prepare("SELECT id, score, use_count, last_used_at FROM local_item_usage")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, crate::item_usage_sync::Use { score: row.get(1)?, count: row.get(2)?, last_used_at: row.get(3)? }))
        })?
        .collect()
}

/// Over [MAX_ITEMS]: the lowest scores now go. Housekeeping on this PC only.
fn trim(connection: &Connection, now: i64) -> rusqlite::Result<()> {
    let total: i64 = connection.query_row("SELECT count(*) FROM local_item_usage", [], |row| row.get(0))?;
    if total <= MAX_ITEMS {
        return Ok(());
    }
    let mut rows: Vec<(String, f64)> = connection
        .prepare("SELECT id, score, last_used_at FROM local_item_usage")?
        .query_map([], |row| Ok((row.get::<_, String>(0)?, decayed(row.get(1)?, now - row.get::<_, i64>(2)?))))?
        .collect::<rusqlite::Result<_>>()?;
    rows.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    for (id, _) in rows.iter().skip(MAX_ITEMS as usize) {
        connection.execute("DELETE FROM local_item_usage WHERE id = ?1", [id])?;
    }
    Ok(())
}

/// One used login: `site` groups the logins of one website, `score` is its score now.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub id: String,
    pub site: String,
    pub score: f64,
    pub count: i64,
}

/// The rule (Android `MostUsedRule.pick`). Logins never used can be left out: they can't win and
/// can't block one that does. A tie at the top of a site has no winner.
pub fn pick(candidates: Vec<Candidate>) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    let mut by_site: BTreeMap<String, Vec<Candidate>> = BTreeMap::new();
    for candidate in candidates {
        if seen.insert(candidate.id.clone()) {
            by_site.entry(candidate.site.clone()).or_default().push(candidate);
        }
    }
    let mut winners: Vec<Candidate> = by_site
        .into_values()
        .filter_map(|mut group| {
            group.sort_by(|a, b| b.score.total_cmp(&a.score));
            let ahead = group.len() == 1 || group[0].score > group[1].score;
            let top = group.swap_remove(0);
            (ahead && top.count >= MIN_USES && top.score >= MIN_SCORE).then_some(top)
        })
        .collect();
    winners.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.id.cmp(&b.id)));
    winners.into_iter().take(MAX_BADGES).map(|winner| winner.id).collect()
}

/// Which site a login belongs to, for one badge per site, as Android's `loginSiteKey`: the
/// registrable domain of its HTTPS (or bare) website, else its name. An http:// website goes by
/// the name there too.
pub fn site_key(title: &str, website: &str) -> String {
    let website = website.trim();
    let http = website.get(..7).is_some_and(|scheme| scheme.eq_ignore_ascii_case("http://"));
    (!website.is_empty() && !http)
        .then(|| crate::sign_ins::site_of_login_url(website))
        .flatten()
        .unwrap_or_else(|| format!("name:{}", title.trim().to_lowercase()))
}

/// The ids of the saved logins that earn "Most used" at `now`, from every device's uses in `group`
/// (`item_usage_sync::group`), or this PC's own outside a group.
pub fn most_used(connection: &Connection, now: i64, group: Option<&(String, BTreeSet<String>)>) -> rusqlite::Result<BTreeSet<String>> {
    initialize(connection)?;
    let totals = crate::item_usage_sync::totals(connection, group)?;
    if totals.is_empty() {
        return Ok(BTreeSet::new());
    }
    let candidates = connection
        .prepare("SELECT id, data_json FROM local_entries WHERE type = 'PASSWORD'")?
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        .filter_map(|row| {
            let (id, data) = row.ok()?;
            let used = totals.get(&id)?;
            let entry: serde_json::Value = serde_json::from_str(&data).ok()?;
            let text = |key: &str| entry[key].as_str().unwrap_or_default().to_owned();
            Some(Candidate {
                site: site_key(&text("title"), &text("tertiaryValue")),
                id,
                score: decayed(used.score, now - used.last_used_at),
                count: used.count,
            })
        })
        .collect();
    Ok(pick(candidates))
}

/// Every device's use score of each item at `now`, for ordering suggestions.
pub fn scores(connection: &Connection, now: i64, group: Option<&(String, BTreeSet<String>)>) -> rusqlite::Result<BTreeMap<String, f64>> {
    Ok(crate::item_usage_sync::totals(connection, group)?
        .into_iter()
        .map(|(id, used)| (id, decayed(used.score, now - used.last_used_at)))
        .collect())
}

/// How often a login was used: on every device together, and on this PC; `score` is every device's
/// use score now, for the "Most used" sort.
#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UseCount {
    pub total: i64,
    pub here: i64,
    pub score: f64,
}

/// One use of a saved login, if `id` is one. Best effort: a failure only loses this use.
pub fn record_login(connection: &Connection, id: &str, now: i64) -> bool {
    let login = connection
        .query_row("SELECT 1 FROM local_entries WHERE id = ?1 AND type = 'PASSWORD'", [id], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some();
    let recorded = login && record(connection, id, now).is_ok();
    if recorded {
        notify_changed();
    }
    recorded
}

/// The Passwords list: the logins that carry the badge. Empty while the vault is locked.
#[tauri::command]
pub fn most_used_logins(state: State<'_, crate::ManagedState>) -> Result<Vec<String>, String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let Some(vault) = app.unlocked.as_mut() else { return Ok(Vec::new()) };
    let now = crate::activity::now_millis() as i64;
    let group = crate::item_usage_sync::group(vault);
    most_used(vault.connection(), now, group.as_ref()).map(|ids| ids.into_iter().collect()).map_err(|_| "Could not read Most used".to_owned())
}

/// The Passwords list's use counts, by id: every device together, and this PC. Only used items.
/// Empty while the vault is locked.
#[tauri::command]
pub fn use_counts(state: State<'_, crate::ManagedState>) -> Result<BTreeMap<String, UseCount>, String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let Some(vault) = app.unlocked.as_mut() else { return Ok(BTreeMap::new()) };
    let group = crate::item_usage_sync::group(vault);
    let now = crate::activity::now_millis() as i64;
    let read = |connection: &Connection| -> rusqlite::Result<BTreeMap<String, UseCount>> {
        let here = crate::item_usage_sync::local_counted(connection, group.as_ref())?;
        Ok(crate::item_usage_sync::totals(connection, group.as_ref())?
            .into_iter()
            .filter(|(_, used)| used.count > 0)
            .map(|(id, used)| {
                let mine = here.get(&id).map_or(0, |own| own.count);
                (id, UseCount { total: used.count, here: mine, score: decayed(used.score, now - used.last_used_at) })
            })
            .collect())
    };
    read(vault.connection()).map_err(|_| "Could not read the use counts".to_owned())
}

/// "Reset use counts": this PC starts again at 0, and the other devices do when they receive the reset.
#[tauri::command]
pub fn reset_use_counts(state: State<'_, crate::ManagedState>) -> Result<(), String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let Some(vault) = app.unlocked.as_mut() else { return Err("Unlock Nuvori to reset the use counts".to_owned()) };
    crate::item_usage_sync::reset_all(vault.connection(), crate::activity::now_millis() as i64)
        .map_err(|_| "Could not reset the use counts".to_owned())?;
    notify_changed();
    Ok(())
}

/// The app copied a login's password (src/app/mostUsed.ts: items/actions.tsx and ItemDetail.tsx).
#[tauri::command]
pub fn record_login_use(id: String, state: State<'_, crate::ManagedState>) -> Result<(), String> {
    let mut app = state.lock().map_err(|_| "Vault state is unavailable")?;
    let Some(vault) = app.unlocked.as_mut() else { return Ok(()) };
    record_login(vault.connection(), &id, crate::activity::now_millis() as i64);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1000;
    const START: i64 = 1_790_000_000_000;

    fn used(id: &str, site: &str, score: f64, count: i64) -> Candidate {
        Candidate { id: id.into(), site: site.into(), score, count }
    }

    fn set(ids: &[&str]) -> BTreeSet<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn a_login_alone_for_its_site_earns_the_badge() {
        assert_eq!(pick(vec![used("mail", "example.com", 3.4, 4)]), set(&["mail"]));
    }

    #[test]
    fn it_needs_three_uses_and_a_score_of_one() {
        assert_eq!(pick(vec![used("a", "a.example", 2.0, 2)]), set(&[]));
        assert_eq!(pick(vec![used("a", "a.example", 3.0, 3)]), set(&["a"]));
        assert_eq!(pick(vec![used("a", "a.example", 0.9, 12)]), set(&[]), "used often, but months ago");
        assert_eq!(pick(vec![used("a", "a.example", 1.0, 3)]), set(&["a"]));
        assert_eq!(pick(Vec::new()), set(&[]));
    }

    #[test]
    fn one_badge_per_site_for_the_clear_leader_only() {
        let bank = vec![used("work", "bank.example", 5.0, 6), used("home", "bank.example", 4.0, 5)];
        assert_eq!(pick(bank.clone()), set(&["work"]));
        assert_eq!(pick(vec![used("a", "x.example", 4.0, 4), used("b", "x.example", 4.0, 4)]), set(&[]), "a tie has no winner");
        assert_eq!(pick(vec![used("new", "y.example", 2.0, 2), used("old", "y.example", 1.5, 9)]), set(&[]),
            "the leader must qualify itself");
        let mut more = bank;
        more.push(used("z", "z.example", 3.0, 3));
        assert_eq!(pick(more), set(&["work", "z"]));
    }

    #[test]
    fn at_most_ten_in_the_vault_the_highest_scores_first() {
        let mut sites: Vec<Candidate> = (1..=12).map(|n| used(&format!("login-{n:02}"), &format!("site-{n}.example"), 20.0 - n as f64, 5)).collect();
        sites.reverse();
        let expected: BTreeSet<String> = (1..=10).map(|n| format!("login-{n:02}")).collect();
        assert_eq!(pick(sites), expected);
        assert_eq!(pick(vec![used("a", "a.example", 4.0, 4), used("a", "a.example", 4.0, 4)]), set(&["a"]), "a repeated id counts once");
    }

    #[test]
    fn site_keys_follow_android() {
        assert_eq!(site_key("Gmail", "https://mail.google.com"), "google.com");
        assert_eq!(site_key("Google work", "accounts.google.com"), "google.com");
        assert_eq!(site_key("Bank", "https://bank.example.co.uk/login"), "example.co.uk");
        assert_eq!(site_key(" Router ", ""), "name:router");
        assert_eq!(site_key("Old", "http://old.example.com"), "name:old");
        assert_eq!(site_key("App", "android://com.example.app"), "name:app");
    }

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch("CREATE TABLE local_entries (id TEXT NOT NULL PRIMARY KEY, type TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL);")
            .unwrap();
        let add = |id: &str, kind: &str, title: &str, website: &str| {
            let data = serde_json::json!({ "id": id, "type": kind, "title": title, "tertiaryValue": website, "secondaryValue": "synthetic" });
            connection.execute("INSERT INTO local_entries VALUES (?1, ?2, ?3, 0)", params![id, kind, data.to_string()]).unwrap();
        };
        add("mail", "PASSWORD", "Mail", "https://mail.example.com");
        add("shop", "PASSWORD", "Shop", "shop.example");
        add("old", "PASSWORD", "Old", "https://old.example");
        add("code", "AUTHENTICATOR", "Code", "");
        connection
    }

    #[test]
    fn four_fills_over_two_weeks_earn_it_and_old_or_few_uses_do_not() {
        let connection = database();
        for days_ago in [14, 9, 3, 0] {
            assert!(record_login(&connection, "mail", START - days_ago * DAY));
        }
        for _ in 0..2 {
            assert!(record_login(&connection, "shop", START));
        }
        for _ in 0..4 {
            assert!(record_login(&connection, "old", START - 90 * DAY));
        }
        assert!(!record_login(&connection, "code", START), "a code is not a login");
        assert!(!record_login(&connection, "gone", START), "only saved logins are counted");
        assert_eq!(most_used(&connection, START, None).unwrap(), set(&["mail"]));
        let (score, count): (f64, i64) = connection
            .query_row("SELECT score, use_count FROM local_item_usage WHERE id = 'mail'", [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        assert_eq!(count, 4);
        assert!((score - 3.469).abs() < 0.01, "{score}");
        // A deleted login drops out with its row in local_entries.
        connection.execute("DELETE FROM local_entries WHERE id = 'mail'", []).unwrap();
        assert_eq!(most_used(&connection, START, None).unwrap(), set(&[]));
    }

    #[test]
    fn decay_halves_a_month_later_and_the_record_stays_bounded() {
        assert_eq!(decayed(2.0, 0), 2.0);
        assert!((decayed(2.0, 30 * DAY) - 1.0).abs() < 1e-9);
        let connection = database();
        for n in 0..(MAX_ITEMS + 3) {
            record(&connection, &format!("id-{n}"), START + n).unwrap();
        }
        record(&connection, "id-0", START + MAX_ITEMS + 5).unwrap();
        let total: i64 = connection.query_row("SELECT count(*) FROM local_item_usage", [], |row| row.get(0)).unwrap();
        assert_eq!(total, MAX_ITEMS);
        let kept: bool = connection.query_row("SELECT EXISTS (SELECT 1 FROM local_item_usage WHERE id = 'id-0')", [], |row| row.get(0)).unwrap();
        assert!(kept, "the id used twice stays");
        record(&connection, " ", START).unwrap();
        let blank: bool = connection.query_row("SELECT EXISTS (SELECT 1 FROM local_item_usage WHERE id = ' ')", [], |row| row.get(0)).unwrap();
        assert!(!blank);
    }
}
