//! Unencrypted exports in Settings > Backup (PWD-3, PK-4): logins as a CSV in Bitwarden's layout,
//! and 2FA codes as `otpauth://totp` links, one per line. Cards, PINs and notes are never exported.
//!
//! Bitwarden's layout, not a bare `name,url,username,password,note,totp`, because it is the one
//! most password managers and browsers already read, it carries a favorite, several websites and
//! a 2FA link per login, and Nuvori's own import reads it (password_import.rs). A login's code goes
//! into `login_totp` only when the user ticks "Include 2FA codes".
//!
//! The file is built and written here, so passwords and setup keys never pass through the web
//! view. The commands (plain_export_save.rs) ask for the master password every time, ask where to
//! save, warn when that folder looks synced with OneDrive, and log nothing.

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
};

use serde_json::Value;
use zeroize::Zeroizing;

/// Bitwarden's CSV columns for an individual vault, in its order.
pub const LOGIN_COLUMNS: [&str; 11] = [
    "folder", "favorite", "type", "name", "notes", "fields", "reprompt", "login_uri", "login_username", "login_password", "login_totp",
];

/// A built export: the file's text, how many items it holds, and how many were left out because
/// their 2FA setup couldn't be written as a link that reads back the same.
pub struct Written {
    pub contents: Zeroizing<String>,
    pub count: usize,
    pub skipped: usize,
}

fn text<'a>(entry: &'a Value, key: &str) -> &'a str {
    entry[key].as_str().unwrap_or("")
}

/// The items of one type, sorted by title so the file is easy to read.
fn of_type<'a>(entries: &'a [Value], kind: &str) -> Vec<&'a Value> {
    let mut found: Vec<&Value> = entries.iter().filter(|entry| entry["type"] == kind).collect();
    found.sort_by_cached_key(|entry| (text(entry, "title").to_lowercase(), text(entry, "id").to_owned()));
    found
}

/// Every login as a CSV row in Bitwarden's layout, with Windows line breaks (RFC 4180). `folders`
/// are the vault's folders as (id, name), sorted by name. A login's first folder is its `folder`;
/// Bitwarden has one folder per item, so a login in several also lists them all in `fields` as
/// "Folders: …", and its tags as "Tags: …". Its further websites follow its website in `login_uri`,
/// separated by commas, as Bitwarden writes them.
pub fn logins_csv(entries: &[Value], folders: &[(String, String)], include_codes: bool) -> Written {
    let codes: HashMap<&str, &Value> = entries.iter()
        .filter(|entry| entry["type"] == "AUTHENTICATOR")
        .filter_map(|entry| Some((entry["id"].as_str()?, entry)))
        .collect();
    let logins = of_type(entries, "PASSWORD");
    // Room for every value quoted, so the text holding passwords is never moved and left behind.
    let room: usize = logins.iter().map(|login| {
        ["title", "notes", "tags", "tertiaryValue", "autofillOrigins", "primaryValue", "secondaryValue"].iter().map(|key| text(login, key).len() * 2).sum::<usize>() + 200
    }).sum();
    let mut out = Zeroizing::new(String::with_capacity(room + 200));
    out.push_str(&LOGIN_COLUMNS.join(","));
    out.push_str("\r\n");
    let mut skipped = 0;
    for login in &logins {
        let url = text(login, "tertiaryValue").trim();
        let mut websites: Vec<&str> = Vec::new();
        for website in std::iter::once(url).chain(text(login, "autofillOrigins").split([',', '\n', '\r', ' '])).map(str::trim) {
            if !website.is_empty() && !websites.contains(&website) {
                websites.push(website);
            }
        }
        let ids: Vec<&str> = login["groupIds"].as_array().map(|ids| ids.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        let names: Vec<&str> = folders.iter().filter(|(id, _)| ids.contains(&id.as_str())).map(|(_, name)| name.as_str()).collect();
        let tags = text(login, "tags").trim();
        let mut fields = Vec::new();
        if names.len() > 1 {
            fields.push(format!("Folders: {}", names.join(", ")));
        }
        if !tags.is_empty() {
            fields.push(format!("Tags: {tags}"));
        }
        let fields = fields.join("\n");
        let linked = login["linkedAuthenticatorId"].as_str().filter(|id| include_codes && !id.is_empty()).and_then(|id| codes.get(id));
        let code = match linked.map(|code| otpauth_link(code)) {
            Some(Some(link)) => link,
            Some(None) => {
                skipped += 1;
                Zeroizing::new(String::new())
            }
            None => Zeroizing::new(String::new()),
        };
        let favorite = if login["favorite"].as_bool() == Some(true) { "1" } else { "" };
        let websites = websites.join(",");
        let cells: [(&str, bool); 11] = [
            (names.first().copied().unwrap_or_default(), true),
            (favorite, false),
            ("login", false),
            (text(login, "title"), true),
            (text(login, "notes"), true),
            (fields.as_str(), true),
            ("0", false),
            (websites.as_str(), true),
            // The sign-in values are written exactly as saved: an apostrophe in front would make
            // them wrong in every app the file is imported into.
            (text(login, "primaryValue"), false),
            (text(login, "secondaryValue"), false),
            (code.as_str(), false),
        ];
        for (index, (value, guard)) in cells.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            push_cell(&mut out, value, *guard);
        }
        out.push_str("\r\n");
    }
    Written { contents: out, count: logins.len(), skipped }
}

/// One CSV cell. With `guard`, a value a spreadsheet would run as a formula (it starts with `=`,
/// `+`, `-`, `@`, a tab or a carriage return) gets an apostrophe in front, so Excel shows it as
/// text. A value with a comma, quote or line break, or with a space at either end, is quoted, and
/// its quotes are doubled (RFC 4180).
fn push_cell(out: &mut String, value: &str, guard: bool) {
    let formula = guard && value.starts_with(['=', '+', '-', '@', '\t', '\r']);
    let quoted = formula
        || value.contains([',', '"', '\n', '\r'])
        || value.starts_with(char::is_whitespace)
        || value.ends_with(char::is_whitespace);
    if quoted {
        out.push('"');
    }
    if formula {
        out.push('\'');
    }
    for character in value.chars() {
        if character == '"' {
            out.push('"');
        }
        out.push(character);
    }
    if quoted {
        out.push('"');
    }
}

/// Every 2FA code as an `otpauth://totp` link, one per line, the way authenticator apps and
/// Nuvori's own import read a text export.
pub fn codes_text(entries: &[Value]) -> Written {
    let codes = of_type(entries, "AUTHENTICATOR");
    let mut out = Zeroizing::new(String::with_capacity(codes.iter().map(|code| 3 * (text(code, "title").len() + text(code, "primaryValue").len()) + 200).sum()));
    let (mut count, mut skipped) = (0, 0);
    for code in codes {
        match otpauth_link(code) {
            Some(link) => {
                out.push_str(&link);
                out.push('\n');
                count += 1;
            }
            None => skipped += 1,
        }
    }
    Written { contents: out, count, skipped }
}

/// A code's setup as an `otpauth://totp` link: its title is the issuer and its account the
/// account. `None` when the code has no usable setup key, or the link wouldn't read back the same.
pub fn otpauth_link(code: &Value) -> Option<Zeroizing<String>> {
    let secret = Zeroizing::new(crate::authenticator_import::normalize_secret(text(code, "secondaryValue"))?);
    let (title, account) = (text(code, "title").trim(), text(code, "primaryValue").trim());
    // A code saved without an issuer has its account as its title.
    let (issuer, account) = if account.is_empty() { ("", title) } else if title == account { ("", account) } else { (title, account) };
    let label = if !issuer.is_empty() && !issuer.contains(':') {
        format!("{}:{}", encode(issuer), encode(account))
    } else if account.contains(':') {
        // An empty issuer before the colon keeps the account whole.
        format!(":{}", encode(account))
    } else {
        encode(account)
    };
    let algorithm = match text(code, "totpAlgorithm").trim() {
        "" => "SHA1".to_owned(),
        algorithm => algorithm.to_uppercase(),
    };
    let digits = code["totpDigits"].as_u64().unwrap_or(6);
    let period = code["totpPeriod"].as_u64().unwrap_or(30);
    let mut link = Zeroizing::new(String::with_capacity(label.len() + 3 * issuer.len() + secret.len() + 80));
    link.push_str("otpauth://totp/");
    link.push_str(&label);
    link.push_str("?secret=");
    link.push_str(&secret);
    if !issuer.is_empty() {
        link.push_str("&issuer=");
        link.push_str(&encode(issuer));
    }
    link.push_str(&format!("&algorithm={}&digits={digits}&period={period}", encode(&algorithm)));
    let read = crate::authenticator_import::parse_otpauth(&link)?;
    let same = *read.secret == *secret && read.issuer == issuer && read.account == account
        && read.algorithm == algorithm && u64::from(read.digits) == digits && u64::from(read.period) == period;
    same.then_some(link)
}

/// Percent-encodes everything but letters, digits and `-._~` (RFC 3986 unreserved).
fn encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The suggested name, such as "Nuvori logins 2026-12-03.csv". `today` is the local date the app
/// sends; anything else leaves the date out.
pub fn file_name(stem: &str, extension: &str, today: &str) -> String {
    let bytes = today.as_bytes();
    let date = bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| if index == 4 || index == 7 { *byte == b'-' } else { byte.is_ascii_digit() });
    if date { format!("{stem} {today}.{extension}") } else { format!("{stem}.{extension}") }
}

/// The folders OneDrive syncs on this PC, from the variables its app sets.
pub fn onedrive_folders() -> Vec<String> {
    ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].iter()
        .filter_map(|name| std::env::var(name).ok())
        .filter(|folder| !folder.trim().is_empty())
        .collect()
}

/// True when `folder` is inside one of OneDrive's `synced` folders, or has a folder named
/// "OneDrive" or "OneDrive - <organization>" in its path, as OneDrive names its folders.
pub fn looks_synced(folder: &str, synced: &[String]) -> bool {
    let normal = |path: &str| path.trim().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let folder = normal(folder);
    let inside = synced.iter().map(|root| normal(root)).filter(|root| !root.is_empty())
        .any(|root| folder == root || folder.starts_with(&format!("{root}\\")));
    inside || folder.split('\\').any(|part| part == "onedrive" || part.starts_with("onedrive - "))
}

/// Writes `contents` to a new file beside `path` that then replaces it, so an interrupted save
/// leaves any earlier file as it was. A failure removes the new file.
pub fn write_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    let name = path.file_name().and_then(|name| name.to_str()).ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let partial = path.with_file_name(format!("{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&partial)?;
    let written = file.write_all(contents).and_then(|()| file.sync_all());
    drop(file);
    let saved = written.and_then(|()| fs::rename(&partial, path));
    if saved.is_err() {
        let _ = fs::remove_file(&partial);
    }
    saved
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const KEY: &str = "JBSWY3DPEHPK3PXP";

    fn login(id: &str, title: &str, username: &str, password: &str, url: &str) -> Value {
        json!({"id": id, "type": "PASSWORD", "title": title, "primaryValue": username, "secondaryValue": password, "tertiaryValue": url,
            "notes": "", "tags": "", "favorite": false, "autofillOrigins": "", "linkedAuthenticatorId": ""})
    }

    fn code(id: &str, title: &str, account: &str, secret: &str) -> Value {
        json!({"id": id, "type": "AUTHENTICATOR", "title": title, "primaryValue": account, "secondaryValue": secret,
            "totpAlgorithm": "SHA1", "totpDigits": 6, "totpPeriod": 30})
    }

    fn cell(value: &str, guard: bool) -> String {
        let mut out = String::new();
        push_cell(&mut out, value, guard);
        out
    }

    #[test]
    fn cells_are_quoted_and_formulas_are_defused() {
        assert_eq!(cell("plain", true), "plain");
        assert_eq!(cell("a,b", true), "\"a,b\"");
        assert_eq!(cell("say \"hi\"", true), "\"say \"\"hi\"\"\"");
        assert_eq!(cell("two\nlines", true), "\"two\nlines\"");
        assert_eq!(cell(" padded", true), "\" padded\"");
        for formula in ["=1+1", "+1", "-2", "@SUM(A1)", "\tx", "\rx"] {
            assert_eq!(cell(formula, true), format!("\"'{formula}\""), "{formula:?}");
        }
        assert_eq!(cell("=HYPERLINK(\"x\")", true), "\"'=HYPERLINK(\"\"x\"\")\"");
        assert_eq!(cell("-secret=", false), "-secret=", "sign-in values are written as saved");
        assert_eq!(cell("", true), "");
    }

    #[test]
    fn logins_use_bitwarden_columns_and_leave_out_cards_notes_and_codes_unless_asked() {
        let mut work = login("1", "Work mail", "me@example.com", "p,w\"1", "https://mail.example.com/login");
        work["favorite"] = json!(true);
        work["tags"] = json!("Work, Mail");
        work["notes"] = json!("- first\n- second");
        work["autofillOrigins"] = json!("https://login.example.com\nhttps://mail.example.com/login");
        work["linkedAuthenticatorId"] = json!("c1");
        let entries = vec![
            work,
            login("2", "=cmd|' /C calc'!A0", "@me", "=secret", ""),
            code("c1", "Example", "me@example.com", KEY),
            json!({"id": "3", "type": "CARD", "title": "Visa", "primaryValue": "4111111111111111"}),
            json!({"id": "4", "type": "NOTE", "title": "Note", "notes": "private"}),
            // The list a vault gives never has a PIN (pins.rs); one here would be left out too.
            json!({"id": "5", "type": "PIN", "title": "Visa PIN", "secondaryValue": "4821*77#", "tertiaryValue": "3"}),
        ];
        assert!(!codes_text(&entries).contents.contains("4821"));
        let plain = logins_csv(&entries, &[], false);
        assert_eq!((plain.count, plain.skipped), (2, 0));
        let lines: Vec<&str> = plain.contents.split("\r\n").collect();
        assert_eq!(lines[0], "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp");
        assert_eq!(lines[1], ",,login,\"'=cmd|' /C calc'!A0\",,,0,,@me,=secret,", "sorted by title; the name is defused");
        assert_eq!(lines[2], ",1,login,Work mail,\"'- first\n- second\",\"Tags: Work, Mail\",0,\"https://mail.example.com/login,https://login.example.com\",me@example.com,\"p,w\"\"1\",",
            "the notes keep their line break inside quotes; no code unless asked");
        assert!(!plain.contents.contains("4111") && !plain.contents.contains("4821") && !plain.contents.contains("private") && !plain.contents.contains("otpauth"));
        let with_codes = logins_csv(&entries, &[], true);
        assert!(with_codes.contents.contains(",me@example.com,\"p,w\"\"1\",otpauth://totp/Example:me%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&algorithm=SHA1&digits=6&period=30\r\n"));
        assert!(with_codes.contents.contains(",\"Tags: Work, Mail\",0,\"https://mail.example.com/login,https://login.example.com\","));
    }

    #[test]
    fn a_logins_folders_go_into_folder_and_fields() {
        let folders = [("g1".to_owned(), "Bank".to_owned()), ("g2".to_owned(), "Family, shared".to_owned()), ("g3".to_owned(), "Work".to_owned())];
        let mut one = login("1", "A", "me", "pw", "");
        one["groupIds"] = json!(["g3"]);
        let mut two = login("2", "B", "me", "pw", "");
        two["groupIds"] = json!(["g3", "g2"]);
        two["tags"] = json!("old");
        let written = logins_csv(&[one, two, login("3", "C", "me", "pw", "")], &folders, false);
        let lines: Vec<&str> = written.contents.split("\r\n").collect();
        assert_eq!(lines[1], "Work,,login,A,,,0,,me,pw,");
        assert_eq!(lines[2], "\"Family, shared\",,login,B,,\"Folders: Family, shared, Work\nTags: old\",0,,me,pw,", "the first folder by name");
        assert_eq!(lines[3], ",,login,C,,,0,,me,pw,");
        let read = crate::password_import::read_export(&written.contents, None).unwrap();
        assert_eq!(read.logins[0].tags, "Imported: Work", "Nuvori's import makes the folder a tag");
    }

    #[test]
    fn nuvoris_own_import_reads_the_csv_back() {
        let mut work = login("1", "Work mail", "me@example.com", "p,w\"1 ", "https://mail.example.com/login");
        work["favorite"] = json!(true);
        work["notes"] = json!("Line one\nLine \"two\", with a comma");
        work["autofillOrigins"] = json!("https://login.example.com");
        work["linkedAuthenticatorId"] = json!("c1");
        let entries = vec![work, login("2", "+Shop", "-me", "=1+1", "https://shop.example"), code("c1", "Example", "me", KEY)];
        let written = logins_csv(&entries, &[], true);
        let read = crate::password_import::read_export(&written.contents, None).unwrap();
        assert_eq!(read.logins.len(), 2);
        let shop = &read.logins[0];
        assert_eq!((shop.title.as_str(), shop.username.as_str(), shop.password.as_str(), shop.url.as_str()), ("'+Shop", "-me", "=1+1", "https://shop.example"),
            "a defused name keeps its apostrophe; sign-in values come back exactly");
        let work = &read.logins[1];
        assert_eq!((work.title.as_str(), work.username.as_str(), work.password.as_str()), ("Work mail", "me@example.com", "p,w\"1 "));
        assert_eq!((work.url.as_str(), work.notes.as_str(), work.favorite), ("https://mail.example.com/login", "Line one\nLine \"two\", with a comma", true));
        assert_eq!(work.websites, ["https://login.example.com"]);
        let read_code = work.code.as_ref().expect("the linked code comes back");
        assert_eq!((read_code.secret.as_str(), read_code.digits, read_code.period), (KEY, 6, 30));
        assert!(read.cards.is_empty() && read.codes.is_empty());
    }

    #[test]
    fn codes_are_otpauth_links_that_read_back_the_same() {
        let mut eight = code("a", "Bänk & Co", "me:work", "jbsw y3dp ehpk 3pxp");
        eight["totpAlgorithm"] = json!("sha256");
        eight["totpDigits"] = json!(8);
        eight["totpPeriod"] = json!(60);
        let entries = vec![
            eight,
            code("b", "solo@example.com", "solo@example.com", KEY),
            code("c", "Only a title", "", KEY),
            code("d", "Issuer: with colon", "a:b", KEY),
            code("e", "Broken", "me", "not base32!"),
            login("f", "A login", "me", "pw", ""),
        ];
        let written = codes_text(&entries);
        assert_eq!((written.count, written.skipped), (4, 1), "the broken key is left out");
        let lines: Vec<&str> = written.contents.lines().collect();
        assert_eq!(lines[0], "otpauth://totp/B%C3%A4nk%20%26%20Co:me%3Awork?secret=JBSWY3DPEHPK3PXP&issuer=B%C3%A4nk%20%26%20Co&algorithm=SHA256&digits=8&period=60");
        let page = crate::authenticator_import::parse_text(&written.contents).unwrap();
        assert!(page.skipped.is_empty());
        let read: Vec<(String, String, u32, u32)> = page.accounts.iter()
            .map(|setup| (setup.issuer.clone(), setup.account.clone(), setup.digits, setup.period)).collect();
        assert_eq!(read, [
            ("Bänk & Co".to_owned(), "me:work".to_owned(), 8, 60),
            ("Issuer: with colon".to_owned(), "a:b".to_owned(), 6, 30),
            (String::new(), "Only a title".to_owned(), 6, 30),
            (String::new(), "solo@example.com".to_owned(), 6, 30),
        ]);
        assert!(page.accounts.iter().all(|setup| *setup.secret == *KEY));
    }

    #[test]
    fn a_onedrive_folder_is_recognized() {
        let synced = vec!["C:\\Users\\me\\OneDrive".to_owned(), "D:\\Work Files\\".to_owned()];
        assert!(looks_synced("C:\\Users\\me\\OneDrive", &synced));
        assert!(looks_synced("c:\\users\\ME\\onedrive\\Documents", &synced));
        assert!(looks_synced("D:\\Work Files\\Exports", &synced), "a OneDrive folder in another place");
        assert!(looks_synced("E:\\OneDrive - Contoso\\Shared", &[]), "a work OneDrive by its name");
        assert!(!looks_synced("C:\\Users\\me\\OneDriveBackup", &synced));
        assert!(!looks_synced("C:\\Users\\me\\Documents", &synced));
        assert!(!looks_synced("D:\\Work Files 2", &synced));
    }

    #[test]
    fn the_file_name_has_the_local_date() {
        assert_eq!(file_name("Nuvori logins", "csv", "2026-12-03"), "Nuvori logins 2026-12-03.csv");
        assert_eq!(file_name("Nuvori 2FA codes", "txt", "../x"), "Nuvori 2FA codes.txt");
    }

    #[test]
    fn the_file_replaces_an_earlier_one() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let directory = std::env::temp_dir().join(format!("nuvori-plain-export-{}-{unique}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("logins.csv");
        fs::write(&path, "old").unwrap();
        write_file(&path, b"new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1, "no temporary file is left");
        assert!(write_file(&directory.join("missing").join("x.csv"), b"x").is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}
