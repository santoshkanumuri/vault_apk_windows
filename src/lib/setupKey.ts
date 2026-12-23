// The rule for a new or changed 2FA setup key, the same as src-tauri/src/authenticator_import.rs
// (`normalize_secret`) and the phone's SetupKey.kt (vectors: src-tauri/fixtures/setup-key-v1.json,
// the same file there). A key that is already saved is only read (totp.ts), however it is spelled:
// checking it again would stop someone from starring or renaming an older code.

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** The spaces and dashes sites group a key with. */
const SEPARATORS = /[\t-\r \u00a0\u1680\u2000-\u200a\u2010-\u2015\u2028\u2029\u202f\u205f\u3000-]/g;

/** "incomplete": the letters are right, but no whole key has this length. "invalid": not a setup key. */
export type SetupKeyProblem = "invalid" | "incomplete";

function clean(value: string): string {
  return value.replace(SEPARATORS, "").replace(/[a-z]/g, (letter) => letter.toUpperCase()).replace(/=+$/, "");
}

/** Why `value` can't be saved as a new setup key, or null when it can. */
export function setupKeyProblem(value: string): SetupKeyProblem | null {
  const key = clean(value);
  if (!/^[A-Z2-7]+$/.test(key) || key.length > 1024) return "invalid";
  return key.length < 16 || [1, 3, 6].includes(key.length % 8) ? "incomplete" : null;
}

/**
 * The spelling a new setup key is saved in, or null when it can't be. Bits after the last whole byte
 * become zero: the codes stay the same, and released phones and watches read only that spelling.
 */
export function setupKeyToSave(value: string): string | null {
  if (setupKeyProblem(value)) return null;
  const key = clean(value);
  const spare = (key.length * 5) % 8;
  const last = (LETTERS.indexOf(key[key.length - 1]) >> spare) << spare;
  return key.slice(0, -1) + LETTERS[last];
}
