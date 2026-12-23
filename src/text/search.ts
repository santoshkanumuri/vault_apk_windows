// On-screen text for searching everything (pages/SearchPalette.tsx, lib/searchEverything.ts) and for
// the filters that moved into the topbar beside each page's title (pages/items/Toolbar.tsx). Kept out
// of src/strings.ts to keep merges simple.

export const searchText = {
  // The palette's name, and the bottom bar's search button below 760 px wide.
  everything: "Search everything",

  // The palette
  placeholder: "Search everything",
  placeholderIn: (page: string) => `Search ${page}`,
  /** The chip that narrows a search to the page it was opened from (Ctrl+F). */
  scopeChip: (page: string) => `In ${page}`,
  widenScope: (page: string) => `Search everything, not only ${page}`,
  typesLabel: "Show results from",
  allChip: "All",
  recentlyOpened: "Recently opened",
  noResults: (query: string) => `No results for "${query}". Search looks at titles, usernames, websites, folders, card last 4, PIN names, passkeys, sign-ins, settings and help.`,
  noResultsIn: (query: string, page: string) => `No results for "${query}" in ${page}.`,
  searchEverythingInstead: "Search everything",
  typeToSearchIn: (page: string) => `Type to search ${page}.`,
  results: (count: number) => count === 1 ? "1 result" : `${count} results`,
  resultsIn: (count: number, page: string) => `${count === 1 ? "1 result" : `${count} results`} in ${page}`,
  noResultsAnnounced: "No results",
  keyThisPage: "this page",
  keyEverything: "everything",

  /** Result groups that aren't one of the vault's item types (those use the list's own name). */
  notes: "Notes",
  passkeys: "Passkeys",
  signIns: "Sign-ins",
  pins: "PINs",
  /** Under a PIN that isn't linked, or that is named like its linked item. */
  pin: "PIN",
  settings: "Settings",
  help: "Help",
  goTo: "Go to",

  // Result rows
  passkeyFor: (who: string) => who ? `Passkey for ${who}` : "Passkey",
  signInWith: (methods: string) => `Signs in with ${methods}`,
  helpIn: (section: string) => `Help · ${section}`,

  // Topbar filters
  provider: "Provider",
  allProviders: "All providers",
  count: (shown: number, total: number) => shown === total ? `${total}` : `${shown} of ${total}`,
  /** A list that the topbar's filters leave empty. */
  noneMatch: "Nothing here matches these filters.",
} as const;
