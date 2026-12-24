//! Time-based one-time codes (RFC 6238) for browser filling and copying. The setup key never leaves
//! the app; only a code does.

use hmac::{Hmac, Mac};
use zeroize::Zeroize;

const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// The code for `unix_seconds` and the seconds it stays valid, or `None` for a bad setup key or
/// settings outside what the app allows (6 to 8 digits, 1 to 300 second periods).
pub fn code_at(secret: &str, algorithm: &str, digits: u32, period: u64, unix_seconds: u64) -> Option<(String, u64)> {
    if !(6..=8).contains(&digits) || !(1..=300).contains(&period) {
        return None;
    }
    let mut key = decode_base32(secret)?;
    let counter = (unix_seconds / period).to_be_bytes();
    macro_rules! mac {
        ($hash:ty) => {
            <Hmac<$hash> as Mac>::new_from_slice(&key).ok().map(|mut mac| {
                mac.update(&counter);
                mac.finalize().into_bytes().to_vec()
            })
        };
    }
    let digest = match algorithm.to_ascii_uppercase().as_str() {
        "" | "SHA1" => mac!(sha1::Sha1),
        "SHA256" => mac!(sha2::Sha256),
        "SHA512" => mac!(sha2::Sha512),
        _ => None,
    };
    key.zeroize();
    let mut digest = digest?;
    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let binary = u32::from_be_bytes([digest[offset] & 0x7f, digest[offset + 1], digest[offset + 2], digest[offset + 3]]);
    digest.zeroize();
    let value = binary % 10u32.pow(digits);
    Some((format!("{value:0width$}", width = digits as usize), period - unix_seconds % period))
}

/// With less than this left, a copied code would expire before it is pasted, so the next one is copied.
/// The window's own copies follow the same rule (src/lib/totp.ts), and so does Android.
pub const COPY_NEXT_UNDER_MS: u64 = 1_500;

/// True when less than [`COPY_NEXT_UNDER_MS`] is left at `unix_millis` of a `period_millis` code.
fn about_to_expire(period_millis: u64, unix_millis: u64) -> bool {
    period_millis - unix_millis % period_millis < COPY_NEXT_UNDER_MS
}

/// How long a fill at `unix_millis` waits before it makes its code: until the next code starts, when the
/// current one is about to expire, else 0. Many pages send a code the moment it is filled, and a site that only
/// takes the current code refuses the next one sent early, so a fill waits for it. A few milliseconds more, so
/// the clock is past the change. Android fills the same way (watchcommon `CodeToCopy`).
pub fn millis_before_fill(period: u64, unix_millis: u64) -> u64 {
    const AFTER_CHANGE_MS: u64 = 20;
    if !(1..=300).contains(&period) || !about_to_expire(period * 1_000, unix_millis) {
        return 0;
    }
    period * 1_000 - unix_millis % (period * 1_000) + AFTER_CHANGE_MS
}

/// The code to put on the clipboard at `unix_millis`: the current one, or the next one (`true`) when less
/// than [`COPY_NEXT_UNDER_MS`] is left. The seconds run until the returned code stops being the current one.
pub fn code_to_copy(secret: &str, algorithm: &str, digits: u32, period: u64, unix_millis: u64) -> Option<(String, u64, bool)> {
    let period_millis = period.checked_mul(1_000).filter(|millis| *millis > 0)?;
    let next = about_to_expire(period_millis, unix_millis);
    let now = unix_millis / 1_000;
    let (value, left) = code_at(secret, algorithm, digits, period, if next { now + period } else { now })?;
    Some((value, if next { left + period } else { left }, next))
}

/// RFC 4648 base32 without padding; spaces, dashes and `=` are ignored, case-insensitive.
fn decode_base32(secret: &str) -> Option<Vec<u8>> {
    let mut bits = 0u32;
    let mut buffer = 0u32;
    let mut bytes = Vec::new();
    for char in secret.bytes().filter(|byte| !matches!(byte, b' ' | b'-' | b'=')) {
        let digit = ALPHABET.iter().position(|letter| *letter == char.to_ascii_uppercase())? as u32;
        buffer = ((buffer << 5) | digit) & 0xffff;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buffer >> bits) as u8);
        }
    }
    (!bytes.is_empty()).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 6238 appendix B keys, base32-encoded.
    const SHA1_KEY: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // "12345678901234567890"
    const SHA256_KEY: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
    const SHA512_KEY: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";

    #[test]
    fn matches_rfc_6238_vectors() {
        assert_eq!(code_at(SHA1_KEY, "SHA1", 8, 30, 59).unwrap().0, "94287082");
        assert_eq!(code_at(SHA256_KEY, "SHA256", 8, 30, 59).unwrap().0, "46119246");
        assert_eq!(code_at(SHA512_KEY, "SHA512", 8, 30, 59).unwrap().0, "90693936");
        assert_eq!(code_at(SHA1_KEY, "sha1", 8, 30, 1_111_111_109).unwrap().0, "07081804");
        assert_eq!(code_at(SHA1_KEY, "SHA1", 6, 30, 59).unwrap(), ("287082".to_owned(), 1));
    }

    /// Keys already saved, however they are spelled (Android `SetupKeyTest` reads the same file).
    #[test]
    fn a_saved_key_gives_the_same_code_as_on_android() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../fixtures/setup-key-v1.json")).unwrap();
        for item in vectors["read"].as_array().unwrap() {
            let number = |name: &str| item[name].as_u64().unwrap();
            let code = code_at(item["secret"].as_str().unwrap(), item["algorithm"].as_str().unwrap(),
                number("digits") as u32, number("period"), number("time"));
            assert_eq!(code.map(|(value, _)| value).as_deref(), item["code"].as_str(), "{}", item["name"]);
        }
    }

    /// 1.5 seconds left still copies the current code; anything less copies the next one.
    #[test]
    fn copies_the_next_code_with_less_than_a_second_and_a_half_left() {
        let copied = |digits, period, millis| code_to_copy(SHA1_KEY, "SHA1", digits, period, millis).unwrap();
        let at = |digits, period, seconds| code_at(SHA1_KEY, "SHA1", digits, period, seconds).unwrap().0;
        for period in [15, 30, 60, 90, 300] {
            let change = 1_111_111_200_u64.next_multiple_of(period);
            let (current, next) = (at(6, period, change - 1), at(6, period, change));
            assert_ne!(current, next);
            assert_eq!(copied(6, period, (change - period) * 1_000), (current.clone(), period, false), "a new code");
            assert_eq!(copied(6, period, change * 1_000 - 1_501), (current.clone(), 2, false));
            assert_eq!(copied(6, period, change * 1_000 - 1_500), (current, 2, false), "{period}: exactly 1.5 seconds");
            assert_eq!(copied(6, period, change * 1_000 - 1_499), (next.clone(), period + 2, true), "{period}: just under");
            assert_eq!(copied(6, period, change * 1_000 - 1), (next.clone(), period + 1, true));
            assert_eq!(copied(6, period, change * 1_000), (next, period, false), "the next code is now the current one");
        }
        // The item's own digits and algorithm: RFC 6238's codes for 59 and 1111111109 seconds.
        assert_eq!(copied(8, 30, 29_000).0, "94287082", "the code of 30 to 59 seconds, one second early");
        assert_eq!(code_to_copy(SHA256_KEY, "SHA256", 8, 30, 28_501).unwrap(), ("46119246".to_owned(), 32, true));
        assert_eq!(code_to_copy(SHA512_KEY, "SHA512", 8, 30, 28_501).unwrap(), ("90693936".to_owned(), 32, true));
        assert!(code_to_copy(SHA1_KEY, "SHA1", 6, 0, 0).is_none());
        assert!(code_to_copy(SHA1_KEY, "SHA1", 6, u64::MAX, 0).is_none());
        assert!(code_to_copy("not base32!", "SHA1", 6, 30, 29_000).is_none());
    }

    #[test]
    fn a_fill_waits_for_the_next_code_only_when_a_copy_would_take_it() {
        for period in [15, 30, 60, 90, 300] {
            let change = 1_111_111_200_u64.next_multiple_of(period) * 1_000;
            for left in [period * 1_000, 5_000, 1_501, 1_500] {
                assert_eq!(millis_before_fill(period, change - left), 0, "{period}: {left} ms left");
            }
            for left in [1_499, 700, 1] {
                let filled_at = change - left + millis_before_fill(period, change - left);
                assert!((change..change + 100).contains(&filled_at), "{period}: {left} ms left");
                assert_eq!(millis_before_fill(period, filled_at), 0);
            }
        }
        assert_eq!(millis_before_fill(1, 29_000), 1_020, "a one second code waits once, at most a second");
        assert_eq!(millis_before_fill(0, 29_000), 0);
        assert_eq!(millis_before_fill(u64::MAX, 29_000), 0);
    }

    #[test]
    fn rejects_bad_keys_and_settings() {
        assert!(code_at("not base32!", "SHA1", 6, 30, 0).is_none());
        assert!(code_at("", "SHA1", 6, 30, 0).is_none());
        assert!(code_at(SHA1_KEY, "MD5", 6, 30, 0).is_none());
        assert!(code_at(SHA1_KEY, "SHA1", 5, 30, 0).is_none());
        assert!(code_at(SHA1_KEY, "SHA1", 6, 0, 0).is_none());
        assert_eq!(code_at("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq", "SHA1", 8, 30, 59).unwrap().0, "94287082");
    }
}
