// Run with `npm test`. The same cases as Android `WaysBackInRulesTest`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { forgotRoute } from "./forgotPassword.ts";
import { driveRow, forgotRow, kitCheckDue, kitCheckLine, months } from "./waysBackIn.ts";

const day = 86_400_000;
const now = 1_790_000_000_000;

test("the Windows Hello row follows the Forgot it? rule", () => {
  const route = (state, available = true) => forgotRoute(state, available);
  assert.deepEqual(forgotRow(route({ helloEnabled: true, helloUnlock: "ready" })), { managing: false, description: "Can set a new one on this PC" });
  // A paired PC: only the managing phone sets the group's password, Windows Hello or not.
  assert.deepEqual(forgotRow(route({ helloEnabled: true, enrolled: true }), "Pixel 8"), { managing: true, description: "Pixel 8 can set a new one for all your devices. If you lost it, see Devices & sync." });
  assert.equal(forgotRow(route({ helloEnabled: false, enrolled: true })).description, "Your managing phone can set a new one for all your devices. If you lost it, see Devices & sync.");
  assert.equal(forgotRow(route({ helloEnabled: false, enrolled: true }), "Pixel 8", true).description, "Pixel 8 is marked as lost. See how to set one without it");
  assert.equal(forgotRow(route({ helloEnabled: false, enrolled: true }), "", true).description, "Your managing phone is marked as lost. See how to set one without it");
  assert.equal(forgotRow(route({ helloEnabled: true, helloUnlock: "password" })).description, "Off until you next enter your master password");
  assert.equal(forgotRow(route({ helloEnabled: true, helloUnlock: "everyUnlock" })).description, "Not used: the master password is asked at every unlock");
  assert.equal(forgotRow(route({ helloEnabled: true }, false)).description, "Windows can't use it right now");
  assert.equal(forgotRow(route({ helloEnabled: false })).description, "Not set up");
  assert.equal(forgotRow(route({ helloEnabled: true }, null)).description, "Checking…");
  // Only the route where Forgot it? offers Windows Hello says it can set a new one here.
  for (const r of ["hello", "paired", "closed", "everyUnlock", "unavailable", "off", "checking"]) {
    assert.equal(forgotRow(r).description === "Can set a new one on this PC", r === "hello", r);
  }
});

test("the Drive row keeps warnings and is neutral when off", () => {
  assert.equal(driveRow(false, now, false, false), "off");
  assert.equal(driveRow(false, 0, true, true), "off");
  assert.equal(driveRow(true, 0, false, false), "noBackupYet");
  assert.equal(driveRow(true, now, false, false), "backedUp");
  assert.equal(driveRow(true, now, true, false), "needsAttention");
  assert.equal(driveRow(true, now, false, true), "needsAttention");
});

test("the kit check line comes after a year only", () => {
  assert.equal(kitCheckDue(now - 100 * day, 0, now), false);
  assert.equal(kitCheckDue(now - 400 * day, 0, now), true);
  assert.equal(kitCheckDue(now - 400 * day, now - 30 * day, now), false);
  assert.equal(kitCheckDue(now - 900 * day, now - 420 * day, now), true);
  assert.equal(kitCheckDue(0, 0, now), false);
  assert.equal(kitCheckDue(now + day, 0, now), false, "a clock that moved backwards suggests nothing");
  assert.equal(months(now - 425 * day, now), 14);
  assert.equal(months(now - 366 * day, now), 12);
  assert.equal(kitCheckLine(now - 900 * day, now - 425 * day, now), "Last checked 14 months ago");
  assert.equal(kitCheckLine(now - 425 * day, 0, now), "Made 14 months ago and not checked yet");
  assert.equal(kitCheckLine(now - 30 * day, 0, now), null);
});
