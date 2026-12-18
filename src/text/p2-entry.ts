// On-screen text added in the phase 2 cleanup of the item pages: the item's details and editor, the
// password generator, the lists and codes. Kept out of src/strings.ts to keep merges simple.

export const p2EntryText = {
  /** The item page's menu beside Edit: Duplicate, then Delete. */
  moreActions: "More actions",

  /** The item page's photos. */
  noPhotos: "No photos yet",
  photosInfo: "Up to 20 photos per item, 10 MB each. The cover photo shows first.",

  /** The login editor's "Also fills on", with no websites besides its own. */
  noOtherWebsites: "No other websites.",

  /** The generator's fold for the symbol and minimum options. */
  moreOptions: "More options",
  moreOptionsHint: "Symbols to use and minimums",

  /** The auto-type picker, under its title. */
  autoTypeInto: "Into",
  autoTypeHowTitle: "How auto-type works",
  autoTypeHow: "Nuvori switches to that window, then types the username, Tab and the password.",

  /** The card editor's saved security code. */
  savedCodeHint: "Saved. Type a new code to replace it.",
} as const;
