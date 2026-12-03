// "Forgot it? Set a new one" (forgot_password.rs): Windows Hello stands in for a forgotten master
// password while it could still open the vault on its own. Kept apart from the pages so the rules
// can be tested without a browser. The backend checks all of it again, and the Windows Hello
// prompt runs there, so nothing here can allow a change on its own.

import type { HelloUnlock } from "./helloWindow.ts";

/** Settings section that opens Change master password for a forgotten password. */
export const FORGOT_SECTION = "forgot-password";

/** The create-vault and Change master password minimum. */
export const MIN_PASSWORD_LENGTH = 12;

/**
 * What Windows Hello can do for a forgotten master password now:
 * - `hello`: it still opens the vault, so unlock with it and set a new password.
 * - `paired`: this PC is paired, so, as with Change master password, only the phone changes it.
 * - `closed`: it's on, but only the master password opens the vault until it is entered again.
 * - `everyUnlock`: the master password is asked for at every unlock, so Windows Hello never opens the vault alone.
 * - `unavailable`: it's on in Nuvori, but Windows can't use it now (no PIN, face or fingerprint).
 * - `off`: Windows Hello unlock isn't set up.
 * - `checking`: still asking Windows whether Windows Hello works.
 */
export type ForgotRoute = "hello" | "paired" | "closed" | "everyUnlock" | "unavailable" | "off" | "checking";

/**
 * `state` is the app snapshot: while locked `enrolled` is unknown and false, so a paired PC hears
 * it only after unlocking. `available` is whether Windows Hello works on this PC now, or `null`
 * while that is being checked. A build without `helloUnlock` counts as inside the window, as the
 * lock screen does (`helloLockScreen`).
 */
export function forgotRoute(state: { helloEnabled: boolean; helloUnlock?: HelloUnlock; enrolled?: boolean }, available: boolean | null): ForgotRoute {
  if (state.enrolled) return "paired";
  if (!state.helloEnabled) return "off";
  const unlock = state.helloUnlock ?? "ready";
  if (unlock === "off") return "off";
  if (unlock === "everyUnlock") return "everyUnlock";
  if (unlock === "password") return "closed";
  if (available === null) return "checking";
  return available ? "hello" : "unavailable";
}

/** What stops the new password from being saved: the same checks as Change master password. */
export type NewPasswordProblem = "" | "tooShort" | "mismatch";

export function newPasswordProblem(replacement: string, confirmation: string): NewPasswordProblem {
  if (replacement.length < MIN_PASSWORD_LENGTH) return "tooShort";
  if (replacement !== confirmation) return "mismatch";
  return "";
}

/** Whether a failed attempt was the person canceling Windows Hello ("Windows Hello was canceled"). */
export function helloCanceled(error: unknown): boolean {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return /\bcancel+ed\b/i.test(text);
}

/**
 * A failed Windows Hello unlock on the lock screen's "Forgot the password?" view. `unlock_hello`
 * words its errors for the plain unlock screen ("Use your master password"), which doesn't fit
 * someone who doesn't know it, so the view words them itself; "" keeps the error as it is.
 */
export type ForgotHelloError = "" | "canceled" | "lockedOut" | "savedUnlock" | "closed" | "everyUnlock" | "off" | "notConfirmed";

export function forgotHelloError(error: unknown): ForgotHelloError {
  const text = (typeof error === "string" ? error : error instanceof Error ? error.message : "").toLowerCase();
  if (!text) return "";
  if (helloCanceled(text)) return "canceled";
  if (text.includes("locked after too many tries")) return "lockedOut";
  if (text.includes("can't open the saved unlock") || text.includes("saved unlock key is invalid") || text.includes("saved by a newer version")) return "savedUnlock";
  if (text.includes("windows hello works again after that")) return "closed";
  if (text.includes("at every unlock")) return "everyUnlock";
  if (text.includes("set up windows hello")) return "off";
  if (text.includes("could not verify you") || text.includes("master password")) return "notConfirmed";
  return "";
}
