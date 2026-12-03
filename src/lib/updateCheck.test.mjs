// Run with `npm test`. Node strips the TypeScript types of updateCheck.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { updateLine } from "./updateCheck.ts";
import { updateCheckText } from "../text/update-check.ts";

const status = (fields = {}) => ({ daily: false, checkedAt: 0, newer: null, current: "2.3.3", ...fields });

test("before the first check the row says what a check does", () => {
  assert.deepEqual(updateLine(status()), { kind: "never" });
  assert.match(updateCheckText.never, /GitHub sees your PC's IP address/);
});

test("an answer without a newer version says you're up to date", () => {
  assert.deepEqual(updateLine(status({ checkedAt: 1_800_000_000_000 })), { kind: "upToDate", version: "2.3.3", checkedAt: 1_800_000_000_000 });
  assert.equal(updateCheckText.upToDate("2.3.3", "just now"), "You're up to date with version 2.3.3. Checked just now.");
});

test("a newer version is shown with the running one", () => {
  assert.deepEqual(updateLine(status({ checkedAt: 5, newer: "2.4.0" })), { kind: "available", version: "2.4.0", current: "2.3.3" });
  assert.match(updateCheckText.available("2.4.0", "2.3.3"), /^Version 2\.4\.0 is available\. You have 2\.3\.3\./);
});

test("a failed check shows its error, even after an earlier answer", () => {
  const message = "Couldn't reach GitHub. Check your internet connection and try again.";
  assert.deepEqual(updateLine(status({ checkedAt: 5, newer: "2.4.0" }), message), { kind: "error", message });
  assert.deepEqual(updateLine(status(), ""), { kind: "never" });
});

test("the daily check says it's off until turned on", () => {
  assert.match(updateCheckText.dailyOff, /^Off\./);
  assert.match(updateCheckText.dailyOn, /^On\..*once a day/);
  assert.equal(updateCheckText.notice("2.4.0"), "Nuvori 2.4.0 is available. See Settings > About.");
});
