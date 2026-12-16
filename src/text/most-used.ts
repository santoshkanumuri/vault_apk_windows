// On-screen text for "Most used" and the use counts of logins (src-tauri/src/item_usage.rs,
// item_usage_sync.rs). Kept out of src/strings.ts to keep merges simple.

export const mostUsedText = {
  /** The mark's name, as a screen reader reads it with the row. */
  mostUsed: "Most used",
  /** The mark's tooltip. */
  hint: "One of the logins you use most",
  /** A row's count on the Passwords list. */
  uses: (count: number) => count === 1 ? "1 use" : `${count.toLocaleString()} uses`,
  /** The detail's count line. */
  usedTimes: (count: number) => count === 1 ? "Used once" : `Used ${count.toLocaleString()} times`,
  /** The detail's split, when other devices used it too. */
  split: (here: number, others: number) => `${here.toLocaleString()} on this PC, ${others.toLocaleString()} on your other devices`,
  /** Sort choices. */
  suggested: "Suggested",
  mostUsedFirst: "Most used",
  /** Settings. */
  showUseCounts: "Show use counts",
  showUseCountsOn: "The Passwords list shows how often you used each login on all your devices. Only on this PC.",
  showUseCountsOff: "Off on this PC. The Most used flame and the order stay.",
  resetUseCounts: "Reset use counts",
  resetUseCountsRow: "Start every count again at 0, on all your devices.",
  resetConfirmTitle: "Reset use counts?",
  resetConfirmMessage: "Every login's count goes back to 0, and the Most used flames go away until you use your logins again. Your other devices reset when they sync.",
  reset: "Reset",
  resetDone: "Use counts reset. Your other devices reset when they sync.",
  couldNotReset: "Couldn't reset the use counts",
} as const;
