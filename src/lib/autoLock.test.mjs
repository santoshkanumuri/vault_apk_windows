// Run with `npm test`. Node strips the TypeScript types of autoLock.ts on load.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_LOCK_ALLOWED_MINUTES, AUTO_LOCK_CHOICES, AUTO_LOCK_MINUTES, choiceFor, delayLabel, normalizeAutoLock, settingFor } from "./autoLock.ts";

test("the list offers minutes and hours, then When Windows locks and Never", () => {
  assert.deepEqual([...AUTO_LOCK_CHOICES], ["1", "5", "15", "30", "60", "120", "240", "480", "windows", "never"]);
  assert.deepEqual(AUTO_LOCK_CHOICES.slice(0, 4).map(Number), [1, 5, 15, 30], "the same as Android's inactivity choices");
  assert.ok(Math.max(...AUTO_LOCK_MINUTES) <= 24 * 60, "within the backend's MAX_MINUTES");
  assert.deepEqual([...AUTO_LOCK_ALLOWED_MINUTES], [0, 1, 5, 15, 30, 60, 120, 240, 480]);
});

test("every choice maps to a setting and back", () => {
  for (const choice of AUTO_LOCK_CHOICES) assert.equal(choiceFor(settingFor(choice)), choice);
  assert.deepEqual(settingFor("never"), { minutes: 0, withWindows: false });
  assert.deepEqual(settingFor("windows"), { minutes: 0, withWindows: true });
  assert.deepEqual(settingFor("60"), { minutes: 60, withWindows: true });
  for (const unknown of ["", "0", "2", "1441", "abc", "NaN"]) assert.equal(settingFor(unknown), null, unknown);
});

test("Never stays Never, and a delay always locks with Windows", () => {
  assert.deepEqual(normalizeAutoLock(0), { minutes: 0, withWindows: false }, "older value 0 is Never");
  assert.deepEqual(normalizeAutoLock(0, false), { minutes: 0, withWindows: false });
  assert.deepEqual(normalizeAutoLock(0, true), { minutes: 0, withWindows: true });
  assert.deepEqual(normalizeAutoLock(15), { minutes: 15, withWindows: true });
  assert.deepEqual(normalizeAutoLock(15, false), { minutes: 15, withWindows: true });
  assert.equal(choiceFor({ minutes: 0, withWindows: false }), "never");
  assert.equal(choiceFor({ minutes: 0, withWindows: true }), "windows");
  assert.equal(choiceFor({ minutes: 240, withWindows: true }), "240");
});

test("delays read as minutes below an hour and as hours from there", () => {
  assert.equal(delayLabel(1), "1 min");
  assert.equal(delayLabel(30), "30 min");
  assert.equal(delayLabel(60), "1 hour");
  assert.equal(delayLabel(120), "2 hours");
  assert.equal(delayLabel(480), "8 hours");
  assert.equal(delayLabel(90), "90 min");
});
