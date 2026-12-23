// Ways back in (CARE-1): one read-only Settings page that shows what would bring the vault back if this PC
// were lost or the master password forgotten, and when each was last checked. The same rules as Android
// `WaysBackInRules`. Everything is read on this PC and nothing is sent. A missing safety net is a neutral row
// with an action, never red. Kept apart from the page so `node --test` covers the rules.
import type { ForgotRoute } from "./forgotPassword.ts";
import { lostText } from "../text/lost.ts";
import { waysBackInText as text } from "../text/ways-back-in.ts";

const DAY = 86_400_000;
/** The Recovery Kit page suggests Check the kit after about a year without a check (the backup check: 6 months). */
export const KIT_CHECK_EVERY_MS = 365 * DAY;

/**
 * The Windows Hello row says what Forgot it? would do ([forgotRoute], the lock screen's own rule), so the two
 * never disagree. A paired PC: only the managing phone sets the group's password.
 */
export function forgotRow(route: ForgotRoute, managerName?: string, managerLost = false): { managing: boolean; description: string } {
  switch (route) {
    case "hello": return { managing: false, description: text.helloHere };
    case "paired": return { managing: true, description: managerLost ? lostText.waysMarked(managerName || text.managingUnnamed) : managerName ? text.managingCan(managerName) : text.managingCanUnnamed };
    case "closed": return { managing: false, description: text.helloClosed };
    case "everyUnlock": return { managing: false, description: text.helloEveryUnlock };
    case "unavailable": return { managing: false, description: text.helloUnavailable };
    case "off": return { managing: false, description: text.helloOff };
    case "checking": return { managing: false, description: text.helloChecking };
  }
}

export type DriveRow = "off" | "noBackupYet" | "backedUp" | "needsAttention";

/** `warning`: the backup health warning (overdue or failing) Home shows; it keeps its own warning tone here. */
export function driveRow(enabled: boolean, lastBackupAt: number, warning: boolean, needsSignIn: boolean): DriveRow {
  if (!enabled) return "off";
  if (warning || needsSignIn) return "needsAttention";
  return lastBackupAt > 0 ? "backedUp" : "noBackupYet";
}

/**
 * The Recovery Kit page's one line: true when the kit hasn't been checked for [KIT_CHECK_EVERY_MS], counted from
 * when it was made while it was never checked. A clock that moved backwards suggests nothing. Never a notification.
 */
export function kitCheckDue(createdAt: number, checkedAt: number, now: number): boolean {
  const since = checkedAt > 0 ? checkedAt : createdAt;
  return since > 0 && now >= since && now - since > KIT_CHECK_EVERY_MS;
}

/** Whole months (of 30 days) between `at` and `now`. */
export function months(at: number, now: number): number {
  return Math.floor(Math.max(0, now - at) / (30 * DAY));
}

/** The one line, or null before it's due. */
export function kitCheckLine(createdAt: number, checkedAt: number, now: number): string | null {
  if (!kitCheckDue(createdAt, checkedAt, now)) return null;
  return checkedAt > 0 ? text.kitDueChecked(months(checkedAt, now)) : text.kitDueNever(months(createdAt, now));
}
