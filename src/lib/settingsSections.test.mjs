// Run with `npm test`. Node strips the TypeScript types of settingsSections.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SETTINGS_ALIASES, SETTINGS_PAGES, SETTINGS_SECTIONS, opensSettingsPage, resolveSettingsSection, restorableSettingsSection, settingsTitle,
} from "./settingsSections.ts";
import { FORGOT_SECTION } from "./forgotPassword.ts";
import { CHANGE_PASSWORD_SECTION } from "./masterPasswordCheck.ts";

/** The section names of the one-page Settings (before Dec 2026), which links and remembered screens still carry. */
const OLD_SECTIONS = ["security", "browser", "devices", "appearance", "colors", "data", "about", "health", "duplicates", "danger", "forgot-password", "change-master-password", "recovery-kit"];

test("no section, or an unknown one, is the list", () => {
  assert.deepEqual(resolveSettingsSection(), { page: null });
  assert.deepEqual(resolveSettingsSection(""), { page: null });
  assert.deepEqual(resolveSettingsSection("nothing-here"), { page: null });
  assert.deepEqual(resolveSettingsSection("toString"), { page: null }, "not a property every object has");
  assert.deepEqual(resolveSettingsSection("__proto__"), { page: null });
});

test("each page opens itself", () => {
  for (const page of SETTINGS_PAGES) assert.deepEqual(resolveSettingsSection(page), { page });
});

test("every old section still lands somewhere", () => {
  for (const section of OLD_SECTIONS) {
    assert.ok(SETTINGS_SECTIONS.includes(section), section);
    const target = resolveSettingsSection(section);
    assert.ok(target.page !== null || target.anchor, `${section} opens a page or a place on the list`);
    if (target.page !== null) assert.ok(SETTINGS_PAGES.includes(target.page), section);
  }
  assert.equal(resolveSettingsSection("security").page, "lock");
  assert.equal(resolveSettingsSection("browser").page, "autofill");
  assert.deepEqual(resolveSettingsSection("colors"), { page: "appearance", anchor: "colors" });
  assert.deepEqual(resolveSettingsSection("devices"), { page: null, anchor: "devices" });
  assert.deepEqual(resolveSettingsSection("data"), { page: null, anchor: "data" });
  assert.equal(resolveSettingsSection("health").page, "tools");
  assert.deepEqual(resolveSettingsSection("duplicates"), { page: "tools", anchor: "duplicates" });
  assert.deepEqual(resolveSettingsSection("danger"), { page: "general", anchor: "danger" });
});

test("the request sections open their dialog on the right page", () => {
  assert.deepEqual(resolveSettingsSection(FORGOT_SECTION), { page: "lock", anchor: "forgot-password", request: "forgot-password" });
  assert.deepEqual(resolveSettingsSection(CHANGE_PASSWORD_SECTION), { page: "lock", anchor: "forgot-password", request: "change-master-password" });
  // pages/RecoveryKit.tsx RECOVERY_KIT_SECTION, which a .tsx test can't import.
  assert.deepEqual(resolveSettingsSection("recovery-kit"), { page: "kit", request: "recovery-kit" });
  assert.equal(resolveSettingsSection("kit").request, undefined, "opening the kit page from the list asks for nothing");
});

test("an alias isn't a page's name, and resolving never changes the table", () => {
  for (const name of Object.keys(SETTINGS_ALIASES)) assert.ok(!SETTINGS_PAGES.includes(name), name);
  const target = resolveSettingsSection("colors");
  target.anchor = "changed";
  assert.equal(SETTINGS_ALIASES.colors.anchor, "colors");
});

test("a remembered screen comes back as the page alone, never as a request", () => {
  assert.equal(restorableSettingsSection("forgot-password"), "lock");
  assert.equal(restorableSettingsSection("change-master-password"), "lock");
  assert.equal(restorableSettingsSection("recovery-kit"), "kit");
  assert.equal(restorableSettingsSection("colors"), "appearance");
  assert.equal(restorableSettingsSection("general"), "general");
  assert.equal(restorableSettingsSection("devices"), undefined);
  assert.equal(restorableSettingsSection(undefined), undefined);
});

test("pages sit above the list; the list's own places don't", () => {
  assert.ok(opensSettingsPage("lock"));
  assert.ok(opensSettingsPage("security"));
  assert.ok(!opensSettingsPage("devices"));
  assert.ok(!opensSettingsPage(undefined));
});

test("the topbar names the page", () => {
  assert.equal(settingsTitle(), "Settings");
  assert.equal(settingsTitle("security"), "Lock & unlock");
  assert.equal(settingsTitle("recovery-kit"), "Recovery Kit");
  assert.equal(settingsTitle("data"), "Settings");
  for (const page of SETTINGS_PAGES) assert.ok(settingsTitle(page).trim() && settingsTitle(page) !== "Settings", page);
});
