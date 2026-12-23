// Settings is a list of pages (pages/SettingsHome.tsx) that each open on the route
// `{ page: "settings", section }`. This maps a section to what it shows: one of the pages, or the
// list scrolled to a group. Settings used to be one long page whose sections were the targets of
// deep links (Help, search, Home's attention list, the lock screen, the Recovery Kit notices and
// remembered screens), so every old section name stays an alias of the page that now holds its
// rows. Imports only text, so `node --test` loads it (settingsSections.test.mjs).
import { settingsPagesText as text } from "../text/settings-pages.ts";
import { lockText } from "../text/lock.ts";
import { waysBackInText } from "../text/ways-back-in.ts";

/** The pages, in the list's order. */
export const SETTINGS_PAGES = ["ways", "lock", "lock-code", "lock-items", "kit", "autofill", "passkeys", "backup", "import", "export", "tools", "appearance", "general", "about"] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

/**
 * One-time requests a deep link carries: open Change master password with "Don't remember it?"
 * (lib/forgotPassword.ts FORGOT_SECTION), open Change master password (lib/masterPasswordCheck.ts
 * CHANGE_PASSWORD_SECTION), or open "Make a new kit" (pages/RecoveryKit.tsx RECOVERY_KIT_SECTION).
 */
export type SettingsRequest = "forgot-password" | "change-master-password" | "recovery-kit";

/**
 * What a section shows. `page` null is the list. `anchor` is the element to scroll to, by its id
 * `settings-<anchor>`. `request` is a one-time request the page carries out once.
 */
export type SettingsTarget = { page: SettingsPage | null; anchor?: string; request?: SettingsRequest };

/**
 * The old one-page sections and the request sections, and where each one opens now. The old
 * "appearance" and "about" are page names too, so they open those pages.
 */
export const SETTINGS_ALIASES: Readonly<Record<string, SettingsTarget>> = {
  security: { page: "lock" },
  "forgot-password": { page: "lock", anchor: "forgot-password", request: "forgot-password" },
  "change-master-password": { page: "lock", anchor: "forgot-password", request: "change-master-password" },
  "recovery-kit": { page: "kit", request: "recovery-kit" },
  browser: { page: "autofill" },
  devices: { page: null, anchor: "devices" },
  colors: { page: "appearance", anchor: "colors" },
  data: { page: null, anchor: "data" },
  health: { page: "tools" },
  duplicates: { page: "tools", anchor: "duplicates" },
  danger: { page: "general", anchor: "danger" },
};

/** Every section a link may name: the pages and the aliases. */
export const SETTINGS_SECTIONS: readonly string[] = [...SETTINGS_PAGES, ...Object.keys(SETTINGS_ALIASES)];

function isPage(section: string): section is SettingsPage {
  return (SETTINGS_PAGES as readonly string[]).includes(section);
}

/** What a section shows. No section, or one this version doesn't know, is the list. */
export function resolveSettingsSection(section?: string | null): SettingsTarget {
  if (!section) return { page: null };
  if (isPage(section)) return { page: section };
  return Object.hasOwn(SETTINGS_ALIASES, section) ? { ...SETTINGS_ALIASES[section] } : { page: null };
}

/**
 * The section to come back to after unlock (lib/lastScreen.ts): the page alone, without a
 * one-time request or a place to scroll to, or undefined for the list.
 */
export function restorableSettingsSection(section?: string | null): SettingsPage | undefined {
  return resolveSettingsSection(section).page ?? undefined;
}

/** True when the section opens a page, which sits above the list in the history. */
export function opensSettingsPage(section?: string | null): boolean {
  return resolveSettingsSection(section).page !== null;
}

const TITLES: Record<SettingsPage, string> = {
  ways: waysBackInText.title,
  lock: text.lockTitle,
  "lock-code": lockText.title,
  "lock-items": lockText.chooseTitle,
  kit: text.kitTitle,
  autofill: text.autofillTitle,
  passkeys: text.passkeysTitle,
  backup: text.backupTitle,
  import: text.importTitle,
  export: text.exportTitle,
  tools: text.toolsTitle,
  appearance: text.appearanceTitle,
  general: text.generalTitle,
  about: text.aboutTitle,
};

/** The topbar's title for a section: its page's, or Settings for the list. */
export function settingsTitle(section?: string | null): string {
  const page = resolveSettingsSection(section).page;
  return page ? TITLES[page] : text.settings;
}
