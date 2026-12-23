/**
 * The lock code: the rules the screens share (docs/lock/lock-code-v1.json, `src-tauri/src/lock_code.rs`). The backend
 * decides everything that matters: lists only ever get a locked item without its content (`covered`), and it checks the
 * code. This module holds the keypad, what a selection can do, and which names are no names. Pure, tested in lock.test.mjs.
 */

/** The kinds of item a lock can be on. */
export const LOCKABLE = ["NOTE", "QUESTION", "PIN"] as const;
export type Lockable = (typeof LOCKABLE)[number];
/** An item's `network` when it is locked. */
export const LOCK_MARK = "LOCKED";
export const LOCK_FEATURE = "lock-code-v1";

export type LockState = "on" | "off" | "unknown";

/** What this PC knows of the lock code (`locked_items.rs` View). */
export type LockView = {
  state: LockState;
  /** 4 or 6 while it is on. */
  digits: number | null;
  scramble: boolean;
  /** This PC is in a sync group. */
  shared: boolean;
  /** The lock code is set here: this PC manages the group, or is in none. */
  manages: boolean;
  managerName: string | null;
  /** "Update Nuvori on … to use the lock code.", while turning on, changing and locking wait. */
  waiting: string | null;
  /** Items with a lock, also while the code is off. */
  lockedItems: number;
  /** Only the master password opens items now: five wrong codes, or no code is known here. */
  passwordOnly: boolean;
  /** A code is on or something is locked: pairing asks for this PC's own master password first. */
  guardsItems: boolean;
};

// ---------- The keypad ----------

/** The digits in a telephone's order: three rows of three, then 0 between two other keys. */
export const PLAIN_KEYS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

/** Fills an array with random bytes, as `crypto.getRandomValues` does. */
export type RandomBytes = (bytes: Uint8Array) => unknown;

/** A number from 0 to `below` - 1, every one as likely: a byte past the last whole round is thrown away. */
export function randomBelow(below: number, random: RandomBytes): number {
  const limit = 256 - (256 % below);
  const byte = new Uint8Array(1);
  do random(byte); while (byte[0] >= limit);
  return byte[0] % below;
}

/** The ten digits in the order of the keys: shuffled (Fisher-Yates), or a telephone's when `scramble` is off. */
export function keypadOrder(scramble: boolean, random: RandomBytes = (bytes) => crypto.getRandomValues(bytes as Uint8Array<ArrayBuffer>)): number[] {
  const keys = [...PLAIN_KEYS];
  if (!scramble) return keys;
  for (let last = keys.length - 1; last > 0; last--) {
    const other = randomBelow(last + 1, random);
    [keys[last], keys[other]] = [keys[other], keys[last]];
  }
  return keys;
}

type KeyPress = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean };

/** What a key of the PC's keyboard does at the keypad: a digit, "delete", or null for any other key. */
export function keypadKey(press: KeyPress): string | "delete" | null {
  if (press.ctrlKey || press.metaKey || press.altKey) return null;
  if (/^[0-9]$/.test(press.key)) return press.key;
  return press.key === "Backspace" || press.key === "Delete" ? "delete" : null;
}

/** The code after one more digit; a full one takes no more. */
export const withDigit = (typed: string, digit: string, length: number): string => typed.length < length ? typed + digit : typed;

/**
 * Codes a stranger would try first: all digits alike, a run up or down (0 follows 9), two or three digits repeated, and
 * the keypad's middle column. The same rule as the phone's and the backend's.
 */
export function isEasyCode(code: string): boolean {
  const digits = [...code].map(Number);
  if (digits.length < 2) return true;
  const runs = (step: number) => digits.every((digit, index) => index === 0 || digit === (digits[index - 1] + step + 10) % 10);
  const repeats = (size: number) => digits.length > size && digits.length % size === 0 && digits.every((digit, index) => digit === digits[index % size]);
  return runs(0) || runs(1) || runs(9) || repeats(2) || repeats(3) || code === "2580";
}

// ---------- Items ----------

/** An item of a list, as locking sees it. */
export type LockItem = { id: string; type: Lockable; title: string; locked: boolean };

type EntryLike = { id: string; type: string; title: string; network?: string; primaryValue?: string; covered?: boolean };
type NoteLike = { id: string; title: string; locked?: boolean; covered?: boolean };
type PinLike = { id: string; title: string; locked?: boolean };

export const isLockedEntry = (entry: Pick<EntryLike, "type" | "network">): boolean => entry.type === "QUESTION" && entry.network === LOCK_MARK;

/** Everything a lock can be on, in the order the choosing page shows it: notes, questions, PINs, each by name. */
export function lockItems(notes: readonly NoteLike[], entries: readonly EntryLike[], pins: readonly PinLike[]): LockItem[] {
  const byName = (a: LockItem, b: LockItem) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }) || (a.id < b.id ? -1 : 1);
  return [
    ...notes.map((note): LockItem => ({ id: note.id, type: "NOTE", title: note.title, locked: note.locked === true })).sort(byName),
    ...entries.filter((entry) => entry.type === "QUESTION").map((entry): LockItem => ({ id: entry.id, type: "QUESTION", title: entry.title, locked: isLockedEntry(entry) })).sort(byName),
    ...pins.map((pin): LockItem => ({ id: pin.id, type: "PIN", title: pin.title, locked: pin.locked === true })).sort(byName),
  ];
}

/** What Lock and Remove lock would do with the ticked items. */
export function selection(items: readonly LockItem[], ticked: ReadonlySet<string>): { lock: string[]; remove: string[] } {
  const chosen = items.filter((item) => ticked.has(item.id));
  return { lock: chosen.filter((item) => !item.locked).map((item) => item.id), remove: chosen.filter((item) => item.locked).map((item) => item.id) };
}

/** Without what adds no name: a list or quote mark in front, and one of those, dots or a question mark at the end. */
const folded = (text: string) => text.trim().split(/\s+/).join(" ").toLowerCase().replace(/^["'“”„‘’«»#*•>-]+ */, "").replace(/["'“”„‘’«»#*•>.…? -]+$/, "");

/**
 * True for a question without a name of its own: its title is its question (`itemForm.ts` nameToSave, which keeps 120 characters),
 * holds all of it, or is a copy's, which adds " copy". Locked, lists call it "Security question", so locking offers a name first. The same rule as
 * `lock_code.rs` own_name.
 */
export function needsName(entry: Omit<EntryLike, "id">): boolean {
  if (entry.type !== "QUESTION" || entry.covered) return false;
  let name = entry.title.trim();
  while (/ copy$/i.test(name)) name = name.slice(0, -5).trimEnd();
  const cut = /(…|\.\.\.)$/.test(name);
  const asked = (entry.primaryValue ?? "").trim().toLowerCase();
  if (asked && name.toLowerCase().includes(asked)) return true;
  const [title, question] = [folded(name), folded(entry.primaryValue ?? "")];
  return title === "" || title === question || ((cut || title.length >= 60) && question.startsWith(title));
}

// ---------- Answers ----------

/** What the backend says when an item isn't open (`lib.rs` ITEM_LOCKED). */
export const ITEM_LOCKED = "This item is locked. Open it with your lock code first.";
export const isItemLocked = (failure: unknown): boolean => String(failure instanceof Error ? failure.message : failure) === ITEM_LOCKED;

/** What the keypad has to ask for before `item`: nothing, the code, or the master password alone. */
export function asksFor(locked: boolean, view: Pick<LockView, "state" | "passwordOnly"> | null): "nothing" | "code" | "password" {
  if (!locked || view?.state === "off") return "nothing";
  return !view || view.state === "unknown" || view.passwordOnly ? "password" : "code";
}
