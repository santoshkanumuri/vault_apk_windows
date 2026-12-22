// The "For Steam" group at the top of quick search (pages/SearchPalette.tsx): the logins and codes
// for the window that was in front when the quick search shortcut was pressed (quick_search.rs).
// The window's title and app name stay in memory only and are dropped when the palette closes.
// Imports only autoType.ts, so `node --test` loads it (src/lib/paletteWindow.test.mjs).

import { rankForWindow, windowScore, type AutoTypeCandidate } from "./autoType.ts";

export type PaletteWindow = { title: string; app: string };
export type WindowCandidate = AutoTypeCandidate & { linkedAuthenticatorId?: string };

/** At most this many logins, so Recently opened stays in view below. */
export const WINDOW_LOGINS = 3;

const BROWSERS = new Set(["brave", "chrome", "msedge", "firefox", "opera", "vivaldi", "iexplore", "arc", "waterfox", "librewolf"]);

const appBase = (app: string) => app.replace(/\.exe$/i, "").trim();

/** True when the app in front is a browser: its name says nothing, so the group takes the login's. */
export function isBrowser(app: string): boolean {
  return BROWSERS.has(appBase(app).toLowerCase());
}

/**
 * The logins for the window (auto-type's ranking, any score above 0, best first, at most
 * [WINDOW_LOGINS]), then the codes linked to them and codes whose name fits the window the same
 * way a login's would. Empty when nothing fits, so nothing extra shows.
 */
export function itemsForWindow<T extends WindowCandidate>(entries: readonly T[], window: PaletteWindow): T[] {
  const logins = rankForWindow(entries, window.title, window.app).filter((item) => item.score > 0).slice(0, WINDOW_LOGINS).map((item) => item.entry);
  const linked = new Set(logins.map((login) => login.linkedAuthenticatorId).filter(Boolean));
  const codes = entries.filter((entry) => entry.type === "AUTHENTICATOR"
    && (linked.has(entry.id) || windowScore({ ...entry, type: "PASSWORD" }, window.title, window.app) >= 2));
  return [...logins, ...codes.slice(0, WINDOW_LOGINS)];
}

/**
 * The name in the group's heading: the app's own name when its file name reads as one ("Steam"
 * for steam.exe, "Discord" for Discord.exe), otherwise the best item's name: for a browser, since
 * "Chrome" says nothing about the site, and for file names like WINWORD.EXE or ms-teams.exe.
 */
export function windowName(window: PaletteWindow, best: { title: string } | undefined): string {
  const bestName = best?.title.trim() ?? "";
  if (isBrowser(window.app)) return bestName;
  const base = appBase(window.app);
  if (/^[a-z][a-z0-9]*$/.test(base)) return base.charAt(0).toUpperCase() + base.slice(1);
  if (/^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)*$/.test(base)) return base;
  return bestName || base;
}
