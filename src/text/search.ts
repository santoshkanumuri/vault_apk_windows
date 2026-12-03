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
  noResults: (query: string) => `No results for "${query}". Search looks at titles, usernames, websites, folders, card last 4, passkeys, sign-ins, settings and help.`,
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

/**
 * Places in Settings that search finds. Each one opens Settings at its section. The words are what
 * someone might type for it besides its title.
 */
export const settingsPlacesText = {
  security: { title: "Security", hint: "Lock, Windows Hello, auto-lock and copied secrets", words: "lock locking protect protection" },
  hello: { title: "Windows Hello", hint: "Unlock with your face, fingerprint or PIN", words: "hello fingerprint face pin biometric unlock" },
  masterPassword: { title: "Change master password", hint: "In Security", words: "master password change new forgot" },
  recoveryKit: { title: "Recovery Kit", hint: "In Security", words: "recovery kit forgot lost emergency print paper" },
  autoLock: { title: "Auto-lock", hint: "Lock after a while without use", words: "auto lock timeout idle minutes inactivity" },
  clipboard: { title: "Clear copied secrets", hint: "Clear the clipboard after copying", words: "clipboard copy copied clear seconds" },
  quickSearch: { title: "Quick search shortcut", hint: "Search your vault from any app", words: "quick search shortcut hotkey keyboard global" },
  autoType: { title: "Auto-type", hint: "Type a login into a desktop app", words: "auto type autotype desktop app hotkey keyboard" },
  passkeyProvider: { title: "Passkeys in Windows", hint: "Sign in with passkeys saved in Nuvori", words: "passkey passkeys provider windows webauthn" },
  screenCapture: { title: "Allow screenshots of Nuvori", hint: "In Security", words: "screenshot screen capture recording share" },
  browser: { title: "Browser extension", hint: "Fill logins in Chrome, Edge and Firefox", words: "browser extension chrome edge firefox brave reconnect fill" },
  theme: { title: "Theme", hint: "Light, dark or like Windows", words: "theme dark light mode appearance" },
  colors: { title: "Accent color", hint: "Accent and background colors", words: "accent color colour background appearance" },
  siteIcons: { title: "Website icons", hint: "In App settings", words: "website site icons logos favicon" },
  startAtSignIn: { title: "Start Nuvori when you sign in to Windows", hint: "In App settings", words: "start startup sign in windows boot launch" },
  importPasswords: { title: "Import passwords", hint: "From a browser or password manager export", words: "import csv bitwarden keepass chrome export move" },
  export: { title: "Export encrypted backup", hint: "In Your data", words: "export backup file save copy" },
  trash: { title: "Recently deleted", hint: "Restore deleted items", words: "trash bin deleted restore undo" },
  about: { title: "About Nuvori for Windows", hint: "Version and build", words: "about version build" },
  updates: { title: "Check for updates", hint: "New versions of Nuvori", words: "update updates upgrade version new release" },
  danger: { title: "Danger zone", hint: "Reset this PC's vault", words: "reset delete erase remove vault start over" },
} as const;
