// On-screen text for covers in lists (app/covers.tsx). Kept out of src/strings.ts to keep merges simple.

export const coversText = {
  /** Settings > Appearance. */
  showCovers: "Cover photos in lists",
  showCoversInfo: "Notes, contact details and security questions show the photo you set as their cover in lists and search. Logins keep their logos and cards their faces. A cover set before this update shows once you open the photo and choose Show in lists. Photos stay encrypted on this PC, and covers never show in quick search over other apps, auto-type, the browser extension or on the watch. Anyone who can see your screen sees them too, so turn this off if a cover is private.",
  /** The photo viewer, on a cover from before this update (older versions made the first photo the cover by themselves). */
  showInLists: "Show in lists",
  showInListsHint: "This cover was set before covers showed in lists. Choose Show in lists to show it there.",
  shownInLists: "Cover shows in lists",
  couldNotShow: "Couldn't show the cover in lists",
} as const;
