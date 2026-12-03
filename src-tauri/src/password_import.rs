//! Import logins from a browser or password manager export, as Android's `BrowserPasswords.kt`:
//! a CSV from Chrome, Edge, Brave, Firefox, Safari, Bitwarden, 1Password, LastPass or KeePass,
//! or an unencrypted Bitwarden JSON export.
//!
//! The file is read in memory on this PC only and never stored. Comma, semicolon and tab CSV are
//! detected from the header (Excel's `sep=` line too). Known exports map their columns by
//! themselves; for any other header the user picks the website, username and password columns,
//! shown with masked sample values.
//!
//! Nothing else a login carries is dropped (PWD-4), as the KeePass import already does:
//! - a TOTP setup (`login_totp`, `totp`, `otpauth`, `OTPAuth`: an `otpauth://totp` link or a bare
//!   Base32 key) becomes an authenticator code linked to the login; one Nuvori can't use (HOTP,
//!   Steam, a broken key) goes into the notes instead, so it isn't lost;
//! - a folder (`folder`, `grouping`, `group`, `vault`, Bitwarden folders and collections) becomes
//!   a tag such as "Imported: Work", and a favorite stays a favorite;
//! - further https websites become linked websites (the synced `autofillOrigins`, exact origins
//!   one per line); other websites, Bitwarden custom fields and any other column go into the notes
//!   as "Name: value" lines.
//!
//! A login without a password but with a code becomes a code of its own. Bitwarden cards (JSON
//! `type 3`) become cards (CARD-4). Notes, identities, passkeys and other items aren't imported;
//! the review counts them.
//!
//! The review compares each login with the saved ones by website and username (Android
//! `sameImportedAccount`): new logins are added, identical ones skipped, and for a saved login whose
//! password differs the user keeps the saved password or uses the imported one. A login that
//! matches more than one saved login is left alone. A card matches a saved card with the same
//! number and expiry.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use thiserror::Error;
use zeroize::{Zeroize, Zeroizing};

/// Android reads at most 4 Mi characters (UTF-16 units) and 5,000 logins.
pub const MAX_CHARS: usize = 4 * 1024 * 1024;
pub const MAX_LOGINS: usize = 5000;
/// A larger file always holds more than `MAX_CHARS` characters, so it's refused before decoding.
pub const MAX_FILE_BYTES: usize = 4 * MAX_CHARS;
/// Windows keeps item titles to 500 bytes (`vault.rs` `validate_entry`); a longer one, often a
/// website used as the title, is shortened. Android has no such limit.
const MAX_TITLE_BYTES: usize = 500;

/// Windows saves a login only with a password that isn't blank, so a password of only spaces
/// counts as missing here, where Android would import it.
fn usable_password(password: &str) -> bool {
    !password.trim().is_empty()
}

fn titled(mut title: String) -> String {
    if title.len() > MAX_TITLE_BYTES {
        let mut end = MAX_TITLE_BYTES;
        while !title.is_char_boundary(end) {
            end -= 1;
        }
        title.truncate(end);
    }
    title
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ImportError {
    #[error("The password export is empty.")]
    Empty,
    #[error("The password export is larger than 4 million characters.")]
    TooLarge,
    #[error("Could not detect separate CSV columns. Export passwords as comma, semicolon, or tab-separated CSV.")]
    NoColumns,
    #[error("The CSV export has no header row.")]
    NoHeader,
    #[error("A CSV row does not match the header columns. Export the file again without editing it in a spreadsheet.")]
    RowMismatch,
    #[error("No non-empty passwords were found in the export.")]
    NoPasswords,
    /// Parser details could hold a fragment of a secret, so the message is fixed (Android).
    #[error("Could not read password export. Use a supported UTF-8 CSV or an unencrypted Bitwarden JSON export with up to 5,000 logins and 4 million characters.")]
    Unreadable,
    #[error("Choose the website, username, and password columns.")]
    MappingRequired { columns: Vec<ColumnPreview>, suggested: ColumnMapping },
}

/// Which CSV header holds each field. Website, username and password are required.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMapping {
    pub title: Option<String>,
    pub website: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub notes: Option<String>,
}

/// A header and the shape of its first value, never the value itself.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnPreview {
    pub header: String,
    pub sample_shape: String,
}

/// The most websites one login is linked to, to keep its list readable; more go into its notes.
pub const MAX_LINKED_WEBSITES: usize = 50;

/// A TOTP setup that came with a login, as Nuvori saves an authenticator code.
#[derive(Clone, PartialEq, Eq)]
pub struct Code {
    /// Base32, upper case, without padding.
    pub secret: String,
    pub algorithm: String,
    pub digits: u32,
    pub period: u32,
}

impl std::fmt::Debug for Code {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Code(redacted)")
    }
}

impl Drop for Code {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImportedLogin {
    pub title: String,
    pub username: String,
    pub password: String,
    pub url: String,
    pub notes: String,
    /// "Imported: Work, Imported: Shared", or "".
    pub tags: String,
    pub favorite: bool,
    /// Further https websites as exact origins, for `autofillOrigins`.
    pub websites: Vec<String>,
    pub code: Option<Code>,
    /// It came with a code Nuvori can't use (HOTP, Steam, a broken key), kept in its notes.
    pub unusable_code: bool,
}

impl ImportedLogin {
    pub fn new(title: &str, username: &str, password: &str, url: &str, notes: &str) -> Self {
        Self {
            title: title.to_owned(), username: username.to_owned(), password: password.to_owned(), url: url.to_owned(),
            notes: notes.to_owned(), tags: String::new(), favorite: false, websites: Vec::new(), code: None, unusable_code: false,
        }
    }
}

impl Drop for ImportedLogin {
    fn drop(&mut self) {
        self.password.zeroize();
        self.notes.zeroize();
    }
}

/// A Bitwarden card (CARD-4), as Nuvori saves a card.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImportedCard {
    pub title: String,
    /// Digits only.
    pub number: String,
    pub holder: String,
    /// "MM/YY", or "".
    pub expiry: String,
    pub security_code: String,
    pub network: String,
    pub notes: String,
    pub tags: String,
    pub favorite: bool,
}

impl ImportedCard {
    /// "Visa •••• 1111 · 08/29": never more of the number than its last four digits.
    pub fn label(&self) -> String {
        let last4 = &self.number[self.number.len().saturating_sub(4)..];
        let network = if self.network.trim().is_empty() { "Card" } else { self.network.as_str() };
        [format!("{network} •••• {last4}"), self.expiry.clone()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ")
    }
}

impl Drop for ImportedCard {
    fn drop(&mut self) {
        self.number.zeroize();
        self.security_code.zeroize();
        self.notes.zeroize();
    }
}

/// A login without a password whose code is imported as a code of its own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImportedCode {
    pub title: String,
    pub account: String,
    pub code: Code,
    pub tags: String,
}

/// What an export holds that isn't imported, counted for the review.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotImported {
    pub notes: usize,
    pub identities: usize,
    /// Bitwarden SSH keys and item types this app doesn't know.
    pub other: usize,
    /// Logins with neither a password nor a code Nuvori can use.
    pub without_password: usize,
    pub passkeys: usize,
    pub cards_without_number: usize,
}

/// Everything an export holds that the import can save.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Export {
    /// One per website and username (`deduplicate`).
    pub logins: Vec<ImportedLogin>,
    /// One per number and expiry, a later one winning.
    pub cards: Vec<ImportedCard>,
    pub codes: Vec<ImportedCode>,
    pub not_imported: NotImported,
}

/// The logins, cards and codes of an export file, and how many login rows it had before repeated
/// logins were merged.
pub fn open(bytes: &[u8], mapping: Option<&ColumnMapping>) -> Result<(usize, Export), ImportError> {
    let text = decode(bytes)?;
    let mut export = read_export(&text, mapping)?;
    let rows = export.logins.len();
    export.logins = deduplicate(std::mem::take(&mut export.logins));
    export.cards = deduplicate_cards(std::mem::take(&mut export.cards));
    Ok((rows, export))
}

/// Text of an export: UTF-8, or UTF-16 after its byte order mark, decoded strictly (Android).
pub fn decode(bytes: &[u8]) -> Result<Zeroizing<String>, ImportError> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(ImportError::TooLarge);
    }
    let text = if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        std::str::from_utf8(rest).map_err(|_| ImportError::Unreadable)?.to_owned()
    } else if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        let little = bytes[0] == 0xFF;
        let body = &bytes[2..];
        if body.len() % 2 != 0 {
            return Err(ImportError::Unreadable);
        }
        let mut units: Vec<u16> = body
            .chunks_exact(2)
            .map(|pair| if little { u16::from_le_bytes([pair[0], pair[1]]) } else { u16::from_be_bytes([pair[0], pair[1]]) })
            .collect();
        let text = String::from_utf16(&units).map_err(|_| ImportError::Unreadable);
        units.zeroize();
        text?
    } else {
        std::str::from_utf8(bytes).map_err(|_| ImportError::Unreadable)?.to_owned()
    };
    let text = Zeroizing::new(text);
    if text.encode_utf16().count() > MAX_CHARS {
        return Err(ImportError::TooLarge);
    }
    Ok(text)
}

/// The logins in an export. `mapping` is the user's choice of columns after `MappingRequired`.
pub fn read(text: &str, mapping: Option<&ColumnMapping>) -> Result<Vec<ImportedLogin>, ImportError> {
    read_export(text, mapping).map(|mut export| std::mem::take(&mut export.logins))
}

/// The logins, cards and codes in an export, before repeats are merged.
pub fn read_export(text: &str, mapping: Option<&ColumnMapping>) -> Result<Export, ImportError> {
    let start = text.char_indices().find(|(_, c)| *c != '\u{FEFF}' && !c.is_whitespace()).map(|(index, _)| index);
    let Some(start) = start else { return Err(ImportError::Empty) };
    let content = &text[start..];
    if content.starts_with('{') { read_bitwarden_json(content) } else { read_csv(content, mapping) }
}

// ---- What a login carries besides its five fields ----

/// The TOTP setup in a `totp` value: an `otpauth://totp` link or a bare Base32 key (as Bitwarden
/// and LastPass store one). `Some(None)` when there is a value Nuvori can't use: HOTP, Steam, or a
/// broken link or key. The value is never quoted in an error.
fn code_of(value: &str) -> Option<Option<Code>> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let setup = if value.get(..10).is_some_and(|start| start.eq_ignore_ascii_case("otpauth://")) {
        crate::authenticator_import::parse_otpauth(value).map(|setup| (setup.secret.to_string(), setup.algorithm.clone(), setup.digits, setup.period))
    } else {
        crate::authenticator_import::normalize_secret(value).map(|secret| (secret, "SHA1".to_owned(), 6, 30))
    };
    Some(setup.map(|(secret, algorithm, digits, period)| Code { secret, algorithm, digits, period }))
}

/// "Imported: Work" for a folder named "Work"; commas separate tags, so they become spaces.
fn folder_tag(name: &str) -> Option<String> {
    let name = name.trim().replace(',', " ");
    let name = name.trim();
    (!name.is_empty()).then(|| format!("Imported: {name}"))
}

fn join_tags(tags: Vec<String>) -> String {
    let mut unique: Vec<String> = Vec::new();
    for tag in tags {
        if !unique.contains(&tag) {
            unique.push(tag);
        }
    }
    unique.join(", ")
}

/// A favorite mark: "1" (Bitwarden, LastPass), "true" or "yes".
fn flag(value: &str) -> bool {
    matches!(value.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
}

/// Sorts a login's further websites: an https one becomes a linked website (an exact origin, not
/// the login's own website, at most `MAX_LINKED_WEBSITES`); any other goes into the notes.
fn sort_websites(primary: &str, others: Vec<String>, websites: &mut Vec<String>, lines: &mut Vec<String>) {
    let own = https_origin(primary.trim());
    for other in others {
        let other = other.trim();
        if other.is_empty() {
            continue;
        }
        match https_origin(other) {
            Some(origin) if own.as_ref() == Some(&origin) || websites.contains(&origin) => {}
            Some(origin) if websites.len() < MAX_LINKED_WEBSITES => websites.push(origin),
            _ => lines.push(format!("Website: {other}")),
        }
    }
}

/// The notes with the other fields as "Name: value" lines after them, as the KeePass import does.
fn with_lines(mut notes: String, mut lines: Vec<String>) -> String {
    if !lines.is_empty() {
        if !notes.trim().is_empty() {
            notes.push_str("\n\n");
        }
        notes.push_str("Imported fields:\n");
        notes.push_str(&lines.join("\n"));
        lines.zeroize();
    }
    notes
}

/// A card's network as Nuvori names it: the export's brand, or the one its number shows.
fn card_network(brand: &str, digits: &str) -> String {
    match brand.trim() {
        "" | "Other" => crate::browser::card_network(digits).to_owned(),
        "Amex" => "American Express".to_owned(),
        brand => brand.to_owned(),
    }
}

/// One card per number and expiry, a later one winning, as logins are merged.
pub fn deduplicate_cards(cards: Vec<ImportedCard>) -> Vec<ImportedCard> {
    let mut unique: Vec<ImportedCard> = Vec::new();
    for card in cards {
        match unique.iter_mut().find(|known| known.number == card.number && known.expiry == card.expiry) {
            Some(slot) => *slot = card,
            None => unique.push(card),
        }
    }
    unique
}

// ---- CSV, read as Apache Commons CSV reads RFC 4180 on Android ----

/// Records of `text`. A quoted field may hold the delimiter, line breaks and doubled quotes, and
/// only spaces may follow its closing quote; a quote inside an unquoted field is an ordinary
/// character. Lines with nothing on them are skipped.
fn parse_csv(text: &str, delimiter: char) -> Result<Vec<Vec<String>>, ImportError> {
    #[derive(PartialEq)]
    enum At {
        Start,
        Plain,
        Quoted,
        AfterQuote,
    }
    let mut records = Vec::new();
    let mut record: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut at = At::Start;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if at == At::Quoted {
            if c != '"' {
                field.push(c);
            } else if chars.peek() == Some(&'"') {
                chars.next();
                field.push('"');
            } else {
                at = At::AfterQuote;
            }
        } else if c == delimiter {
            record.push(std::mem::take(&mut field));
            at = At::Start;
        } else if c == '\r' || c == '\n' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            if !(at == At::Start && record.is_empty()) {
                record.push(std::mem::take(&mut field));
                records.push(std::mem::take(&mut record));
            }
            at = At::Start;
        } else if at == At::AfterQuote {
            if !c.is_whitespace() {
                field.zeroize();
                record.zeroize();
                records.zeroize();
                return Err(ImportError::Unreadable);
            }
        } else if at == At::Start && c == '"' {
            at = At::Quoted;
        } else {
            field.push(c);
            at = At::Plain;
        }
    }
    if at == At::Quoted {
        field.zeroize();
        record.zeroize();
        records.zeroize();
        return Err(ImportError::Unreadable);
    }
    if !(at == At::Start && record.is_empty()) {
        record.push(field);
        records.push(record);
    }
    Ok(records)
}

fn column_count(line: &str, delimiter: char) -> usize {
    parse_csv(line, delimiter).ok().and_then(|records| records.first().map(Vec::len)).unwrap_or(0)
}

/// The CSV without Excel's `sep=` line, and its delimiter.
fn prepare(text: &str) -> Result<(&str, char), ImportError> {
    let line = text.split(['\r', '\n']).next().unwrap_or_default();
    let trimmed = line.trim();
    let mut separator = trimmed.chars();
    if trimmed.chars().count() == 5 && separator.by_ref().take(4).collect::<String>().eq_ignore_ascii_case("sep=") {
        let delimiter = separator.next().unwrap_or_default();
        if [',', ';', '\t'].contains(&delimiter) {
            let body = text[line.len()..].trim_start_matches(['\r', '\n']);
            if body.is_empty() {
                return Err(ImportError::NoHeader);
            }
            return Ok((body, delimiter));
        }
    }
    // The first delimiter with the most columns, as Kotlin's maxByOrNull.
    let mut best = (',', column_count(line, ','));
    for candidate in [';', '\t'] {
        let count = column_count(line, candidate);
        if count > best.1 {
            best = (candidate, count);
        }
    }
    if best.1 < 2 {
        return Err(ImportError::NoColumns);
    }
    Ok((text, best.0))
}

/// Android `normalizePasswordHeader`: "Login_URI", "login uri" and "login-uri" are one header.
pub fn normalize_header(value: &str) -> String {
    value
        .strip_prefix('\u{FEFF}')
        .unwrap_or(value)
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
        .collect()
}

/// Header names each field goes by (Android `PASSWORD_FIELD_ALIASES`), in field order:
/// title, website, username, password, notes.
const ALIASES: [&[&str]; 5] = [
    &["name", "title", "account", "account name"],
    &["url", "website", "web site", "login_uri", "login_url", "hostname"],
    &["username", "user name", "login_username", "login name", "login", "email"],
    &["password", "login_password"],
    &["note", "notes", "extra", "extra notes", "comments"],
];
const PASSWORD: usize = 3;

struct Profile {
    provider: &'static str,
    /// Headers in field order: title, website, username, password, notes.
    columns: [Option<&'static str>; 5],
    markers: &'static [&'static str],
}

/// Specific profiles precede the shared Chromium and Firefox shape (Android `PASSWORD_PROVIDER_PROFILES`).
const PROFILES: [Profile; 8] = [
    Profile { provider: "Bitwarden", columns: [Some("name"), Some("login_uri"), Some("login_username"), Some("login_password"), Some("notes")], markers: &["type"] },
    Profile { provider: "Bitwarden", columns: [Some("name"), Some("login_url"), Some("login_username"), Some("login_password"), Some("notes")], markers: &["type"] },
    Profile { provider: "KeePass", columns: [Some("account"), Some("web site"), Some("login name"), Some("password"), Some("comments")], markers: &["account"] },
    Profile { provider: "LastPass", columns: [Some("name"), Some("url"), Some("username"), Some("password"), Some("extra")], markers: &["extra"] },
    Profile { provider: "1Password", columns: [Some("title"), Some("website"), Some("username"), Some("password"), Some("notes")], markers: &["website"] },
    Profile { provider: "Safari", columns: [Some("title"), Some("url"), Some("username"), Some("password"), Some("notes")], markers: &["title", "notes"] },
    Profile { provider: "Chromium", columns: [Some("name"), Some("url"), Some("username"), Some("password"), Some("note")], markers: &["name"] },
    Profile { provider: "Firefox", columns: [None, Some("url"), Some("username"), Some("password"), None], markers: &["httpRealm"] },
];

impl ColumnMapping {
    fn from_fields([title, website, username, password, notes]: [Option<String>; 5]) -> Self {
        Self { title, website, username, password, notes }
    }

    fn fields(&self) -> [&Option<String>; 5] {
        [&self.title, &self.website, &self.username, &self.password, &self.notes]
    }

    fn complete(&self) -> bool {
        self.website.is_some() && self.username.is_some() && self.password.is_some()
    }
}

impl Profile {
    fn matching(&self, headers: &BTreeMap<String, String>) -> Option<ColumnMapping> {
        if self.markers.iter().any(|marker| !headers.contains_key(&normalize_header(marker))) {
            return None;
        }
        let mapping = ColumnMapping::from_fields(self.columns.map(|name| name.and_then(|name| headers.get(&normalize_header(name)).cloned())));
        mapping.complete().then_some(mapping)
    }
}

/// How a sample value looks, without showing it (Android `maskedSampleShape`).
fn masked_shape(value: &str, password: bool) -> &'static str {
    let starts = |prefix: &str| value.get(..prefix.len()).is_some_and(|start| start.eq_ignore_ascii_case(prefix));
    if value.is_empty() {
        "Empty"
    } else if password {
        "Hidden"
    } else if starts("https://") {
        "https://••••"
    } else if starts("http://") {
        "http://••••"
    } else if value.contains('@') {
        "••••@••••"
    } else {
        "••••"
    }
}

fn read_csv(text: &str, mapping: Option<&ColumnMapping>) -> Result<Export, ImportError> {
    let (body, delimiter) = prepare(text)?;
    let mut records = parse_csv(body, delimiter)?;
    let result = logins_of(&mut records, mapping);
    records.zeroize();
    result
}

fn logins_of(records: &mut [Vec<String>], mapping: Option<&ColumnMapping>) -> Result<Export, ImportError> {
    let Some((header_row, rows)) = records.split_first_mut() else { return Err(ImportError::NoHeader) };
    let header_row: &[String] = header_row;
    // Commons CSV refuses a blank or repeated header name, and Android one repeated once normalized.
    let mut headers = BTreeMap::new();
    for name in header_row {
        if name.trim().is_empty() || headers.insert(normalize_header(name), name.clone()).is_some() {
            return Err(ImportError::Unreadable);
        }
    }
    let header = |name: &str| headers.get(&normalize_header(name)).cloned();
    let candidates: [Vec<String>; 5] = ALIASES.map(|names| {
        let mut found: Vec<String> = Vec::new();
        for name in names.iter().filter_map(|name| header(name)) {
            if !found.contains(&name) {
                found.push(name);
            }
        }
        found
    });
    let matched = PROFILES.iter().find_map(|profile| profile.matching(&headers).map(|mapping| (profile.provider, mapping)));
    let ambiguous = candidates.iter().any(|found| found.len() > 1);
    let suggested = matched.as_ref().map(|(_, mapping)| mapping.clone()).unwrap_or_else(|| {
        ColumnMapping::from_fields(candidates.clone().map(|found| if found.len() == 1 { found.into_iter().next() } else { None }))
    });
    let chosen = match mapping {
        Some(mapping) => ColumnMapping::from_fields(mapping.fields().map(|name| name.clone().filter(|name| header_row.contains(name)))),
        None => suggested.clone(),
    };
    let picked: Vec<&String> = chosen.fields().into_iter().flatten().collect();
    if !chosen.complete() || picked.iter().collect::<BTreeSet<_>>().len() != picked.len()
        || (mapping.is_none() && matched.is_none() && ambiguous)
    {
        let first = rows.first().filter(|row| row.len() == header_row.len());
        let columns = header_row
            .iter()
            .enumerate()
            .map(|(index, name)| ColumnPreview {
                header: name.clone(),
                sample_shape: masked_shape(first.map_or("", |row| row[index].as_str()), candidates[PASSWORD].contains(name)).to_owned(),
            })
            .collect();
        return Err(ImportError::MappingRequired { columns, suggested: if mapping.is_none() { suggested } else { chosen } });
    }
    let index = |name: &Option<String>| name.as_ref().and_then(|name| header_row.iter().position(|header| header == name));
    let [title, website, username, password, notes] = chosen.fields().map(index);
    let (website, username, password) = (website.ok_or(ImportError::Unreadable)?, username.ok_or(ImportError::Unreadable)?, password.ok_or(ImportError::Unreadable)?);
    let bitwarden = matched.as_ref().is_some_and(|(provider, _)| *provider == "Bitwarden");
    let kind = if bitwarden { index(&header("type")) } else { None };
    let value = |row: &[String], index: Option<usize>| index.and_then(|index| row.get(index)).cloned().unwrap_or_default();
    // Every column that isn't one of the five fields: a code, a folder, a favorite, custom fields,
    // bookkeeping that is left out, or anything else, which goes into the notes.
    let used: Vec<usize> = [Some(website), Some(username), Some(password), title, notes].into_iter().flatten().collect();
    let extras: Vec<(usize, Extra)> = header_row.iter().enumerate().filter(|(column, _)| !used.contains(column))
        .map(|(column, name)| (column, Extra::of(&normalize_header(name), bitwarden))).collect();
    let mut export = Export::default();
    for row in rows.iter() {
        if row.iter().skip(header_row.len()).any(|value| !value.is_empty()) {
            return Err(ImportError::RowMismatch);
        }
        if let Some(kind) = kind {
            // Commons CSV can't read a value past the end of a row.
            let Some(kind) = row.get(kind) else { return Err(ImportError::Unreadable) };
            if !kind.eq_ignore_ascii_case("login") {
                export.not_imported.count_kind(kind);
                continue;
            }
        }
        let (mut tags, mut favorite, mut code, mut lines, mut others, mut unusable_code) = (Vec::new(), false, None, Vec::new(), Vec::new(), false);
        let mut other_kind = None;
        for (column, extra) in &extras {
            let found = row.get(*column).map(String::as_str).unwrap_or_default();
            if found.trim().is_empty() {
                continue;
            }
            match extra {
                Extra::Folder => tags.extend(folder_tag(found)),
                Extra::Favorite => favorite = flag(found),
                Extra::Code => match code_of(found) {
                    Some(Some(found)) if code.is_none() => code = Some(found),
                    read => {
                        unusable_code |= matches!(read, Some(None));
                        lines.push(format!("{}: {found}", header_row[*column].trim()));
                    }
                },
                Extra::Fields => lines.extend(found.lines().filter(|line| !line.trim().is_empty()).map(str::to_owned)),
                Extra::Kind if found.eq_ignore_ascii_case("login") => {}
                Extra::Ignored => {}
                Extra::Kind | Extra::Other => {
                    if matches!(extra, Extra::Kind) {
                        other_kind = Some(found);
                    }
                    lines.push(format!("{}: {found}", header_row[*column].trim()));
                }
            }
        }
        let secret = value(row, Some(password));
        if !usable_password(&secret) {
            match code {
                Some(code) if export.codes.len() < MAX_LOGINS => {
                    let account = value(row, Some(username));
                    let name = value(row, title);
                    let name = Some(name.trim()).filter(|name| !name.is_empty()).map(str::to_owned)
                        .or_else(|| Some(row.get(website).map(|url| url.trim().to_owned()).unwrap_or_default()).filter(|url| !url.is_empty()))
                        .unwrap_or_else(|| "Imported code".to_owned());
                    export.codes.push(ImportedCode { title: titled(name), account, code, tags: join_tags(tags) });
                }
                Some(_) => return Err(ImportError::Unreadable),
                // A note, card or identity in a CSV with a `type` column, as Proton Pass writes.
                None => match other_kind {
                    Some(kind) => export.not_imported.count_kind(kind),
                    None => export.not_imported.without_password += 1,
                },
            }
            lines.zeroize();
            continue;
        }
        if row.len() <= website.max(username) {
            return Err(ImportError::RowMismatch);
        }
        if export.logins.len() >= MAX_LOGINS {
            return Err(ImportError::Unreadable);
        }
        // Bitwarden writes every website of a login into `login_uri`, separated by commas.
        let mut url = row[website].clone();
        if bitwarden && url.contains(',') {
            let parts: Vec<String> = url.split(',').map(|part| part.trim().to_owned()).filter(|part| !part.is_empty()).collect();
            if parts.len() > 1 && parts.iter().all(|part| part.contains("://")) {
                url = parts[0].clone();
                others = parts[1..].to_vec();
            }
        }
        let mut websites = Vec::new();
        sort_websites(&url, others, &mut websites, &mut lines);
        let mut title = value(row, title);
        if title.trim().is_empty() {
            title = if url.trim().is_empty() { "Imported login".to_owned() } else { url.clone() };
        }
        export.logins.push(ImportedLogin {
            title: titled(title), username: row[username].clone(), password: secret, url,
            notes: with_lines(value(row, notes), lines), tags: join_tags(tags), favorite, websites, code, unusable_code,
        });
    }
    if export.logins.is_empty() && export.codes.is_empty() {
        return Err(ImportError::NoPasswords);
    }
    Ok(export)
}

/// What a column that isn't one of the five fields holds.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Extra {
    Code,
    Folder,
    Favorite,
    /// Bitwarden's custom fields, already "Name: value" lines.
    Fields,
    /// An item type: "login" says nothing new, anything else goes into the notes.
    Kind,
    /// Bookkeeping such as Firefox's `guid` or a time of change: left out.
    Ignored,
    Other,
}

impl Extra {
    fn of(normalized: &str, bitwarden: bool) -> Self {
        match normalized {
            "logintotp" | "totp" | "otpauth" | "otp" => Self::Code,
            "folder" | "grouping" | "group" | "vault" => Self::Folder,
            "favorite" | "favourite" | "fav" => Self::Favorite,
            "fields" if bitwarden => Self::Fields,
            "type" => Self::Kind,
            "reprompt" | "httprealm" | "formactionorigin" | "guid" | "timecreated" | "timelastused" | "timepasswordchanged"
            | "createtime" | "modifytime" | "created" | "lastmodified" | "icon" => Self::Ignored,
            _ => Self::Other,
        }
    }
}

impl NotImported {
    /// Counts an item of a type other than login (Bitwarden CSV `type`, Bitwarden JSON `type`).
    fn count_kind(&mut self, kind: &str) {
        match kind.trim().to_ascii_lowercase().as_str() {
            "note" | "securenote" | "2" => self.notes += 1,
            "identity" | "4" => self.identities += 1,
            _ => self.other += 1,
        }
    }
}

// ---- Bitwarden JSON, read as Android reads it with Gson ----

/// A JSON value as Gson's `asString` gives it, for strings, numbers and true or false.
fn text_of(value: Option<&serde_json::Value>) -> String {
    match value {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Number(number)) => number.to_string(),
        Some(serde_json::Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

/// Gson's `asInt`, which truncates a number and parses a string.
fn int_of(value: Option<&serde_json::Value>) -> Option<i64> {
    match value? {
        serde_json::Value::Number(number) => number.as_i64().or_else(|| number.as_f64().map(|number| number as i64)),
        serde_json::Value::String(text) => text.parse::<i32>().ok().map(i64::from),
        _ => None,
    }
}

fn read_bitwarden_json(text: &str) -> Result<Export, ImportError> {
    let mut root: serde_json::Value = serde_json::from_str(text).map_err(|_| ImportError::Unreadable)?;
    let result = bitwarden_items(&root);
    wipe(&mut root);
    result
}

/// Bitwarden's folders and collections by id, as tags.
fn bitwarden_groups(root: &serde_json::Map<String, serde_json::Value>, key: &str) -> BTreeMap<String, String> {
    root.get(key).and_then(serde_json::Value::as_array).into_iter().flatten()
        .filter_map(|group| Some((text_of(group.get("id")), folder_tag(&text_of(group.get("name")))?)))
        .filter(|(id, _)| !id.is_empty())
        .collect()
}

fn bitwarden_items(root: &serde_json::Value) -> Result<Export, ImportError> {
    let root = root.as_object().ok_or(ImportError::Unreadable)?;
    if text_of(root.get("encrypted")).eq_ignore_ascii_case("true") {
        return Err(ImportError::Unreadable);
    }
    let items = root.get("items").and_then(serde_json::Value::as_array).ok_or(ImportError::Unreadable)?;
    let (folders, collections) = (bitwarden_groups(root, "folders"), bitwarden_groups(root, "collections"));
    let mut export = Export::default();
    for item in items {
        let item = item.as_object().ok_or(ImportError::Unreadable)?;
        let kind = int_of(item.get("type"));
        if !matches!(kind, Some(1 | 3)) {
            export.not_imported.count_kind(&kind.map(|kind| kind.to_string()).unwrap_or_default());
            continue;
        }
        let mut tags: Vec<String> = folders.get(&text_of(item.get("folderId"))).cloned().into_iter().collect();
        tags.extend(item.get("collectionIds").and_then(serde_json::Value::as_array).into_iter().flatten()
            .filter_map(|id| collections.get(&text_of(Some(id))).cloned()));
        let favorite = item.get("favorite").and_then(serde_json::Value::as_bool).unwrap_or(false);
        // Custom fields: text, hidden (1) and true-or-false (2) values; a linked field (3) has none.
        let mut lines: Vec<String> = item.get("fields").and_then(serde_json::Value::as_array).into_iter().flatten()
            .filter(|field| int_of(field.get("type")) != Some(3))
            .filter_map(|field| {
                let (name, value) = (text_of(field.get("name")), text_of(field.get("value")));
                (!name.trim().is_empty() || !value.trim().is_empty()).then(|| format!("{}: {value}", if name.trim().is_empty() { "Field" } else { name.trim() }))
            })
            .collect();
        let name = text_of(item.get("name"));
        if kind == Some(3) {
            let card = item.get("card").and_then(serde_json::Value::as_object);
            let field = |key: &str| text_of(card.and_then(|card| card.get(key))).trim().to_owned();
            let number = crate::browser::card_digits(&Zeroizing::new(field("number")));
            if number.is_empty() {
                export.not_imported.cards_without_number += 1;
                lines.zeroize();
                continue;
            }
            if export.cards.len() >= MAX_LOGINS {
                return Err(ImportError::Unreadable);
            }
            let (month, year) = (field("expMonth"), field("expYear"));
            let typed = [month.as_str(), year.as_str()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("/");
            let expiry = crate::browser::normalize_expiry(&typed).unwrap_or_default();
            if expiry.is_empty() && !typed.is_empty() {
                lines.insert(0, format!("Expiry: {typed}"));
            }
            let network = card_network(&field("brand"), &number);
            let title = Some(name.trim()).filter(|name| !name.is_empty()).map(str::to_owned)
                .unwrap_or_else(|| format!("{} •••• {}", if network.is_empty() { "Card" } else { network.as_str() }, &number[number.len().saturating_sub(4)..]));
            export.cards.push(ImportedCard {
                title: titled(title), number, holder: field("cardholderName"), expiry, security_code: field("code"), network,
                notes: with_lines(text_of(item.get("notes")), lines), tags: join_tags(tags), favorite,
            });
            continue;
        }
        let login = item.get("login").and_then(serde_json::Value::as_object).ok_or(ImportError::Unreadable)?;
        if let Some(passkeys) = login.get("fido2Credentials").and_then(serde_json::Value::as_array) {
            export.not_imported.passkeys += passkeys.len();
        }
        let (mut code, mut unusable_code) = (None, false);
        match code_of(&text_of(login.get("totp"))) {
            Some(Some(found)) => code = Some(found),
            Some(None) => {
                unusable_code = true;
                lines.insert(0, format!("TOTP: {}", text_of(login.get("totp")).trim()));
            }
            None => {}
        }
        let password = text_of(login.get("password"));
        if !usable_password(&password) {
            lines.zeroize();
            match code {
                Some(code) if export.codes.len() < MAX_LOGINS => {
                    let account = text_of(login.get("username"));
                    let title = if name.trim().is_empty() { "Imported code".to_owned() } else { name };
                    export.codes.push(ImportedCode { title: titled(title), account, code, tags: join_tags(tags) });
                }
                Some(_) => return Err(ImportError::Unreadable),
                None => export.not_imported.without_password += 1,
            }
            continue;
        }
        if export.logins.len() >= MAX_LOGINS {
            return Err(ImportError::Unreadable);
        }
        // Android stops at `"uris": null`; Bitwarden writes it for a login without a website.
        let mut uris: Vec<String> = login
            .get("uris")
            .and_then(serde_json::Value::as_array)
            .map(|uris| uris.iter().filter(|uri| uri.is_object()).map(|uri| text_of(uri.get("uri"))).filter(|uri| !uri.trim().is_empty()).collect())
            .unwrap_or_default();
        let url = if uris.is_empty() { String::new() } else { uris.remove(0) };
        if name.trim().is_empty() {
            return Err(ImportError::Unreadable);
        }
        let mut websites = Vec::new();
        let mut website_lines = Vec::new();
        sort_websites(&url, uris, &mut websites, &mut website_lines);
        website_lines.append(&mut lines);
        export.logins.push(ImportedLogin {
            title: titled(name), username: text_of(login.get("username")), password, url,
            notes: with_lines(text_of(item.get("notes")), website_lines), tags: join_tags(tags), favorite, websites, code, unusable_code,
        });
    }
    if export.logins.is_empty() && export.cards.is_empty() && export.codes.is_empty() { Err(ImportError::Unreadable) } else { Ok(export) }
}

fn wipe(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::String(text) => text.zeroize(),
        serde_json::Value::Array(items) => items.iter_mut().for_each(wipe),
        serde_json::Value::Object(fields) => fields.values_mut().for_each(wipe),
        _ => {}
    }
}

// ---- Matching with saved logins ----

/// The host of an `https://` address as `java.net.URI` reads one, so logins match as on Android:
/// a dotted IPv4 address, or ASCII labels of letters, digits and inner hyphens with the last
/// starting with a letter. Anything else, a user name or an unreadable port gives no origin.
fn uri_authority(value: &str) -> Option<(&str, Option<u32>)> {
    let rest = value.get(..8).filter(|scheme| scheme.eq_ignore_ascii_case("https://")).map(|_| &value[8..])?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return None;
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, "")) => (host, None),
        Some((host, port)) if port.len() <= 9 && port.bytes().all(|byte| byte.is_ascii_digit()) => (host, Some(port.parse().ok()?)),
        Some(_) => return None,
        None => (authority, None),
    };
    let labels: Vec<&str> = host.split('.').collect();
    let ipv4 = labels.len() == 4 && labels.iter().all(|part| !part.is_empty() && part.len() <= 3 && part.bytes().all(|byte| byte.is_ascii_digit()) && part.parse::<u16>().is_ok_and(|part| part <= 255));
    let named = labels.iter().all(|label| {
        let bytes = label.as_bytes();
        !bytes.is_empty() && bytes.len() <= 63 && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
            && bytes[0].is_ascii_alphanumeric() && bytes[bytes.len() - 1].is_ascii_alphanumeric()
    }) && labels.last().is_some_and(|label| label.as_bytes()[0].is_ascii_alphabetic());
    (ipv4 || named).then_some((host, port))
}

/// Whether `java.net.URI` would read `value` at all: ASCII outside its allowed set, a bad `%`
/// escape, a second `#` or a bracket in the path make it throw, and Android then finds no origin.
fn uri_readable(value: &str) -> bool {
    let bytes = value.as_bytes();
    let path_start = value.get(8..).and_then(|rest| rest.find(['/', '?', '#'])).map_or(bytes.len(), |index| index + 8);
    let query_start = value.find(['?', '#']).unwrap_or(bytes.len());
    let mut fragments = 0;
    for (index, byte) in bytes.iter().enumerate() {
        match byte {
            b'%' => {
                if !(bytes.get(index + 1).is_some_and(u8::is_ascii_hexdigit) && bytes.get(index + 2).is_some_and(u8::is_ascii_hexdigit)) {
                    return false;
                }
            }
            b'#' => {
                fragments += 1;
                if fragments > 1 {
                    return false;
                }
            }
            b'[' | b']' if index >= path_start && index < query_start => return false,
            byte if byte.is_ascii() => {
                if !(byte.is_ascii_alphanumeric() || b"-_.!~*'();/?:@&=+$,[]".contains(byte)) {
                    return false;
                }
            }
            _ => {}
        }
    }
    true
}

/// Android `httpsOrigin`: the exact HTTPS origin, with no subdomain or title guessing.
pub fn https_origin(value: &str) -> Option<String> {
    if value.chars().any(|c| c.is_whitespace() || c.is_control()) || value.contains('\\') || !uri_readable(value) {
        return None;
    }
    let (host, port) = uri_authority(value)?;
    let host = host.to_ascii_lowercase();
    if host.ends_with('.') || !host.contains('.') {
        return None;
    }
    match port {
        None | Some(443) => Some(format!("https://{host}")),
        Some(port @ 1..=65535) => Some(format!("https://{host}:{port}")),
        Some(_) => None,
    }
}

/// Website and username of a login, or `None` without a website (Android `importedLoginKey`).
pub fn login_key(url: &str, username: &str) -> Option<(String, String)> {
    let raw = url.trim();
    let site = https_origin(raw).unwrap_or_else(|| raw.to_lowercase());
    (!site.trim().is_empty()).then(|| (site, username.to_owned()))
}

/// One login per website and username, where a later row wins; logins without a website are
/// kept unless repeated exactly (Android `deduplicateImportedLogins`).
pub fn deduplicate(logins: Vec<ImportedLogin>) -> Vec<ImportedLogin> {
    let mut keyed: Vec<((String, String), ImportedLogin)> = Vec::new();
    let mut unkeyed: Vec<ImportedLogin> = Vec::new();
    for login in logins {
        match login_key(&login.url, &login.username) {
            Some(key) => match keyed.iter_mut().find(|(existing, _)| *existing == key) {
                Some(slot) => slot.1 = login,
                None => keyed.push((key, login)),
            },
            None => {
                if !unkeyed.contains(&login) {
                    unkeyed.push(login);
                }
            }
        }
    }
    keyed.into_iter().map(|(_, login)| login).chain(unkeyed).collect()
}

/// A saved login, as the review compares it.
pub struct SavedLogin {
    pub id: String,
    pub title: String,
    pub username: String,
    pub password: Zeroizing<String>,
    pub url: String,
    pub updated_at: i64,
    /// The id of its linked code, or "".
    pub linked_code: String,
}

impl SavedLogin {
    /// A saved item of the vault, if it's a login.
    pub fn from_entry(entry: &serde_json::Value) -> Option<Self> {
        if entry["type"] != "PASSWORD" {
            return None;
        }
        let text = |name: &str| entry[name].as_str().unwrap_or_default().to_owned();
        Some(Self {
            id: entry["id"].as_str()?.to_owned(),
            title: text("title"),
            username: text("primaryValue"),
            password: Zeroizing::new(text("secondaryValue")),
            url: text("tertiaryValue"),
            updated_at: entry["updatedAt"].as_i64().unwrap_or_default(),
            linked_code: text("linkedAuthenticatorId"),
        })
    }
}

/// A saved card, as the review compares it: the digits of its number and its expiry.
pub struct SavedCard {
    pub id: String,
    pub number: Zeroizing<String>,
    pub expiry: String,
    pub updated_at: i64,
}

impl SavedCard {
    pub fn from_entry(entry: &serde_json::Value) -> Option<Self> {
        if entry["type"] != "CARD" {
            return None;
        }
        let expiry = entry["tertiaryValue"].as_str().unwrap_or_default();
        Some(Self {
            id: entry["id"].as_str()?.to_owned(),
            number: Zeroizing::new(crate::browser::card_digits(entry["primaryValue"].as_str().unwrap_or_default())),
            expiry: crate::browser::normalize_expiry(expiry).unwrap_or_else(|| expiry.trim().to_owned()),
            updated_at: entry["updatedAt"].as_i64().unwrap_or_default(),
        })
    }
}

/// Android `sameImportedAccount`: the same website and username, or for logins without a website
/// the same title, username and website text.
fn same_account(saved: &SavedLogin, login: &ImportedLogin) -> bool {
    match (login_key(&saved.url, &saved.username), login_key(&login.url, &login.username)) {
        (Some(first), Some(second)) => first == second,
        _ => saved.title == login.title && saved.username == login.username && saved.url == login.url,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    New,
    AlreadySaved,
    PasswordDiffers,
    /// More than one saved login has this website and username: left alone.
    Ambiguous,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CardStatus {
    New,
    /// A saved card has the same number and expiry: left alone.
    AlreadySaved,
}

/// What the import would do with each login and card of an export.
#[derive(Debug, PartialEq, Eq)]
pub struct Planned {
    /// Each login's step, and the saved login a changed password goes to.
    pub logins: Vec<(Status, Option<String>)>,
    /// For each login, the saved login that gets its code: the one login it matches, when that
    /// login has no linked code yet. Nothing else of a saved login changes.
    pub codes_for_saved: Vec<Option<String>>,
    pub cards: Vec<CardStatus>,
    /// Changes when the file or a saved login or card it matches changes.
    pub token: String,
}

/// What the import would do, and a token of the saved logins and cards it found, which changes
/// when one of them is edited, deleted or synced.
pub fn plan(export: &Export, saved: &[SavedLogin], saved_cards: &[SavedCard]) -> Planned {
    let mut digest = <Hmac<Sha256> as Mac>::new_from_slice(token_key()).expect("HMAC takes a key of any length");
    let mut part = |text: &[u8]| {
        digest.update(&(text.len() as u64).to_be_bytes());
        digest.update(text);
    };
    let mut planned = Planned { logins: Vec::with_capacity(export.logins.len()), codes_for_saved: Vec::new(), cards: Vec::new(), token: String::new() };
    for login in &export.logins {
        let mut matches: Vec<&SavedLogin> = saved.iter().filter(|saved| same_account(saved, login)).collect();
        matches.sort_by(|first, second| first.id.cmp(&second.id));
        let step = match matches.as_slice() {
            [] => (Status::New, None),
            [one] if *one.password == login.password => (Status::AlreadySaved, None),
            [one] => (Status::PasswordDiffers, Some(one.id.clone())),
            _ => (Status::Ambiguous, None),
        };
        let code_target = match matches.as_slice() {
            [one] if login.code.is_some() && one.linked_code.is_empty() => Some(one.id.clone()),
            _ => None,
        };
        for text in [&login.title, &login.username, &login.password, &login.url, &login.notes, &login.tags, &login.websites.join("\n")] {
            part(text.as_bytes());
        }
        part(&[u8::from(login.favorite)]);
        match &login.code {
            Some(code) => {
                part(code.secret.as_bytes());
                part(code.algorithm.as_bytes());
                part(&code.digits.to_be_bytes());
                part(&code.period.to_be_bytes());
            }
            None => part(&[]),
        }
        // Android `LoginImportMatch`: each match's id, last change and password fingerprint.
        part(&(matches.len() as u64).to_be_bytes());
        for found in matches {
            part(found.id.as_bytes());
            part(&found.updated_at.to_be_bytes());
            part(found.password.as_bytes());
            part(found.linked_code.as_bytes());
        }
        planned.logins.push(step);
        planned.codes_for_saved.push(code_target);
    }
    part(b"cards");
    for card in &export.cards {
        let mut matches: Vec<&SavedCard> = saved_cards.iter().filter(|saved| *saved.number == card.number && saved.expiry == card.expiry).collect();
        matches.sort_by(|first, second| first.id.cmp(&second.id));
        for text in [&card.title, &card.number, &card.holder, &card.expiry, &card.security_code, &card.network, &card.notes, &card.tags] {
            part(text.as_bytes());
        }
        part(&[u8::from(card.favorite)]);
        part(&(matches.len() as u64).to_be_bytes());
        for found in &matches {
            part(found.id.as_bytes());
            part(&found.updated_at.to_be_bytes());
        }
        planned.cards.push(if matches.is_empty() { CardStatus::New } else { CardStatus::AlreadySaved });
    }
    part(b"codes");
    for code in &export.codes {
        for text in [&code.title, &code.account, &code.tags, &code.code.secret, &code.code.algorithm] {
            part(text.as_bytes());
        }
        part(&code.code.digits.to_be_bytes());
        part(&code.code.period.to_be_bytes());
    }
    planned.token = hex::encode(digest.finalize().into_bytes());
    planned
}

/// The key of the review token, random for each run of the app. The token covers passwords, and
/// the import dialog holds it, so it is an HMAC under a key that never leaves this process rather
/// than a plain hash that could be used to test guesses of those passwords.
fn token_key() -> &'static [u8; 32] {
    static KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        if getrandom::fill(&mut key).is_err() {
            // Not expected on Windows. Still a key no other process knows: this process's own
            // address space layout and the time it started, hashed.
            let seed = format!("{:p}{:?}{}", &key, std::time::SystemTime::now(), std::process::id());
            key.copy_from_slice(&Sha256::digest(seed.as_bytes()));
        }
        key
    })
}

/// The saved codes an imported code may already be: same setup key and settings.
struct SavedCodes(Vec<(String, Zeroizing<String>, String, u64, u64)>);

impl SavedCodes {
    fn of(entries: &[serde_json::Value]) -> Self {
        Self(entries.iter().filter(|entry| entry["type"] == "AUTHENTICATOR").filter_map(|entry| Some((
            entry["id"].as_str()?.to_owned(),
            Zeroizing::new(crate::authenticator_import::compare_secret(entry["secondaryValue"].as_str().unwrap_or_default())),
            entry["totpAlgorithm"].as_str().unwrap_or("SHA1").to_uppercase(),
            entry["totpDigits"].as_u64().unwrap_or(6),
            entry["totpPeriod"].as_u64().unwrap_or(30),
        ))).collect())
    }

    fn find(&self, code: &Code) -> Option<&str> {
        self.0.iter().find(|(_, secret, algorithm, digits, period)| {
            **secret == code.secret && *algorithm == code.algorithm && *digits == u64::from(code.digits) && *period == u64::from(code.period)
        }).map(|(id, ..)| id.as_str())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewItem {
    /// The login's place in the file once repeated logins are merged.
    pub row: usize,
    pub title: String,
    pub username: String,
    pub status: Status,
    /// It carries a code, which is imported and linked to it.
    pub code: bool,
    /// The further websites it will also fill on, as hosts ("login.example.com").
    pub websites: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardReviewItem {
    /// The card's place in the file once repeated cards are merged.
    pub row: usize,
    pub title: String,
    /// "Visa •••• 1111 · 08/29".
    pub label: String,
    pub status: CardStatus,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub rows: usize,
    pub duplicate_rows: usize,
    pub new: usize,
    pub already_saved: usize,
    pub password_differs: usize,
    pub ambiguous: usize,
    pub items: Vec<ReviewItem>,
    /// The import is refused unless the file and the saved logins still give this token.
    pub token: String,
    /// Codes the import adds with every new login ticked: linked to new logins, to saved logins
    /// that have none, or (from items without a password) on their own.
    pub codes: usize,
    /// Of those, codes for logins already saved.
    pub codes_for_saved_logins: usize,
    /// Of those, codes from items without a password.
    pub codes_on_their_own: usize,
    /// Codes Nuvori can't use (HOTP, Steam, a broken key), kept in the login's notes.
    pub codes_in_notes: usize,
    /// Different folders, each becoming an "Imported: …" tag.
    pub folders: usize,
    pub favorites: usize,
    pub linked_websites: usize,
    pub cards: Vec<CardReviewItem>,
    pub new_cards: usize,
    pub cards_already_saved: usize,
    pub not_imported: NotImported,
}

/// What the import dialog shows next: the columns to choose, or the review.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Preview {
    #[serde(rename_all = "camelCase")]
    Mapping { columns: Vec<ColumnPreview>, suggested: ColumnMapping },
    Review(Review),
}

/// The host of an origin, "login.example.com" for "https://login.example.com".
fn origin_host(origin: &str) -> String {
    origin.strip_prefix("https://").unwrap_or(origin).to_owned()
}

pub fn review(rows: usize, export: &Export, saved: &[SavedLogin], saved_cards: &[SavedCard], saved_codes: &[serde_json::Value]) -> Review {
    let planned = plan(export, saved, saved_cards);
    let count = |status| planned.logins.iter().filter(|(found, _)| *found == status).count();
    let known = SavedCodes::of(saved_codes);
    // Codes the logins bring count once: a code of its own with the same setup key is not saved again.
    let mut seen: Vec<&Code> = export.logins.iter().zip(planned.logins.iter().zip(&planned.codes_for_saved))
        .filter(|(_, ((status, _), target))| *status == Status::New || target.is_some())
        .filter_map(|(login, _)| login.code.as_ref()).collect();
    let own_codes: Vec<&ImportedCode> = export.codes.iter().filter(|code| {
        let new = known.find(&code.code).is_none() && !seen.contains(&&code.code);
        seen.push(&code.code);
        new
    }).collect();
    let codes_on_their_own = own_codes.len();
    let codes_for_saved_logins = planned.codes_for_saved.iter().filter(|target| target.is_some()).count();
    // Only new logins and cards are saved with their tags, favorite, websites and notes, so only
    // they are counted; a saved login keeps everything but, where chosen, its password and a code.
    let new_logins: Vec<&ImportedLogin> = export.logins.iter().zip(&planned.logins)
        .filter(|(_, (status, _))| *status == Status::New).map(|(login, _)| login).collect();
    let new_cards: Vec<&ImportedCard> = export.cards.iter().zip(&planned.cards)
        .filter(|(_, status)| **status == CardStatus::New).map(|(card, _)| card).collect();
    let codes_for_new = new_logins.iter().filter(|login| login.code.is_some()).count();
    let folders: BTreeSet<&str> = new_logins.iter().map(|login| login.tags.as_str())
        .chain(new_cards.iter().map(|card| card.tags.as_str()))
        .chain(own_codes.iter().map(|code| code.tags.as_str()))
        .flat_map(|tags| tags.split(", ")).filter(|tag| !tag.is_empty()).collect();
    Review {
        rows,
        duplicate_rows: rows - export.logins.len(),
        new: count(Status::New),
        already_saved: count(Status::AlreadySaved),
        password_differs: count(Status::PasswordDiffers),
        ambiguous: count(Status::Ambiguous),
        items: export.logins
            .iter()
            .zip(planned.logins.iter().zip(&planned.codes_for_saved))
            .enumerate()
            .map(|(row, (login, ((status, _), target)))| ReviewItem {
                row, title: login.title.clone(), username: login.username.clone(), status: *status,
                code: login.code.is_some() && (*status == Status::New || target.is_some()),
                websites: if *status == Status::New { login.websites.iter().map(|origin| origin_host(origin)).collect() } else { Vec::new() },
            })
            .collect(),
        token: planned.token,
        codes: codes_for_new + codes_for_saved_logins + codes_on_their_own,
        codes_for_saved_logins,
        codes_on_their_own,
        codes_in_notes: new_logins.iter().filter(|login| login.unusable_code).count(),
        folders: folders.len(),
        favorites: new_logins.iter().filter(|login| login.favorite).count() + new_cards.iter().filter(|card| card.favorite).count(),
        linked_websites: new_logins.iter().map(|login| login.websites.len()).sum(),
        cards: export.cards.iter().zip(&planned.cards).enumerate()
            .map(|(row, (card, status))| CardReviewItem { row, title: card.title.clone(), label: card.label(), status: *status })
            .collect(),
        new_cards: planned.cards.iter().filter(|status| **status == CardStatus::New).count(),
        cards_already_saved: planned.cards.iter().filter(|status| **status == CardStatus::AlreadySaved).count(),
        not_imported: export.not_imported.clone(),
    }
}

/// The review of an export against what the vault holds now.
pub fn review_in(vault: &crate::vault::UnlockedVault, rows: usize, export: &Export) -> Result<Review, crate::vault::VaultError> {
    let entries = vault.list_entries()?;
    let saved: Vec<SavedLogin> = entries.iter().filter_map(SavedLogin::from_entry).collect();
    let cards: Vec<SavedCard> = entries.iter().filter_map(SavedCard::from_entry).collect();
    Ok(review(rows, export, &saved, &cards, &entries))
}

/// The user's choices in the review.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub token: String,
    /// New logins the user unticked.
    #[serde(default)]
    pub skip_new: Vec<usize>,
    /// Changed logins whose imported password replaces the saved one; the rest keep the saved one.
    #[serde(default)]
    pub use_imported: Vec<usize>,
    /// New cards the user unticked.
    #[serde(default)]
    pub skip_cards: Vec<usize>,
}

/// Android `LoginImportResult`, with the repeated rows the review merged, and the codes and cards.
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub added: usize,
    pub updated: usize,
    pub skipped_exact: usize,
    /// Kept saved passwords and logins that matched more than one saved login.
    pub skipped_conflicts: usize,
    pub duplicate_rows: usize,
    /// Codes saved, or found already saved, and linked to a login; and codes saved on their own.
    pub codes: usize,
    /// Codes that couldn't be saved; their login was saved without one.
    pub codes_skipped: usize,
    pub cards: usize,
    pub cards_already_saved: usize,
}

/// Saves a reviewed import as Android's `importLogins` does: the new logins the user kept are
/// added, and a saved login's password is replaced only where the user chose the imported one.
/// A login's code is saved as an authenticator code (or a saved one with the same setup key is
/// used) and linked to it; a saved login that matches and has no linked code gets it too, and
/// nothing else of it changes. New cards the user kept and codes of their own are added. Each is an
/// ordinary change that syncs. Nothing is saved when the file or the saved logins or cards it
/// matches changed since the review.
pub fn save(vault: &mut crate::vault::UnlockedVault, rows: usize, export: &Export, choices: &Choices) -> Result<Summary, crate::vault::VaultError> {
    use crate::vault::VaultError;
    let entries = vault.list_entries()?;
    let saved: Vec<SavedLogin> = entries.iter().filter_map(SavedLogin::from_entry).collect();
    let saved_cards: Vec<SavedCard> = entries.iter().filter_map(SavedCard::from_entry).collect();
    let planned = plan(export, &saved, &saved_cards);
    if planned.token != choices.token {
        return Err(VaultError::ImportChanged);
    }
    let mut known = SavedCodes::of(&entries);
    drop(entries);
    let mut summary = Summary { duplicate_rows: rows.saturating_sub(export.logins.len()), ..Default::default() };
    for (row, ((login, (status, matched)), code_target)) in export.logins.iter().zip(planned.logins).zip(planned.codes_for_saved).enumerate() {
        match (status, matched) {
            (Status::New, _) if choices.skip_new.contains(&row) => {}
            (Status::New, _) => {
                let linked = match &login.code {
                    Some(code) => link_code(vault, &mut known, code, &login.title, &login.username, &login.tags, &mut summary),
                    None => String::new(),
                };
                vault.save_entry(serde_json::json!({
                    "type": "PASSWORD", "title": login.title, "primaryValue": login.username,
                    "secondaryValue": login.password, "tertiaryValue": login.url, "notes": login.notes,
                    "tags": login.tags, "favorite": login.favorite, "autofillOrigins": login.websites.join("\n"),
                    "linkedAuthenticatorId": linked,
                }))?;
                summary.added += 1;
            }
            (Status::AlreadySaved, _) => summary.skipped_exact += 1,
            (Status::PasswordDiffers, Some(id)) if choices.use_imported.contains(&row) => {
                vault.save_entry(serde_json::json!({"id": id, "secondaryValue": login.password}))?;
                summary.updated += 1;
            }
            _ => summary.skipped_conflicts += 1,
        }
        if let (Some(id), Some(code)) = (code_target, &login.code) {
            let linked = link_code(vault, &mut known, code, &login.title, &login.username, &login.tags, &mut summary);
            if !linked.is_empty() {
                vault.save_entry(serde_json::json!({"id": id, "linkedAuthenticatorId": linked}))?;
            }
        }
    }
    for (row, (card, status)) in export.cards.iter().zip(planned.cards).enumerate() {
        match status {
            CardStatus::AlreadySaved => summary.cards_already_saved += 1,
            CardStatus::New if choices.skip_cards.contains(&row) => {}
            CardStatus::New => {
                vault.save_entry(serde_json::json!({
                    "type": "CARD", "title": card.title, "primaryValue": card.number, "secondaryValue": card.holder,
                    "tertiaryValue": card.expiry, "fourthValue": card.security_code, "network": card.network,
                    "notes": card.notes, "tags": card.tags, "favorite": card.favorite,
                }))?;
                summary.cards += 1;
            }
        }
    }
    for code in &export.codes {
        if known.find(&code.code).is_none() {
            link_code(vault, &mut known, &code.code, &code.title, &code.account, &code.tags, &mut summary);
        }
    }
    Ok(summary)
}

/// The id of a saved code with this setup key, or of a new one saved now; "" when it couldn't be
/// saved, and the login is then saved without a code (as the KeePass import does).
fn link_code(
    vault: &mut crate::vault::UnlockedVault,
    known: &mut SavedCodes,
    code: &Code,
    title: &str,
    account: &str,
    tags: &str,
    summary: &mut Summary,
) -> String {
    if let Some(id) = known.find(code) {
        summary.codes += 1;
        return id.to_owned();
    }
    let saved = vault.save_entry(serde_json::json!({
        "type": "AUTHENTICATOR", "title": title, "primaryValue": account, "secondaryValue": code.secret,
        "totpAlgorithm": code.algorithm, "totpDigits": code.digits, "totpPeriod": code.period, "tags": tags,
    }));
    match saved.ok().and_then(|entry| entry["id"].as_str().map(str::to_owned)) {
        Some(id) => {
            known.0.push((id.clone(), Zeroizing::new(code.secret.clone()), code.algorithm.clone(), code.digits.into(), code.period.into()));
            summary.codes += 1;
            id
        }
        None => {
            summary.codes_skipped += 1;
            String::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_text(text: &str) -> Result<Vec<ImportedLogin>, ImportError> {
        read(text, None)
    }

    fn login(url: &str, username: &str, password: &str) -> ImportedLogin {
        ImportedLogin::new("t", username, password, url, "")
    }

    fn logins_only(logins: &[ImportedLogin]) -> Export {
        Export { logins: logins.to_vec(), ..Default::default() }
    }

    /// The steps and token of an import of these logins alone.
    fn plan(logins: &[ImportedLogin], saved: &[SavedLogin]) -> (Vec<(Status, Option<String>)>, String) {
        let planned = super::plan(&logins_only(logins), saved, &[]);
        (planned.logins, planned.token)
    }

    fn review(rows: usize, logins: &[ImportedLogin], saved: &[SavedLogin]) -> Review {
        super::review(rows, &logins_only(logins), saved, &[], &[])
    }

    fn saved(id: &str, url: &str, username: &str, password: &str) -> SavedLogin {
        SavedLogin::from_entry(&serde_json::json!({"id": id, "type": "PASSWORD", "title": "Saved", "primaryValue": username,
            "secondaryValue": password, "tertiaryValue": url, "updatedAt": 5})).unwrap()
    }

    #[test]
    fn chrome_edge_and_brave_exports_map_by_themselves() {
        let logins = read_text("name,url,username,password,note\nMail,https://mail.example.com/login,alice,s3cret,personal\n,https://bank.example.com,bob,\"p,\"\"q\"\"\",\n").unwrap();
        assert_eq!(logins.len(), 2);
        assert_eq!((logins[0].title.as_str(), logins[0].username.as_str(), logins[0].password.as_str(), logins[0].url.as_str(), logins[0].notes.as_str()),
            ("Mail", "alice", "s3cret", "https://mail.example.com/login", "personal"));
        assert_eq!(logins[1].title, "https://bank.example.com", "a missing title uses the website");
        assert_eq!(logins[1].password, "p,\"q\"");
        assert_eq!(read_text("name,url,username,password\n,,me,pw\n").unwrap()[0].title, "Imported login");
        let long = format!("https://a.example/{}", "é".repeat(300));
        let title = &read_text(&format!("url,username,password\n{long},me,pw\n")).unwrap()[0].title;
        assert!(title.len() <= 500 && long.starts_with(title.as_str()), "a long website title is shortened on a character boundary");
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,\"  \"\nhttps://b.example,me,pw\n").unwrap().len(), 1,
            "Windows can't save a password of only spaces");
    }

    #[test]
    fn each_known_export_is_recognized() {
        let firefox = read_text("\"url\",\"username\",\"password\",\"httpRealm\",\"formActionOrigin\",\"guid\",\"timeCreated\",\"timeLastUsed\",\"timePasswordChanged\"\n\"https://example.com\",\"a\",\"pw\",,\"https://example.com\",\"{x}\",\"1\",\"1\",\"1\"\n").unwrap();
        assert_eq!((firefox[0].title.as_str(), firefox[0].username.as_str()), ("https://example.com", "a"));
        let bitwarden = read_text("folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Site,n,,0,https://site.example,me,pw,\n,,note,Secure note,body,,0,,,secret,\n").unwrap();
        assert_eq!(bitwarden.len(), 1, "Bitwarden items that aren't logins are skipped");
        assert_eq!(bitwarden[0].notes, "n");
        let keepass = read_text("\"Account\",\"Login Name\",\"Password\",\"Web Site\",\"Comments\"\n\"Shop\",\"me\",\"pw\",\"https://shop.example\",\"c\"\n").unwrap();
        assert_eq!((keepass[0].title.as_str(), keepass[0].url.as_str(), keepass[0].notes.as_str()), ("Shop", "https://shop.example", "c"));
        let lastpass = read_text("url,username,password,totp,extra,name,grouping,fav\nhttps://lp.example,me,pw,,x,LP,,0\n").unwrap();
        assert_eq!((lastpass[0].title.as_str(), lastpass[0].notes.as_str()), ("LP", "x"));
        let one_password = read_text("Title,Website,Username,Password,Notes\nOne,https://one.example,me,pw,n\n").unwrap();
        assert_eq!(one_password[0].title, "One");
        let safari = read_text("Title,URL,Username,Password,Notes,OTPAuth\nSafari,https://s.example,me,pw,n,\n").unwrap();
        assert_eq!(safari[0].url, "https://s.example");
    }

    #[test]
    fn semicolon_tab_and_excel_separator_lines_are_read() {
        assert_eq!(read_text("url;username;password\nhttps://a.example;me;pw\n").unwrap()[0].password, "pw");
        assert_eq!(read_text("url\tusername\tpassword\r\nhttps://a.example\tme\tpw\r\n").unwrap()[0].username, "me");
        assert_eq!(read_text("sep=;\r\nurl;username;password\r\nhttps://a.example;me;p,w\r\n").unwrap()[0].password, "p,w");
        assert_eq!(read_text("SEP=,\nurl,username,password\nhttps://a.example,me,pw").unwrap()[0].password, "pw", "no final line break");
        assert_eq!(read_text("sep=;\r\n\r\n"), Err(ImportError::NoHeader));
        assert_eq!(read_text("\u{FEFF}url,username,password\n\nhttps://a.example,me,pw\n\n").unwrap().len(), 1, "a byte order mark and empty lines are fine");
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,\"two\nlines\"\n").unwrap()[0].password, "two\nlines");
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,pa\"ss\n").unwrap()[0].password, "pa\"ss", "a quote inside a field is a character");
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,\"pw\"  \n").unwrap()[0].password, "pw", "spaces after a closing quote");
    }

    #[test]
    fn unclear_headers_ask_for_columns_with_masked_samples() {
        let error = read_text("site,email,login,secret\nhttps://a.example,me@example.com,me,hunter2\n").unwrap_err();
        let ImportError::MappingRequired { columns, suggested } = error else { panic!("columns must be chosen") };
        assert_eq!(columns.iter().map(|c| (c.header.as_str(), c.sample_shape.as_str())).collect::<Vec<_>>(),
            [("site", "https://••••"), ("email", "••••@••••"), ("login", "••••"), ("secret", "••••")]);
        assert_eq!(suggested, ColumnMapping::default(), "email and login could both be the username");
        let chosen = ColumnMapping { website: Some("site".into()), username: Some("login".into()), password: Some("secret".into()), ..Default::default() };
        let logins = read("site,email,login,secret\nhttps://a.example,me@example.com,me,hunter2\n", Some(&chosen)).unwrap();
        assert_eq!((logins[0].username.as_str(), logins[0].password.as_str()), ("me", "hunter2"));
        let twice = ColumnMapping { website: Some("site".into()), username: Some("site".into()), password: Some("secret".into()), ..Default::default() };
        let Err(ImportError::MappingRequired { suggested, .. }) = read("site,email,login,secret\nx,y,z,w\n", Some(&twice)) else { panic!("one column can't be two fields") };
        assert_eq!(suggested, twice, "the user's choice comes back to correct");
        let missing = ColumnMapping { website: Some("nope".into()), ..chosen.clone() };
        assert!(matches!(read("site,email,login,secret\nx,y,z,w\n", Some(&missing)), Err(ImportError::MappingRequired { .. })));
        let Err(ImportError::MappingRequired { columns, suggested }) = read_text("url,username,password,login_password\nhttps://a.example,me,a,b\n") else { panic!("two password columns") };
        assert_eq!((columns[2].sample_shape.as_str(), columns[3].sample_shape.as_str()), ("Hidden", "Hidden"));
        assert_eq!((suggested.website.as_deref(), suggested.password), (Some("url"), None));
        let Err(ImportError::MappingRequired { columns, .. }) = read_text("a,b\n1\n") else { panic!("unknown columns") };
        assert_eq!(columns[0].sample_shape, "Empty", "a short first row shows no samples");
    }

    #[test]
    fn broken_or_empty_exports_are_refused_without_their_contents() {
        assert_eq!(read_text("  \n"), Err(ImportError::Empty));
        assert_eq!(read_text("just one column\nvalue\n"), Err(ImportError::NoColumns));
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,\n"), Err(ImportError::NoPasswords));
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,pw,extra\n"), Err(ImportError::RowMismatch));
        assert_eq!(read_text("url,username,password\nhttps://a.example,me,pw,\n").unwrap().len(), 1, "an empty extra value is fine");
        assert_eq!(read_text("url,username,password\nonly a website\n"), Err(ImportError::NoPasswords), "a short row without a password is skipped");
        assert_eq!(read_text("password,url,username\npw,https://a.example\n"), Err(ImportError::RowMismatch), "a short row with a password");
        assert_eq!(read_text("url,username,password\nhttps://a.example,\"me\"x,pw\n"), Err(ImportError::Unreadable));
        assert_eq!(read_text("url,username,password\nhttps://a.example,\"me,pw\n"), Err(ImportError::Unreadable), "an unclosed quote");
        assert_eq!(read_text("url,URL,password\na,b,c\n"), Err(ImportError::Unreadable), "headers repeated once normalized");
        assert_eq!(read_text("url, ,password\na,b,c\n"), Err(ImportError::Unreadable), "a blank header");
        assert_eq!(read_text("type,name,login_uri,login_username,login_password\nlogin,a,https://a.example,me,pw\n\n"), Ok(vec![
            ImportedLogin::new("a", "me", "pw", "https://a.example", "")]));
        assert!(read_text(&format!("url,username,password\n{}", "https://a.example,me,pw\n".repeat(MAX_LOGINS))).is_ok());
        assert_eq!(read_text(&format!("url,username,password\n{}", "https://a.example,me,pw\n".repeat(MAX_LOGINS + 1))), Err(ImportError::Unreadable));
        let message = ImportError::Unreadable.to_string();
        assert!(!message.contains("me,pw"));
    }

    #[test]
    fn bitwarden_json_keeps_logins_with_passwords() {
        let json = r#"{"encrypted": false, "items": [
            {"type": 1, "name": "Site", "notes": "n", "login": {"username": "me", "password": "pw", "uris": [{"uri": ""}, "x", {"uri": "https://site.example"}]}},
            {"type": 1, "name": "No website", "notes": null, "login": {"username": null, "password": 1234, "uris": null}},
            {"type": 1, "name": "No password", "login": {"username": "me", "password": ""}},
            {"type": 2, "name": "Note", "secureNote": {}}
        ]}"#;
        let logins = read_text(json).unwrap();
        assert_eq!(logins.len(), 2);
        assert_eq!((logins[0].title.as_str(), logins[0].url.as_str(), logins[0].notes.as_str()), ("Site", "https://site.example", "n"));
        assert_eq!((logins[1].username.as_str(), logins[1].password.as_str(), logins[1].url.as_str()), ("", "1234", ""));
        for refused in [r#"{"encrypted": true, "items": []}"#, r#"{"encrypted": "true", "items": [{"type": 1, "name": "a", "login": {"password": "p"}}]}"#,
            r#"{"items": [{"type": 1, "name": " ", "login": {"password": "p"}}]}"#, r#"{"items": [{"type": 1, "name": "a"}]}"#,
            r#"{"items": [7]}"#, r#"{"items": []}"#, r#"{"items": {}}"#, "{not json"] {
            assert_eq!(read_text(refused), Err(ImportError::Unreadable), "{refused}");
        }
    }

    #[test]
    fn utf16_exports_with_a_byte_order_mark_decode() {
        let text = "url,username,password\nhttps://a.example,mé,pw\n";
        let mut little = vec![0xFF, 0xFE];
        little.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
        let mut big = vec![0xFE, 0xFF];
        big.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
        assert_eq!(decode(&little).unwrap().as_str(), text);
        assert_eq!(decode(&big).unwrap().as_str(), text);
        assert_eq!(decode(&[0xEF, 0xBB, 0xBF, b'a']).unwrap().as_str(), "a");
        assert_eq!(decode(&[0xC3, 0x28]), Err(ImportError::Unreadable));
        assert_eq!(decode(&[0xFF, 0xFE, 0x61]), Err(ImportError::Unreadable), "half a character");
        assert_eq!(decode(&[0xFF, 0xFE, 0x00, 0xD8]), Err(ImportError::Unreadable), "half a surrogate pair");
        assert_eq!(decode(&vec![b'a'; MAX_CHARS]).map(|text| text.len()), Ok(MAX_CHARS));
        assert_eq!(decode(&vec![b'a'; MAX_CHARS + 1]), Err(ImportError::TooLarge));
        let (rows, export) = open(&little, None).unwrap();
        assert_eq!((rows, export.logins[0].username.as_str()), (1, "mé"));
    }

    #[test]
    fn origins_match_android_exactly() {
        assert_eq!(https_origin("https://Mail.Example.com:443/inbox?x=1").as_deref(), Some("https://mail.example.com"));
        assert_eq!(https_origin("HTTPS://example.com:8443/").as_deref(), Some("https://example.com:8443"));
        assert_eq!(https_origin("https://example.com:/a#b").as_deref(), Some("https://example.com"));
        assert_eq!(https_origin("https://10.0.0.1/admin").as_deref(), Some("https://10.0.0.1"));
        assert_eq!(https_origin("https://example.com/ü?q=[1]%20").as_deref(), Some("https://example.com"));
        for refused in ["http://example.com", "https://user@example.com", "https://localhost", "https://example.com./", "https://[::1]/",
            "https://exa mple.com", "https:\\\\example.com", "https://bücher.example/", "https://my_host.example", "https://-a.example",
            "https://example.123", "https://a..example", "https://example.com:0", "https://example.com:65536", "https://example.com:x",
            "https://example.com/a|b", "https://example.com/%zz", "https://example.com/a#b#c", "https://example.com/[x]", "https:example.com"] {
            assert_eq!(https_origin(refused), None, "{refused}");
        }
        assert_eq!(login_key("  Example.com/Login ", "Me"), Some(("example.com/login".to_owned(), "Me".to_owned())));
        assert_eq!(login_key("https://Example.com/x", "Me"), Some(("https://example.com".to_owned(), "Me".to_owned())));
        assert_eq!(login_key(" ", "me"), None);
    }

    #[test]
    fn later_rows_win_per_website_and_username() {
        let unique = deduplicate(vec![
            login("https://a.example/one", "me", "old"),
            login("https://A.example/two", "me", "new"),
            login("https://a.example", "you", "pw"),
            login("", "me", "x"),
            login("", "me", "x"),
            login("", "me", "y"),
        ]);
        assert_eq!(unique.iter().map(|l| l.password.as_str()).collect::<Vec<_>>(), ["new", "pw", "x", "y"]);
    }

    #[test]
    fn the_review_sorts_logins_by_what_the_import_would_do() {
        let logins = vec![
            login("https://new.example", "me", "pw"),
            login("https://same.example/login", "me", "same"),
            login("https://changed.example", "me", "fresh"),
            login("https://twice.example", "me", "pw"),
        ];
        let vault = vec![
            saved("s1", "https://same.example", "me", "same"),
            saved("s2", "https://changed.example/", "me", "stale"),
            saved("s3", "https://twice.example", "me", "a"),
            saved("s4", "https://twice.example/x", "me", "b"),
            saved("s5", "https://elsewhere.example", "me", "c"),
        ];
        let (planned, token) = plan(&logins, &vault);
        assert_eq!(planned, [(Status::New, None), (Status::AlreadySaved, None), (Status::PasswordDiffers, Some("s2".to_owned())), (Status::Ambiguous, None)]);
        let review = review(5, &logins, &vault);
        assert_eq!((review.rows, review.duplicate_rows, review.new, review.already_saved, review.password_differs, review.ambiguous), (5, 1, 1, 1, 1, 1));
        assert_eq!(review.items.iter().map(|item| (item.row, item.status)).collect::<Vec<_>>(),
            [(0, Status::New), (1, Status::AlreadySaved), (2, Status::PasswordDiffers), (3, Status::Ambiguous)]);
        assert_eq!(review.token, token);
        let changed = |edit: &dyn Fn(&mut Vec<SavedLogin>)| {
            let mut copy: Vec<SavedLogin> = vault.iter().map(|login| saved(&login.id, &login.url, &login.username, &login.password)).collect();
            edit(&mut copy);
            plan(&logins, &copy).1
        };
        assert_eq!(changed(&|_| {}), token);
        assert_ne!(changed(&|vault| vault[1].password = Zeroizing::new("edited".into())), token, "a matched password changed");
        assert_ne!(changed(&|vault| vault[0].updated_at = 6), token, "a matched login was edited");
        assert_ne!(changed(&|vault| { vault.remove(3); }), token, "a match was deleted");
        assert_ne!(changed(&|vault| vault.push(saved("s6", "https://new.example", "me", "x"))), token, "a match was added");
        assert_eq!(changed(&|vault| vault[4].password = Zeroizing::new("other".into())), token, "an unrelated login doesn't matter");
        assert!(SavedLogin::from_entry(&serde_json::json!({"id": "c", "type": "CARD"})).is_none());
    }

    #[test]
    fn logins_without_a_website_match_by_title_and_username() {
        let mut imported = login("", "me", "pw");
        imported.title = "Router".into();
        let mut stored = saved("s1", "", "me", "old");
        stored.title = "Router".into();
        assert_eq!(plan(&[imported], &[stored]).0, [(Status::PasswordDiffers, Some("s1".to_owned()))]);
    }

    const KEY: &str = "JBSWY3DPEHPK3PXP";

    #[test]
    fn bitwarden_csv_keeps_codes_folders_favorites_websites_and_fields() {
        let csv = format!("folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
            Work,1,login,Site,n,\"PIN: 1234\nColor: blue\",0,\"https://site.example/login,https://accounts.site.example,androidapp://com.site,http://old.site.example\",me,pw,{key}\n\
            ,,login,Hotp,,,0,https://h.example,me,pw,otpauth://hotp/H:me?secret={KEY}&counter=1\n\
            Work,,login,Only code,,,0,https://c.example,me,,otpauth://totp/C:me?secret=GEZDGNBVGY3TQOJQ&issuer=C&digits=8\n\
            ,,login,Nothing,,,0,https://n.example,me,,\n\
            ,,note,Secure note,body,,0,,,,\n", key = KEY.to_lowercase());
        let export = read_export(&csv, None).unwrap();
        assert_eq!(export.logins.len(), 2);
        let site = &export.logins[0];
        assert_eq!((site.url.as_str(), site.tags.as_str(), site.favorite), ("https://site.example/login", "Imported: Work", true));
        assert_eq!(site.websites, ["https://accounts.site.example"]);
        assert_eq!(site.code, Some(Code { secret: KEY.into(), algorithm: "SHA1".into(), digits: 6, period: 30 }), "a bare key, any case");
        assert_eq!(site.notes, "n\n\nImported fields:\nPIN: 1234\nColor: blue\nWebsite: androidapp://com.site\nWebsite: http://old.site.example");
        assert!(!site.unusable_code);
        let hotp = &export.logins[1];
        assert_eq!((hotp.code.is_none(), hotp.unusable_code), (true, true));
        assert!(hotp.notes.ends_with(&format!("login_totp: otpauth://hotp/H:me?secret={KEY}&counter=1")), "a code Nuvori can't use stays in the notes");
        assert_eq!(export.codes.len(), 1, "a login without a password but with a code becomes a code");
        let code = &export.codes[0];
        assert_eq!((code.title.as_str(), code.account.as_str(), code.tags.as_str(), code.code.digits), ("Only code", "me", "Imported: Work", 8));
        assert_eq!(export.not_imported, NotImported { notes: 1, without_password: 1, ..Default::default() });
        // A single website with a comma in it stays whole.
        let one = read_text("type,name,login_uri,login_username,login_password\nlogin,a,https://a.example/?q=1,2,me,pw\n");
        assert!(one.is_err(), "an unquoted comma is a column");
        let quoted = read_text("type,name,login_uri,login_username,login_password\nlogin,a,\"https://a.example/?q=1,2\",me,pw\n").unwrap();
        assert_eq!((quoted[0].url.as_str(), quoted[0].websites.len()), ("https://a.example/?q=1,2", 0));
    }

    #[test]
    fn other_csv_columns_go_into_the_notes_and_bookkeeping_is_left_out() {
        let lastpass = read_text("url,username,password,totp,extra,name,grouping,fav,Security question\nhttps://lp.example,me,pw,JBSW Y3DP EHPK 3PXP,x,LP,Shared/Bank,1,First pet\n").unwrap();
        assert_eq!((lastpass[0].tags.as_str(), lastpass[0].favorite, lastpass[0].code.is_some()), ("Imported: Shared/Bank", true, true));
        assert_eq!(lastpass[0].notes, "x\n\nImported fields:\nSecurity question: First pet");
        let keepassxc = read_text("\"Group\",\"Title\",\"Username\",\"Password\",\"URL\",\"Notes\",\"TOTP\",\"Icon\",\"Last Modified\",\"Created\"\n\
            \"Root/Work, old\",\"Mail\",\"me\",\"pw\",\"https://mail.example\",\"\",\"otpauth://totp/Mail:me?secret=JBSWY3DPEHPK3PXP&period=60\",\"0\",\"2026-01-01\",\"2025-01-01\"\n").unwrap();
        assert_eq!((keepassxc[0].tags.as_str(), keepassxc[0].notes.as_str()), ("Imported: Root/Work  old", ""), "commas separate tags");
        assert_eq!(keepassxc[0].code.as_ref().map(|code| code.period), Some(60));
        // Proton Pass has Chrome's columns, so its username column is used; its email goes into the notes.
        let proton = format!("type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\n\
            login,Shop,https://shop.example,me@example.com,shopper,pw,,otpauth://totp/Shop:shopper?secret={KEY},1700000000,1700000001,Personal\n");
        let logins = read_text(&proton).unwrap();
        assert_eq!((logins[0].username.as_str(), logins[0].notes.as_str(), logins[0].tags.as_str()), ("shopper", "Imported fields:\nemail: me@example.com", "Imported: Personal"));
        assert!(logins[0].code.is_some());
        let firefox = read_text("url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged\nhttps://f.example,a,pw,,https://f.example,{x},1,1,1\n").unwrap();
        assert_eq!(firefox[0].notes, "", "Firefox's bookkeeping columns are left out");
        let typed = read_text("url,username,password,type\nhttps://a.example,me,pw,login\nhttps://b.example,me,pw,wifi\n").unwrap();
        assert_eq!((typed[0].notes.as_str(), typed[1].notes.as_str()), ("", "Imported fields:\ntype: wifi"));
        // Proton Pass notes and cards have no password: they are counted by kind, not as logins.
        let export = read_csv(&format!("{proton}note,Memo,,,,,text,,1,1,Personal\ncreditCard,Visa,,,,,,,1,1,Personal\nlogin,Bare,https://b.example,,me,,,,1,1,\n"), None).unwrap();
        let counts = &export.not_imported;
        assert_eq!((export.logins.len(), counts.notes, counts.other, counts.without_password), (1, 1, 1, 1));
    }

    #[test]
    fn linked_websites_are_exact_https_origins_up_to_a_limit() {
        let mut websites = Vec::new();
        let mut lines = Vec::new();
        let others = ["https://Login.Example.com/a", "https://example.com/other", "https://login.example.com/b", "http://plain.example", "example.org", "https://user@x.example"]
            .map(str::to_owned).to_vec();
        sort_websites("https://example.com/sign-in", others, &mut websites, &mut lines);
        assert_eq!(websites, ["https://login.example.com"], "the login's own origin and repeats are left out");
        assert_eq!(lines, ["Website: http://plain.example", "Website: example.org", "Website: https://user@x.example"]);
        let many: Vec<String> = (0..MAX_LINKED_WEBSITES + 2).map(|index| format!("https://s{index}.example")).collect();
        let (mut websites, mut lines) = (Vec::new(), Vec::new());
        sort_websites("", many, &mut websites, &mut lines);
        assert_eq!((websites.len(), lines.len()), (MAX_LINKED_WEBSITES, 2));
    }

    #[test]
    fn bitwarden_json_keeps_codes_folders_cards_and_counts_the_rest() {
        let json = format!(r#"{{"encrypted": false,
            "folders": [{{"id": "f1", "name": "Work"}}, {{"id": "f2", "name": " "}}],
            "collections": [{{"id": "c1", "name": "Family, shared"}}],
            "items": [
              {{"type": 1, "name": "Site", "notes": null, "favorite": true, "folderId": "f1", "collectionIds": ["c1", "nope"],
                "fields": [{{"name": "PIN", "value": "1234", "type": 1}}, {{"name": "Remember", "value": "true", "type": 2}}, {{"name": "Linked", "value": null, "type": 3, "linkedId": 100}}],
                "login": {{"username": "me", "password": "pw", "totp": "otpauth://totp/Site:me?secret={KEY}&issuer=Site&algorithm=SHA256",
                  "uris": [{{"uri": "https://site.example"}}, {{"uri": "https://www.site.example/login"}}, {{"uri": "androidapp://com.site"}}],
                  "fido2Credentials": [{{"credentialId": "x"}}]}}}},
              {{"type": 1, "name": "Steam", "login": {{"username": "me", "password": "pw2", "totp": "steam://{KEY}", "uris": null}}}},
              {{"type": 1, "name": "Code only", "folderId": "f2", "login": {{"username": "me", "password": null, "totp": "{KEY}"}}}},
              {{"type": 1, "name": "Empty", "login": {{"username": "me", "password": ""}}}},
              {{"type": 3, "name": "Travel", "favorite": true, "folderId": "f1", "notes": "Lounge access",
                "card": {{"cardholderName": "Sam Doe", "brand": "Amex", "number": "3782 822463 10005", "expMonth": "8", "expYear": "2029", "code": "1234"}}}},
              {{"type": 3, "name": "", "card": {{"cardholderName": null, "brand": null, "number": "4111111111111111", "expMonth": "13", "expYear": "29", "code": null}}}},
              {{"type": 3, "name": "No number", "card": {{"number": ""}}}},
              {{"type": 2, "name": "Note", "secureNote": {{"type": 0}}}},
              {{"type": 4, "name": "Me", "identity": {{}}}},
              {{"type": 5, "name": "Key", "sshKey": {{}}}}
            ]}}"#);
        let export = read_export(&json, None).unwrap();
        assert_eq!(export.logins.len(), 2);
        let site = &export.logins[0];
        assert_eq!((site.tags.as_str(), site.favorite, site.url.as_str()), ("Imported: Work, Imported: Family  shared", true, "https://site.example"));
        assert_eq!(site.websites, ["https://www.site.example"]);
        assert_eq!(site.code.as_ref().map(|code| (code.secret.as_str(), code.algorithm.as_str())), Some((KEY, "SHA256")));
        assert_eq!(site.notes, "Imported fields:\nWebsite: androidapp://com.site\nPIN: 1234\nRemember: true");
        let steam = &export.logins[1];
        assert_eq!((steam.code.is_none(), steam.unusable_code, steam.notes.as_str()), (true, true, format!("Imported fields:\nTOTP: steam://{KEY}").as_str()));
        assert_eq!(export.codes.iter().map(|code| (code.title.as_str(), code.tags.as_str())).collect::<Vec<_>>(), [("Code only", "")]);
        assert_eq!(export.cards.len(), 2);
        let travel = &export.cards[0];
        assert_eq!((travel.number.as_str(), travel.holder.as_str(), travel.expiry.as_str(), travel.security_code.as_str(), travel.network.as_str()),
            ("378282246310005", "Sam Doe", "08/29", "1234", "American Express"));
        assert_eq!((travel.tags.as_str(), travel.favorite, travel.notes.as_str()), ("Imported: Work", true, "Lounge access"));
        assert_eq!(travel.label(), "American Express •••• 0005 · 08/29");
        let unnamed = &export.cards[1];
        assert_eq!((unnamed.title.as_str(), unnamed.expiry.as_str(), unnamed.notes.as_str()), ("Visa •••• 1111", "", "Imported fields:\nExpiry: 13/29"));
        assert_eq!(export.not_imported, NotImported { notes: 1, identities: 1, other: 1, without_password: 1, passkeys: 1, cards_without_number: 1 });
        let cards_only = read_export(r#"{"items": [{"type": 3, "name": "C", "card": {"number": "4111111111111111"}}]}"#, None).unwrap();
        assert_eq!((cards_only.logins.len(), cards_only.cards.len()), (0, 1), "a file of cards alone is fine");
        assert_eq!(read_export(r#"{"items": [{"type": 2, "name": "Note"}]}"#, None), Err(ImportError::Unreadable));
    }

    fn card(number: &str, expiry: &str) -> ImportedCard {
        ImportedCard { title: "Card".into(), number: number.into(), holder: String::new(), expiry: expiry.into(), security_code: String::new(),
            network: "Visa".into(), notes: String::new(), tags: String::new(), favorite: false }
    }

    #[test]
    fn cards_match_by_number_and_expiry_and_show_only_the_last_four_digits() {
        let unique = deduplicate_cards(vec![card("4111111111111111", "08/29"), card("4111111111111111", "09/30"), card("4111111111111111", "08/29")]);
        assert_eq!(unique.iter().map(|card| card.expiry.as_str()).collect::<Vec<_>>(), ["08/29", "09/30"]);
        let saved = SavedCard::from_entry(&serde_json::json!({"id": "c1", "type": "CARD", "primaryValue": "4111 1111 1111 1111", "tertiaryValue": "8/2029", "updatedAt": 3})).unwrap();
        assert_eq!((saved.number.as_str(), saved.expiry.as_str()), ("4111111111111111", "08/29"));
        let export = Export { cards: unique, ..Default::default() };
        let review = super::review(0, &export, &[], &[saved], &[]);
        assert_eq!(review.cards.iter().map(|item| (item.label.as_str(), item.status)).collect::<Vec<_>>(),
            [("Visa •••• 1111 · 08/29", CardStatus::AlreadySaved), ("Visa •••• 1111 · 09/30", CardStatus::New)]);
        assert_eq!((review.new_cards, review.cards_already_saved), (1, 1));
        let value = serde_json::to_string(&review).unwrap();
        assert!(!value.contains("4111111111111111") && !value.contains("411111"), "the review never holds a card number");
        assert!(SavedCard::from_entry(&serde_json::json!({"id": "p", "type": "PASSWORD"})).is_none());
    }

    #[test]
    fn the_review_counts_each_kind_and_the_token_covers_them() {
        let mut coded = login("https://a.example", "me", "pw");
        coded.code = Some(Code { secret: KEY.into(), algorithm: "SHA1".into(), digits: 6, period: 30 });
        coded.tags = "Imported: Work".into();
        coded.favorite = true;
        coded.websites = vec!["https://login.a.example".into()];
        let mut saved_one = login("https://b.example", "me", "pw");
        saved_one.code = Some(Code { secret: "GEZDGNBVGY3TQOJQ".into(), algorithm: "SHA1".into(), digits: 6, period: 30 });
        (saved_one.tags, saved_one.favorite, saved_one.websites) = ("Imported: Old".into(), true, vec!["https://login.b.example".into()]);
        let mut unusable = login("https://c.example", "me", "pw");
        unusable.unusable_code = true;
        let mut travel = card("4111111111111111", "08/29");
        travel.tags = "Imported: Travel".into();
        let export = Export {
            logins: vec![coded.clone(), saved_one.clone(), unusable],
            cards: vec![travel],
            codes: vec![ImportedCode { title: "Mail".into(), account: "me".into(), code: Code { secret: "MFRGGZDFMZTWQ2LK".into(), algorithm: "SHA1".into(), digits: 6, period: 30 }, tags: "Imported: Work".into() }],
            not_imported: NotImported { notes: 2, ..Default::default() },
        };
        let vault = [saved("s1", "https://b.example", "me", "pw")];
        let review = super::review(3, &export, &vault, &[], &[]);
        assert_eq!((review.new, review.already_saved, review.codes, review.codes_for_saved_logins, review.codes_on_their_own, review.codes_in_notes), (2, 1, 3, 1, 1, 1));
        assert_eq!((review.folders, review.favorites, review.linked_websites, review.new_cards, review.not_imported.notes), (2, 1, 1, 1, 2));
        assert_eq!((review.items[0].code, review.items[0].websites.as_slice()), (true, &["login.a.example".to_owned()][..]));
        assert_eq!((review.items[1].code, review.items[1].websites.len()), (true, 0), "a saved login gets only the code");
        let token = review.token.clone();
        let changed = |edit: &dyn Fn(&mut Export)| {
            let mut copy = export.clone();
            edit(&mut copy);
            super::plan(&copy, &vault, &[]).token
        };
        assert_eq!(changed(&|_| {}), token);
        assert_ne!(changed(&|export| export.logins[0].tags.clear()), token);
        assert_ne!(changed(&|export| export.logins[0].code = None), token);
        assert_ne!(changed(&|export| export.logins[0].websites.clear()), token);
        assert_ne!(changed(&|export| export.cards[0].security_code = "999".into()), token);
        assert_ne!(changed(&|export| export.codes.clear()), token);
        // A saved login that already has a code keeps it.
        let mut linked = saved("s1", "https://b.example", "me", "pw");
        linked.linked_code = "code".into();
        let again = super::review(3, &export, &[linked], &[], &[]);
        assert_eq!((again.codes_for_saved_logins, again.items[1].code), (0, false));
        // Cards already saved add nothing: not their tags, nor a favorite.
        let mut starred = export.clone();
        starred.cards[0].favorite = true;
        let saved_card = SavedCard { id: "c1".into(), number: Zeroizing::new("4111111111111111".into()), expiry: "08/29".into(), updated_at: 0 };
        let review = super::review(3, &starred, &vault, &[saved_card], &[]);
        assert_eq!((review.folders, review.favorites, review.new_cards, review.cards_already_saved), (1, 1, 0, 1));
    }

    #[test]
    fn the_import_saves_linked_codes_tags_websites_and_cards() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let directory = std::env::temp_dir().join(format!("nuvori-import-everything-{}-{unique}", std::process::id()));
        let mut vault = crate::vault::VaultStore::new(&directory).create("synthetic-test-password").unwrap();
        let existing_code = vault.save_entry(serde_json::json!({"type": "AUTHENTICATOR", "title": "Old", "secondaryValue": "gezd gnbv gy3t qojq"})).unwrap();
        let saved_login = vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Saved", "primaryValue": "me", "secondaryValue": "pw",
            "tertiaryValue": "https://saved.example", "notes": "mine"})).unwrap();
        let csv = format!("folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
            Work,1,login,New,,,0,\"https://new.example,https://login.new.example\",me,pw,{KEY}\n\
            ,,login,Reuses,,,0,https://reuse.example,me,pw,GEZDGNBVGY3TQOJQ\n\
            ,,login,Saved,,,0,https://saved.example,me,pw,MFRGGZDFMZTWQ2LK\n\
            ,,login,Unticked,,,0,https://unticked.example,me,pw,NBSWY3DPEB3W64TMMQ\n\
            ,,login,Only code,,,0,,me,,{KEY}\n");
        let (rows, mut export) = open(csv.as_bytes(), None).unwrap();
        export.cards = vec![card("4111111111111111", "08/29"), card("5555555555554444", "")];
        let review = review_in(&vault, rows, &export).unwrap();
        assert_eq!((review.codes, review.codes_for_saved_logins, review.codes_on_their_own), (4, 1, 0), "the code of its own is the new login's code");
        let choices = Choices { token: review.token.clone(), skip_new: vec![3], skip_cards: vec![1], ..Default::default() };
        let summary = save(&mut vault, rows, &export, &choices).unwrap();
        assert_eq!((summary.added, summary.skipped_exact, summary.codes, summary.codes_skipped, summary.cards), (2, 1, 3, 0, 1));
        let entries = vault.list_entries().unwrap();
        let find = |title: &str| entries.iter().find(|entry| entry["title"] == title && entry["type"] == "PASSWORD").unwrap();
        let new = find("New");
        assert_eq!((new["tags"].as_str(), new["favorite"].as_bool(), new["autofillOrigins"].as_str()), (Some("Imported: Work"), Some(true), Some("https://login.new.example")));
        let code = entries.iter().find(|entry| entry["id"] == new["linkedAuthenticatorId"]).unwrap();
        assert_eq!((code["type"].as_str(), code["title"].as_str(), code["primaryValue"].as_str(), code["secondaryValue"].as_str(), code["tags"].as_str()),
            (Some("AUTHENTICATOR"), Some("New"), Some("me"), Some(KEY), Some("Imported: Work")));
        assert_eq!(find("Reuses")["linkedAuthenticatorId"], existing_code["id"], "a code already saved is linked, not saved twice");
        let saved_now = entries.iter().find(|entry| entry["id"] == saved_login["id"]).unwrap();
        assert_eq!((saved_now["notes"].as_str(), saved_now["linkedAuthenticatorId"].as_str().is_some_and(|id| !id.is_empty())), (Some("mine"), true),
            "a saved login without a code gets the imported one, and nothing else changes");
        assert!(!entries.iter().any(|entry| entry["title"] == "Unticked"));
        assert_eq!(entries.iter().filter(|entry| entry["type"] == "AUTHENTICATOR").count(), 3, "the old code, New's code and Saved's code; Only code repeats New's");
        let saved_card = entries.iter().find(|entry| entry["type"] == "CARD").unwrap();
        assert_eq!((saved_card["primaryValue"].as_str(), saved_card["tertiaryValue"].as_str(), saved_card["network"].as_str()), (Some("4111111111111111"), Some("08/29"), Some("Visa")));
        assert_eq!(entries.iter().filter(|entry| entry["type"] == "CARD").count(), 1, "the unticked card isn't saved");
        // The same file again: nothing new, and the card is already saved.
        let again = review_in(&vault, rows, &export).unwrap();
        assert_eq!((again.new, again.codes, again.codes_for_saved_logins, again.cards_already_saved), (1, 1, 0, 1),
            "only the unticked login, with its code, is still new");
        assert!(matches!(save(&mut vault, rows, &export, &choices), Err(crate::vault::VaultError::ImportChanged)), "an old review is refused");
        drop(vault);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn previews_serialize_for_the_dialog() {
        let mapping = Preview::Mapping { columns: vec![ColumnPreview { header: "site".into(), sample_shape: "••••".into() }], suggested: ColumnMapping::default() };
        assert_eq!(serde_json::to_value(&mapping).unwrap(), serde_json::json!({"kind": "mapping",
            "columns": [{"header": "site", "sampleShape": "••••"}], "suggested": {"title": null, "website": null, "username": null, "password": null, "notes": null}}));
        let review = Preview::Review(review(1, &[login("https://a.example", "me", "pw")], &[]));
        let value = serde_json::to_value(&review).unwrap();
        assert_eq!((value["kind"].as_str(), value["new"].as_u64(), value["items"][0]["status"].as_str()), (Some("review"), Some(1), Some("new")));
        let choices: Choices = serde_json::from_value(serde_json::json!({"token": "t", "useImported": [2]})).unwrap();
        assert_eq!((choices.skip_new.len(), choices.use_imported.as_slice()), (0, &[2][..]));
    }
}
