//! Turning on two-step at your desk (CODE-3): add a code from a site's setup QR or link on this PC.
//!
//! - **Paste QR or link** reads the clipboard once: an `otpauth://totp` link, or a picture (a
//!   Win+Shift+S snip). It never writes to the clipboard.
//! - **Read QR on screen** captures the screen into memory on the user's click, only then.
//!   Nuvori's own windows are left out of captures by display affinity (screen_capture.rs).
//!
//! Pictures go to the main window as raw pixels and are read there by the zxing it already bundles
//! (AuthenticatorImport.tsx); they are never saved, and the buffer is dropped once sent. A link is
//! read here with the import's rules ([`authenticator_import::parse_otpauth`], Android's
//! `Totp.parse`), so a pasted link and an imported one are judged alike. Both need the vault
//! unlocked, as the form that asks for them does.

use serde::Serialize;
use zeroize::{Zeroize, Zeroizing};

use crate::authenticator_import;

/// What a picture holds at most: 40 million pixels (two 4K screens side by side is 16.6 million).
pub const MAX_PIXELS: u64 = 40_000_000;

/// The fields of the Add code form a setup link fills. The setup key is wiped when it's dropped.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupFields {
    pub issuer: String,
    pub account: String,
    pub secret: String,
    pub algorithm: String,
    pub digits: u32,
    pub period: u32,
}

impl Drop for SetupFields {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

/// A standard `otpauth://totp` setup link as the form's fields, or `None` when it isn't one Nuvori
/// can use (HOTP, Steam, a transfer QR, a bad key or settings).
pub fn parse_link(link: &str) -> Option<SetupFields> {
    let setup = authenticator_import::parse_otpauth(link)?;
    // Android's acceptQr: a link without an issuer names the code by its account.
    let issuer = if setup.issuer.trim().is_empty() { setup.account.clone() } else { setup.issuer.clone() };
    Some(SetupFields {
        issuer,
        account: setup.account.clone(),
        secret: setup.secret.as_str().to_owned(),
        algorithm: setup.algorithm.clone(),
        digits: setup.digits,
        period: setup.period,
    })
}

/// True for clipboard text worth handing to the form: a setup link and nothing else, so other
/// copied text (a password copied earlier) never leaves the clipboard.
pub fn is_setup_link(text: &str) -> bool {
    let value = text.trim();
    value.len() <= 4096 && value.get(..15).is_some_and(|start| start.eq_ignore_ascii_case("otpauth://totp/"))
}

/// What the clipboard gave, as the main window reads it: an empty body for nothing usable, `1`
/// and UTF-8 for a setup link, `2` and [`picture_bytes`] for a picture.
pub fn clipboard_bytes(found: Option<Clipboard>) -> Vec<u8> {
    match found {
        None => Vec::new(),
        Some(Clipboard::Link(text)) => std::iter::once(1u8).chain(text.as_bytes().iter().copied()).collect(),
        Some(Clipboard::Picture(width, height, rgba)) => {
            let rgba = Zeroizing::new(rgba);
            let mut out = Vec::with_capacity(9 + rgba.len());
            out.push(2u8);
            out.extend_from_slice(&picture_bytes(width, height, &[]));
            out.extend_from_slice(&rgba);
            out
        }
    }
}

/// A picture as the main window reads it: width and height (little-endian u32), then RGBA rows
/// from the top.
pub fn picture_bytes(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + rgba.len());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(rgba);
    out
}

pub enum Clipboard {
    Link(Zeroizing<String>),
    Picture(u32, u32, Vec<u8>),
}

/// A packed device-independent bitmap (`CF_DIB`: a BITMAPINFOHEADER or later header, any masks
/// or palette, then the pixels) as RGBA rows from the top. 24 and 32 bits per pixel, uncompressed
/// or with the usual masks, as Snipping Tool, browsers and Office put them; anything else is None.
pub fn dib_to_rgba(dib: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let read_u32 = |at: usize| dib.get(at..at + 4).map(|bytes| u32::from_le_bytes(bytes.try_into().unwrap()));
    let read_i32 = |at: usize| read_u32(at).map(|value| value as i32);
    let read_u16 = |at: usize| dib.get(at..at + 2).map(|bytes| u16::from_le_bytes(bytes.try_into().unwrap()));
    let header = read_u32(0)? as usize;
    if header < 40 || header > dib.len() {
        return None;
    }
    let width = read_i32(4)?;
    let raw_height = read_i32(8)?;
    let bits = read_u16(14)?;
    let compression = read_u32(16)?;
    let colors_used = read_u32(32)? as usize;
    if width <= 0 || raw_height == 0 || raw_height == i32::MIN || !matches!(bits, 24 | 32) {
        return None;
    }
    let (width, height) = (width as u32, raw_height.unsigned_abs());
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    // BI_RGB (0) or BI_BITFIELDS (3) with the masks right after a 40-byte header.
    // The masks sit at byte 40: after a BITMAPINFOHEADER (so the pixels move 12 bytes on), or
    // inside a V4 or V5 header.
    let (masks_after_header, masks) = match compression {
        0 => (0, [0x00ff_0000u32, 0x0000_ff00, 0x0000_00ff]),
        3 if bits == 32 => (if header == 40 { 12 } else { 0 }, [read_u32(40)?, read_u32(44)?, read_u32(48)?]),
        _ => return None,
    };
    // An uncompressed picture may still carry an (unused) colour table.
    let palette = if compression == 0 { colors_used.min(256) * 4 } else { 0 };
    let start = header + masks_after_header + palette;
    let stride = (width as usize * usize::from(bits) / 8).div_ceil(4) * 4;
    let needed = stride.checked_mul(height as usize)?;
    let pixels = dib.get(start..start.checked_add(needed)?)?;
    let shift = |mask: u32| if mask == 0 { 0 } else { mask.trailing_zeros() };
    let take = |value: u32, mask: u32| if mask == 0 { 0 } else { ((value & mask) >> shift(mask)) as u8 };
    let mut out = vec![0u8; width as usize * height as usize * 4];
    for row in 0..height as usize {
        // Positive height: rows go from the bottom up.
        let source = if raw_height > 0 { height as usize - 1 - row } else { row };
        let line = &pixels[source * stride..source * stride + stride];
        for x in 0..width as usize {
            let target = (row * width as usize + x) * 4;
            let (r, g, b) = if bits == 24 {
                (line[x * 3 + 2], line[x * 3 + 1], line[x * 3])
            } else {
                let value = u32::from_le_bytes(line[x * 4..x * 4 + 4].try_into().unwrap());
                (take(value, masks[0]), take(value, masks[1]), take(value, masks[2]))
            };
            out[target..target + 4].copy_from_slice(&[r, g, b, 255]);
        }
    }
    Some((width, height, out))
}

#[cfg(windows)]
pub mod platform {
    use std::{thread, time::Duration};

    use windows::Win32::{
        Foundation::HGLOBAL,
        Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
            DeleteObject, GetDC, GetDIBits, HGDIOBJ, ReleaseDC, SRCCOPY, SelectObject,
        },
        System::{
            DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard},
            Memory::{GlobalLock, GlobalSize, GlobalUnlock},
        },
        UI::WindowsAndMessaging::{
            GetSystemMetrics, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        },
    };
    use zeroize::{Zeroize, Zeroizing};

    use super::{Clipboard, MAX_PIXELS, dib_to_rgba, is_setup_link};

    const CF_DIB: u32 = 8;
    const CF_UNICODETEXT: u32 = 13;

    /// Every screen, as RGBA rows from the top. Only the main screen when all of them together
    /// are larger than [`MAX_PIXELS`].
    pub fn capture_screen() -> Result<(u32, u32, Vec<u8>), String> {
        let (mut x, mut y, mut width, mut height) = unsafe {
            (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN))
        };
        if width <= 0 || height <= 0 || (width as u64) * (height as u64) > MAX_PIXELS {
            (x, y, width, height) = unsafe { (0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
        }
        if width <= 0 || height <= 0 || (width as u64) * (height as u64) > MAX_PIXELS {
            return Err("The screen couldn't be read.".to_owned());
        }
        unsafe {
            let screen = GetDC(None);
            if screen.is_invalid() {
                return Err("The screen couldn't be read.".to_owned());
            }
            let memory = CreateCompatibleDC(Some(screen));
            let bitmap = CreateCompatibleBitmap(screen, width, height);
            let previous = SelectObject(memory, HGDIOBJ::from(bitmap));
            let copied = BitBlt(memory, 0, 0, width, height, Some(screen), x, y, SRCCOPY | CAPTUREBLT);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    // Negative: rows from the top.
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut pixels = vec![0u8; width as usize * height as usize * 4];
            let lines = if copied.is_ok() {
                SelectObject(memory, previous);
                GetDIBits(memory, bitmap, 0, height as u32, Some(pixels.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS)
            } else {
                SelectObject(memory, previous);
                0
            };
            let _ = DeleteObject(HGDIOBJ::from(bitmap));
            let _ = DeleteDC(memory);
            ReleaseDC(None, screen);
            if lines != height {
                pixels.zeroize();
                return Err("The screen couldn't be read.".to_owned());
            }
            // GDI gives BGRA; the page wants RGBA, fully opaque.
            for pixel in pixels.chunks_exact_mut(4) {
                pixel.swap(0, 2);
                pixel[3] = 255;
            }
            Ok((width as u32, height as u32, pixels))
        }
    }

    /// Another program may hold the clipboard for a moment.
    fn open() -> Result<(), String> {
        for _ in 0..20 {
            if unsafe { OpenClipboard(None) }.is_ok() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(10));
        }
        Err("The clipboard is busy. Try again.".to_owned())
    }

    /// The bytes of one clipboard format, while the clipboard is open.
    fn read(format: u32) -> Option<Zeroizing<Vec<u8>>> {
        unsafe {
            IsClipboardFormatAvailable(format).ok()?;
            let handle = GetClipboardData(format).ok()?;
            let memory = HGLOBAL(handle.0);
            let size = GlobalSize(memory);
            let start = GlobalLock(memory) as *const u8;
            if start.is_null() || size == 0 {
                return None;
            }
            let bytes = Zeroizing::new(std::slice::from_raw_parts(start, size).to_vec());
            let _ = GlobalUnlock(memory);
            Some(bytes)
        }
    }

    /// The clipboard's setup link or picture, read once. Any other text is left where it is.
    pub fn read_clipboard() -> Result<Option<Clipboard>, String> {
        open()?;
        let found = (|| {
            if let Some(bytes) = read(CF_UNICODETEXT) {
                let units: Zeroizing<Vec<u16>> = Zeroizing::new(bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).take_while(|unit| *unit != 0).collect());
                let text = Zeroizing::new(String::from_utf16_lossy(&units));
                if is_setup_link(&text) {
                    return Some(Clipboard::Link(Zeroizing::new(text.trim().to_owned())));
                }
            }
            let dib = read(CF_DIB)?;
            dib_to_rgba(&dib).map(|(width, height, rgba)| Clipboard::Picture(width, height, rgba))
        })();
        unsafe {
            let _ = CloseClipboard();
        }
        Ok(found)
    }
}

#[cfg(not(windows))]
pub mod platform {
    use super::Clipboard;

    pub fn capture_screen() -> Result<(u32, u32, Vec<u8>), String> {
        Err("Reading the screen works on Windows only.".to_owned())
    }

    pub fn read_clipboard() -> Result<Option<Clipboard>, String> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(width: i32, height: i32, bits: u16, compression: u32) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&40u32.to_le_bytes());
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(&compression.to_le_bytes());
        out.extend_from_slice(&[0u8; 20]);
        out
    }

    #[test]
    fn a_bottom_up_24_bit_picture_reads_top_first_in_rgba() {
        // 2 x 2: bottom row blue, red; top row green, white. Rows pad to 8 bytes.
        let mut dib = header(2, 2, 24, 0);
        dib.extend_from_slice(&[255, 0, 0, 0, 0, 255, 0, 0]);
        dib.extend_from_slice(&[0, 255, 0, 255, 255, 255, 0, 0]);
        let (width, height, rgba) = dib_to_rgba(&dib).unwrap();
        assert_eq!((width, height), (2, 2));
        assert_eq!(rgba, vec![0, 255, 0, 255, 255, 255, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255]);
    }

    #[test]
    fn a_top_down_32_bit_picture_with_masks_reads_as_is() {
        let mut dib = header(1, -2, 32, 3);
        dib.extend_from_slice(&0x00ff_0000u32.to_le_bytes());
        dib.extend_from_slice(&0x0000_ff00u32.to_le_bytes());
        dib.extend_from_slice(&0x0000_00ffu32.to_le_bytes());
        dib.extend_from_slice(&[10, 20, 30, 0]);
        dib.extend_from_slice(&[40, 50, 60, 0]);
        let (_, _, rgba) = dib_to_rgba(&dib).unwrap();
        assert_eq!(rgba, vec![30, 20, 10, 255, 60, 50, 40, 255]);
    }

    #[test]
    fn short_odd_or_huge_pictures_are_refused() {
        assert!(dib_to_rgba(&[]).is_none());
        assert!(dib_to_rgba(&header(2, 2, 24, 0)).is_none(), "no pixels");
        assert!(dib_to_rgba(&header(2, 2, 8, 0)).is_none(), "palette pictures");
        assert!(dib_to_rgba(&header(2, 2, 24, 1)).is_none(), "compressed");
        assert!(dib_to_rgba(&header(100_000, 100_000, 32, 0)).is_none(), "too large");
        assert!(dib_to_rgba(&header(0, 2, 32, 0)).is_none());
    }

    #[test]
    fn only_setup_links_leave_the_clipboard() {
        assert!(is_setup_link("otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub"));
        assert!(is_setup_link("  OTPAUTH://TOTP/x?secret=A "));
        assert!(!is_setup_link("hunter2"));
        assert!(!is_setup_link("otpauth://hotp/x?secret=A&counter=1"));
        assert!(!is_setup_link("otpauth-migration://offline?data=abc"));
    }

    #[test]
    fn a_link_fills_the_form_and_a_bad_one_fills_nothing() {
        let fields = parse_link("otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub").unwrap();
        assert_eq!((fields.issuer.as_str(), fields.account.as_str(), fields.secret.as_str()), ("GitHub", "octocat", "JBSWY3DPEHPK3PXP"));
        assert_eq!((fields.algorithm.as_str(), fields.digits, fields.period), ("SHA1", 6, 30));
        let unnamed = parse_link("otpauth://totp/octocat?secret=JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(unnamed.issuer, "octocat");
        assert!(parse_link("otpauth://hotp/x:y?secret=JBSWY3DPEHPK3PXP&counter=1").is_none());
        assert!(parse_link("otpauth://totp/x:y?secret=notbase32!").is_none());
    }

    #[test]
    fn what_the_window_reads_starts_with_its_kind() {
        assert!(clipboard_bytes(None).is_empty());
        assert_eq!(clipboard_bytes(Some(Clipboard::Link(Zeroizing::new("otpauth://totp/a".to_owned())))), b"\x01otpauth://totp/a".to_vec());
        let picture = clipboard_bytes(Some(Clipboard::Picture(1, 1, vec![1, 2, 3, 255])));
        assert_eq!(picture, vec![2, 1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 3, 255]);
    }
}
