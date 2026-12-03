// SEC-4: what the screens show for the master password rule (master_password_rule.rs). The rule
// itself runs in the backend (`check_master_password`), which also refuses a password that fails
// it when it's saved, so nothing here can let one through. Kept apart from the pages so it can be
// tested without a browser.

import { masterPasswordCheckText as text } from "../text/master-password-check.ts";

/** Why the rule refuses a password: `Reason` in master_password_rule.rs. */
export type MasterPasswordReason =
  | "tooShort" | "personal" | "commonPassword" | "commonWithChanges" | "wordAndYear" | "wordAndNumbers"
  | "singleWord" | "names" | "keyboard" | "repeats" | "sequence" | "dates" | "tooSimple";

/** `check_master_password`'s answer: `Verdict` in master_password_rule.rs. */
export type MasterPasswordVerdict = {
  /** Passes the rule: it may become the master password. */
  acceptable: boolean;
  /** zxcvbn's 0 to 4 scale: 3 or more when acceptable, 2 or less when not. */
  score: number;
  /** Why it fails; null when acceptable. */
  reason: MasterPasswordReason | null;
};

/** The Settings section that opens Change master password, from the prompt after an unlock. */
export const CHANGE_PASSWORD_SECTION = "change-master-password";

const reasons: Record<MasterPasswordReason, string> = {
  tooShort: text.tooShort,
  personal: text.personal,
  commonPassword: text.commonPassword,
  commonWithChanges: text.commonWithChanges,
  wordAndYear: text.wordAndYear,
  wordAndNumbers: text.wordAndNumbers,
  singleWord: text.singleWord,
  names: text.names,
  keyboard: text.keyboard,
  repeats: text.repeats,
  sequence: text.sequence,
  dates: text.dates,
  tooSimple: text.tooSimple,
};

/** Why a password is refused, in plain words, with the way to a strong one; "" when it passes. */
export function refusalText(verdict: MasterPasswordVerdict): string {
  if (verdict.acceptable) return "";
  const reason = verdict.reason ?? "tooSimple";
  // A reason this version doesn't know (a newer backend) reads as the general one.
  const why = Object.prototype.hasOwnProperty.call(reasons, reason) ? reasons[reason] : text.tooSimple;
  // Too short says what to do already.
  return reason === "tooShort" ? why : `${why} ${text.tryWords}`;
}

export type MeterView = {
  /** Bars lit, out of four (at least one is always lit). */
  score: 0 | 1 | 2 | 3 | 4;
  tone: "error" | "warning" | "success";
  label: string;
  hint: string;
};

/** The strength bar for a verdict: Strong or Very strong only when the rule accepts it. */
export function meterView(verdict: MasterPasswordVerdict): MeterView {
  const score = Number.isFinite(verdict.score) ? Math.min(4, Math.max(0, Math.round(verdict.score))) : 0;
  if (verdict.acceptable) {
    return { score: score >= 4 ? 4 : 3, tone: "success", label: score >= 4 ? text.veryStrong : text.strong, hint: "" };
  }
  const shown = Math.min(score, 2) as 0 | 1 | 2;
  return { score: shown, tone: shown < 2 ? "error" : "warning", label: text.weak, hint: refusalText(verdict) };
}
