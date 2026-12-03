//! The website a login saved for an Android app also works on (src/lib/appLogins.ts).
//!
//! A login imported from Google Password Manager may be saved for an app, as
//! "android://<certificate hash>@com.hulu.plus/". The same account usually signs in on hulu.com, but
//! nothing on the login says so. Nuvori guesses the site from the package, then asks that site: a site
//! that owns an Android app lists it in https://<site>/.well-known/assetlinks.json (Digital Asset
//! Links), the file Android itself reads to open the site's links in the app. Only when the site names
//! this exact package does the login page offer "Link". Linking stays the person's choice.
//!
//! One HTTPS GET per host, and only to the guessed site and its "www." name. Redirects are not
//! followed, so the answer comes from that host. The answer is capped, and results are kept for an
//! hour so opening the same login again sends nothing.
//!
//! Google stores a SHA-512 hash of the app's certificate, and sites list SHA-256 fingerprints, so the
//! two can't be compared. The package is enough here: the candidate site comes from the package that
//! Google saved, and only that site can publish the file that names it.

use std::{
    collections::HashMap,
    io::Read,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

/// Top-level domains that a package's first segment may stand for, besides two-letter country codes.
const GENERIC_TLDS: [&str; 15] = ["com", "org", "net", "io", "app", "dev", "tv", "me", "co", "ai", "gg", "info", "biz", "edu", "gov"];
/// Second-level names under a country code ("co.uk", "com.au").
const SECOND_LEVEL: [&str; 11] = ["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or", "go", "gob"];
/// The relations that say a site and an app belong together: opening the site's links in the app,
/// and sharing sign-in details with it.
const RELATIONS: [&str; 2] = ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"];

const TIMEOUT: Duration = Duration::from_secs(6);
const MAX_ANSWER_BYTES: u64 = 256 * 1024;
const KEEP_FOR: Duration = Duration::from_secs(60 * 60);

fn valid_package(name: &str) -> bool {
    let segments: Vec<&str> = name.split('.').collect();
    name.len() <= 255
        && segments.len() >= 2
        && segments.iter().all(|segment| {
            let mut chars = segment.chars();
            chars.next().is_some_and(|first| first.is_ascii_alphabetic())
                && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
}

/// The package of an "android://hash@package/" website (appLogins.ts `androidPackage`).
pub fn android_package(website: &str) -> Option<String> {
    let value = website.trim();
    if value.len() > 1024 || !value.get(..10).is_some_and(|scheme| scheme.eq_ignore_ascii_case("android://")) {
        return None;
    }
    let rest = &value[10..];
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let parts: Vec<&str> = rest.split('@').collect();
    if parts.len() > 2 {
        return None;
    }
    if parts.len() == 2
        && (parts[0].is_empty() || !parts[0].chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '=' | '-')))
    {
        return None;
    }
    let package = parts[parts.len() - 1];
    valid_package(package).then(|| package.to_owned())
}

fn host_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn country_code(label: &str) -> bool {
    label.len() == 2 && label.chars().all(|c| c.is_ascii_lowercase())
}

/// The site a package names, read backwards: "com.hulu.plus" -> "hulu.com" (appLogins.ts `appSiteGuess`).
pub fn site_guess(package: &str) -> Option<String> {
    let lower = package.to_ascii_lowercase();
    let labels: Vec<&str> = lower.split('.').collect();
    let tld = labels[0];
    if !GENERIC_TLDS.contains(&tld) && !country_code(tld) {
        return None;
    }
    let size = if country_code(tld) && labels.get(1).is_some_and(|second| SECOND_LEVEL.contains(second)) { 3 } else { 2 };
    if labels.len() < size {
        return None;
    }
    let mut site: Vec<&str> = labels[..size].to_vec();
    site.reverse();
    site.iter().all(|label| host_label(label)).then(|| site.join("."))
}

/// True when a Digital Asset Links file names `package` as an app of the site.
fn names_app(statements: &serde_json::Value, package: &str) -> bool {
    statements.as_array().is_some_and(|list| {
        list.iter().any(|statement| {
            let related = statement["relation"]
                .as_array()
                .is_some_and(|relations| relations.iter().any(|relation| relation.as_str().is_some_and(|r| RELATIONS.contains(&r))));
            let target = &statement["target"];
            related && target["namespace"] == "android_app" && target["package_name"] == package
        })
    })
}

/// The one request to a host. None when it doesn't answer 200 with JSON in time.
fn statements_of(host: &str) -> Option<serde_json::Value> {
    let agent = ureq::AgentBuilder::new().timeout(TIMEOUT).redirects(0).user_agent("Nuvori").build();
    let response = agent.get(&format!("https://{host}/.well-known/assetlinks.json")).call().ok()?;
    if response.status() != 200 {
        return None;
    }
    let mut body = Vec::new();
    response.into_reader().take(MAX_ANSWER_BYTES).read_to_end(&mut body).ok()?;
    serde_json::from_slice(&body).ok()
}

/// The https origin that confirms `package`: the guessed site, else its "www." name. `ask` makes the
/// request, so tests run without a network.
fn confirmed_origin(package: &str, ask: impl Fn(&str) -> Option<serde_json::Value>) -> Option<String> {
    let site = site_guess(package)?;
    [site.clone(), format!("www.{site}")]
        .into_iter()
        .find(|host| ask(host).is_some_and(|statements| names_app(&statements, package)))
        .map(|host| format!("https://{host}"))
}

fn cache() -> &'static Mutex<HashMap<String, (Option<String>, Instant)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Option<String>, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The website that confirms the Android app `package_name` is its own, as "https://hulu.com", or
/// null. Any failure (offline, no file, another package) is null: the login page then offers nothing.
#[tauri::command]
pub async fn app_website(package_name: String) -> Result<Option<String>, String> {
    if !valid_package(&package_name) {
        return Err("This isn't an Android app.".to_owned());
    }
    if let Some((origin, at)) = cache().lock().map_err(|_| "Unavailable")?.get(&package_name)
        && at.elapsed() < KEEP_FOR
    {
        return Ok(origin.clone());
    }
    let package = package_name.clone();
    let origin = tauri::async_runtime::spawn_blocking(move || confirmed_origin(&package, statements_of))
        .await
        .map_err(|_| "The check stopped unexpectedly.".to_owned())?;
    cache().lock().map_err(|_| "Unavailable")?.insert(package_name, (origin.clone(), Instant::now()));
    Ok(origin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_shared_vector_reads_the_same_package_and_guesses_the_same_site() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../../src/lib/app-login-vectors.json")).unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        assert!(cases.len() >= 20);
        for case in cases {
            let website = case["website"].as_str().unwrap();
            let package = android_package(website);
            assert_eq!(package.as_deref(), case["package"].as_str(), "{website}");
            assert_eq!(package.as_deref().and_then(site_guess).as_deref(), case["site"].as_str(), "{website}");
        }
    }

    fn hulu() -> serde_json::Value {
        // The shape hulu.com publishes, trimmed.
        json!([
            {"relation": ["delegate_permission/common.handle_all_urls"],
             "target": {"namespace": "android_app", "package_name": "com.hulu.plus", "sha256_cert_fingerprints": ["CF:BD"]}},
            {"relation": ["delegate_permission/common.handle_all_urls"],
             "target": {"namespace": "android_app", "package_name": "com.hulu.beta", "sha256_cert_fingerprints": ["6F:88"]}}
        ])
    }

    #[test]
    fn only_a_site_that_names_the_exact_app_confirms_it() {
        assert!(names_app(&hulu(), "com.hulu.plus"));
        assert!(names_app(&hulu(), "com.hulu.beta"));
        assert!(!names_app(&hulu(), "com.hulu"), "a package must match whole");
        assert!(!names_app(&hulu(), "COM.HULU.PLUS"), "package names are case-sensitive");
        let creds = json!([{"relation": ["delegate_permission/common.get_login_creds"], "target": {"namespace": "android_app", "package_name": "com.example.app"}}]);
        assert!(names_app(&creds, "com.example.app"));
        let other_relation = json!([{"relation": ["delegate_permission/common.use_as_origin"], "target": {"namespace": "android_app", "package_name": "com.example.app"}}]);
        assert!(!names_app(&other_relation, "com.example.app"));
        let web_target = json!([{"relation": ["delegate_permission/common.handle_all_urls"], "target": {"namespace": "web", "package_name": "com.example.app"}}]);
        assert!(!names_app(&web_target, "com.example.app"));
        for broken in [json!({}), json!("text"), json!([{"relation": "delegate_permission/common.handle_all_urls"}]), json!([null])] {
            assert!(!names_app(&broken, "com.example.app"), "{broken}");
        }
    }

    /// A stand-in for the network: notes each host asked, and only `at` answers, with hulu.com's file.
    fn answering<'a>(asked: &'a Mutex<Vec<String>>, at: Option<&'static str>) -> impl Fn(&str) -> Option<serde_json::Value> + 'a {
        move |host: &str| {
            asked.lock().unwrap().push(host.to_owned());
            (Some(host) == at).then(hulu)
        }
    }

    #[test]
    fn asks_the_guessed_site_then_its_www_name_and_nothing_else() {
        let asked = Mutex::new(Vec::new());
        let taken = || asked.lock().unwrap().drain(..).collect::<Vec<_>>();
        assert_eq!(confirmed_origin("com.hulu.plus", answering(&asked, Some("hulu.com"))).as_deref(), Some("https://hulu.com"));
        assert_eq!(taken(), ["hulu.com"]);

        assert_eq!(confirmed_origin("com.hulu.plus", answering(&asked, Some("www.hulu.com"))).as_deref(), Some("https://www.hulu.com"));
        assert_eq!(taken(), ["hulu.com", "www.hulu.com"]);

        assert_eq!(confirmed_origin("com.hulu.other", answering(&asked, Some("hulu.com"))), None, "the site doesn't name this app");
        assert_eq!(confirmed_origin("com.hulu.plus", answering(&asked, None)), None, "offline or no file");
        taken();
        assert_eq!(confirmed_origin("air.com.example.game", answering(&asked, None)), None);
        assert!(taken().is_empty(), "no guess, no request");
    }
}
