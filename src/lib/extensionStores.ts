// Where to get the Nuvori Password Fill browser extension. The same store pages as README.md and the
// website. Edge, Brave and the other Chromium browsers install it from the Chrome Web Store; Firefox
// and its forks from Firefox Add-ons.

export type ExtensionStore = "chrome" | "firefox";

export const EXTENSION_STORE_URLS: Readonly<Record<ExtensionStore, string>> = {
  chrome: "https://chromewebstore.google.com/detail/lpohaakdindhljdhpofnfmggbfllgdil",
  firefox: "https://addons.mozilla.org/en-US/firefox/addon/nuvori-password-fill/",
};

/** The fields of a detected browser (api.ts `Browser`) this needs. */
type BrowserLike = { id: string; family: string; connected: boolean; lastSeen: number | null };

/** The store for what a browser is built on, or null while Nuvori doesn't know. */
export function storeFor(browser: { family: string }): ExtensionStore | null {
  if (browser.family === "chromium") return "chrome";
  if (browser.family === "firefox") return "firefox";
  return null;
}

/**
 * The store to offer for a browser: one that is connected but has never reached Nuvori, so the
 * extension is most likely not installed there. A browser that used the extension, one the user
 * turned off, and one whose family isn't known yet get nothing.
 */
export function offerExtension(browser: BrowserLike): ExtensionStore | null {
  if (!browser.connected || browser.lastSeen) return null;
  return storeFor(browser);
}

/** Microsoft Edge (program msedge.exe) asks to allow extensions from other stores first. */
export function asksForOtherStores(browser: { id: string }): boolean {
  return browser.id === "msedge";
}
