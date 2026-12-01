//! "Open website" on a login's page (PWD-2): the login's saved website, or a website it also fills
//! on, opens in the default browser. The app works out the address (`src/lib/websites.ts`); this
//! checks it again and opens only http and https addresses, the way links in notes open.
//!
//! The websites a login also fills on need no command of their own: they are the entry's synced
//! `autofillOrigins` field, which `list_entries` returns and `save_entry` keeps or replaces.

/// A web address with a host and no user name or password in it (`note_link_allowed`), and never a
/// mail link, a file, a settings page or another app's scheme.
fn website_allowed(address: &str) -> bool {
    let lower = address.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://")) && crate::note_link_allowed(address)
}

#[tauri::command]
pub fn open_website(address: String) -> Result<(), String> {
    if !website_allowed(&address) {
        return Err("This website can't be opened.".to_owned());
    }
    if crate::open_address(&address) { Ok(()) } else { Err("Couldn't open the website.".to_owned()) }
}

#[cfg(test)]
mod tests {
    use super::website_allowed;
    use crate::vault::VaultStore;

    #[test]
    fn opens_web_addresses_only() {
        for address in ["https://github.com/login", "http://router.local/admin", "https://example.com:8443/", "HTTPS://EXAMPLE.COM", "https://xn--bcher-kva.example/"] {
            assert!(website_allowed(address), "{address}");
        }
        for address in [
            "", "mailto:me@example.com", "javascript:alert(1)", "file:///C:/Windows/System32/calc.exe", "ms-settings:privacy",
            "android://com.example.app", "\\\\server\\share", "netflix.com", "https://", "https:///path",
            "https://bank.example@evil.example/", "https://user:pw@example.com", "https://a b.example", "https://example.com/\"x",
            "https://example.com/<x>", "https://example.com/\u{0}",
        ] {
            assert!(!website_allowed(address), "{address}");
        }
        assert!(!website_allowed(&format!("https://example.com/{}", "a".repeat(2048))));
    }

    /// The editor sends the whole entry back, linked websites included, and other saves (Favorite)
    /// send it back unchanged. A save that leaves the field out keeps it. The stored entry is also
    /// the sync payload (`save_entry` writes the same value to both), so this is what paired devices get.
    #[test]
    fn linked_websites_survive_every_save() {
        let directory = std::env::temp_dir().join(format!("nuvori-linked-websites-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("twelve-character-password").unwrap();
        let linked = "https://accounts.example.com\nhttps://example.org:8443";
        let saved = vault.save_entry(serde_json::json!({
            "type": "PASSWORD", "title": "Example", "primaryValue": "me@example.com", "secondaryValue": "secret",
            "tertiaryValue": "https://example.com/login", "autofillOrigins": linked,
        })).unwrap();
        let id = saved["id"].as_str().unwrap().to_owned();
        let stored = |vault: &crate::vault::UnlockedVault| {
            vault.list_entries().unwrap().into_iter().find(|entry| entry["id"] == id.as_str()).unwrap()["autofillOrigins"].clone()
        };
        assert_eq!(stored(&vault), linked);

        // Favorite on the item page: the entry as listed, one field changed.
        let mut listed = vault.list_entries().unwrap().into_iter().find(|entry| entry["id"] == id.as_str()).unwrap();
        listed["favorite"] = true.into();
        vault.save_entry(listed).unwrap();
        assert_eq!(stored(&vault), linked);

        // A save that doesn't send the field keeps it.
        vault.save_entry(serde_json::json!({"id": id, "title": "Example account"})).unwrap();
        assert_eq!(stored(&vault), linked);

        // The editor removes one website and adds another.
        let edited = "https://example.org:8443\nhttps://login.example.net";
        vault.save_entry(serde_json::json!({"id": id, "autofillOrigins": edited})).unwrap();
        assert_eq!(stored(&vault), edited);

        // Removing the last one leaves an empty field, as Android stores it.
        vault.save_entry(serde_json::json!({"id": id, "autofillOrigins": ""})).unwrap();
        assert_eq!(stored(&vault), "");
        drop(vault);
        let _ = std::fs::remove_dir_all(&directory);
    }
}
