// First run on a PC with no vault (Unlock.tsx, pages/FirstRun.tsx): "I use Nuvori on my phone" or
// "I'm new to Nuvori". Kept apart from the pages so the rules can be tested without a browser.
//
// The phone path creates this PC's vault with the phone's master password and goes straight to
// pairing. Pairing needs an unlocked vault here (`ensure_pairing_ready` in lib.rs) and the phone's
// master password for its password check (J-PAKE, enrollment.rs). A vault that already opens with
// that password is kept as it is (`adopt_pairing_password`), so the person types it only once: the
// pairing form is filled in from the first step.

/** What the person picked on the first screen: "" for nothing yet. */
export type FirstRunPath = "" | "phone" | "new";
/** The screen to show while this PC has no vault. */
export type FirstRunView = "choose" | "phone" | "new";

/** Android's and vault.rs's MIN_PASSWORD_LENGTH; pairing asks for the same. */
export const MIN_MASTER_PASSWORD = 12;

/** How long the phone path's password waits for the pairing form. It opens right after. */
export const PAIRING_HOLD_MS = 60_000;

/**
 * null while this PC has a vault: the unlock screens (lib/startFresh.ts) show as before. Otherwise
 * the choice first, then the path the person picked.
 */
export function firstRunView(snapshot: { vaultState: string }, path: FirstRunPath): FirstRunView | null {
  if (snapshot.vaultState === "locked" || snapshot.vaultState === "unlocked") return null;
  return path === "phone" || path === "new" ? path : "choose";
}

/**
 * Why the phone's master password can't be right yet: "empty", "short" or "" when it may be.
 * Counted in characters, as vault.rs and enrollment.rs count them, not in UTF-16 units.
 */
export function phonePasswordProblem(password: string): "" | "empty" | "short" {
  if (!password) return "empty";
  return Array.from(password).length < MIN_MASTER_PASSWORD ? "short" : "";
}

// The phone path's password, between creating the vault and the pairing form. Memory only, never
// storage, and briefly: it goes when the pairing form starts pairing or closes, or after
// PAIRING_HOLD_MS, whichever comes first. Until then the pairing form also holds it, like a typed one.
let held: { password: string; until: number } | null = null;
let release: ReturnType<typeof setTimeout> | undefined;

/** Keep the phone's master password for the pairing form that opens next. "" forgets it. */
export function holdPairingPassword(password: string, now = Date.now()): void {
  held = password ? { password, until: now + PAIRING_HOLD_MS } : null;
}

/** The password the phone path kept for pairing, or "" when there is none or it waited too long. */
export function heldPairingPassword(now = Date.now()): string {
  if (held && now > held.until) held = null;
  return held?.password ?? "";
}

export function forgetPairingPassword(): void {
  held = null;
}

/** The pairing form opened: keep the copy, also when it reopens straight after closing. */
export function keepPairingPassword(): void {
  if (release !== undefined) clearTimeout(release);
  release = undefined;
}

/**
 * The pairing form closed: forget the copy on the next turn, unless the form opens again first.
 * React's StrictMode closes and reopens every new form at once in development; that keeps it.
 */
export function releasePairingPassword(): void {
  keepPairingPassword();
  release = setTimeout(() => { release = undefined; forgetPairingPassword(); }, 0);
}
