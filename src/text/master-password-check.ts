/**
 * SEC-4: the master password rule (master_password_rule.rs) where a new master password is set, and
 * the prompt after unlocking with one that fails it (master_password_check.rs, MasterPasswordCheck.tsx).
 */
export const masterPasswordCheckText = {
  // The bar under a new master password
  weak: "Weak",
  strong: "Strong",
  veryStrong: "Very strong",
  tryWords: "Try four or more random words.",

  // Why a new master password is refused (`Reason` in master_password_rule.rs)
  tooShort: "Use at least 12 characters.",
  personal: "Words like your name, your email address or Nuvori are easy to guess.",
  commonPassword: "This is one of the most common passwords.",
  commonWithChanges: "A common password with small changes is easy to guess.",
  wordAndYear: "A common word plus a year is easy to guess.",
  wordAndNumbers: "A common word plus a few numbers or symbols is easy to guess.",
  singleWord: "A single word is easy to guess, even with capitals or swapped letters.",
  names: "Names are easy to guess.",
  keyboard: "Keys next to each other on the keyboard are easy to guess.",
  repeats: "Repeated letters or words are easy to guess.",
  sequence: "Runs like abcd or 4321 are easy to guess.",
  dates: "Dates and years are easy to guess.",
  tooSimple: "This password is easy to guess.",

  // After an unlock with a master password that fails the rule
  promptTitle: "Your master password is easy to guess",
  promptBody: "Backups and exports open with your master password alone, so anyone who gets a copy can keep guessing at it. Four or more random words make a strong password that's easy to remember.",
  promptNote: "Nuvori checked it on this PC as you unlocked and kept no copy. Not now hides this for 30 days.",
  changePassword: "Change password",
  notNow: "Not now",
} as const;
