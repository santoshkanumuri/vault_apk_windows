//! Recovery Kit (SEC-3 part b), the reader half: the key's text form, the kit keys, the seal and
//! the local record (`vault-recovery-v1.bin`). Spec: `shared/recovery-kit/SPEC.md`, sections 1 to
//! 3; shared vectors `fixtures/recovery-kit-v1.json`, which Nuvori for Android's `RecoveryKit.kt`
//! passes too. `.pvault` headers with a recovery slot are read in pvault.rs.
//!
//! A kit is a random 128-bit key R printed as 28 Crockford Base32 symbols: 26 for the key and two
//! check symbols over GF(32) that refuse every changed character and every swap of two. R gives an
//! X25519 key pair; this PC would keep only the public key and the vault key sealed to it, so its
//! files never hold anything that opens later backups.
//!
//! Nothing here is written for users yet: this release only reads, so that the release that makes
//! kits (with its screens and the record writing) finds every updated device able to open what it
//! writes (spec, section 8). Building a record and sealing are here for the tests and for that
//! release.
//!
//! It uses crypto crates only, so it builds and tests on its own: its HKDF-SHA256 and X25519 repeat
//! `epoch_keys::hkdf` and `x25519_public`. Nothing here logs; key material is wiped when dropped.

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use curve25519_dalek::montgomery::MontgomeryPoint;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

/// The record's file in the vault directory, beside `vault-key-v1.json`.
pub const FILE_NAME: &str = "vault-recovery-v1.bin";
/// The recovery key R.
pub const KEY_BYTES: usize = 16;
pub const KIT_ID_BYTES: usize = 5;
pub const RECORD_BYTES: usize = 174;

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DATA_SYMBOLS: usize = 26;
const SYMBOLS: usize = DATA_SYMBOLS + 2;
const GROUP: usize = 4;
/// Longer input is refused before it is read, in code points.
const MAX_INPUT_CHARACTERS: usize = 256;
const MAX_SYMBOLS: usize = 64;
/// x^5 + x^2 + 1.
const GF_POLYNOMIAL: u8 = 0x25;
/// The inverse of 3 in GF(32).
const INVERSE_OF_3: u8 = 28;
/// Skipped while parsing: white space, hyphens and dashes, no-break and zero-width spaces.
const SEPARATORS: [u32; 18] = [
    0x0009, 0x000A, 0x000D, 0x0020, 0x002D, 0x00A0, 0x00AD, 0x2007, 0x200B, 0x2010, 0x2011, 0x2012, 0x2013,
    0x2014, 0x2015, 0x2212, 0x202F, 0xFEFF,
];

const INFO_KIT_PRIVATE: &[u8] = b"nuvori-recovery-x25519-v1";
const LABEL_KIT_ID: &[u8] = b"nuvori-recovery-kit-id-v1";
const AD_LOCAL_PREFIX: &[u8] = b"nuvori-recovery-local-v1";
const INFO_RECORD_MAC: &[u8] = b"nuvori-recovery-record-mac-v1";
const RECORD_MAGIC: &[u8; 4] = b"NVRK";
const RECORD_VERSION: u8 = 1;

const POINT_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
/// E, the nonce and the sealed 32-byte vault key with its tag.
const LOCAL_SLOT_BYTES: usize = POINT_BYTES + NONCE_BYTES + 32 + TAG_BYTES;
/// Magic, version, kit ID, createdAt, kitPublic and the local slot: what the MAC covers.
const RECORD_MAC_START: usize = RECORD_BYTES - 32;

/// Why typed text is not a kit key (spec 1.5). It never holds the text or the character: the
/// screen that shows the error names the character from its own field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParseError {
    InvalidCharacter,
    TooShort,
    TooLong,
    Checksum,
}

impl ParseError {
    /// The word the shared vectors use.
    pub fn word(self) -> &'static str {
        match self {
            Self::InvalidCharacter => "invalid-character",
            Self::TooShort => "too-short",
            Self::TooLong => "too-long",
            Self::Checksum => "checksum",
        }
    }
}

/// Why the record did not open the vault (spec 3.3 and 5.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordError {
    /// Not a record, cut short, or its local slot or MAC doesn't check out.
    Invalid,
    /// A record that a newer Nuvori wrote.
    Unsupported,
    /// The typed kit is not the one the record was made for.
    DifferentKit,
}

impl RecordError {
    /// The word the shared vectors use.
    pub fn word(self) -> &'static str {
        match self {
            Self::Invalid => "invalid-record",
            Self::Unsupported => "unsupported-record",
            Self::DifferentKit => "different-kit",
        }
    }
}

// GF(32) and the check symbols (spec 1.3).

fn gmul(mut a: u8, mut b: u8) -> u8 {
    let mut product = 0;
    for _ in 0..5 {
        if b & 1 == 1 {
            product ^= a;
        }
        b >>= 1;
        a <<= 1;
        if a & 0x20 != 0 {
            a ^= GF_POLYNOMIAL;
        }
    }
    product
}

/// The symbols as a polynomial at α = 2, the first symbol with the highest power.
fn horner(symbols: &[u8]) -> u8 {
    symbols.iter().fold(0, |value, &symbol| gmul(value, 2) ^ symbol)
}

fn check_symbols(data: &[u8; DATA_SYMBOLS]) -> [u8; 2] {
    let a = data.iter().fold(0, |sum, &symbol| sum ^ symbol);
    let b = gmul(gmul(horner(data), 2), 2);
    let c0 = gmul(a ^ b, INVERSE_OF_3);
    [c0, a ^ c0]
}

/// The 26 data symbols: R shifted left by 2 (130 bits), five bits at a time from the top.
fn data_symbols(key: &[u8; KEY_BYTES]) -> Zeroizing<[u8; DATA_SYMBOLS]> {
    let bits = Zeroizing::new(u128::from_be_bytes(*key));
    let mut symbols = Zeroizing::new([0; DATA_SYMBOLS]);
    for (index, symbol) in symbols.iter_mut().enumerate() {
        let shift = 125 - 5 * index;
        let value = if shift >= 2 { *bits >> (shift - 2) } else { *bits << (2 - shift) };
        *symbol = (value & 31) as u8;
    }
    symbols
}

/// The key as it is printed: 28 symbols in 7 groups of 4 (`7HKW-5JJK-…`).
pub fn encode(key: &[u8; KEY_BYTES]) -> Zeroizing<String> {
    let data = data_symbols(key);
    let check = check_symbols(&data);
    let mut text = Zeroizing::new(String::with_capacity(SYMBOLS + SYMBOLS / GROUP));
    for (index, &symbol) in data.iter().chain(check.iter()).enumerate() {
        if index > 0 && index % GROUP == 0 {
            text.push('-');
        }
        text.push(char::from(ALPHABET[usize::from(symbol)]));
    }
    text
}

/// The value of an upper-case ASCII symbol, or 32 for anything else.
const SYMBOL_VALUES: [u8; 128] = {
    let mut values = [32; 128];
    let mut index = 0;
    while index < ALPHABET.len() {
        values[ALPHABET[index] as usize] = index as u8;
        index += 1;
    }
    values
};

/// The key in typed or pasted text (spec 1.5): any case, any grouping, full-width forms, and O, I
/// and L for 0 and 1.
pub fn parse(text: &str) -> Result<Zeroizing<[u8; KEY_BYTES]>, ParseError> {
    if text.chars().nth(MAX_INPUT_CHARACTERS).is_some() {
        return Err(ParseError::TooLong);
    }
    let mut symbols = Zeroizing::new([0u8; MAX_SYMBOLS]);
    let mut count = 0;
    for character in text.chars() {
        let mut code = u32::from(character);
        if (0xFF01..=0xFF5E).contains(&code) {
            code -= 0xFEE0;
        } else if code == 0x3000 {
            code = 0x20;
        }
        if SEPARATORS.contains(&code) {
            continue;
        }
        if (0x61..=0x7A).contains(&code) {
            code -= 0x20;
        }
        code = match code {
            0x4F => 0x30,
            0x49 | 0x4C => 0x31,
            other => other,
        };
        let value = usize::try_from(code)
            .ok()
            .and_then(|code| SYMBOL_VALUES.get(code).copied())
            .filter(|&value| value < 32)
            .ok_or(ParseError::InvalidCharacter)?;
        if count == MAX_SYMBOLS {
            return Err(ParseError::TooLong);
        }
        symbols[count] = value;
        count += 1;
    }
    if count < SYMBOLS {
        return Err(ParseError::TooShort);
    }
    if count > SYMBOLS {
        return Err(ParseError::TooLong);
    }
    let symbols = &symbols[..SYMBOLS];
    let parity = symbols.iter().fold(0, |sum, &symbol| sum ^ symbol);
    if symbols[DATA_SYMBOLS - 1] & 0b11 != 0 || parity != 0 || horner(symbols) != 0 {
        return Err(ParseError::Checksum);
    }
    let mut bits = Zeroizing::new(0u128);
    for &symbol in &symbols[..DATA_SYMBOLS - 1] {
        *bits = *bits << 5 | u128::from(symbol);
    }
    *bits = *bits << 3 | u128::from(symbols[DATA_SYMBOLS - 1] >> 2);
    Ok(Zeroizing::new(bits.to_be_bytes()))
}

/// The kit ID as it is shown (spec 1.6): 8 symbols, `XXXX-XXXX`. It has no check symbols and is
/// never a key.
pub fn kit_id_text(kit_id: &[u8; KIT_ID_BYTES]) -> String {
    let mut bytes = [0; 8];
    bytes[3..].copy_from_slice(kit_id);
    let bits = u64::from_be_bytes(bytes);
    let mut text = String::with_capacity(9);
    for index in 0..8 {
        if index == 4 {
            text.push('-');
        }
        text.push(char::from(ALPHABET[((bits >> (35 - 5 * index)) & 31) as usize]));
    }
    text
}

// Derivation and the seal (spec 2).

/// RFC 5869 HKDF-SHA256, 32 bytes. An empty salt is 32 zero bytes. As `epoch_keys::hkdf`.
fn hkdf(ikm: &[u8], salt: &[u8], info: &[u8]) -> Zeroizing<[u8; 32]> {
    let zeros = [0u8; 32];
    let mut extract = <Hmac<Sha256> as Mac>::new_from_slice(if salt.is_empty() { &zeros } else { salt }).expect("any key length");
    extract.update(ikm);
    let prk: Zeroizing<[u8; 32]> = Zeroizing::new(extract.finalize().into_bytes().into());
    let mut expand = <Hmac<Sha256> as Mac>::new_from_slice(&*prk).expect("any key length");
    expand.update(info);
    expand.update(&[1]);
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&expand.finalize().into_bytes());
    out
}

/// X25519(private, 9). As `epoch_keys::x25519_public`: the scalar copy is wiped after use.
fn x25519_public(private: &[u8; 32]) -> [u8; 32] {
    let mut scalar = *private;
    let public = MontgomeryPoint::mul_base_clamped(scalar).to_bytes();
    scalar.zeroize();
    public
}

/// X25519(private, point), or `None` for the all-zero secret a low-order point gives.
fn x25519(private: &[u8; 32], point: &[u8; 32]) -> Option<Zeroizing<[u8; 32]>> {
    let mut scalar = *private;
    let shared = Zeroizing::new(MontgomeryPoint(*point).mul_clamped(scalar).to_bytes());
    scalar.zeroize();
    (shared.iter().fold(0, |any, &byte| any | byte) != 0).then_some(shared)
}

/// The kit's X25519 key pair and its ID, from R (spec 2.1).
pub struct KitKeys {
    pub private: Zeroizing<[u8; 32]>,
    pub public: [u8; 32],
    pub id: [u8; KIT_ID_BYTES],
}

pub fn derive(key: &[u8; KEY_BYTES]) -> KitKeys {
    let private = hkdf(key, &[], INFO_KIT_PRIVATE);
    let public = x25519_public(&private);
    KitKeys { private, public, id: kit_id(&public) }
}

/// SHA-256("nuvori-recovery-kit-id-v1" || kitPublic), the first 5 bytes.
pub fn kit_id(kit_public: &[u8; 32]) -> [u8; KIT_ID_BYTES] {
    let digest = Sha256::new().chain_update(LABEL_KIT_ID).chain_update(kit_public).finalize();
    digest[..KIT_ID_BYTES].try_into().expect("5 bytes")
}

/// What a seal is for: each has its own key derivation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    /// The vault key in this PC's record.
    Local,
    /// A backup's keyset, in the recovery slot of a `PVLT0003` header.
    Backup,
}

impl Purpose {
    fn info(self) -> &'static [u8] {
        match self {
            Self::Local => b"nuvori-recovery-seal-v1:local",
            Self::Backup => b"nuvori-recovery-seal-v1:backup",
        }
    }
}

fn seal_key(shared: &[u8; 32], ephemeral_public: &[u8; 32], kit_public: &[u8; 32], purpose: Purpose) -> Zeroizing<[u8; 32]> {
    let mut salt = [0u8; 2 * POINT_BYTES];
    salt[..POINT_BYTES].copy_from_slice(ephemeral_public);
    salt[POINT_BYTES..].copy_from_slice(kit_public);
    hkdf(shared, &salt, purpose.info())
}

/// `E || nonce || AES-256-GCM(K, nonce, message, ad)` to `kit_public` (spec 2.2), the same
/// construction as `epoch_keys` packages with its own labels. `None` for a low-order key.
pub fn seal(kit_public: &[u8; 32], purpose: Purpose, message: &[u8], ad: &[u8]) -> Option<Vec<u8>> {
    let mut ephemeral = Zeroizing::new([0u8; 32]);
    let mut nonce = [0u8; NONCE_BYTES];
    getrandom::fill(&mut *ephemeral).ok()?;
    getrandom::fill(&mut nonce).ok()?;
    seal_from(kit_public, purpose, message, ad, &ephemeral, &nonce)
}

/// [`seal`] with a given ephemeral key and nonce, for the shared vectors. Tests only.
#[cfg(test)]
pub fn seal_with(kit_public: &[u8; 32], purpose: Purpose, message: &[u8], ad: &[u8], ephemeral: &[u8; 32], nonce: &[u8; NONCE_BYTES]) -> Option<Vec<u8>> {
    seal_from(kit_public, purpose, message, ad, ephemeral, nonce)
}

fn seal_from(kit_public: &[u8; 32], purpose: Purpose, message: &[u8], ad: &[u8], ephemeral: &[u8; 32], nonce: &[u8; NONCE_BYTES]) -> Option<Vec<u8>> {
    let ephemeral_public = x25519_public(ephemeral);
    let shared = x25519(ephemeral, kit_public)?;
    let key = seal_key(&shared, &ephemeral_public, kit_public, purpose);
    let sealed = Aes256Gcm::new_from_slice(&*key).ok()?.encrypt(Nonce::from_slice(nonce), Payload { msg: message, aad: ad }).ok()?;
    Some([ephemeral_public.as_slice(), nonce.as_slice(), sealed.as_slice()].concat())
}

/// What [`seal`] sealed to this kit, or `None`: too short, a low-order E, or a changed byte.
pub fn open(kit_private: &[u8; 32], purpose: Purpose, sealed: &[u8], ad: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    if sealed.len() < POINT_BYTES + NONCE_BYTES + TAG_BYTES + 1 {
        return None;
    }
    let ephemeral_public: [u8; 32] = sealed[..POINT_BYTES].try_into().ok()?;
    let shared = x25519(kit_private, &ephemeral_public)?;
    let key = seal_key(&shared, &ephemeral_public, &x25519_public(kit_private), purpose);
    let nonce = &sealed[POINT_BYTES..POINT_BYTES + NONCE_BYTES];
    let plain = Aes256Gcm::new_from_slice(&*key)
        .ok()?
        .decrypt(Nonce::from_slice(nonce), Payload { msg: &sealed[POINT_BYTES + NONCE_BYTES..], aad: ad })
        .ok()?;
    Some(Zeroizing::new(plain))
}

// The local record (spec 3).

/// `NVRK | 0x01 | kitId (5) | createdAt (u64 ms) | kitPublic (32) | local slot (92) | MAC (32)`.
/// The local slot is the vault key sealed to the kit; the MAC is HMAC-SHA256 under a key from the
/// vault key, so only the open vault can make or check a record.
pub struct Record {
    bytes: [u8; RECORD_BYTES],
}

fn record_mac_key(vault_key: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    hkdf(vault_key, &[], INFO_RECORD_MAC)
}

fn local_ad(kit_id: &[u8; KIT_ID_BYTES]) -> Vec<u8> {
    [AD_LOCAL_PREFIX, kit_id.as_slice()].concat()
}

impl Record {
    /// What the lock screen checks without the vault key (spec 3.3), in that order.
    pub fn parse(bytes: &[u8]) -> Result<Self, RecordError> {
        if bytes.len() < 5 || &bytes[..4] != RECORD_MAGIC {
            return Err(RecordError::Invalid);
        }
        if bytes[4] != RECORD_VERSION {
            return Err(RecordError::Unsupported);
        }
        let bytes = bytes.try_into().map_err(|_| RecordError::Invalid)?;
        Ok(Self { bytes })
    }

    pub fn bytes(&self) -> &[u8; RECORD_BYTES] {
        &self.bytes
    }

    pub fn kit_id(&self) -> [u8; KIT_ID_BYTES] {
        self.bytes[5..10].try_into().expect("5 bytes")
    }

    /// When the kit was made, in milliseconds since 1970 (UTC).
    pub fn created_at(&self) -> u64 {
        u64::from_be_bytes(self.bytes[10..18].try_into().expect("8 bytes"))
    }

    pub fn kit_public(&self) -> [u8; 32] {
        self.bytes[18..50].try_into().expect("32 bytes")
    }

    /// The MAC under `vault_key`, checked in constant time.
    pub fn verify(&self, vault_key: &[u8; 32]) -> bool {
        let key = record_mac_key(vault_key);
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&*key).expect("any key length");
        mac.update(&self.bytes[..RECORD_MAC_START]);
        mac.verify_slice(&self.bytes[RECORD_MAC_START..]).is_ok()
    }

    /// The vault key that the kit with recovery key `key` opens from the local slot (spec 5.1,
    /// steps 3 and 4). Whether it opens this vault's database is the caller's check: a record left
    /// by an earlier vault opens with its kit, but its key doesn't fit the database.
    pub fn open(&self, key: &[u8; KEY_BYTES]) -> Result<Zeroizing<[u8; 32]>, RecordError> {
        let kit = derive(key);
        if kit.id != self.kit_id() || kit.public != self.kit_public() {
            return Err(RecordError::DifferentKit);
        }
        let plain = open(&kit.private, Purpose::Local, &self.bytes[50..50 + LOCAL_SLOT_BYTES], &local_ad(&kit.id))
            .ok_or(RecordError::Invalid)?;
        let vault_key: Zeroizing<[u8; 32]> = Zeroizing::new(plain.as_slice().try_into().map_err(|_| RecordError::Invalid)?);
        if !self.verify(&vault_key) {
            return Err(RecordError::Invalid);
        }
        Ok(vault_key)
    }
}

/// A record for the kit with recovery key `key`, holding `vault_key` (spec 3.1). `None` only when
/// no secure random data could be had.
pub fn build_record(key: &[u8; KEY_BYTES], vault_key: &[u8; 32], created_at: u64) -> Option<Record> {
    let mut ephemeral = Zeroizing::new([0u8; 32]);
    let mut nonce = [0u8; NONCE_BYTES];
    getrandom::fill(&mut *ephemeral).ok()?;
    getrandom::fill(&mut nonce).ok()?;
    build_record_from(key, vault_key, created_at, &ephemeral, &nonce)
}

/// [`build_record`] with a given ephemeral key and nonce, for the shared vectors. Tests only.
#[cfg(test)]
pub fn build_record_with(key: &[u8; KEY_BYTES], vault_key: &[u8; 32], created_at: u64, ephemeral: &[u8; 32], nonce: &[u8; NONCE_BYTES]) -> Option<Record> {
    build_record_from(key, vault_key, created_at, ephemeral, nonce)
}

fn build_record_from(key: &[u8; KEY_BYTES], vault_key: &[u8; 32], created_at: u64, ephemeral: &[u8; 32], nonce: &[u8; NONCE_BYTES]) -> Option<Record> {
    let kit = derive(key);
    let local = seal_from(&kit.public, Purpose::Local, vault_key, &local_ad(&kit.id), ephemeral, nonce)?;
    let mut bytes = [0u8; RECORD_BYTES];
    bytes[..4].copy_from_slice(RECORD_MAGIC);
    bytes[4] = RECORD_VERSION;
    bytes[5..10].copy_from_slice(&kit.id);
    bytes[10..18].copy_from_slice(&created_at.to_be_bytes());
    bytes[18..50].copy_from_slice(&kit.public);
    bytes[50..RECORD_MAC_START].copy_from_slice(&local);
    let mac_key = record_mac_key(vault_key);
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&*mac_key).expect("any key length");
    mac.update(&bytes[..RECORD_MAC_START]);
    bytes[RECORD_MAC_START..].copy_from_slice(&mac.finalize().into_bytes());
    Some(Record { bytes })
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../fixtures/recovery-kit-v1.json")).unwrap()
    }

    fn bytes(value: &Value) -> Vec<u8> {
        hex::decode(value.as_str().unwrap()).unwrap()
    }

    fn array<const N: usize>(value: &Value) -> [u8; N] {
        bytes(value).try_into().unwrap()
    }

    fn key_named(vectors: &Value, name: &str) -> [u8; KEY_BYTES] {
        let key = vectors["keys"].as_array().unwrap().iter().find(|key| key["name"] == name).unwrap();
        array(&key["keyHex"])
    }

    fn parse_word(text: &str) -> Result<[u8; KEY_BYTES], &'static str> {
        parse(text).map(|key| *key).map_err(ParseError::word)
    }

    #[test]
    fn the_vectors_are_the_shared_version_one() {
        let vectors = vectors();
        assert_eq!((vectors["format"].as_str(), vectors["version"].as_i64()), (Some("nuvori-recovery-kit-vectors"), Some(1)));
        assert_eq!(vectors["limits"]["recordBytes"].as_u64(), Some(RECORD_BYTES as u64));
    }

    #[test]
    fn gf32_products_match_the_vectors() {
        let vectors = vectors();
        assert_eq!(vectors["gf32"]["inverseOf3"].as_u64(), Some(u64::from(INVERSE_OF_3)));
        assert_eq!(gmul(3, INVERSE_OF_3), 1);
        let products = vectors["gf32"]["products"].as_array().unwrap();
        assert!(!products.is_empty());
        for product in products {
            let [a, b, expected] = [0usize, 1, 2].map(|at| product[at].as_u64().unwrap() as u8);
            assert_eq!(gmul(a, b), expected, "{a} x {b}");
            assert_eq!(gmul(b, a), expected, "{b} x {a}");
        }
        // α = 2 has order 31, which the check symbols rely on.
        let mut power = 1;
        for exponent in 1..=31 {
            power = gmul(power, 2);
            assert_eq!(power == 1, exponent == 31, "α^{exponent}");
        }
    }

    #[test]
    fn keys_encode_and_derive_as_the_vectors() {
        let vectors = vectors();
        let keys = vectors["keys"].as_array().unwrap();
        assert_eq!(keys.len(), 5);
        for vector in keys {
            let name = vector["name"].as_str().unwrap();
            let key: [u8; KEY_BYTES] = array(&vector["keyHex"]);
            let data = data_symbols(&key);
            let expected_data: Vec<u8> = vector["dataSymbols"].as_array().unwrap().iter().map(|s| s.as_u64().unwrap() as u8).collect();
            let expected_check: Vec<u8> = vector["checkSymbols"].as_array().unwrap().iter().map(|s| s.as_u64().unwrap() as u8).collect();
            assert_eq!(data.as_slice(), expected_data, "{name}");
            assert_eq!(check_symbols(&data).as_slice(), expected_check, "{name}");
            assert_eq!(encode(&key).as_str(), vector["text"].as_str().unwrap(), "{name}");
            assert_eq!(parse_word(vector["text"].as_str().unwrap()), Ok(key), "{name}");

            let kit = derive(&key);
            assert_eq!(hex::encode(*kit.private), vector["kitPrivateHex"].as_str().unwrap(), "{name}");
            assert_eq!(hex::encode(kit.public), vector["kitPublicHex"].as_str().unwrap(), "{name}");
            assert_eq!(hex::encode(kit.id), vector["kitIdHex"].as_str().unwrap(), "{name}");
            assert_eq!(kit_id(&kit.public), kit.id);
            assert_eq!(kit_id_text(&kit.id), vector["kitIdText"].as_str().unwrap(), "{name}");
        }
    }

    #[test]
    fn every_spelling_in_the_vectors_parses_and_every_mistake_gives_its_word() {
        let vectors = vectors();
        let valid = vectors["parse"]["valid"].as_array().unwrap();
        let invalid = vectors["parse"]["invalid"].as_array().unwrap();
        assert_eq!((valid.len(), invalid.len()), (9, 11));
        for case in valid {
            let key: [u8; KEY_BYTES] = array(&case["keyHex"]);
            assert_eq!(parse_word(case["input"].as_str().unwrap()), Ok(key), "{}", case["note"]);
        }
        for case in invalid {
            assert_eq!(parse_word(case["input"].as_str().unwrap()), Err(case["error"].as_str().unwrap()), "{}", case["note"]);
        }
    }

    /// The generator's exhaustive check, run again: every change of one or two symbols of the main
    /// key is refused.
    #[test]
    fn every_change_of_one_or_two_symbols_is_refused() {
        let vectors = vectors();
        let key = key_named(&vectors, "main");
        let data = data_symbols(&key);
        let mut symbols = [0u8; SYMBOLS];
        symbols[..DATA_SYMBOLS].copy_from_slice(&*data);
        symbols[DATA_SYMBOLS..].copy_from_slice(&check_symbols(&data));
        let valid = |symbols: &[u8; SYMBOLS]| symbols.iter().fold(0, |sum, &s| sum ^ s) == 0 && horner(symbols) == 0;
        assert!(valid(&symbols));
        let (mut singles, mut doubles) = (0, 0);
        for at in 0..SYMBOLS {
            for change in 1..32 {
                let mut changed = symbols;
                changed[at] ^= change;
                assert!(!valid(&changed));
                singles += 1;
            }
        }
        for first in 0..SYMBOLS {
            for second in first + 1..SYMBOLS {
                for a in 1..32 {
                    for b in 1..32 {
                        let mut changed = symbols;
                        changed[first] ^= a;
                        changed[second] ^= b;
                        assert!(!valid(&changed));
                        doubles += 1;
                    }
                }
            }
        }
        let expected = &vectors["parse"]["exhaustiveCheck"];
        assert_eq!((singles, doubles), (expected["singleChanges"].as_u64().unwrap(), expected["doubleChanges"].as_u64().unwrap()));
        // Through the parser too, one changed character at a time.
        let text = encode(&key);
        for (at, original) in text.char_indices().filter(|(_, c)| *c != '-') {
            for &replacement in ALPHABET {
                let replacement = char::from(replacement);
                if replacement == original {
                    continue;
                }
                let mut typo = text.to_string();
                typo.replace_range(at..at + 1, &replacement.to_string());
                assert_eq!(parse_word(&typo), Err("checksum"), "{at}");
            }
        }
    }

    #[test]
    fn parsing_edges_follow_the_spec() {
        let vectors = vectors();
        let key = key_named(&vectors, "main");
        let text = encode(&key).to_string();
        // Exactly 256 code points of separators around the key still parse; 257 don't.
        let padded = format!("{text}{}", " ".repeat(256 - text.chars().count()));
        assert_eq!(parse_word(&padded), Ok(key));
        assert_eq!(parse_word(&format!("{padded} ")), Err("too-long"));
        // Non-ASCII letters and an ideographic space, a soft hyphen and a zero-width space.
        assert_eq!(parse_word(&format!("{text}é")), Err("invalid-character"));
        assert_eq!(parse_word(&text.replace('-', "\u{3000}")), Ok(key));
        assert_eq!(parse_word(&text.replacen('-', "\u{AD}", 1).replacen('-', "\u{200B}", 1)), Ok(key));
        // Full-width lower case folds, then upper-cases.
        let fullwidth_lower: String = text.to_lowercase().chars().map(|c| char::from_u32(u32::from(c) + 0xFEE0).unwrap()).collect();
        assert_eq!(parse_word(&fullwidth_lower), Ok(key));
        // More than 64 symbols stops at the 65th, before a later bad character.
        assert_eq!(parse_word(&format!("{}U", "0".repeat(65))), Err("too-long"));
        assert_eq!(parse_word(&format!("{}U", "0".repeat(64))), Err("invalid-character"));
        assert_eq!(parse_word(&"0".repeat(29)), Err("too-long"));
        assert_eq!(parse_word(&"0".repeat(27)), Err("too-short"));
        // The all-zero key is a valid key, and so is its text.
        assert_eq!(parse_word(&"0".repeat(28)), Ok([0; KEY_BYTES]));
    }

    #[test]
    fn the_local_slot_seals_and_opens_as_the_vectors() {
        let vectors = vectors();
        let slot = &vectors["localSlot"];
        let kit = derive(&key_named(&vectors, slot["key"].as_str().unwrap()));
        let vault_key: [u8; 32] = array(&slot["vaultKeyHex"]);
        let ephemeral: [u8; 32] = array(&slot["ephemeralPrivateHex"]);
        let nonce: [u8; NONCE_BYTES] = array(&slot["nonceHex"]);
        let ephemeral_public = x25519_public(&ephemeral);
        assert_eq!(hex::encode(ephemeral_public), slot["ephemeralPublicHex"].as_str().unwrap());
        let shared = x25519(&ephemeral, &kit.public).unwrap();
        assert_eq!(hex::encode(*shared), slot["sharedSecretHex"].as_str().unwrap());
        assert_eq!(*x25519(&kit.private, &ephemeral_public).unwrap(), *shared);
        assert_eq!(hex::encode([ephemeral_public, kit.public].concat()), slot["hkdfSaltHex"].as_str().unwrap());
        assert_eq!(Purpose::Local.info(), slot["hkdfInfo"].as_str().unwrap().as_bytes());
        assert_eq!(hex::encode(*seal_key(&shared, &ephemeral_public, &kit.public, Purpose::Local)), slot["wrappingKeyHex"].as_str().unwrap());
        let ad = local_ad(&kit.id);
        assert_eq!(hex::encode(&ad), slot["associatedDataHex"].as_str().unwrap());

        let sealed = seal_with(&kit.public, Purpose::Local, &vault_key, &ad, &ephemeral, &nonce).unwrap();
        assert_eq!(hex::encode(&sealed), slot["sealedHex"].as_str().unwrap());
        assert_eq!(sealed.len(), LOCAL_SLOT_BYTES);
        assert_eq!(slot["sealedLength"].as_u64(), Some(LOCAL_SLOT_BYTES as u64));
        assert_eq!(open(&kit.private, Purpose::Local, &sealed, &ad).unwrap().as_slice(), vault_key);

        // Only that kit, that purpose, that associated data and those bytes open it.
        let other = derive(&key_named(&vectors, "other"));
        assert!(open(&other.private, Purpose::Local, &sealed, &ad).is_none());
        assert!(open(&kit.private, Purpose::Backup, &sealed, &ad).is_none());
        assert!(open(&kit.private, Purpose::Local, &sealed, &local_ad(&other.id)).is_none());
        for at in [0, 31, 32, 43, 44, sealed.len() - 1] {
            let mut changed = sealed.clone();
            changed[at] ^= 1;
            assert!(open(&kit.private, Purpose::Local, &changed, &ad).is_none(), "{at}");
        }
        assert!(open(&kit.private, Purpose::Local, &sealed[..POINT_BYTES + NONCE_BYTES + TAG_BYTES], &ad).is_none());
        // A low-order E gives an all-zero secret: refused when opening and when sealing.
        let mut low_order = sealed.clone();
        low_order[..POINT_BYTES].fill(0);
        assert!(open(&kit.private, Purpose::Local, &low_order, &ad).is_none());
        assert!(seal(&[0; 32], Purpose::Local, &vault_key, &ad).is_none());
        // Production seals draw a new E and nonce every time, and still open.
        let one = seal(&kit.public, Purpose::Local, &vault_key, &ad).unwrap();
        let two = seal(&kit.public, Purpose::Local, &vault_key, &ad).unwrap();
        assert_ne!(one[..POINT_BYTES + NONCE_BYTES], two[..POINT_BYTES + NONCE_BYTES]);
        assert_eq!(open(&kit.private, Purpose::Local, &two, &ad).unwrap().as_slice(), vault_key);
    }

    #[test]
    fn the_record_is_built_and_checked_as_the_vectors() {
        let vectors = vectors();
        let record = &vectors["record"];
        let slot = &vectors["localSlot"];
        let key = key_named(&vectors, record["key"].as_str().unwrap());
        let vault_key: [u8; 32] = array(&record["vaultKeyHex"]);
        let other_vault_key: [u8; 32] = array(&record["otherVaultKeyHex"]);
        let created_at = record["createdAt"].as_u64().unwrap();
        let built = build_record_with(&key, &vault_key, created_at, &array(&slot["ephemeralPrivateHex"]), &array(&slot["nonceHex"])).unwrap();
        assert_eq!(hex::encode(built.bytes()), record["recordHex"].as_str().unwrap());
        assert_eq!(record["length"].as_u64(), Some(RECORD_BYTES as u64));
        use base64::Engine as _;
        assert_eq!(base64::engine::general_purpose::STANDARD.encode(built.bytes()), record["recordBase64"].as_str().unwrap());
        assert_eq!(hex::encode(*record_mac_key(&vault_key)), record["macKeyHex"].as_str().unwrap());
        assert_eq!(hex::encode(&built.bytes()[RECORD_MAC_START..]), record["macHex"].as_str().unwrap());
        assert_eq!(hex::encode(&built.bytes()[50..RECORD_MAC_START]), slot["sealedHex"].as_str().unwrap());

        let parsed = Record::parse(&bytes(&record["recordHex"])).unwrap();
        let kit = derive(&key);
        assert_eq!((parsed.kit_id(), parsed.created_at(), parsed.kit_public()), (kit.id, created_at, kit.public));
        assert!(parsed.verify(&vault_key));
        assert!(!parsed.verify(&other_vault_key));
        assert_eq!(record["verifyWithOtherVaultKey"].as_str(), Some(RecordError::Invalid.word()));
        assert_eq!(*parsed.open(&key).unwrap(), vault_key);

        // A production record opens with its kit, and each one has its own E and nonce.
        let fresh = build_record(&key, &vault_key, created_at).unwrap();
        assert_ne!(fresh.bytes()[50..94], built.bytes()[50..94]);
        assert!(fresh.verify(&vault_key));
        assert_eq!(*Record::parse(fresh.bytes()).unwrap().open(&key).unwrap(), vault_key);
    }

    /// The lock screen's steps (spec 5.1) in order; the database stands in as "opens exactly with
    /// the vectors' vault key".
    #[test]
    fn unlocking_with_a_kit_gives_the_vectors_words() {
        let vectors = vectors();
        let vault_key: [u8; 32] = array(&vectors["record"]["vaultKeyHex"]);
        let cases = vectors["record"]["unlock"].as_array().unwrap();
        assert_eq!(cases.len(), 7);
        for case in cases {
            let result = (|| {
                let key = parse(case["input"].as_str().unwrap()).map_err(ParseError::word)?;
                let record = Record::parse(&bytes(&case["recordHex"])).map_err(RecordError::word)?;
                let opened = record.open(&key).map_err(RecordError::word)?;
                if *opened != vault_key {
                    return Err("stale-record");
                }
                Ok("ok")
            })();
            let word = result.unwrap_or_else(|word| word);
            assert_eq!(word, case["expected"].as_str().unwrap(), "{}", case["note"]);
        }
    }

    #[test]
    fn a_record_is_refused_in_the_specs_order() {
        let vectors = vectors();
        let record = bytes(&vectors["record"]["recordHex"]);
        let word = |bytes: &[u8]| Record::parse(bytes).map(|_| "ok").unwrap_or_else(RecordError::word);
        assert_eq!(word(&record), "ok");
        assert_eq!(word(b""), "invalid-record");
        assert_eq!(word(b"NVRK"), "invalid-record");
        assert_eq!(word(b"NVRK\x02"), "unsupported-record", "the version comes before the length");
        assert_eq!(word(b"NVRL\x01"), "invalid-record");
        let mut longer = record.clone();
        longer.push(0);
        assert_eq!(word(&longer), "invalid-record");
        // A changed MAC, or a local slot that holds something else, doesn't open.
        let key = key_named(&vectors, "main");
        let mut mac = record.clone();
        mac[RECORD_BYTES - 1] ^= 1;
        assert_eq!(Record::parse(&mac).unwrap().open(&key).err(), Some(RecordError::Invalid));
        let mut slot = record.clone();
        slot[60] ^= 1;
        assert_eq!(Record::parse(&slot).unwrap().open(&key).err(), Some(RecordError::Invalid));
        // A kit ID that doesn't match the key in the record is another kit.
        let mut id = record;
        id[5] ^= 1;
        assert_eq!(Record::parse(&id).unwrap().open(&key).err(), Some(RecordError::DifferentKit));
    }
}
