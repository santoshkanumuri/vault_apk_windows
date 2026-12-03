// On-screen text for the "Most used" mark on logins (src-tauri/src/item_usage.rs). Kept out of
// src/strings.ts to keep merges simple.

export const mostUsedText = {
  /** The mark's name, as a screen reader reads it with the row. */
  mostUsed: "Most used",
  /** The mark's tooltip. */
  hint: "One of the logins you use most on this PC"
} as const;
