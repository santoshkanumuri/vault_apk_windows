// The Recovery Kit key field and key display (pages/RecoveryKit.tsx, pages/RecoveryKitUnlock.tsx).
// The app parses every key itself (recovery_kit.rs): this only counts what the field holds and finds
// a character that keys never use, so the screen can name it (spec 1.5). Nothing here keeps, logs or
// sends the text.

/** Crockford Base32, the key alphabet (spec 1.2). */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Characters skipped between symbols (spec 1.5, step 2.2). */
const SEPARATORS = new Set([0x09, 0x0a, 0x0d, 0x20, 0x2d, 0xa0, 0xad, 0x2007, 0x200b, 0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212, 0x202f, 0xfeff]);
/** A key is 28 symbols: 26 for the key and two check symbols. */
export const KEY_SYMBOLS = 28;
const MAX_CODE_POINTS = 256;
const MAX_SYMBOLS = 64;

export type KitField = {
  /** Key characters so far, for "n of 28 characters". */
  symbols: number;
  /** The first character keys never use, as the app reads it (upper case, full width folded); "" when none. */
  bad: string;
  tooLong: boolean;
};

/** Spec 1.5 steps 1 and 2, in the same order as the app, without the check symbols. */
export function readKitField(text: string): KitField {
  const points = Array.from(text);
  if (points.length > MAX_CODE_POINTS) return { symbols: 0, bad: "", tooLong: true };
  let symbols = 0;
  for (const point of points) {
    let code = point.codePointAt(0) ?? 0;
    if (code >= 0xff01 && code <= 0xff5e) code -= 0xfee0;
    else if (code === 0x3000) code = 0x20;
    if (SEPARATORS.has(code)) continue;
    if (code >= 0x61 && code <= 0x7a) code -= 0x20;
    let character = String.fromCodePoint(code);
    if (character === "O") character = "0";
    else if (character === "I" || character === "L") character = "1";
    if (character.length !== 1 || !ALPHABET.includes(character)) return { symbols, bad: character, tooLong: false };
    symbols += 1;
    if (symbols > MAX_SYMBOLS) return { symbols, bad: "", tooLong: true };
  }
  return { symbols, bad: "", tooLong: symbols > KEY_SYMBOLS };
}

export type KitProblem = { kind: "invalid"; character: string } | { kind: "tooShort" } | { kind: "tooLong" };

/**
 * What the field says before the key goes to the app: shown once the person submits, or once 28
 * characters are there (spec 1.5). A typo in a full key is the app's to find (check symbols).
 */
export function kitProblem(text: string, submitted: boolean): KitProblem | null {
  const field = readKitField(text);
  if (!submitted && field.symbols < KEY_SYMBOLS && !field.tooLong) return null;
  if (field.bad) return { kind: "invalid", character: field.bad };
  if (field.tooLong) return { kind: "tooLong" };
  if (field.symbols < KEY_SYMBOLS) return { kind: "tooShort" };
  return null;
}

/** The key as the app shows it, `7HKW-5JJK-…`, as its 7 groups of 4. */
export function kitGroups(key: string): string[] {
  return key.split("-").filter(Boolean);
}

/** One group spelled for a screen reader, one character at a time: "7, H, K, W" (spec 7.3). */
export function spelled(group: string): string {
  return Array.from(group).join(", ");
}

/** "3 December 2026", in this PC's own format. */
export function kitDate(createdAt: number): string {
  return new Date(createdAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}
