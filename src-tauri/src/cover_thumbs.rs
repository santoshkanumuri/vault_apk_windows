//! Covers in lists (LOOK-1, ESS-5): the photo the owner chose as a note's, contact details' or
//! security question's cover stands in for its letter tile in lists and search. The webview makes a
//! small picture of each cover once (a canvas), and this module keeps it in `local_photo_thumbs`,
//! inside the vault's encrypted database like the photos themselves. Device-local: never synced,
//! never in a backup. A trigger drops a picture when its photo's image changes or the photo goes, so
//! a rotated or cropped photo (here or from the phone) is drawn again.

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
        CREATE TRIGGER IF NOT EXISTS local_photo_thumbs_image_changed
            AFTER UPDATE OF data ON local_entry_photos
            BEGIN DELETE FROM local_photo_thumbs WHERE photo_id = OLD.id; END;
        CREATE TRIGGER IF NOT EXISTS local_photo_thumbs_photo_deleted
            AFTER DELETE ON local_entry_photos
            BEGIN DELETE FROM local_photo_thumbs WHERE photo_id = OLD.id; END;",
    )?;
    Ok(())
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

fn eligible_cover(alias: &str) -> String {
    format!(
        "{alias}.is_cover = 1 AND ({alias}.entry_id IN (SELECT id FROM local_notes)
         OR {alias}.entry_id IN (SELECT id FROM local_entries WHERE type IN ({COVER_ENTRY_TYPES})))"
    )
}

fn data_url(mime_type: &str, data: &[u8]) -> String {
    format!("data:{mime_type};base64,{}", base64::engine::general_purpose::STANDARD.encode(data))
}

/// Every cover that may show, with its picture when there is one.
pub fn list(connection: &Connection) -> Result<Vec<CoverThumb>, VaultError> {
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
                 INSERT INTO local_entry_photos (id, entry_id, mime_type, data, is_cover) VALUES
                     ('note-cover', 'note', 'image/png', x'0102', 1),
                     ('note-other', 'note', 'image/png', x'03', 0),
                     ('login-cover', 'login', 'image/png', x'04', 1),
                     ('card-cover', 'card', 'image/png', x'05', 1),
                     ('question-first', 'question', 'image/png', x'06', 0);",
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
