// Remembers where the main window was (routes and item ids only, never titles or secrets), so that
// unlocking, or opening the window again from the tray, brings back that page instead of Home.
import type { Route } from "../app/router";
import { restorableSettingsSection } from "./settingsSections.ts";

export const LAST_SCREEN_KEY = "nuvori.lastScreen";
/** Home plus this many pages above it at most. */
const MAX_ABOVE_HOME = 7;

const LIST_CATEGORIES = new Set(["logins", "cards", "questions", "autofill"]);
const EDIT_CATEGORIES = new Set(["logins", "cards", "codes", "questions", "autofill"]);
const PLAIN_PAGES = new Set(["home", "codes", "passkeys", "signins", "notes", "groups", "sync", "conflicts", "backups", "activity", "trash", "health", "updates", "help", "more"]);

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value);
}

function isSection(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9-]{1,40}$/.test(value);
}

/**
 * A Settings page comes back as the page alone (lib/settingsSections.ts): an old section name as the
 * page that holds it now, and never with its one-time request (Change master password, a new kit).
 */
function settingsRoute(section: unknown): Route {
  const page = isSection(section) ? restorableSettingsSection(section) : undefined;
  return page ? { page: "settings", section: page } : { page: "settings" };
}

/**
 * The route to come back to, or null to leave it out. An editor comes back as the item it was
 * editing (its unsaved changes are gone), a new item's editor and the update reminder not at all.
 */
export function restorableRoute(value: unknown): Route | null {
  if (!value || typeof value !== "object") return null;
  const route = value as Record<string, unknown>;
  const page = route.page;
  if (typeof page !== "string") return null;
  if (PLAIN_PAGES.has(page)) return { page } as Route;
  switch (page) {
    case "list":
      if (typeof route.category !== "string" || !LIST_CATEGORIES.has(route.category)) return null;
      return isId(route.card)
        ? { page: "list", category: route.category as "cards", card: route.card }
        : { page: "list", category: route.category as "logins" };
    case "item": return isId(route.id) ? { page: "item", id: route.id } : null;
    case "edit": return isId(route.id) && typeof route.category === "string" && EDIT_CATEGORIES.has(route.category) ? { page: "item", id: route.id } : null;
    case "note": return isId(route.id) ? { page: "note", id: route.id } : null;
    case "note-edit": return isId(route.id) ? { page: "note", id: route.id } : null;
    case "group": return isId(route.id) ? { page: "group", id: route.id } : null;
    case "settings": return settingsRoute(route.section);
    // The page of PINs. No PIN and no dialog of one is ever remembered.
    case "pins": return { page: "pins" };
    default: return null;
  }
}

function sameRoute(a: Route, b: Route): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The history to come back to, always starting at Home; null when that is Home alone. */
export function restorableStack(value: unknown): Route[] | null {
  if (!Array.isArray(value)) return null;
  const above: Route[] = [];
  for (const item of value) {
    const route = restorableRoute(item);
    if (!route || route.page === "home") continue;
    if (above.length && sameRoute(above[above.length - 1], route)) continue;
    // A Settings page has the list under it, as router.tsx's rootStack gives it.
    if (route.page === "settings" && route.section && !(above.length && sameRoute(above[above.length - 1], { page: "settings" }))) above.push({ page: "settings" });
    above.push(route);
  }
  if (!above.length) return null;
  return [{ page: "home" }, ...above.slice(-MAX_ABOVE_HOME)];
}

export function readLastScreen(): Route[] | null {
  try {
    const raw = localStorage.getItem(LAST_SCREEN_KEY);
    return raw ? restorableStack(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** True when unlocking will open a page other than Home. */
export function hasLastScreen(): boolean {
  return readLastScreen() !== null;
}

export function saveLastScreen(stack: readonly Route[]) {
  try {
    const kept = restorableStack(stack);
    if (kept) localStorage.setItem(LAST_SCREEN_KEY, JSON.stringify(kept));
    else localStorage.removeItem(LAST_SCREEN_KEY);
  } catch { /* Unlock opens Home. */ }
}
