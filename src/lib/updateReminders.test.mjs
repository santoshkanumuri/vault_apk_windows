// Run with `npm test`. Node strips the TypeScript types of updateReminders.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { githubCard, githubReminder, latestLine, parseSkipped, storeCard } from "./updateReminders.ts";
import { updateRemindersText as text } from "../text/update-reminders.ts";

const store = (fields = {}) => ({ auto: true, checkedAt: 0, current: "2.3.3", available: false, version: null, skipped: false, ...fields });
const github = (fields = {}) => ({ daily: false, checkedAt: 0, newer: null, current: "2.3.3", ...fields });

test("the Settings card shows only while a Store update waits and wasn't skipped", () => {
  assert.equal(storeCard(null), null, "still loading");
  assert.equal(storeCard(store()), null, "never checked");
  assert.equal(storeCard(store({ checkedAt: 5 })), null, "up to date");
  assert.deepEqual(storeCard(store({ checkedAt: 5, available: true, version: "2.3.4" })), { source: "store", version: "2.3.4", current: "2.3.3" });
  assert.deepEqual(storeCard(store({ checkedAt: 5, available: true })), { source: "store", version: null, current: "2.3.3" }, "the Store didn't name the version");
  assert.equal(storeCard(store({ checkedAt: 5, available: true, version: "2.3.4", skipped: true })), null, "skipped");
});

test("the installer build's card reuses the GitHub check and hides a skipped version", () => {
  assert.equal(githubCard(null, ""), null);
  assert.equal(githubCard(github({ checkedAt: 5 }), ""), null, "up to date");
  assert.deepEqual(githubCard(github({ checkedAt: 5, newer: "2.4.0" }), ""), { source: "github", version: "2.4.0", current: "2.3.3" });
  assert.equal(githubCard(github({ checkedAt: 5, newer: "2.4.0" }), "2.4.0"), null, "skipped");
  assert.deepEqual(githubCard(github({ checkedAt: 5, newer: "2.5.0" }), "2.4.0")?.version, "2.5.0", "a newer version shows again");
});

test("the installer build's reminder is the notice GitHub's check gives once", () => {
  assert.equal(githubReminder(null, "2.3.3", ""), null);
  assert.deepEqual(githubReminder("2.4.0", "2.3.3", ""), { source: "github", version: "2.4.0", current: "2.3.3" });
  assert.equal(githubReminder("2.4.0", "2.3.3", "2.4.0"), null, "skipped on the card");
});

test("the latest version line on the page", () => {
  assert.deepEqual(latestLine(store()), { kind: "never" });
  assert.deepEqual(latestLine(store({ checkedAt: 5 })), { kind: "latest" });
  assert.deepEqual(latestLine(store({ checkedAt: 5, available: true, version: "2.3.4" })), { kind: "waiting", version: "2.3.4" });
  assert.deepEqual(latestLine(store({ checkedAt: 5, available: true, skipped: true })), { kind: "waiting", version: null }, "the page still offers a skipped update");
});

test("a stored skip is a version or nothing", () => {
  assert.equal(parseSkipped(null), "");
  assert.equal(parseSkipped(""), "");
  assert.equal(parseSkipped("2.4.0"), "2.4.0");
  assert.equal(parseSkipped("2.4.0.1"), "2.4.0.1");
  for (const odd of ["v2.4.0", "2.4.0-beta", "latest", "2.4.0\n", "<b>2</b>", "1.2.3.4.5"]) assert.equal(parseSkipped(odd), "", odd);
});

test("the words say where the update comes from and never promise an install", () => {
  assert.equal(text.readyVersion("2.3.4"), "Nuvori 2.3.4 is ready");
  assert.equal(text.storeBodyVersion("2.3.4", "2.3.3"), "The Microsoft Store has version 2.3.4 for you. You have 2.3.3.");
  assert.equal(text.storeBody("2.3.3"), "The Microsoft Store has an update for Nuvori. You have version 2.3.3.");
  assert.equal(text.githubBody("2.4.0", "2.3.3"), "Version 2.4.0 is out. You have 2.3.3.");
  assert.equal(text.githubBody("2.4.0", ""), "Version 2.4.0 is out.");
  assert.match(text.storeHow, /Microsoft Store app/);
  assert.match(text.githubHow, /release page on GitHub/);
  assert.equal(text.installedLine("2.3.3", true), "2.3.3 · Microsoft Store build");
  assert.equal(text.installedLine("2.3.3", false), "2.3.3 · Installer build");
  for (const value of Object.values(text)) {
    const line = typeof value === "function" ? value("2.3.4", "2.3.3") : value;
    assert.doesNotMatch(line, /!/, line);
  }
});

test("the reminder opens in place of Home after unlock, never over a page in use", () => {
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  assert.match(app, /if \(!unlocked\) return <UnlockPage \/>;\s+return homeReady \? <LockProvider><PinsProvider><Shell \/><UpdateNotice \/><\/PinsProvider><\/LockProvider> : null;/);
  const page = readFileSync(new URL("../pages/UpdateReminders.tsx", import.meta.url), "utf8");
  // The route is the update reminder's, or else a new browser's (pages/NewBrowser.tsx): one screen at most.
  assert.match(page, /if \(live && route && !shown\.current && headedHome\(\)\) await routerRef\.current\.navigate\(route, \{ replace: true \}\)/);
  assert.match(page, /if \(reminder\) return reminderRoute\(reminder\);/);
  assert.match(page, /if \(!asked\.current && !headedHome\(\)\) \{\s+show\(\);/, "an unlock that opened a task asks nothing");
  // The Settings list (its first screen) carries the update card.
  const settings = readFileSync(new URL("../pages/SettingsHome.tsx", import.meta.url), "utf8");
  assert.match(settings, /<UpdateSettingsCard storeBuild=\{build\.storeBuild\} \/>/);
  const home = readFileSync(new URL("../pages/Home.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(home, /UpdateReminders|update-reminders|UpdateSettingsCard/, "Home stays clean");
});
