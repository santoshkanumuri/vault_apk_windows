// On-screen text for live codes in search results (pages/search/PaletteCode.tsx). Kept out of
// src/strings.ts to keep merges simple.

export const searchCodesText = {
  /** The code button's name, read as "Copy code for GitHub, 482 913". */
  copyCodeFor: (title: string, code: string) => `Copy code for ${title}, ${code}`,
  /** Before the first code is worked out, as on the Codes page. */
  placeholder: "––– –––",
} as const;
