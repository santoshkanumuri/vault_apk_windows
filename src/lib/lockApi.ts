import { listen } from "@tauri-apps/api/event";
import { call, usingDevMock, type LocalNote, type VaultEntry } from "./api";
import type { LockView } from "./lock";

// The lock code's commands (src-tauri/src/lock_commands.rs). The backend holds which item is open and checks every code;
// a locked item's content comes from `open` and `read` alone.

/** An open item, whole. A PIN has nothing to show here: its own check comes next. */
export type OpenedItem = { note: LocalNote | null; entry: VaultEntry | null };

export type LockAnswer =
  | { status: "open"; item: OpenedItem | null }
  | { status: "done"; count: number }
  | { status: "wrongCode"; left: number }
  | { status: "passwordOnly" }
  | { status: "wrongPassword"; left: number }
  | { status: "vaultLocked" }
  /** The window was hidden, or the vault or the code changed, while the check ran. */
  | { status: "closed" };

/** The lock code or the master password, or neither for what needs no check. */
export type LockKey = { code?: string; password?: string };
const key = ({ code, password }: LockKey) => ({ code: code ?? null, password: password ?? null });

export const lockApi = {
  view: () => call<LockView>("lock_code_view"),
  open: (id: string, typed: LockKey = {}) => call<LockAnswer>("open_locked_item", { id, ...key(typed) }),
  /** The open item again, after a save or a sync. */
  read: (id: string) => call<OpenedItem>("read_locked_item", { id }),
  /** Its page was left. */
  close: (id: string) => call<void>("close_locked_item", { id }),
  /** Needs no check. Returns how many were locked now. */
  lock: (ids: string[]) => call<number>("lock_items", { ids }),
  /** One check for all of them. */
  removeLocks: (ids: string[], typed: LockKey = {}) => call<LockAnswer>("remove_item_locks", { ids, ...key(typed) }),
  /** The master password, before `setCode`: it allows one change within two minutes, until `forgetChange`. */
  confirmChange: (password: string) => call<LockAnswer>("confirm_lock_code_change", { password }),
  /** The page left without a new code: the next one asks for the master password again. */
  forgetChange: () => call<void>("forget_lock_code_change"),
  /** Turns the lock code on or changes it. */
  setCode: (code: string) => call<LockView>("set_lock_code", { code }),
  turnOff: (password: string) => call<LockAnswer>("turn_off_lock_code", { password }),
  setScramble: (on: boolean) => call<LockView>("set_lock_scramble", { on }),
  /** Star or pin on the stored item: a covered copy is never saved back. */
  setFavorite: (id: string, favorite: boolean) => call<void>("set_item_favorite", { id, favorite }),
  /** Keeps every window out of screenshots and screen sharing while the keypad or an open item is on screen. */
  protectScreen: (on: boolean) => call<void>("protect_locked_screen", { on }),
};

/** The dev mock's stand-in for the event, sent on `window`. */
export const MOCK_LOCK_CLOSED = "nuvori-mock-locked-items-closed";

/** Runs `handler` when the backend closed what was open: the window was minimized or hidden, or the vault changed. */
export function onLockedItemsClosed(handler: () => void): () => void {
  if (usingDevMock) {
    window.addEventListener(MOCK_LOCK_CLOSED, handler);
    return () => window.removeEventListener(MOCK_LOCK_CLOSED, handler);
  }
  const pending = listen("locked-items-closed", handler);
  return () => { void pending.then((unlisten) => unlisten()).catch(() => {}); };
}
