// The PIN commands (pins.rs) for the browser preview (dev/mock.ts). Synthetic data only.
// In the URL: ?nopins (none yet), ?fewpins (three, all alike), ?pinswait (a phone that can't read PINs yet),
// ?nohello (no Windows Hello, so the master password asks) and ?hellocancel (its prompt is always canceled).
import type { VaultEntry } from "../lib/api";
import { PIN_LIMITS, normalizePin, type PinItem } from "../lib/pins";
import type { PinAccess, PinDraft } from "../lib/pinsApi";

const has = (flag: string) => typeof window !== "undefined" && window.location.search.includes(flag);
export const mockPinFlags = { hello: !has("nohello"), waitingOn: has("pinswait") ? ["Pixel 8"] : [] as string[] };

type Saved = PinItem & { pin: string };
type Trash = (item: { itemId: string; title: string; data: Saved }) => void;

const state = { pins: [] as Saved[], wrong: 0, shown: "", next: 1 };

/** For Home's summary, as home_counts.rs. */
export const mockPinCount = () => state.pins.length;

/** Sample PINs, linked to the sample cards and logins by title. */
export function seedPins(entries: readonly VaultEntry[]) {
  const link = (type: VaultEntry["type"], title: string) => entries.find((entry) => entry.type === type && entry.title === title)?.id ?? "";
  const samples: Array<[string, string, string]> = [
    ["Travel card PIN", "4821", link("CARD", "Travel card")],
    ["Travel card Mobile PIN", "704218", link("CARD", "Travel card")],
    ["Groceries debit PIN", "8351", link("CARD", "Groceries debit")],
    ["Everyday credit PIN", "2094", link("CARD", "Everyday credit")],
    ["Home bills PIN", "19283746", link("CARD", "Home bills")],
    ["Netflix", "5167", link("PASSWORD", "Netflix")],
    ["Bank of Example app", "39A07*", link("PASSWORD", "Bank of Example")],
    ["Front door", "4490#", ""],
    ["Gym locker", "381", ""],
    ["Phone SIM", "1205", ""],
    ["Home alarm", "8846", ""],
    ["Work laptop", "1234567890123456", ""],
    ["Splitwise", "", ""],
  ];
  const wanted = has("nopins") ? [] : has("fewpins") ? samples.slice(7, 10) : samples;
  state.pins = wanted.map(([title, pin, linkedId]) => ({ id: `mock-pin-${state.next++}`, title, pin, linkedId, locked: false, updatedAt: Date.now() - state.next * 3_600_000 }));
}

const listed = ({ pin: _pin, ...item }: Saved): PinItem => item;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A restored card or login has a new ID, and a removed duplicate hands its PINs over (pins::move_links). */
export function mockMovePins(from: string, to: string) {
  state.pins = state.pins.map((item) => item.linkedId === from ? { ...item, linkedId: to } : item);
}

export function mockRestorePin(data: unknown): { kind: "entry"; id: string; type: "PIN" } {
  const restored = { ...(data as Saved), id: `mock-pin-${state.next++}`, updatedAt: Date.now() };
  state.pins.push(restored);
  return { kind: "entry", id: restored.id, type: "PIN" };
}

/** The locks (mockLock.ts). */
export const mockPinTitles = (): PinItem[] => state.pins.map(listed);
export const mockPinLocked = (id: string) => state.pins.some((item) => item.id === id && item.locked === true);
export function mockSetPinLocks(ids: readonly string[], locked: boolean) {
  state.pins = state.pins.map((item) => ids.includes(item.id) ? { ...item, locked } : item);
}

/** Like the backend's check: null when it passed. */
async function check(password: unknown, lock: () => void): Promise<PinAccess | null> {
  if (typeof password !== "string") {
    await wait(900);
    return has("hellocancel") ? { status: "notConfirmed", canceled: true } : null;
  }
  if (password !== "wrong") { state.wrong = 0; return null; }
  state.wrong++;
  if (state.wrong < PIN_LIMITS.wrongPasswords) return { status: "wrongPassword", left: PIN_LIMITS.wrongPasswords - state.wrong };
  state.wrong = 0;
  lock();
  return { status: "locked" };
}

export async function mockPins(command: string, args: Record<string, unknown>, hooks: { changed: () => void; lock: () => void; trash: Trash }): Promise<unknown> {
  const found = state.pins.find((item) => item.id === args.id);
  switch (command) {
    case "list_pins": return state.pins.map(listed);
    case "save_pin": {
      const draft = args.draft as PinDraft;
      const typed = draft.pin === undefined ? null : normalizePin(draft.pin);
      if (typed && typed.pin === null) throw "Enter the PIN.";
      const before = state.pins.find((item) => item.id === draft.id);
      if (!before && mockPinFlags.waitingOn.length) throw `Update Nuvori on ${mockPinFlags.waitingOn[0]} to add PINs.`;
      if (before?.pin && typed?.pin && typed.pin !== before.pin) hooks.trash({ itemId: before.id, title: `${before.title} (old)`, data: { ...before, title: `${before.title} (old)` } });
      const saved: Saved = { id: before?.id ?? `mock-pin-${state.next++}`, title: draft.title, linkedId: draft.linkedId, pin: typed?.pin ?? before?.pin ?? "", updatedAt: Date.now(), locked: before?.locked === true };
      state.pins = [...state.pins.filter((item) => item.id !== saved.id), saved];
      hooks.changed();
      return listed(saved);
    }
    case "delete_pin":
      if (!found) throw "That PIN no longer exists.";
      hooks.trash({ itemId: found.id, title: found.title, data: found });
      state.pins = state.pins.filter((item) => item !== found);
      hooks.changed();
      return null;
    case "hide_pin": state.shown = ""; return null;
    case "protect_pin_screen": return null;
    case "reveal_pin": case "copy_pin": {
      if (!found) throw "That PIN no longer exists.";
      if (!(command === "copy_pin" && state.shown === found.id)) {
        const refused = await check(args.password, hooks.lock);
        if (refused) return refused;
      }
      if (!found.pin) return { status: "empty" } satisfies PinAccess;
      if (command === "copy_pin") {
        const asked = Number(args.clearAfterSeconds) || PIN_LIMITS.clipboardMaxSeconds;
        return { status: "copied", seconds: Math.min(asked, PIN_LIMITS.clipboardMaxSeconds) } satisfies PinAccess;
      }
      state.shown = found.id;
      return { status: "shown", pin: found.pin } satisfies PinAccess;
    }
    default: throw `Command ${command} not found`;
  }
}
