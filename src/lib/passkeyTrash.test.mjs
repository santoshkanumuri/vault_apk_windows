// Run with `npm test`. Node strips the TypeScript types of passkeyTrash.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { daysLeftText, deletedWhen, isKeptPasskey, keptCopyOf, keptPasskeyMeta, PASSKEY_KIND } from "./passkeyTrash.ts";
import { passkeyTrashText } from "../text/passkey-trash.ts";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 3, 12);

test("kept passkeys are told apart from deleted items by their kind", () => {
  assert.equal(PASSKEY_KIND, "passkey");
  assert.equal(isKeptPasskey({ kind: "passkey" }), true);
  for (const kind of ["entry", "note", "", "PASSKEY"]) assert.equal(isKeptPasskey({ kind }), false, kind);
});

test("the copy of a passkey is found by its credential ID, never an item with the same ID", () => {
  const items = [
    { id: "t1", kind: "entry", itemId: "cred-1" },
    { id: "t2", kind: "passkey", itemId: "cred-2" },
    { id: "t3", kind: "passkey", itemId: "cred-1" },
  ];
  assert.equal(keptCopyOf(items, "cred-1")?.id, "t3");
  assert.equal(keptCopyOf(items, "cred-2")?.id, "t2");
  assert.equal(keptCopyOf(items, "cred-3"), undefined);
  assert.equal(keptCopyOf([], "cred-1"), undefined);
});

test("a row names the account and where it was deleted", () => {
  assert.equal(keptPasskeyMeta({ account: "Alice", deletedElsewhere: false }), "Passkey · Alice · deleted ");
  assert.equal(keptPasskeyMeta({ account: "alice@example.com", deletedElsewhere: true }), "Passkey · alice@example.com · deleted on another device ");
  // An older app sends no account; an empty one is left out.
  assert.equal(keptPasskeyMeta({ deletedElsewhere: false }), "Passkey · deleted ");
  assert.equal(keptPasskeyMeta({ account: "", deletedElsewhere: true }), "Passkey · deleted on another device ");
});

test("when it was deleted reads in lower case inside the row", () => {
  assert.equal(deletedWhen(now - 10_000, now), "just now");
  assert.equal(deletedWhen(now - 26 * 60 * 60 * 1000, now), "yesterday");
  assert.equal(deletedWhen(now - 3 * DAY, now), "3 days ago");
  assert.equal(deletedWhen(now - 5 * 60 * 1000, now), "5 min ago");
});

test("days left round up and end on the last day, as for other items", () => {
  assert.equal(daysLeftText(now + 30 * DAY, now), "30 days left");
  assert.equal(daysLeftText(now + 29 * DAY + 1, now), "30 days left");
  assert.equal(daysLeftText(now + 2 * DAY, now), "2 days left");
  assert.equal(daysLeftText(now + DAY + 1, now), "2 days left");
  assert.equal(daysLeftText(now + DAY, now), "Deleted for good tomorrow");
  assert.equal(daysLeftText(now + 1, now), "Deleted for good tomorrow");
  assert.equal(daysLeftText(now - DAY, now), "Deleted for good tomorrow", "an overdue copy goes at the next purge");
});

test("the text keeps the same 30 days as other items and says what a delete for good costs", () => {
  assert.match(passkeyTrashText.deleteMessage("example.com", "Alice"), /example\.com as Alice/);
  assert.match(passkeyTrashText.deleteMessage("example.com", "Alice"), /Recently deleted for 30 days\./);
  assert.match(passkeyTrashText.forgetMessage("example.com", "Alice"), /lose access/);
  assert.doesNotMatch(passkeyTrashText.footnote, /passkeys are not kept/i);
  assert.match(passkeyTrashText.footnote, /passkeys come back/);
  for (const value of Object.values(passkeyTrashText)) {
    const sample = typeof value === "function" ? value("example.com", "Alice") : value;
    assert.ok(String(sample).length > 0);
    assert.doesNotMatch(String(sample), /!/, "no exclamation marks");
  }
});
