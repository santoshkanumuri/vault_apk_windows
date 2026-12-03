// On-screen text for the quick search palette's copy keys (SearchPalette.tsx, lib/paletteKeys.ts).
// Kept out of src/strings.ts to keep merges simple.

export const quickSearchKeysText = {
  shift: "Shift",
  /** Footer: what each key copies, after its keys (as "move", "open" and "copy secret" there). */
  username: "username",
  password: "password",
  code: "code",
  /** A copy key on an item that has nothing of that kind. */
  nothingToCopy: {
    username: "No username to copy for this item.",
    password: "No password to copy for this item.",
    code: "No one-time code for this item. A login has one once you link a code to it.",
  },
  /** An action button's name, with the item it belongs to. */
  actionFor: (action: string, title: string) => `${action} for ${title || "Untitled"}`,
} as const;
