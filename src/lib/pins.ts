/**
 * PINs: the rules every screen shares, and the phone too (docs/pins/pins.json, `pins/PinRules.kt`).
 * A PIN is a name, the PIN and one linked card or login. This module and the screens' lists only ever hold
 * names: the backend gives a PIN out after Windows Hello or the master password (`src-tauri/src/pins.rs`).
 */

import { fold, tokenize } from "./text.ts";

export const PIN_TYPE = "PIN";
export const PINS_FEATURE = "pins-v1";

export const PIN_LIMITS = {
  nameMax: 120,
  pinMin: 3,
  pinMax: 16,
  /** On screen for this long, then hidden. */
  shownSeconds: 15,
  grantSeconds: 20,
  clipboardMaxSeconds: 30,
  wrongPasswords: 5,
  /** A hidden PIN always shows this many slots, so its length isn't given away. */
  maskedSlots: 4,
} as const;

/** A PIN as the lists have it: no value, and nothing about it. */
export type PinItem = {
  id: string;
  title: string;
  /** The linked card or login, or "". One that isn't here reads as not linked. */
  linkedId: string;
  updatedAt: number;
  /** It carries the lock code's lock: the code comes first, then the PIN's own check. */
  locked?: boolean;
};

export type PinProblem = "empty" | "character" | "short" | "long";
export type NormalizedPin = { pin: string } | { pin: null; reason: PinProblem };

const WORD_BREAK = /[^\p{L}\p{N}]+/u;
const PIN_CHARACTER = /^[0-9A-Za-z*#]$/;

/** The PIN to save from what was typed: spaces and hyphens go, then 3 to 16 of 0-9, letters, * and #. */
export function normalizePin(typed: string): NormalizedPin {
  const kept = [...typed].filter((character) => character !== " " && character !== "-");
  if (kept.length === 0) return { pin: null, reason: "empty" };
  if (!kept.every((character) => PIN_CHARACTER.test(character))) return { pin: null, reason: "character" };
  if (kept.length < PIN_LIMITS.pinMin) return { pin: null, reason: "short" };
  if (kept.length > PIN_LIMITS.pinMax) return { pin: null, reason: "long" };
  return { pin: kept.join("") };
}

/**
 * What the slots hold after an edit of the field. Spaces and hyphens are left out. Any other character, or
 * more than fits, changes nothing and says why: a PIN is never quietly saved without a part of it.
 */
export function typePin(current: string, next: string): { value: string; problem: PinProblem | null } {
  const kept = [...next].filter((character) => character !== " " && character !== "-");
  if (!kept.every((character) => PIN_CHARACTER.test(character))) return { value: current, problem: "character" };
  if (kept.length > PIN_LIMITS.pinMax) return { value: current, problem: "long" };
  return { value: kept.join(""), problem: null };
}

/**
 * How a PIN is named on its linked item's own page: without that item's name ("Mobile PIN", or "PIN"). What
 * is left without the word PIN gets it, so "Netflix profile" reads "Profile PIN" there.
 */
export function pinLabel(title: string, linked: string): string {
  const name = title.trim();
  const item = linked.trim();
  if (!item || name.slice(0, item.length).toLowerCase() !== item.toLowerCase()) return name || PIN_TYPE;
  const rest = name.slice(item.length);
  if (/^[\p{L}\p{N}]/u.test(rest)) return name;
  const label = rest.replace(/^[\s:\-\u2013\u00b7]+/u, "").trim();
  if (!label) return PIN_TYPE;
  if (label.toLowerCase().split(WORD_BREAK).includes("pin")) return label;
  const [first = ""] = label;
  return `${first.toUpperCase()}${label.slice(first.length)} ${PIN_TYPE}`;
}

export type PinIcon = "door" | "phone" | "sim" | "lock" | "bank" | "tv" | "car" | "computer" | "home";

const ICON_WORDS: Record<PinIcon, readonly string[]> = {
  door: ["door", "gate", "entrance", "office"],
  phone: ["phone", "iphone", "pixel", "galaxy", "mobile", "tablet", "ipad"],
  sim: ["sim", "esim", "puk"],
  lock: ["lock", "padlock", "locker", "safe", "luggage", "suitcase", "bike"],
  bank: ["bank", "atm", "upi", "netbanking"],
  tv: ["tv", "television"],
  car: ["car", "garage", "parking"],
  computer: ["computer", "laptop", "windows", "pc"],
  home: ["home", "house", "alarm"],
};
const ICON_ORDER: readonly PinIcon[] = ["sim", "door", "lock", "car", "tv", "computer", "phone", "bank", "home"];
/** For the test against docs/pins/pins.json. */
export const pinIconRules = { words: ICON_WORDS, order: ICON_ORDER };

/** The drawing for a PIN that isn't linked, from whole words of its name; "" for a brand logo or the keypad. */
export function pinIcon(title: string): PinIcon | "" {
  const words = new Set(title.toLowerCase().split(WORD_BREAK));
  return ICON_ORDER.find((icon) => ICON_WORDS[icon].some((word) => words.has(word))) ?? "";
}

/** Why adding waits: the paired devices that must update first. Null when none must. */
export function pinsWaitingLine(devices: readonly string[]): string | null {
  if (devices.length === 0) return null;
  if (devices.length === 1) return `Update Nuvori on ${devices[0]} to add PINs.`;
  if (devices.length === 2) return `Update Nuvori on ${devices[0]} and ${devices[1]} to add PINs.`;
  return `Update Nuvori on your other ${devices.length} devices to add PINs.`;
}

/** The name a PIN added from a card or login starts with. */
export function startingName(linked: string): string {
  const item = linked.trim();
  if (!item) return "";
  return `${[...item].slice(0, PIN_LIMITS.nameMax - 4).join("").trim()} PIN`;
}

/** Counted as the backend counts: characters, not UTF-16 units. */
export const nameTooLong = (title: string): boolean => [...title.trim()].length > PIN_LIMITS.nameMax;

type Linkable = { id: string; type: string; title: string };

/** The card or login a PIN is linked to, when it is here and of a kind a PIN links to. */
export function linkedItem<T extends Linkable>(pin: Pick<PinItem, "linkedId">, entries: readonly T[]): T | null {
  if (!pin.linkedId) return null;
  return entries.find((entry) => entry.id === pin.linkedId && (entry.type === "CARD" || entry.type === "PASSWORD")) ?? null;
}

const byName = (a: PinItem, b: PinItem) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }) || (a.id < b.id ? -1 : 1);

/** An item's PINs as its page lists them: the one that is simply its "PIN" first, the others by name. */
export function pinsLinkedTo(pins: readonly PinItem[], item: { id: string; title: string }): PinItem[] {
  const plain = (pin: PinItem) => pinLabel(pin.title, item.title) === PIN_TYPE;
  return pins.filter((pin) => pin.linkedId === item.id).sort((a, b) => Number(plain(b)) - Number(plain(a)) || byName(a, b));
}

export type PinWithLink<T> = { pin: PinItem; linked: T | null };

/** The page's two groups, each sorted by name: PINs of cards, and the rest. */
export function groupPins<T extends Linkable>(pins: readonly PinItem[], entries: readonly T[]): { cards: PinWithLink<T>[]; others: PinWithLink<T>[] } {
  const all = [...pins].sort(byName).map((pin) => ({ pin, linked: linkedItem(pin, entries) }));
  return { cards: all.filter(({ linked }) => linked?.type === "CARD"), others: all.filter(({ linked }) => linked?.type !== "CARD") };
}

/** The page's own search: the PIN's name or its linked item's title. */
export function matchesPin({ pin, linked }: PinWithLink<Linkable>, query: string): boolean {
  const text = fold(`${pin.title} ${linked?.title ?? ""}`);
  return tokenize(query).every((word) => text.includes(word));
}

/** For the delete question of a card or login that has PINs; "" when it has none. */
export function pinsStayNote(count: number): string {
  if (count <= 0) return "";
  return count === 1 ? "Its PIN stays in PINs." : `Its ${count} PINs stay in PINs.`;
}

/** The same after another sentence of that question. */
export const alsoPinsStay = (count: number): string => count > 0 ? ` ${pinsStayNote(count)}` : "";

/** A point in time on both clocks, in milliseconds: the wall clock and one that only goes forward. */
export type Moment = { wall: number; steady: number };
export const momentNow = (): Moment => ({ wall: Date.now(), steady: performance.now() });

/**
 * How many seconds a PIN shown at `from` stays on screen, 0 when it must go. Time passes by the larger of the two
 * clocks, as in the backend (`pin_grant.rs`): a wall clock set back can't keep it there longer, and neither can
 * one that stops while the PC sleeps.
 */
export function shownSecondsLeft(from: Moment, now: Moment): number {
  const passed = Math.max(0, now.wall - from.wall, now.steady - from.steady);
  return Math.max(0, Math.ceil(PIN_LIMITS.shownSeconds - passed / 1000));
}

/** The characters of a shown PIN, one per slot, in one row up to 8 and two even rows up to 16. */
export function slotRows(characters: readonly string[]): string[][] {
  if (characters.length <= 8) return [[...characters]];
  const first = Math.ceil(characters.length / 2);
  return [characters.slice(0, first), characters.slice(first)];
}

/** One slot as a screen reader reads it, so A and a, * and # are told apart. */
export function spokenCharacter(character: string): string {
  if (character === "*") return "Star";
  if (character === "#") return "Hash";
  if (character === " ") return "Space";
  if (/^\p{Lu}$/u.test(character)) return `Capital ${character}`;
  return character;
}
