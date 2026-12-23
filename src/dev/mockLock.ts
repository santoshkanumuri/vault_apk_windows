// The lock code (lock_commands.rs, locked_items.rs) for the browser preview (dev/mock.ts). Synthetic data only. The code is
// 2580, or 258025 with ?locksix; any master password but "wrong" is right. By default a paired phone set the code.
// In the URL: ?lockhere (this PC is in no group, so it sets the code), ?lockoff, ?lockunknown (no code is known here),
// ?lockfive (four wrong codes already), ?lockwait (a phone that can't read locks yet).
import type { LocalNote, VaultEntry } from "../lib/api";
import { ITEM_LOCKED, LOCK_MARK, type LockView } from "../lib/lock";
import { MOCK_LOCK_CLOSED, type LockAnswer } from "../lib/lockApi";
import { mockPinLocked, mockPinTitles, mockSetPinLocks } from "./mockPins";

const has = (flag: string) => typeof window !== "undefined" && window.location.search.includes(flag);
export const mockLockHere = has("lockhere");
const lock = {
  state: (has("lockoff") ? "off" : has("lockunknown") ? "unknown" : "on") as LockView["state"],
  code: has("locksix") ? "258025" : "2580",
  scramble: true, wrong: has("lockfive") ? 4 : 0, wrongPasswords: 0, open: "", confirmed: false,
};

type Vault = { entries: VaultEntry[]; notes: LocalNote[]; enrolled: boolean };
type Hooks = { changed: () => void; lockVault: () => void; log: (message: string) => void };

/** Sample items that are locked from the start, by title. */
export function seedLocks(vault: Vault, titles: readonly string[]) {
  vault.entries = vault.entries.map((entry) => entry.type === "QUESTION" && titles.includes(entry.title) ? { ...entry, network: LOCK_MARK } : entry);
  vault.notes = vault.notes.map((note) => titles.includes(note.title) ? { ...note, locked: true } : note);
  mockSetPinLocks(mockPinTitles().filter((pin) => titles.includes(pin.title)).map((pin) => pin.id), true);
}

// The window can't tell a preview apart from the app going out of sight, so the tab's own event stands in for minimizing.
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") mockCloseLocked(); });
export function mockCloseLocked() {
  lock.open = "";
  lock.confirmed = false;
  window.dispatchEvent(new Event(MOCK_LOCK_CLOSED));
}

const marked = (vault: Vault, id: string) => vault.notes.find((note) => note.id === id)?.locked === true
  || vault.entries.some((entry) => entry.id === id && entry.type === "QUESTION" && entry.network === LOCK_MARK) || mockPinLocked(id);
const closed = (vault: Vault, id: unknown) => typeof id === "string" && lock.state !== "off" && marked(vault, id) && lock.open !== id;

/** A note's or question's own text is no name to show (locked_items.rs `covered_title`). */
const coverNote = (note: LocalNote): LocalNote => ({
  ...note, title: note.title.trim() && note.title.trim() !== note.body.split("\n")[0].trim() ? note.title : "Note", body: "", rich: "", covered: true, photoCount: 0,
});
const coverEntry = (entry: VaultEntry): VaultEntry => ({
  ...entry, title: entry.title.trim() && entry.title.trim() !== entry.primaryValue.trim() ? entry.title : "Security question",
  primaryValue: "", secondaryValue: "", tertiaryValue: "", fourthValue: "", notes: "", covered: true, photoCount: 0,
});

/** Refuses what the backend refuses for a locked item that isn't open. */
export function refuseLocked(command: string, args: Record<string, unknown>, vault: Vault) {
  const id = command === "save_entry" ? (args.entry as VaultEntry).id : command === "save_pin" ? (args.draft as { id?: string }).id
    : ["save_note", "delete_note", "delete_entry", "delete_pin", "duplicate_note", "duplicate_entry", "reveal_pin", "copy_pin"].includes(command) ? args.id
    : ["list_entry_photos", "add_entry_photo"].includes(command) ? args.entryId : null;
  if (closed(vault, id)) throw ITEM_LOCKED;
}

/** What a list or a save hands to the window: a locked item without its content. */
export function coverLocked(command: string, answer: unknown): unknown {
  if (lock.state === "off") return answer;
  const note = (item: LocalNote) => item.locked ? coverNote(item) : item;
  const entry = (item: VaultEntry) => item.type === "QUESTION" && item.network === LOCK_MARK ? coverEntry(item) : item;
  switch (command) {
    case "list_notes": return (answer as LocalNote[]).map(note);
    case "list_entries": return (answer as VaultEntry[]).map(entry);
    case "save_note": case "duplicate_note": return note(answer as LocalNote);
    case "save_entry": case "duplicate_entry": return entry(answer as VaultEntry);
    default: return answer;
  }
}

function view(vault: Vault): LockView {
  const manages = !vault.enrolled;
  const lockedItems = vault.notes.filter((item) => item.locked).length + vault.entries.filter((item) => item.type === "QUESTION" && item.network === LOCK_MARK).length + mockPinTitles().filter((pin) => pin.locked).length;
  return {
    state: lock.state, digits: lock.state === "on" ? lock.code.length : null, scramble: lock.scramble, shared: vault.enrolled, manages,
    managerName: manages ? null : "Pixel 8", waiting: has("lockwait") ? "Update Nuvori on Pixel 8 to use the lock code." : null,
    lockedItems, guardsItems: lock.state === "on" || lockedItems > 0,
    passwordOnly: lock.state === "unknown" || lock.state === "on" && lock.wrong >= 5,
  };
}

function check(args: Record<string, unknown>, hooks: Hooks): LockAnswer | null {
  if (typeof args.password === "string") {
    if (args.password !== "wrong") { lock.wrong = 0; lock.wrongPasswords = 0; return null; }
    if (++lock.wrongPasswords < 5) return { status: "wrongPassword", left: 5 - lock.wrongPasswords };
    lock.wrongPasswords = 0;
    hooks.lockVault();
    return { status: "vaultLocked" };
  }
  if (lock.state !== "on" || lock.wrong >= 5) return { status: "passwordOnly" };
  if (args.code === lock.code) { lock.wrong = 0; return null; }
  hooks.log("Wrong lock code");
  return ++lock.wrong >= 5 ? { status: "passwordOnly" } : { status: "wrongCode", left: 5 - lock.wrong };
}

/** Pairing with anything locked: this PC's own master password first (lock_commands.rs `before_pairing`). */
export function mockBeforePairing(current: unknown, vault: Vault, hooks: Hooks): LockAnswer | null {
  if (!view(vault).guardsItems) return null;
  if (typeof current !== "string" || !current) throw "This PC has locked items. Enter this PC's master password too.";
  return check({ password: current }, hooks);
}

export const isLockCommand = (command: string) => ["lock_code_view", "open_locked_item", "read_locked_item", "close_locked_item", "lock_items", "remove_item_locks",
  "confirm_lock_code_change", "forget_lock_code_change", "set_lock_code", "turn_off_lock_code", "set_lock_scramble", "set_item_favorite", "protect_locked_screen"].includes(command);

export function mockLock(command: string, args: Record<string, unknown>, vault: Vault, hooks: Hooks): unknown {
  const typed = typeof args.code === "string" || typeof args.password === "string";
  const whole = (id: string) => ({ note: vault.notes.find((note) => note.id === id) ?? null, entry: vault.entries.find((entry) => entry.id === id) ?? null });
  const setMarks = (ids: readonly string[], on: boolean) => {
    const count = ids.filter((id) => marked(vault, id) !== on).length;
    vault.notes = vault.notes.map((note) => ids.includes(note.id) ? { ...note, locked: on } : note);
    vault.entries = vault.entries.map((entry) => ids.includes(entry.id) && entry.type === "QUESTION" ? { ...entry, network: on ? LOCK_MARK : "" } : entry);
    mockSetPinLocks(ids, on);
    hooks.changed();
    return count;
  };
  switch (command) {
    case "lock_code_view": return view(vault);
    case "protect_locked_screen": return null;
    case "close_locked_item": if (lock.open === args.id) lock.open = ""; return null;
    case "open_locked_item": {
      const id = String(args.id);
      if (typed) {
        const refused = check(args, hooks);
        if (refused) return refused;
        lock.open = id;
      } else if (closed(vault, id)) throw ITEM_LOCKED;
      return { status: "open", item: mockPinTitles().some((pin) => pin.id === id) ? null : whole(id) } satisfies LockAnswer;
    }
    case "read_locked_item":
      if (closed(vault, args.id)) throw ITEM_LOCKED;
      return whole(String(args.id));
    case "lock_items": {
      if (lock.state !== "on") throw "The lock code is off.";
      const waiting = view(vault).waiting;
      if (waiting) throw waiting;
      lock.open = "";
      const count = setMarks(args.ids as string[], true);
      hooks.log(`Items locked: ${count}`);
      return count;
    }
    case "remove_item_locks": {
      const ids = args.ids as string[];
      if (typed) { const refused = check(args, hooks); if (refused) return refused; }
      else if (ids.some((id) => closed(vault, id))) throw ITEM_LOCKED;
      return { status: "done", count: setMarks(ids, false) } satisfies LockAnswer;
    }
    case "confirm_lock_code_change": {
      const refused = check(args, hooks);
      if (refused) return refused;
      lock.confirmed = true;
      return { status: "done", count: 0 } satisfies LockAnswer;
    }
    case "forget_lock_code_change": lock.confirmed = false; return null;
    case "set_lock_code":
      if (!lock.confirmed) throw "Enter your master password again.";
      lock.confirmed = false; lock.code = String(args.code); lock.state = "on"; lock.wrong = 0; lock.open = "";
      hooks.changed();
      return view(vault);
    case "turn_off_lock_code": {
      const refused = check(args, hooks);
      if (refused) return refused;
      lock.state = "off"; hooks.changed();
      return { status: "done", count: 0 } satisfies LockAnswer;
    }
    case "set_lock_scramble": lock.scramble = args.on === true; hooks.changed(); return view(vault);
    case "set_item_favorite": {
      const favorite = args.favorite === true;
      vault.notes = vault.notes.map((note) => note.id === args.id ? { ...note, favorite } : note);
      vault.entries = vault.entries.map((entry) => entry.id === args.id ? { ...entry, favorite } : entry);
      hooks.changed();
      return null;
    }
    default: throw `Command ${command} not found`;
  }
}
