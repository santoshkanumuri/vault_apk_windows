//! The browser's logins saved for another origin of the page's site ("same_site_logins",
//! `login_match::LoginMatch::SameSite`): the popup's labelled list, and finding the account when a
//! password is saved or changed there (a sign-in moved to `accounts.example.com`, say), so Nuvori
//! offers to update it in place instead of saving a duplicate. The update keeps the old password in
//! Previous passwords on this PC, like any edit (`local_recovery::note_entry_write`).
//!
//! These are never silent matches: the page's own list and its fills stay with the exact rule
//! (`UnlockedVault::matching_logins`, `selected_login`), and each answer here names the site the
//! login is saved for, so the user sees it before choosing.

use zeroize::Zeroize;

use crate::browser::{login_site_label, same_account, valid_capture_username};
use crate::browser_ipc::LoginCandidate;
use crate::login_match;
use crate::vault::{UnlockedVault, VaultError};

/// Logins saved for another origin of `origin`'s site, by title, each with the host it is saved
/// for (`site`) and `related` set. Empty for a page that is not a canonical HTTPS origin.
pub fn same_site_candidates(vault: &UnlockedVault, origin: &str) -> Result<Vec<LoginCandidate>, VaultError> {
    let mut found: Vec<LoginCandidate> = vault
        .list_entries()?
        .into_iter()
        .filter_map(|entry| {
            let saved = login_match::same_site_origin(&entry, origin)?;
            Some(LoginCandidate {
                id: entry["id"].as_str()?.to_owned(),
                title: entry["title"].as_str().unwrap_or("").to_owned(),
                username: entry["primaryValue"].as_str().unwrap_or("").to_owned(),
                related: true,
                passkey: false,
                color: None,
                site: Some(login_site_label(&saved)),
                preview: None,
            })
        })
        .collect();
    if !found.is_empty() {
        let with_passkey = vault.logins_with_passkeys()?;
        for candidate in &mut found {
            candidate.passkey = with_passkey.contains(&candidate.id);
        }
    }
    found.sort_by_cached_key(|candidate| (candidate.title.to_lowercase(), candidate.username.to_lowercase()));
    Ok(found)
}

/// `UnlockedVault::review_browser_login`, and then the same account saved for another origin of
/// the site: `Ok(false)` when it already has this password, `BrowserLoginConflict` when it has
/// another one (the caller offers each as a labelled update choice), `Ok(true)` when the login is new.
pub fn review_on_site(vault: &UnlockedVault, origin: &str, username: &str, password: &str) -> Result<bool, VaultError> {
    // Checks the request and this origin's own logins; their answer comes first.
    if !vault.review_browser_login(origin, username, password)? {
        return Ok(false);
    }
    let mut conflict = false;
    for (id, _, saved_username) in vault.related_logins(origin)? {
        if !same_account(&saved_username, username) {
            continue;
        }
        let Some((_, mut saved_password)) = vault.fillable_login(&id, origin)? else { continue };
        let unchanged = saved_password == password;
        saved_password.zeroize();
        if unchanged {
            return Ok(false);
        }
        conflict = true;
    }
    if conflict { Err(VaultError::BrowserLoginConflict) } else { Ok(true) }
}

/// `UnlockedVault::update_browser_login` for a login saved for this origin or another origin of
/// its site: the same account, and the password the user approved replacing (`expected_hash`).
/// Only the password changes; the website and linked websites stay as they are.
pub fn update_on_site(
    vault: &mut UnlockedVault,
    origin: &str,
    id: &str,
    username: &str,
    password: &str,
    expected_hash: &[u8; 32],
) -> Result<(), VaultError> {
    use sha2::{Digest, Sha256};
    if !valid_capture_username(username) || password.is_empty() || password.len() > 4096 {
        return Err(VaultError::InvalidEntry);
    }
    let (saved_username, mut saved_password) = vault.fillable_login(id, origin)?.ok_or(VaultError::BrowserLoginConflict)?;
    let hash: [u8; 32] = Sha256::digest(saved_password.as_bytes()).into();
    saved_password.zeroize();
    if !same_account(&saved_username, username) || &hash != expected_hash {
        return Err(VaultError::BrowserLoginConflict);
    }
    let mut entry = vault.list_entries()?.into_iter().find(|entry| entry["id"].as_str() == Some(id)).ok_or(VaultError::EntryNotFound)?;
    entry["secondaryValue"] = serde_json::Value::String(password.into());
    vault.save_entry(entry)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::VaultStore;
    use sha2::{Digest, Sha256};

    fn login(vault: &mut UnlockedVault, title: &str, username: &str, password: &str, website: &str, linked: &str) -> String {
        vault.save_entry(serde_json::json!({
            "type": "PASSWORD", "title": title, "primaryValue": username, "secondaryValue": password,
            "tertiaryValue": website, "autofillOrigins": linked,
        })).unwrap()["id"].as_str().unwrap().to_owned()
    }

    fn hash(password: &str) -> [u8; 32] {
        Sha256::digest(password.as_bytes()).into()
    }

    #[test]
    fn the_page_list_is_exact_and_the_same_site_list_is_labelled() {
        let directory = std::env::temp_dir().join(format!("nuvori-same-site-{}", uuid::Uuid::new_v4()));
        let mut vault = VaultStore::new(&directory).create("twelve-character-password").unwrap();
        let bare = login(&mut vault, "Bare host", "alice", "a", "example.com", "");
        let linked = login(&mut vault, "Linked", "bob", "b", "https://other.example", "https://accounts.example.com");
        let sibling = login(&mut vault, "Mail", "carol", "c", "https://mail.example.com/inbox", "");
        login(&mut vault, "Elsewhere", "dave", "d", "https://example.org", "");

        let exact: Vec<String> = vault.matching_logins("https://www.example.com").unwrap().into_iter().map(|login| login.0).collect();
        assert_eq!(exact, vec![bare.clone()], "a bare host and its www twin are exact; subdomains are not");
        let exact: Vec<String> = vault.matching_logins("https://accounts.example.com").unwrap().into_iter().map(|login| login.0).collect();
        assert_eq!(exact, vec![linked.clone()], "a linked website is exact");
        assert!(vault.selected_login(&sibling, "https://www.example.com").unwrap().is_none(), "a page fill stays exact");

        let listed = same_site_candidates(&vault, "https://www.example.com").unwrap();
        let labels: Vec<(String, Option<String>, bool)> = listed.iter().map(|c| (c.id.clone(), c.site.clone(), c.related)).collect();
        assert_eq!(labels, vec![
            (linked.clone(), Some("accounts.example.com".to_owned()), true),
            (sibling.clone(), Some("mail.example.com".to_owned()), true),
        ]);
        assert_eq!(vault.fillable_login(&sibling, "https://www.example.com").unwrap().unwrap().1, "c");
        assert!(vault.fillable_login(&sibling, "https://example.org").unwrap().is_none());
        assert!(same_site_candidates(&vault, "http://www.example.com").unwrap().is_empty());
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn saving_on_a_sign_in_subdomain_finds_the_account_and_updates_it_in_place() {
        let directory = std::env::temp_dir().join(format!("nuvori-same-site-save-{}", uuid::Uuid::new_v4()));
        let mut vault = VaultStore::new(&directory).create("twelve-character-password").unwrap();
        let id = login(&mut vault, "Example", "Alice@Example.com", "old-secret", "https://www.example.com", "");
        let page = "https://accounts.example.com";

        // The exact check alone sees a new login; the site check finds the account.
        assert!(vault.review_browser_login(page, "alice@example.com", "old-secret").unwrap());
        assert!(!review_on_site(&vault, page, "alice@example.com", "old-secret").unwrap(), "already saved");
        assert!(matches!(review_on_site(&vault, page, "alice@example.com", "new-secret"), Err(VaultError::BrowserLoginConflict)));
        assert!(review_on_site(&vault, page, "bob", "new-secret").unwrap(), "another account is new");
        assert!(review_on_site(&vault, "https://example.org", "alice@example.com", "new-secret").unwrap(), "another site is new");

        // The exact update refuses another origin; the site update needs the approved password.
        assert!(vault.update_browser_login(page, &id, "alice@example.com", "new-secret", &hash("old-secret")).is_err());
        assert!(matches!(update_on_site(&mut vault, page, &id, "alice@example.com", "new-secret", &hash("wrong")), Err(VaultError::BrowserLoginConflict)));
        assert!(matches!(update_on_site(&mut vault, page, &id, "bob", "new-secret", &hash("old-secret")), Err(VaultError::BrowserLoginConflict)));
        assert!(matches!(update_on_site(&mut vault, "https://example.org", &id, "alice@example.com", "new-secret", &hash("old-secret")), Err(VaultError::BrowserLoginConflict)));
        update_on_site(&mut vault, page, &id, "alice@example.com", "new-secret", &hash("old-secret")).unwrap();

        let saved = vault.list_entries().unwrap().into_iter().find(|entry| entry["id"] == id.as_str()).unwrap();
        assert_eq!(saved["secondaryValue"], "new-secret");
        assert_eq!(saved["tertiaryValue"], "https://www.example.com", "the website stays");
        assert_eq!(saved["primaryValue"], "Alice@Example.com", "the username stays");
        let history: Vec<String> = vault.previous_passwords(&id).unwrap().into_iter().map(|old| old.password).collect();
        assert_eq!(history, vec!["old-secret".to_owned()], "the old password stays in Previous passwords");
        assert_eq!(vault.list_entries().unwrap().len(), 1, "no duplicate");
        drop(vault);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
