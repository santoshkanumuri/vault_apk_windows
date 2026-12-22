//! Covers in lists (LOOK-1, ESS-5): the photo the owner chose as a note's, contact details' or
//! security question's cover stands in for its letter tile in lists and search. The webview makes a
//! small picture of each cover once (a canvas), and this module keeps it in `local_photo_thumbs`,
//! inside the vault's encrypted database like the photos themselves. Device-local: never synced,
//! never in a backup. A trigger drops a picture when its photo's image changes or the photo goes, so
//! a rotated or cropped photo (here or from the phone) is drawn again.
//!
//! Only covers the owner chose show. Nuvori for Windows up to 2.5.6 made an item's first photo its
//! cover by itself (and that mark synced to the phone), so a cover from before this version may never
//! have been chosen: an ID scan in a note would turn up in the Notes list. So a cover shows in lists
//! only when its photo was added after this PC first ran this version (`local_cover_since`), or when
//! the owner chose it on this PC since then (`local_cover_chosen`: Set as cover, or Show in lists for
//! an older cover). Both are device-local. Nuvori for Android follows the same rule
//! (`photos/CoverRules.kt`).

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::vault::VaultError;

/// The largest picture kept, decoded. A 112 px JPEG is a few KB.
pub const MAX_THUMB_BYTES: usize = 64 * 1024;

/// The item types whose cover may show. Logins keep their logos, cards their faces, codes their icons.
const COVER_ENTRY_TYPES: &str = "'AUTOFILL', 'QUESTION'";

pub(crate) fn initialize(connection: &Connection) -> Result<(), VaultError> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_photo_thumbs (
            photo_id TEXT NOT NULL PRIMARY KEY,
            mime_type TEXT NOT NULL,
            data BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_cover_since (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            since INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_cover_chosen (photo_id TEXT NOT NULL PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS local_photo_thumbs_image_changed
            AFTER UPDATE OF data ON local_entry_photos
            BEGIN DELETE FROM local_photo_thumbs WHERE photo_id = OLD.id; END;
        CREATE TRIGGER IF NOT EXISTS local_photo_thumbs_photo_deleted
            AFTER DELETE ON local_entry_photos
            BEGIN
                DELETE FROM local_photo_thumbs WHERE photo_id = OLD.id;
                DELETE FROM local_cover_chosen WHERE photo_id = OLD.id;
            END;",
    )?;
    // The first time this version opens the vault on this PC: older covers wait to be chosen again.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| VaultError::Clock)?
        .as_millis() as i64;
    connection.execute("INSERT OR IGNORE INTO local_cover_since (id, since) VALUES (1, ?1)", [now])?;
    Ok(())
}

/// The SQL test, on a photo row `alias`, that its cover mark may show in lists on this PC: added after
/// this PC first ran this version, or chosen here since.
pub(crate) fn listed_sql(alias: &str) -> String {
    format!(
        "({alias}.added_at >= COALESCE((SELECT since FROM local_cover_since WHERE id = 1), 0)
          OR {alias}.id IN (SELECT photo_id FROM local_cover_chosen))"
    )
}

/// The owner chose photo `photo_id` as a cover on this PC (Set as cover, or Show in lists).
pub(crate) fn mark_chosen(connection: &Connection, photo_id: &str) -> Result<(), VaultError> {
    connection.execute("INSERT OR IGNORE INTO local_cover_chosen (photo_id) VALUES (?1)", [photo_id])?;
    Ok(())
}

/// Show in lists: an item's cover from before this version, chosen again on this PC. Nothing syncs.
pub fn show_in_lists(connection: &Connection, photo_id: &str) -> Result<(), VaultError> {
    let cover: Option<bool> = connection
        .query_row("SELECT is_cover FROM local_entry_photos WHERE id = ?1", [photo_id], |row| row.get(0))
        .optional()?;
    match cover {
        Some(true) => mark_chosen(connection, photo_id),
        Some(false) => Err(VaultError::InvalidPhoto),
        None => Err(VaultError::PhotoNotFound),
    }
}

/// One item's cover: its picture when one was made, else `None` (the webview makes it).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverThumb {
    pub entry_id: String,
    pub photo_id: String,
    pub thumb: Option<String>,
}

/// The cover photo itself, to make its picture from; `size` must come back with the picture.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverSource {
    pub data_url: String,
    pub size: i64,
}

fn shows_covers(alias: &str) -> String {
    format!(
        "({alias}.entry_id IN (SELECT id FROM local_notes)
          OR {alias}.entry_id IN (SELECT id FROM local_entries WHERE type IN ({COVER_ENTRY_TYPES})))"
    )
}

fn eligible_cover(alias: &str) -> String {
    format!("{alias}.is_cover = 1 AND {} AND {}", listed_sql(alias), shows_covers(alias))
}

/// The SQL test, on a photo row `alias`, that it is a cover lists could show but don't yet: one from
/// before this version, not chosen on this PC since (the photo viewer offers Show in lists).
pub(crate) fn waits_sql(alias: &str) -> String {
    format!("({alias}.is_cover = 1 AND NOT {} AND {})", listed_sql(alias), shows_covers(alias))
}

fn data_url(mime_type: &str, data: &[u8]) -> String {
    format!("data:{mime_type};base64,{}", base64::engine::general_purpose::STANDARD.encode(data))
}

/// Every cover that may show, with its picture when there is one. Pictures of photos that are no
/// longer such a cover are dropped, so the vault keeps pictures of shown covers only.
pub fn list(connection: &Connection) -> Result<Vec<CoverThumb>, VaultError> {
    connection.execute(
        &format!("DELETE FROM local_photo_thumbs WHERE photo_id NOT IN (SELECT p.id FROM local_entry_photos p WHERE {})", eligible_cover("p")),
        [],
    )?;
    let mut statement = connection.prepare(&format!(
        "SELECT p.entry_id, p.id, t.mime_type, t.data FROM local_entry_photos p
         LEFT JOIN local_photo_thumbs t ON t.photo_id = p.id
         WHERE {} ORDER BY p.entry_id",
        eligible_cover("p")
    ))?;
    let rows = statement.query_map([], |row| {
        let mime: Option<String> = row.get(2)?;
        let data: Option<Vec<u8>> = row.get(3)?;
        Ok(CoverThumb {
            entry_id: row.get(0)?,
            photo_id: row.get(1)?,
            thumb: mime.zip(data).map(|(mime, data)| data_url(&mime, &data)),
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// The image of cover `photo_id`, or `None` when it isn't a cover that may show.
pub fn source(connection: &Connection, photo_id: &str) -> Result<Option<CoverSource>, VaultError> {
    Ok(connection
        .query_row(
            &format!("SELECT p.mime_type, p.data FROM local_entry_photos p WHERE p.id = ?1 AND {}", eligible_cover("p")),
            [photo_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
        )
        .optional()?
        .map(|(mime, data)| CoverSource { size: data.len() as i64, data_url: data_url(&mime, &data) }))
}

/// Keeps the picture made from cover `photo_id` when its image still is the one read (`size`).
/// Returns whether it was kept. Only PNG, JPEG or WebP data URLs of at most [MAX_THUMB_BYTES].
pub fn save(connection: &Connection, photo_id: &str, size: i64, thumb: &str) -> Result<bool, VaultError> {
    let (mime, encoded) = thumb
        .strip_prefix("data:")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or(VaultError::InvalidEntry)?;
    if !matches!(mime, "image/png" | "image/jpeg" | "image/webp") || encoded.len() > MAX_THUMB_BYTES * 4 / 3 + 4 {
        return Err(VaultError::InvalidEntry);
    }
    let data = base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_| VaultError::InvalidEntry)?;
    if data.is_empty() || data.len() > MAX_THUMB_BYTES {
        return Err(VaultError::InvalidEntry);
    }
    let current: Option<i64> = connection
        .query_row(
            &format!("SELECT length(p.data) FROM local_entry_photos p WHERE p.id = ?1 AND {}", eligible_cover("p")),
            [photo_id],
            |row| row.get(0),
        )
        .optional()?;
    // The photo changed (or stopped being a cover) since its image was read: the next list makes it again.
    if current != Some(size) {
        return Ok(false);
    }
    connection.execute(
        "INSERT INTO local_photo_thumbs (photo_id, mime_type, data) VALUES (?1, ?2, ?3)
         ON CONFLICT(photo_id) DO UPDATE SET mime_type = excluded.mime_type, data = excluded.data",
        params![photo_id, mime, data],
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE local_notes (id TEXT PRIMARY KEY, title TEXT, body TEXT, created_at INTEGER, updated_at INTEGER);
                 CREATE TABLE local_entries (id TEXT PRIMARY KEY, type TEXT, data_json TEXT);
                 CREATE TABLE local_entry_photos (id TEXT PRIMARY KEY, entry_id TEXT NOT NULL, mime_type TEXT NOT NULL,
                     data BLOB NOT NULL, is_cover INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0);
                 INSERT INTO local_notes (id) VALUES ('note');
                 INSERT INTO local_entries (id, type) VALUES ('login', 'PASSWORD'), ('question', 'QUESTION'), ('card', 'CARD');
                 INSERT INTO local_entry_photos (id, entry_id, mime_type, data, is_cover, added_at) VALUES
                     ('note-cover', 'note', 'image/png', x'0102', 1, 9000000000000),
                     ('note-other', 'note', 'image/png', x'03', 0, 9000000000000),
                     ('login-cover', 'login', 'image/png', x'04', 1, 9000000000000),
                     ('card-cover', 'card', 'image/png', x'05', 1, 9000000000000),
                     ('question-first', 'question', 'image/png', x'06', 0, 9000000000000);",
            )
            .unwrap();
        initialize(&connection).unwrap();
        connection
    }

    const PICTURE: &str = "data:image/jpeg;base64,AAEC";

    #[test]
    fn only_chosen_covers_of_notes_details_and_questions_are_listed() {
        let connection = database();
        // Logins keep logos, cards faces; a photo that isn't the chosen cover never shows.
        assert_eq!(list(&connection).unwrap(), vec![CoverThumb { entry_id: "note".into(), photo_id: "note-cover".into(), thumb: None }]);
        assert!(source(&connection, "login-cover").unwrap().is_none());
        assert!(source(&connection, "note-other").unwrap().is_none());
        assert_eq!(source(&connection, "note-cover").unwrap().map(|found| found.size), Some(2));
    }

    #[test]
    fn a_cover_from_before_this_version_waits_until_it_is_chosen_again() {
        let connection = database();
        // An older build made a passport scan the cover by itself (or someone chose it then: no way to tell).
        connection
            .execute_batch(
                "INSERT INTO local_notes (id) VALUES ('passport');
                 INSERT INTO local_entry_photos (id, entry_id, mime_type, data, is_cover, added_at) VALUES
                     ('scan', 'passport', 'image/png', x'0909', 1, 5),
                     ('unknown-date', 'passport', 'image/png', x'0a', 0, 0);",
            )
            .unwrap();
        let listed = |connection: &Connection| list(connection).unwrap().into_iter().map(|cover| cover.photo_id).collect::<Vec<_>>();
        let waiting = |connection: &Connection| -> Vec<String> {
            connection
                .prepare(&format!("SELECT p.id FROM local_entry_photos p WHERE {} ORDER BY p.id", waits_sql("p")))
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        assert_eq!(listed(&connection), vec!["note-cover"]);
        // Only the note's old cover waits: a login's or a card's never shows in lists at all.
        connection.execute("UPDATE local_entry_photos SET added_at = 5 WHERE id = 'login-cover'", []).unwrap();
        assert_eq!(waiting(&connection), vec!["scan"]);
        assert!(source(&connection, "scan").unwrap().is_none());
        assert!(!save(&connection, "scan", 2, PICTURE).unwrap());
        // Opening the vault again keeps the first date.
        initialize(&connection).unwrap();
        assert_eq!(listed(&connection), vec!["note-cover"]);
        // Show in lists, on this PC only.
        assert!(matches!(show_in_lists(&connection, "unknown-date"), Err(VaultError::InvalidPhoto)));
        assert!(matches!(show_in_lists(&connection, "gone"), Err(VaultError::PhotoNotFound)));
        show_in_lists(&connection, "scan").unwrap();
        assert_eq!(listed(&connection), vec!["note-cover", "scan"]);
        assert!(waiting(&connection).is_empty());
        // A deleted photo leaves no mark behind.
        connection.execute("DELETE FROM local_entry_photos WHERE id = 'scan'", []).unwrap();
        let marks: i64 = connection.query_row("SELECT count(*) FROM local_cover_chosen", [], |row| row.get(0)).unwrap();
        assert_eq!(marks, 0);
    }

    #[test]
    fn a_picture_is_kept_until_its_photo_changes_or_goes() {
        let connection = database();
        assert!(save(&connection, "note-cover", 2, PICTURE).unwrap());
        assert_eq!(list(&connection).unwrap()[0].thumb.as_deref(), Some(PICTURE));
        // Rotated or cropped (a new image under the same id): the picture is made again.
        connection.execute("UPDATE local_entry_photos SET data = x'0708' WHERE id = 'note-cover'", []).unwrap();
        assert_eq!(list(&connection).unwrap()[0].thumb, None);
        // A picture made from the old image isn't kept.
        assert!(!save(&connection, "note-cover", 1, PICTURE).unwrap());
        assert!(save(&connection, "note-cover", 2, PICTURE).unwrap());
        // No longer the cover: its picture goes at the next list.
        connection.execute("UPDATE local_entry_photos SET is_cover = 0 WHERE id = 'note-cover'", []).unwrap();
        assert!(list(&connection).unwrap().is_empty());
        let left: i64 = connection.query_row("SELECT count(*) FROM local_photo_thumbs", [], |row| row.get(0)).unwrap();
        assert_eq!(left, 0);
        connection.execute("UPDATE local_entry_photos SET is_cover = 1 WHERE id = 'note-cover'", []).unwrap();
        assert!(save(&connection, "note-cover", 2, PICTURE).unwrap());
        connection.execute("DELETE FROM local_entry_photos WHERE id = 'note-cover'", []).unwrap();
        let left: i64 = connection.query_row("SELECT count(*) FROM local_photo_thumbs", [], |row| row.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn only_small_pictures_of_covers_are_kept() {
        let connection = database();
        assert!(matches!(save(&connection, "note-cover", 2, "data:text/html;base64,AAEC"), Err(VaultError::InvalidEntry)));
        assert!(matches!(save(&connection, "note-cover", 2, "not a data url"), Err(VaultError::InvalidEntry)));
        let large = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(vec![0u8; MAX_THUMB_BYTES + 1]));
        assert!(matches!(save(&connection, "note-cover", 2, &large), Err(VaultError::InvalidEntry)));
        assert!(!save(&connection, "login-cover", 1, PICTURE).unwrap());
    }
}
