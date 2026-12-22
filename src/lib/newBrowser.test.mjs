// "Zen is new on this PC" (FILL-1): the words of the screen after unlock and of the Settings button.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newBrowserText as text } from "../text/new-browser.ts";
import { EXTENSION_STORE_URLS } from "./extensionStores.ts";

test("the notice names the browser plainly, with no exclamation marks", () => {
  assert.equal(text.isNew("Zen"), "Zen is new on this PC");
  assert.equal(text.add("Zen"), "Add Nuvori to Zen");
  assert.equal(text.notNow, "Not now");
  assert.match(text.how("Firefox Add-ons", "Zen"), /opens Firefox Add-ons in Zen/);
  for (const value of Object.values(text)) {
    const words = typeof value === "function" ? value("Zen", "Zen") : value;
    assert.doesNotMatch(words, /!/);
  }
});

test("the app opens the same two store pages as the website", () => {
  const rust = readFileSync(new URL("../../src-tauri/src/new_browsers.rs", import.meta.url), "utf8");
  assert.ok(rust.includes(`"${EXTENSION_STORE_URLS.chrome}"`));
  assert.ok(rust.includes(`"${EXTENSION_STORE_URLS.firefox}"`));
});

test("the notice takes the update reminder's place after unlock and never shows on Home", () => {
  const reminders = readFileSync(new URL("../pages/UpdateReminders.tsx", import.meta.url), "utf8");
  assert.match(reminders, /if \(reminder\) return reminderRoute\(reminder\);\s*const browser = await takeNewBrowser\(\);/, "asked only when no update is waiting");
  const home = readFileSync(new URL("../pages/Home.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(home, /NewBrowser|new-browser/);
});
