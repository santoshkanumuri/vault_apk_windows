use windows::{
    Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::{
            CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
        },
    },
    core::HSTRING,
};
use zeroize::Zeroizing;

pub fn protect(bytes: &[u8], description: &str) -> Result<Vec<u8>, String> {
    protect_bound(bytes, description, None)
}

pub fn unprotect(ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    unprotect_bound(ciphertext, None)
}

/// [protect] for the current Windows user, bound to `entropy`: only a caller that passes the
/// same bytes gets the plaintext back (`locked_sync.rs`). The native host shares this file.
#[allow(dead_code)]
pub fn protect_with(bytes: &[u8], description: &str, entropy: &[u8]) -> Result<Vec<u8>, String> {
    protect_bound(bytes, description, Some(entropy))
}

#[allow(dead_code)]
pub fn unprotect_with(ciphertext: &[u8], entropy: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    unprotect_bound(ciphertext, Some(entropy))
}

fn entropy_blob(entropy: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: entropy.len() as u32, pbData: entropy.as_ptr() as *mut u8 }
}

fn protect_bound(bytes: &[u8], description: &str, entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let entropy = entropy.map(entropy_blob);
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &input,
            &HSTRING::from(description),
            entropy.as_ref().map(std::ptr::from_ref),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|_| "Windows could not encrypt the pending login".to_owned())?;
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(result)
    }
}

fn unprotect_bound(ciphertext: &[u8], entropy: Option<&[u8]>) -> Result<Zeroizing<Vec<u8>>, String> {
    let entropy = entropy.map(entropy_blob);
    let input = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &input,
            None,
            entropy.as_ref().map(std::ptr::from_ref),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|_| "Windows could not decrypt the pending login".to_owned())?;
        let result = Zeroizing::new(
            std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec(),
        );
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(result)
    }
}
