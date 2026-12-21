// On-screen text for the quick search group of the app you came from (pages/SearchPalette.tsx,
// lib/paletteWindow.ts). Kept out of src/strings.ts to keep merges simple.

export const paletteWindowText = {
  /** The group's heading: "For Steam". */
  forWindow: (name: string) => `For ${name}`,
  /** When the name can't be told (a browser tab nothing matched by name). */
  forThisWindow: "For this window",
} as const;
