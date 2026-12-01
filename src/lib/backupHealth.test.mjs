// Run with `npm test`. Node strips the TypeScript types of backupHealth.ts on load.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, FAILURES_BEFORE_WARNING, MIN_STALE_MS, NO_TRY_WARNING_MS, backupWarning, backupWarningWords, staleAfter } from "./backupHealth.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const NOW = Date.UTC(2026, 11, 1, 12);

/** Backups on, connected and healthy: the last one an hour ago, turned on a month ago. */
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
    passwordSetAt: NOW - MONTH,
    lastError: "",
    ...change,
  };
}

const health = (failuresInARow = 0, lastAttemptAt = NOW - HOUR, unlockedAt = 0) => ({ failuresInARow, lastAttemptAt, unlockedAt });

test("a backup is overdue after twice its interval, and never before 7 days", () => {
  assert.equal(MIN_STALE_MS, 7 * DAY);
  assert.equal(staleAfter(HOUR), 7 * DAY);
  assert.equal(staleAfter(DAY), 7 * DAY);
  assert.equal(staleAfter(WEEK), 14 * DAY);
  assert.equal(staleAfter(MONTH), 60 * DAY);
  // An interval that didn't arrive counts as none, never as a backup that is always overdue.
  for (const unknown of [undefined, NaN, Infinity, -DAY]) assert.equal(staleAfter(unknown), 7 * DAY, String(unknown));
});

test("an unknown interval never says a backup an hour old is overdue", () => {
  const old = health(0, NOW - 2 * DAY);
  for (const intervalMs of [undefined, NaN]) {
    assert.equal(backupWarning(status({ intervalMs, connected: false }), old, NOW), null);
    assert.deepEqual(backupWarning(status({ intervalMs, connected: false, lastBackupAt: NOW - 8 * DAY }), old, NOW),
      { kind: "stale", days: 8, never: false });
  }
});

test("nothing to say while backup is off, unavailable or healthy", () => {
  assert.equal(backupWarning(null, health(), NOW), null);
  assert.equal(backupWarning(status({ enabled: false, lastBackupAt: 0 }), health(9), NOW), null);
  assert.equal(backupWarning(status({ available: false, lastBackupAt: NOW - MONTH }), health(9, NOW), NOW), null);
  assert.equal(backupWarning(status(), health(), NOW), null);
  assert.equal(backupWarning(status(), null, NOW), null, "the count not read yet");
});

test("3 failed backups in a row warn, fewer don't", () => {
  assert.equal(FAILURES_BEFORE_WARNING, 3);
  assert.equal(backupWarning(status({ lastError: "x" }), health(2), NOW), null);
  assert.deepEqual(backupWarning(status({ lastError: "x" }), health(3), NOW), { kind: "failing", attempts: 3 });
  // Still said while the next try runs, so the banner doesn't come and go every 15 minutes.
  assert.deepEqual(backupWarning(status({ running: true }), health(4), NOW), { kind: "failing", attempts: 4 });
});

test("an overdue backup warns once this PC has tried since it became overdue", () => {
  const lastBackupAt = NOW - 8 * DAY;
  const overdueAt = lastBackupAt + 7 * DAY;
  // Just unlocked after a long time away: the due backup starts within seconds, so nothing yet.
  assert.equal(backupWarning(status({ lastBackupAt }), health(0, lastBackupAt + DAY), NOW), null);
  assert.equal(backupWarning(status({ lastBackupAt, running: true }), health(0, NOW), NOW), null);
  // It tried after that and still has no good backup (for example, no network).
  assert.deepEqual(backupWarning(status({ lastBackupAt }), health(1, overdueAt), NOW), { kind: "stale", days: 8, never: false });
  // On the very edge it is not overdue yet.
  assert.equal(backupWarning(status({ lastBackupAt: NOW - 7 * DAY }), health(1, NOW), NOW), null);
  // A weekly backup is overdue after 14 days, not 7.
  assert.equal(backupWarning(status({ intervalMs: WEEK, lastBackupAt: NOW - 10 * DAY }), health(1, NOW), NOW), null);
  assert.deepEqual(backupWarning(status({ intervalMs: WEEK, lastBackupAt: NOW - 15 * DAY }), health(1, NOW), NOW), { kind: "stale", days: 15, never: false });
});

test("an overdue backup this PC never tries warns after 5 minutes unlocked", () => {
  assert.equal(NO_TRY_WARNING_MS, 5 * MINUTE);
  const lastBackupAt = NOW - 8 * DAY;
  const before = lastBackupAt + DAY; // the last try, before it became overdue
  assert.equal(backupWarning(status({ lastBackupAt }), health(0, before, NOW - 4 * MINUTE), NOW), null);
  assert.deepEqual(backupWarning(status({ lastBackupAt }), health(0, before, NOW - 5 * MINUTE), NOW), { kind: "stale", days: 8, never: false });
  // Unlocked for hours, but overdue only for 2 minutes: the next look tries it.
  const justOverdue = NOW - 7 * DAY - 2 * MINUTE;
  assert.equal(backupWarning(status({ lastBackupAt: justOverdue }), health(0, justOverdue, NOW - 3 * HOUR), NOW), null);
  assert.deepEqual(backupWarning(status({ lastBackupAt: justOverdue }), health(0, justOverdue, NOW - 3 * HOUR), NOW + 3 * MINUTE),
    { kind: "stale", days: 7, never: false });
  // No unlock time from an older build, or a clock that moved backwards: nothing.
  assert.equal(backupWarning(status({ lastBackupAt }), health(0, before, 0), NOW), null);
  assert.equal(backupWarning(status({ lastBackupAt }), health(0, before, NOW + HOUR), NOW), null);
  assert.equal(backupWarning(status({ lastBackupAt }), null, NOW), null);
});

test("an overdue backup that can't run warns at once", () => {
  const lastBackupAt = NOW - 9 * DAY;
  const old = health(0, lastBackupAt);
  assert.deepEqual(backupWarning(status({ lastBackupAt, connected: false }), old, NOW), { kind: "stale", days: 9, never: false });
  assert.deepEqual(backupWarning(status({ lastBackupAt, needsPassword: true }), old, NOW), { kind: "stale", days: 9, never: false });
});

test("with no backup yet, the time counts from when backups were turned on", () => {
  assert.equal(backupWarning(status({ lastBackupAt: 0, passwordSetAt: NOW - 3 * DAY }), health(0, 0), NOW), null);
  assert.deepEqual(backupWarning(status({ lastBackupAt: 0, passwordSetAt: NOW - 10 * DAY }), health(1, NOW - HOUR), NOW),
    { kind: "stale", days: 10, never: true });
  assert.equal(backupWarning(status({ lastBackupAt: 0, passwordSetAt: 0 }), health(0, NOW), NOW), null);
});

test("a clock that moved backwards warns of nothing", () => {
  assert.equal(backupWarning(status({ lastBackupAt: NOW + DAY }), health(0, NOW), NOW), null);
});

test("the words name the fix where it is known", () => {
  const failing = { kind: "failing", attempts: 3 };
  const full = "Your Google Drive is full. Free some space, then back up again.";
  assert.deepEqual(backupWarningWords(failing, status({ lastError: full })), { title: "Your last 3 backups didn't finish", detail: full });
  assert.match(backupWarningWords(failing, status()).detail, /Open Backups/);
  // What stops the next backup comes before an error from an earlier try.
  const signIn = "Google Drive needs you to sign in again.";
  assert.match(backupWarningWords(failing, status({ lastError: signIn, needsPassword: true })).detail, /new master password/);
  assert.match(backupWarningWords(failing, status({ lastError: full, connected: false })).detail, /isn't connected/);
  // The Backups page's card already shows the error and its button.
  assert.deepEqual(backupWarningWords(failing, status({ lastError: full }), true), { title: "Your last 3 backups didn't finish" });

  const stale = { kind: "stale", days: 9, never: false };
  assert.equal(backupWarningWords(stale, status()).title, "Your last backup was 9 days ago");
  assert.match(backupWarningWords(stale, status()).detail, /lost or reset/);
  assert.match(backupWarningWords(stale, status({ needsPassword: true })).detail, /new master password/);
  assert.match(backupWarningWords(stale, status({ connected: false })).detail, /isn't connected/);
  assert.equal(backupWarningWords(stale, status({ lastError: full })).detail, full);
  assert.equal(backupWarningWords({ kind: "stale", days: 10, never: true }, status()).title, "Your vault hasn't been backed up yet");
  assert.match(backupWarningWords(stale, status({ connected: false }), true).detail, /lost or reset/);
});
