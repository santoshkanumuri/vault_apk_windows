/**
 * The quick search palette's copy keys: Ctrl+C copies a login's username, Ctrl+Shift+C its
 * password and Ctrl+T a one-time code. A login holds no code of its own here; its code is the
 * authenticator item it links to (`linkedAuthenticatorId`, lib/linkedCode.ts), and a code item
 * copies its own.
 */
import type { VaultEntry } from "./api";
import { linkedCode } from "./linkedCode.ts";

export type PaletteCopy = "username" | "password" | "code";

/** The parts of a keydown event the copy keys read. */
export type KeyPress = { key: string; code: string; ctrlKey: boolean; metaKey?: boolean; shiftKey: boolean; altKey: boolean };

/**
 * True when the key is `letter`, by the character it types, or by its place on the keyboard
 * when the layout types no Latin letter there (Cyrillic, Greek), as Windows does for Ctrl+C.
 */
function isLetter(press: KeyPress, letter: string): boolean {
  const key = press.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key === letter;
  return press.code === `Key${letter.toUpperCase()}`;
}

/**
 * Which copy a key press asks for, or null. Ctrl+Alt is AltGr on many layouts (AltGr+C types
 * "ć" in Polish), so a press with Alt is never a copy key. Ctrl+C with text selected in the
 * search box is left alone, so it copies that text as usual.
 */
export function paletteCopyFor(press: KeyPress, textSelected: boolean): PaletteCopy | null {
  if (!(press.ctrlKey || press.metaKey) || press.altKey) return null;
  if (isLetter(press, "c")) {
    if (press.shiftKey) return "password";
    return textSelected ? null : "username";
  }
  if (isLetter(press, "t") && !press.shiftKey) return "code";
  return null;
}

/**
 * The item and the copy action (its key in items/actions.tsx) a copy key runs for the selected
 * item, or null when that item has nothing of the kind: Ctrl+C and Ctrl+Shift+C are for logins,
 * Ctrl+T for a code item or a login's linked code.
 */
export function paletteCopyTarget(copy: PaletteCopy, entry: VaultEntry, entries: VaultEntry[]): { entry: VaultEntry; action: string } | null {
  if (copy === "code") {
    if (entry.type === "AUTHENTICATOR") return { entry, action: "code" };
    const code = linkedCode(entry, entries);
    return code ? { entry: code, action: "code" } : null;
  }
  if (entry.type !== "PASSWORD") return null;
  return { entry, action: copy };
}
