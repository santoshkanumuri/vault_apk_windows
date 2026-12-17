// Run with `npm test`. Node strips the TypeScript types of syncWindowStatus.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pairedPhones, reachedPhoneNames, sameLocalDay, syncWindowLines } from "./syncWindowStatus.ts";
import { syncWindowText } from "../strings.ts";

const device = (deviceId, name, extra = {}) => ({ deviceId, name, platform: "android", status: "active", isManager: false, isThisDevice: false, ...extra });
const devices = [
  device("pc", "This PC", { platform: "windows", isThisDevice: true }),
  device("office", "Office PC", { platform: "windows" }),
  device("pixel", "Pixel 8", { isManager: true }),
  device("tab", "Galaxy Tab"),
  device("old", "Old phone", { status: "removed" }),
];
const now = new Date(2026, 11, 17, 15, 40).getTime();
const time = (ms) => `T${new Date(ms).getHours()}:${String(new Date(ms).getMinutes()).padStart(2, "0")}`;
const dayTime = (ms) => `D${new Date(ms).getDate()} ${time(ms)}`;
const status = (extra = {}) => ({ nextPhoneWindowMs: new Date(2026, 11, 17, 15, 47).getTime(),
  lastWindow: { startMs: new Date(2026, 11, 17, 15, 32).getTime(), reached: ["office", "pixel"] }, automaticTimeOff: false, ...extra });

test("only other active phones count", () => {
  assert.deepEqual(pairedPhones(devices).map((d) => d.name), ["Pixel 8", "Galaxy Tab"]);
  assert.deepEqual(pairedPhones(devices.filter((d) => d.platform === "windows")), []);
});

test("a window names the phones it reached, not PCs or devices no longer here", () => {
  assert.deepEqual(reachedPhoneNames(["office", "tab", "pixel", "tab", "gone", "old"], devices), ["Galaxy Tab", "Pixel 8"]);
  assert.deepEqual(reachedPhoneNames(["office"], devices), []);
});

test("the lines read like Android's", () => {
  const lines = syncWindowLines(status(), devices, true, now, time, dayTime);
  assert.equal(lines.next, "Phones check in next at T15:47. Keep Nuvori unlocked here to sync with them.");
  assert.equal(lines.last, "Last background check T15:32, reached Pixel 8.");
  assert.equal(lines.clockWarning, null);
  const none = syncWindowLines(status({ lastWindow: { startMs: now - 8 * 60_000, reached: ["office"] } }), devices, true, now, time, dayTime);
  assert.equal(none.last, "Last background check T15:32, no phone answered.");
  const both = syncWindowLines(status({ lastWindow: { startMs: now - 8 * 60_000, reached: ["pixel", "tab"] } }), devices, true, now, time, dayTime);
  assert.equal(both.last, "Last background check T15:32, reached Pixel 8 and Galaxy Tab.");
  assert.equal(syncWindowText.joinNames(["A", "B", "C"]), "A and 2 other devices");
});

test("with Keep syncing while Nuvori is locked on, the next check asks nothing of the user", () => {
  assert.equal(syncWindowLines(status(), devices, true, now, time, dayTime, true).next, "Phones check in next at T15:47.");
  assert.equal(syncWindowLines(status(), devices, true, now, time, dayTime, false).next,
    "Phones check in next at T15:47. Keep Nuvori unlocked here to sync with them.");
});

test("a window from another day shows its date", () => {
  const yesterday = new Date(2026, 11, 16, 23, 47).getTime();
  assert.equal(sameLocalDay(yesterday, now), false);
  assert.equal(syncWindowLines(status({ lastWindow: { startMs: yesterday, reached: [] } }), devices, true, now, time, dayTime).last,
    "Last background check D16 T23:47, no phone answered.");
});

test("nothing shows without automatic sync, a phone, or a status; a past next time hides", () => {
  const empty = { next: null, last: null, clockWarning: null };
  assert.deepEqual(syncWindowLines(status(), devices, false, now, time, dayTime), empty);
  assert.deepEqual(syncWindowLines(status(), devices.filter((d) => d.platform === "windows"), true, now, time, dayTime), empty);
  assert.deepEqual(syncWindowLines(null, devices, true, now, time, dayTime), empty);
  const stale = syncWindowLines(status({ nextPhoneWindowMs: now - 1, lastWindow: null }), devices, true, now, time, dayTime);
  assert.equal(stale.next, null);
  assert.equal(stale.last, null);
});

test("the clock warning shows when Windows doesn't set the time", () => {
  assert.equal(syncWindowLines(status({ automaticTimeOff: true }), devices, true, now, time, dayTime).clockWarning,
    "Turn on Set time automatically in Windows settings so your phones' background checks find this PC.");
});
