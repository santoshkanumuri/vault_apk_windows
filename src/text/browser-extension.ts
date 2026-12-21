// On-screen text for getting the browser extension (Settings > Browser extension). Kept out of
// src/strings.ts to keep merges simple. The store addresses are in src/lib/extensionStores.ts.

export const browserExtensionText = {
  getTheExtension: "Get the extension",
  chromeWebStore: "Chrome Web Store",
  firefoxAddOns: "Firefox Add-ons",
  /** The row shown when Nuvori has no list of this PC's browsers. */
  getTheExtensionDescription: "Chrome, Edge and Brave get it from the Chrome Web Store, Firefox from Firefox Add-ons.",
  /** Under a connected browser that hasn't used the extension yet. */
  addItTo: (name: string) => `Add the extension to ${name} to fill logins there.`,
  edgeAllowOtherStores: "Edge asks you to allow extensions from other stores first.",
  /** Under the list, when a row offers the extension. */
  opensInDefaultBrowser: "Each browser's button opens its store page in that browser. If Nuvori can't start it, the page opens in your default browser instead: open the store in the right browser and search for Nuvori Password Fill.",
  getButtonLabel: (name: string) => `Get the extension for ${name}`,
  couldntOpen: "Couldn't open the store page.",
  /** Set up the extension, step 1. */
  installStep: "Install Nuvori Password Fill. Chrome, Edge and Brave: Chrome Web Store. Firefox: Firefox Add-ons. In Edge, first allow extensions from other stores.",
  developerNote: "For development: choose Load unpacked on the browser's extensions page and pick the extension folder.",
} as const;
