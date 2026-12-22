// Adding a code at the PC from a site's setup QR or link (CODE-3): reading what the backend sends
// (code_setup.rs), and the one login a new code most likely belongs to. Imports only autoType.ts,
// so `node --test` loads it (src/lib/codeSetup.test.mjs).

import { siteName } from "./autoType.ts";

export type Picture = { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };
export type ClipboardFind = { kind: "none" } | { kind: "link"; text: string } | { kind: "picture"; picture: Picture };

/** Width and height (little-endian u32), then RGBA rows from the top; null when it doesn't add up. */
export function readPicture(buffer: ArrayBuffer, offset = 0): Picture | null {
  if (buffer.byteLength < offset + 8) return null;
  const view = new DataView(buffer, offset, 8);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const length = width * height * 4;
  if (!width || !height || buffer.byteLength - offset - 8 !== length) return null;
  return { width, height, rgba: new Uint8ClampedArray(buffer, offset + 8, length) };
}

/** The clipboard's answer: empty for nothing usable, 1 and UTF-8 for a setup link, 2 and a picture. */
export function readClipboardFind(buffer: ArrayBuffer): ClipboardFind {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 1) return { kind: "link", text: new TextDecoder().decode(bytes.subarray(1)) };
  if (bytes[0] === 2) { const picture = readPicture(buffer, 1); if (picture) return { kind: "picture", picture }; }
  return { kind: "none" };
}

/** Text that reads as a TOTP setup link, as a paste or the clipboard gives it. */
export function isSetupLink(text: string): boolean {
  const value = text.trim();
  return value.length <= 4096 && value.slice(0, 15).toLowerCase() === "otpauth://totp/";
}

export type LoginCandidate = { id: string; type: string; title: string; primaryValue: string; tertiaryValue: string; linkedAuthenticatorId?: string };

const squash = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);

/**
 * The login a new code most likely belongs to, or null unless exactly one fits. A login fits when
 * its name or its site's own name is the code's service ("GitHub", github.com), or the site's name
 * is a word of the service ("Microsoft" for "Microsoft account"). When several fit, the one whose
 * username is the code's account wins. A login already linked to another code that still exists
 * is left alone, and so is a suggestion the user can't act on.
 */
export function loginForCode<T extends LoginCandidate>(code: { id: string; title: string; primaryValue: string }, entries: readonly T[]): T | null {
  const service = squash(code.title);
  if (service.length < 2) return null;
  const serviceWords = new Set(words(code.title));
  const codes = new Set(entries.filter((entry) => entry.type === "AUTHENTICATOR").map((entry) => entry.id));
  const fits = entries.filter((entry) => {
    if (entry.type !== "PASSWORD") return false;
    if (entry.linkedAuthenticatorId && entry.linkedAuthenticatorId !== code.id && codes.has(entry.linkedAuthenticatorId)) return false;
    const site = siteName(entry.tertiaryValue);
    return squash(entry.title) === service || (site.length >= 3 && (site === service || serviceWords.has(site)));
  });
  if (fits.length === 1) return fits[0];
  const account = code.primaryValue.trim().toLowerCase();
  if (!account) return null;
  const same = fits.filter((entry) => entry.primaryValue.trim().toLowerCase() === account);
  return same.length === 1 ? same[0] : null;
}
