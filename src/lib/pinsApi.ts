import { listen } from "@tauri-apps/api/event";
import { call, usingDevMock } from "./api";
import type { PinItem } from "./pins";

// The PIN commands (src-tauri/src/pins.rs). A PIN's value comes back from `reveal` alone, after a check of
// its own every time; a copy never passes through the window.

export type PinDraft = {
  id?: string;
  title: string;
  linkedId: string;
  /** Left out, a saved PIN stays as it is. */
  pin?: string;
};

export type PinAccess =
  | { status: "shown"; pin: string }
  | { status: "copied"; seconds: number }
  | { status: "empty" }
  | { status: "notConfirmed"; canceled: boolean }
  | { status: "wrongPassword"; left: number }
  | { status: "locked" };

export const pinsApi = {
  list: () => call<PinItem[]>("list_pins"),
  save: (draft: PinDraft) => call<PinItem>("save_pin", { draft }),
  delete: (id: string) => call<void>("delete_pin", { id }),
  /** Windows Hello without a password; the master password with one. */
  reveal: (id: string, password?: string) => call<PinAccess>("reveal_pin", { id, password: password ?? null }),
  copy: (id: string, clearAfterSeconds: number, password?: string) => call<PinAccess>("copy_pin", { id, clearAfterSeconds, password: password ?? null }),
  /** The PIN on screen was hidden, or its dialog closed. */
  hide: () => call<void>("hide_pin"),
  /** Keeps every window out of screenshots and screen sharing while a PIN may be on screen. */
  protectScreen: (on: boolean) => call<void>("protect_pin_screen", { on }),
};

/** Runs `handler` when the main window was minimized, hidden or closed. Returns the unsubscribe function. */
export function onPinsHidden(handler: () => void): () => void {
  if (usingDevMock) return () => {};
  const pending = listen("pins-hidden", handler);
  return () => { void pending.then((unlisten) => unlisten()).catch(() => {}); };
}
