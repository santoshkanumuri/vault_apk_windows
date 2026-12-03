import { test } from "node:test";
import assert from "node:assert/strict";
import { exportResult } from "./plainExport.ts";

test("the message after an export names the file and counts", () => {
  assert.deepEqual(exportResult("logins", { fileName: "Nuvori logins 2026-12-03.csv", count: 12, skipped: 0 }), {
    message: "Saved 12 logins as Nuvori logins 2026-12-03.csv. Delete it once you've imported it.", tone: "success",
  });
  assert.equal(exportResult("codes", { fileName: "codes.txt", count: 1, skipped: 0 }).message,
    "Saved 1 2FA code as codes.txt. Delete it once you've imported it.");
});

test("codes left out make the message a warning", () => {
  assert.deepEqual(exportResult("codes", { fileName: "codes.txt", count: 3, skipped: 1 }), {
    message: "Saved 3 2FA codes as codes.txt. Delete it once you've imported it. 1 2FA code couldn't be written as a link and was left out.",
    tone: "warning",
  });
  assert.equal(exportResult("logins", { fileName: "l.csv", count: 2, skipped: 2 }).message,
    "Saved 2 logins as l.csv. Delete it once you've imported it. 2 2FA codes couldn't be written as links and were left out.");
});
