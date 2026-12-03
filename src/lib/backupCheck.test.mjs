// Run with `npm test`. Node strips the TypeScript types of backupCheck.ts on load.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_EVERY_MS, DAY, checkSuggestion } from "./backupCheck.ts";
import { backupCheckText as words } from "../text/backup-check.ts";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 3, 12);
const PASSWORD_AT = NOW - 30 * DAY;

/** Backups on, connected and healthy: the last one an hour ago, with the password from a month ago. */
function status(change = {}) {
  return {
    available: true,
    connected: true,
    account: "someone@example.com",
    enabled: true,
    intervalMs: DAY,
    lastBackupAt: NOW - HOUR,
    running: false,
    needsPassword: false,
    needsSignIn: false,
    passwordSetAt: PASSWORD_AT,
    lastError: "",
    ...change,
  };
}

/** Checked a week ago, with the backups' current password. */
function check(change = {}) {
  return { checkedAt: NOW - 7 * DAY, passwordSetAt: PASSWORD_AT, checking: false, ...change };
}

test("a recent check with the current password suggests nothing", () => {
  assert.equal(checkSuggestion(status(), check(), NOW), null);
});

test("a check is suggested once a backup with a new master password exists", () => {
  const changed = status({ passwordSetAt: NOW - 2 * HOUR });
  assert.equal(checkSuggestion(changed, check(), NOW), "newPassword");
  // Before the first backup with it, there's nothing new to check.
  assert.equal(checkSuggestion(status({ passwordSetAt: NOW - 2 * HOUR, lastBackupAt: NOW - 3 * HOUR }), check(), NOW), null);
  // Checked since: the backend saved the new password's time with the check.
  assert.equal(checkSuggestion(changed, check({ checkedAt: NOW - HOUR, passwordSetAt: NOW - 2 * HOUR }), NOW), null);
});

test("never checked, the 6 months count from when the backups' password was entered", () => {
  const never = check({ checkedAt: 0 });
  assert.equal(checkSuggestion(status(), never, NOW), null);
  const old = status({ passwordSetAt: NOW - CHECK_EVERY_MS - DAY });
  assert.equal(checkSuggestion(old, check({ checkedAt: 0, passwordSetAt: old.passwordSetAt }), NOW), "due");
});

test("a check is due after about 6 months, not before", () => {
  const old = (age) => check({ checkedAt: NOW - age });
  assert.equal(checkSuggestion(status(), old(CHECK_EVERY_MS), NOW), null);
  assert.equal(checkSuggestion(status(), old(CHECK_EVERY_MS + 1), NOW), "due");
  assert.ok(CHECK_EVERY_MS >= 180 * DAY && CHECK_EVERY_MS <= 184 * DAY);
});

test("nothing is suggested while backup is off, can't run or needs a fix first", () => {
  const due = check({ checkedAt: NOW - CHECK_EVERY_MS - DAY });
  assert.equal(checkSuggestion(status(), due, NOW), "due");
  for (const change of [
    { available: false },
    { enabled: false },
    { connected: false },
    { needsPassword: true },
    { lastError: "Couldn't reach Google Drive." },
    { running: true },
    { lastBackupAt: 0 },
    { passwordSetAt: 0 },
  ]) {
    assert.equal(checkSuggestion(status(change), due, NOW), null, JSON.stringify(change));
  }
  assert.equal(checkSuggestion(status(), { ...due, checking: true }, NOW), null);
  assert.equal(checkSuggestion(null, due, NOW), null);
  assert.equal(checkSuggestion(status(), null, NOW), null);
});

test("a clock that moved backwards suggests nothing", () => {
  assert.equal(checkSuggestion(status(), check({ checkedAt: NOW + DAY }), NOW), null);
  assert.equal(checkSuggestion(status(), check({ checkedAt: 0, passwordSetAt: 0 }), NOW), null);
});

test("the answer names what the backup holds, with one and many", () => {
  assert.equal(words.opened(1, 1, "3 Dec 2026"), "Opens with your password: 1 item, 1 photo, made 3 Dec 2026.");
  assert.equal(words.opened(212, 0, "1 Dec 2026"), "Opens with your password: 212 items, 0 photos, made 1 Dec 2026.");
});
