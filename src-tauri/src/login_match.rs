//! Which saved logins belong to a page: one rule for Nuvori for Windows, the browser extension and
//! Nuvori for Android, checked on every side by the shared test vectors in
//! `shared/match-vectors.json` (see `shared/README.md`).
//!
//! A login's sites are its website (`tertiaryValue`) and its linked websites (`autofillOrigins`,
//! one per line, as Android's "Fill and link" writes them). Each counts as an HTTPS origin: an
//! https URL, a host typed without a scheme ("github.com"), or an http URL, which is upgraded to
//! https. An https site never matches an http page.
//!
//! - **Exact**: the page's origin is one of the login's sites, or the "www." twin of one
//!   (`browser::login_url_same_site`: `example.com` and `www.example.com` only, same port). The
//!   page's own list offers these, and saving and updating find them.
//! - **Same site**: not exact, but one of the login's sites has the page's registrable domain
//!   (Public Suffix List, private section included, so `a.github.io` and `b.github.io` differ).
//!   Any subdomain of a site may be run by someone else (user content, a third-party service, a
//!   takeover), so these are never offered in the page or filled silently: only in the popup's
//!   labelled section after a click, and as a labelled update choice, as on Android.

use crate::browser::{canonical_https_origin, login_url_same_site, registrable_site, stored_login_origin};

/// How a saved login relates to a page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LoginMatch {
    /// Saved for this origin, its "www." twin, or linked to it.
    Exact,
    /// Saved for another origin of the same site: the first such saved origin, for its label.
    SameSite(String),
    None,
}

/// A saved website as an HTTPS origin, or `None`. Accepts an https URL, a host typed without a
/// scheme (with an optional port or path), or an http URL, upgraded to https. A bare host needs a
/// dot, so a word typed in the website field is not a host. Like Android's `httpsOrigin`, text with
/// spaces, control characters or a backslash inside is refused rather than guessed at.
pub fn saved_site_origin(value: &str) -> Option<String> {
    let text = value.trim();
    if text.is_empty() || text.chars().any(|c| c.is_whitespace() || c.is_control()) || text.contains('\\') {
        return None;
    }
    if let Some(origin) = stored_login_origin(text) {
        return Some(origin);
    }
    let lower = text.to_ascii_lowercase();
    let https = if lower.starts_with("http://") {
        // Parsed as http first, so its default port 80 is dropped rather than kept for https.
        let mut parsed = url::Url::parse(text).ok()?;
        parsed.set_scheme("https").ok()?;
        parsed.to_string()
    } else if lower.contains("://") {
        return None;
    } else {
        format!("https://{text}")
    };
    let origin = stored_login_origin(&https)?;
    let host = url::Url::parse(&origin).ok()?.host_str()?.to_owned();
    host.contains('.').then_some(origin)
}

/// Every HTTPS origin a login is saved for: its website, then each linked website, without repeats.
pub fn saved_login_origins(website: &str, linked: &str) -> Vec<String> {
    let mut origins: Vec<String> = Vec::new();
    for origin in std::iter::once(website).chain(linked.split('\n')).filter_map(saved_site_origin) {
        if !origins.contains(&origin) {
            origins.push(origin);
        }
    }
    origins
}

/// How a login with this website and these linked websites relates to `page`, which must be a
/// canonical HTTPS origin (`URL.origin`); anything else matches nothing.
pub fn login_match(website: &str, linked: &str, page: &str) -> LoginMatch {
    let Some(page) = canonical_https_origin(page) else {
        return LoginMatch::None;
    };
    let saved = saved_login_origins(website, linked);
    if saved.iter().any(|origin| *origin == page || login_url_same_site(origin, &page)) {
        return LoginMatch::Exact;
    }
    let Some(site) = registrable_site(&page) else {
        return LoginMatch::None;
    };
    saved
        .into_iter()
        .find(|origin| registrable_site(origin).as_deref() == Some(site.as_str()))
        .map_or(LoginMatch::None, LoginMatch::SameSite)
}

/// [`login_match`] for a vault entry. Only logins ("PASSWORD") match anything.
pub fn entry_match(entry: &serde_json::Value, page: &str) -> LoginMatch {
    if entry["type"] != "PASSWORD" {
        return LoginMatch::None;
    }
    login_match(
        entry["tertiaryValue"].as_str().unwrap_or(""),
        entry["autofillOrigins"].as_str().unwrap_or(""),
        page,
    )
}

/// The entry is a login saved for `page` exactly (its origin, the "www." twin, or a linked website).
pub fn is_exact(entry: &serde_json::Value, page: &str) -> bool {
    entry_match(entry, page) == LoginMatch::Exact
}

/// The entry is a login for another origin of `page`'s site: the saved origin, else `None`.
pub fn same_site_origin(entry: &serde_json::Value, page: &str) -> Option<String> {
    match entry_match(entry, page) {
        LoginMatch::SameSite(origin) => Some(origin),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shared test vectors (`shared/match-vectors.json`). Nuvori for Android checks the same file.
    const VECTORS: &str = include_str!("../../shared/match-vectors.json");

    #[test]
    fn shared_vectors_match() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(VECTORS).expect("match-vectors.json is a JSON array");
        assert!(cases.len() >= 40, "the vector file lost cases");
        let mut failures = Vec::new();
        for case in &cases {
            let page = case["page"].as_str().expect("page");
            let website = case["login"]["tertiaryValue"].as_str().expect("tertiaryValue");
            let linked = case["login"]["autofillOrigins"].as_str().expect("autofillOrigins");
            let expected = case["expected"].as_str().expect("expected");
            let actual = match login_match(website, linked, page) {
                LoginMatch::Exact => "exact",
                LoginMatch::SameSite(_) => "same-site",
                LoginMatch::None => "none",
            };
            if actual != expected {
                failures.push(format!("{page} / {website:?} / {linked:?}: expected {expected}, got {actual} ({})", case["note"]));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn saved_sites_are_upgraded_to_https_and_never_downgraded() {
        assert_eq!(saved_site_origin("github.com").as_deref(), Some("https://github.com"));
        assert_eq!(saved_site_origin(" GitHub.com/login ").as_deref(), Some("https://github.com"));
        assert_eq!(saved_site_origin("http://example.com/x").as_deref(), Some("https://example.com"));
        assert_eq!(saved_site_origin("HTTP://Example.com:80").as_deref(), Some("https://example.com"));
        assert_eq!(saved_site_origin("http://example.com:8080").as_deref(), Some("https://example.com:8080"));
        assert_eq!(saved_site_origin("https://example.com:443/a").as_deref(), Some("https://example.com"));
        for refused in ["", "  ", "netflix", "My bank", "ftp://example.com", "android://hash@com.example.app/",
            "user@example.com", "https://user@example.com", "http://user:secret@example.com", "https://example.com\\@evil.test",
            "exa\tmple.com", "https://example.com."] {
            assert_eq!(saved_site_origin(refused), None, "{refused:?}");
        }
    }

    #[test]
    fn linked_websites_are_read_one_per_line_without_repeats() {
        assert_eq!(
            saved_login_origins("example.com", "https://example.com\r\n\nhttps://id.example.net/x\nnot a site\n"),
            vec!["https://example.com".to_owned(), "https://id.example.net".to_owned()]
        );
        assert!(saved_login_origins("", "").is_empty());
    }

    #[test]
    fn same_site_names_the_saved_origin_and_only_logins_match() {
        let login = serde_json::json!({"type": "PASSWORD", "tertiaryValue": "https://example.com/login",
            "autofillOrigins": "https://accounts.example.net"});
        assert!(is_exact(&login, "https://www.example.com"));
        assert!(is_exact(&login, "https://accounts.example.net"));
        assert_eq!(same_site_origin(&login, "https://id.example.com").as_deref(), Some("https://example.com"));
        assert_eq!(same_site_origin(&login, "https://example.net").as_deref(), Some("https://accounts.example.net"));
        assert_eq!(same_site_origin(&login, "https://example.com"), None, "exact is not same site");
        let mut code = login.clone();
        code["type"] = "AUTHENTICATOR".into();
        assert_eq!(entry_match(&code, "https://example.com"), LoginMatch::None);
        let bare = serde_json::json!({"type": "PASSWORD", "tertiaryValue": "github.com"});
        assert!(is_exact(&bare, "https://github.com"), "a missing autofillOrigins field is empty");
    }
}
