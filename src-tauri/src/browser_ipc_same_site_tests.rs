//! "same_site_logins" through the browser protocol (a child of `browser_ipc`, for its private
//! request handler and grants): the popup's labelled list and its one-use fills, and a password
//! saved on another origin of the site found as the account to update in place.

use super::*;
use crate::browser::BrowserAction;

const PAGE: &str = "https://accounts.example.com";

/// "alice" is saved for www.example.com only; the page is accounts.example.com.
#[derive(Default)]
struct SiteProvider {
    updated: Mutex<Vec<(String, String)>>,
}

impl BrowserCredentialProvider for SiteProvider {
    fn query_credentials(&self, _: &str) -> Result<Vec<LoginCandidate>, BrowserIpcError> {
        Ok(Vec::new())
    }
    fn load_selected_credential(&self, _: &str, _: &str) -> Result<Option<SelectedCredential>, BrowserIpcError> {
        Ok(None)
    }
    fn save_new_login(&self, _: &str, _: &str, _: &str, _: Option<&str>) -> Result<bool, BrowserIpcError> {
        Ok(true)
    }
    fn update_login(&self, _: &str, _: &str, _: &str, _: &str, _: &[u8; 32]) -> Result<(), BrowserIpcError> {
        Err(BrowserIpcError::LoginConflict)
    }
    fn review_login(&self, _: &str, _: &str, _: &str) -> Result<bool, BrowserIpcError> {
        Ok(true)
    }
    fn query_same_site_credentials(&self, origin: &str) -> Result<Vec<LoginCandidate>, BrowserIpcError> {
        Ok(if origin == PAGE {
            vec![LoginCandidate { id: "www".into(), title: "Example".into(), username: "alice".into(), related: true, passkey: false,
                color: None, site: Some("www.example.com".into()), preview: None }]
        } else {
            Vec::new()
        })
    }
    fn load_same_site_credential(&self, id: &str, origin: &str) -> Result<Option<SelectedCredential>, BrowserIpcError> {
        Ok((id == "www" && origin == PAGE).then(|| SelectedCredential { id: id.into(), username: "alice".into(), password: "old-secret".into() }))
    }
    fn review_login_on_site(&self, _: &str, username: &str, password: &str) -> Result<bool, BrowserIpcError> {
        match (username, password) {
            ("alice", "old-secret") => Ok(false),
            ("alice", _) => Err(BrowserIpcError::LoginConflict),
            _ => Ok(true),
        }
    }
    fn update_same_site_login(&self, origin: &str, id: &str, _: &str, password: &str, expected_hash: &[u8; 32]) -> Result<(), BrowserIpcError> {
        let old: [u8; 32] = Sha256::digest(b"old-secret").into();
        if origin != PAGE || id != "www" || expected_hash != &old {
            return Err(BrowserIpcError::LoginConflict);
        }
        self.updated.lock().unwrap().push((id.into(), password.into()));
        Ok(())
    }
}

fn on(action: BrowserAction, same_site: Option<bool>) -> BrowserRequest {
    BrowserRequest {
        version: BROWSER_PROTOCOL_VERSION,
        request_id: uuid::Uuid::new_v4().to_string(),
        action,
        origin: PAGE.to_owned(),
        same_site,
        ..Default::default()
    }
}

fn sealed(username: &str, password: &str) -> String {
    let pending = PendingLogin {
        version: 1, origin: PAGE.to_owned(), username: username.to_owned(), password: password.to_owned(),
        created_at: time::OffsetDateTime::now_utc().unix_timestamp(), title: None,
    };
    URL_SAFE_NO_PAD.encode(dpapi::protect(&serde_json::to_vec(&pending).unwrap(), "test pending login").unwrap())
}

fn setup() -> (RwLock<Option<Arc<dyn BrowserCredentialProvider>>>, Arc<SiteProvider>, Mutex<SelectionGrants>) {
    let site = Arc::new(SiteProvider::default());
    let provider: Arc<dyn BrowserCredentialProvider> = site.clone();
    (RwLock::new(Some(provider)), site, Mutex::new(SelectionGrants::default()))
}

#[test]
fn the_same_site_list_is_asked_for_and_its_tokens_fill_once() {
    let (provider, _, grants) = setup();
    let fill = |token: &str| {
        let mut fill = on(BrowserAction::FillCredential, None);
        fill.credential_id = Some("www".into());
        fill.selection_token = Some(token.into());
        handle_request(fill, &provider, &grants).unwrap()
    };
    // The page's own list never has it; asking with `sameSite` lists it, labelled with its site.
    let own = handle_request(on(BrowserAction::QueryCredentials, None), &provider, &grants).unwrap();
    assert!(own.credentials.unwrap().is_empty());
    let listed = handle_request(on(BrowserAction::QueryCredentials, Some(true)), &provider, &grants).unwrap();
    let choices = listed.credentials.unwrap();
    assert_eq!(choices.len(), 1);
    assert!(choices[0].related);
    assert_eq!(choices[0].site.as_deref(), Some("www.example.com"));
    let token = choices[0].selection_token.clone();

    let filled = fill(&token);
    assert_eq!(filled.status, "ok");
    assert_eq!(filled.credential.unwrap().password, "old-secret");
    assert_eq!(fill(&token).status, "selection_expired", "single use");

    // A token from this list fills only here, and never approves an update.
    let listed = handle_request(on(BrowserAction::QueryCredentials, Some(true)), &provider, &grants).unwrap();
    let token = listed.credentials.unwrap()[0].selection_token.clone();
    assert!(grants.lock().unwrap().consume_update(&token, "www", PAGE).is_none());
    let listed = handle_request(on(BrowserAction::QueryCredentials, Some(true)), &provider, &grants).unwrap();
    let token = listed.credentials.unwrap()[0].selection_token.clone();
    let mut elsewhere = on(BrowserAction::FillCredential, None);
    elsewhere.origin = "https://www.example.com".into();
    elsewhere.credential_id = Some("www".into());
    elsewhere.selection_token = Some(token);
    assert_eq!(handle_request(elsewhere, &provider, &grants).unwrap().status, "selection_expired");

    // `sameSite` is true or absent, and belongs to the page's list and to reviews only.
    for (action, same_site, all) in [
        (BrowserAction::QueryCredentials, Some(false), None),
        (BrowserAction::QueryCredentials, Some(true), Some(true)),
        (BrowserAction::FillCredential, Some(true), None),
        (BrowserAction::CommitLogin, Some(true), None),
        (BrowserAction::UpdateLogin, Some(true), None),
        (BrowserAction::QueryItems, Some(true), None),
    ] {
        let mut request = on(action, same_site);
        request.all = all;
        assert_eq!(handle_request(request, &provider, &grants).unwrap().status, "invalid_request");
    }
}

#[test]
fn a_password_saved_on_another_origin_of_the_site_updates_that_account() {
    let (provider, site, grants) = setup();
    let review = |username: &str, password: &str, same_site: Option<bool>| {
        let mut review = on(BrowserAction::ReviewLogin, same_site);
        review.sealed_login = Some(sealed(username, password));
        handle_request(review, &provider, &grants).unwrap()
    };
    // Without `sameSite` (an older extension) the review stays with this origin's own logins.
    assert_eq!(review("alice", "new-secret", None).status, "needs_save");
    assert_eq!(review("alice", "old-secret", Some(true)).status, "already_saved");
    assert_eq!(review("bob", "new-secret", Some(true)).status, "needs_save");

    let found = review("alice", "new-secret", Some(true));
    assert_eq!(found.status, "account_exists");
    let choices = found.credentials.unwrap();
    assert_eq!(choices.len(), 1);
    assert!(choices[0].related);
    assert_eq!(choices[0].site.as_deref(), Some("www.example.com"));
    let token = choices[0].selection_token.clone();

    // An update choice is not a fill token.
    let mut fill = on(BrowserAction::FillCredential, None);
    fill.credential_id = Some("www".into());
    fill.selection_token = Some(token);
    assert_eq!(handle_request(fill, &provider, &grants).unwrap().status, "selection_expired");

    let found = review("alice", "new-secret", Some(true));
    let token = found.credentials.unwrap()[0].selection_token.clone();
    let mut update = on(BrowserAction::UpdateLogin, None);
    update.sealed_login = Some(sealed("alice", "new-secret"));
    update.credential_id = Some("www".into());
    update.selection_token = Some(token.clone());
    assert_eq!(handle_request(update, &provider, &grants).unwrap().status, "saved");
    assert_eq!(*site.updated.lock().unwrap(), vec![("www".to_owned(), "new-secret".to_owned())]);
    let mut replay = on(BrowserAction::UpdateLogin, None);
    replay.sealed_login = Some(sealed("alice", "new-secret"));
    replay.credential_id = Some("www".into());
    replay.selection_token = Some(token);
    assert_eq!(handle_request(replay, &provider, &grants).unwrap().status, "selection_expired");
}
