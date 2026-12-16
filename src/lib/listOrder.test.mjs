// Run with `npm test`. Node strips the TypeScript types of listOrder.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortItems } from "./listOrder.ts";

const item = (id, favorite = false, updatedAt = 0) => ({ id, title: id, updatedAt, favorite });
const items = [item("Zoo"), item("Mail"), item("Bank", true), item("Shop"), item("Old", false, 9), item("Apple")];
const marks = {
  mostUsed: new Set(["Shop", "Mail"]),
  passkey: new Set(["Shop", "Apple"]),
  scores: new Map([["Zoo", 9], ["Mail", 4], ["Shop", 2]]),
};
const ids = (list) => list.map((entry) => entry.id);

test("Suggested: star, then the flame, then a passkey, then A to Z, as on Android", () => {
  assert.deepEqual(ids(sortItems(items, "suggested", marks)), ["Bank", "Shop", "Mail", "Apple", "Old", "Zoo"]);
});

test("Most used: star first, then every device's use score, then A to Z", () => {
  assert.deepEqual(ids(sortItems(items, "mostUsed", marks)), ["Bank", "Zoo", "Mail", "Shop", "Apple", "Old"]);
});

test("without marks the login sorts still work, and the other sorts ignore marks", () => {
  assert.deepEqual(ids(sortItems(items, "suggested")), ["Bank", "Apple", "Mail", "Old", "Shop", "Zoo"]);
  assert.deepEqual(ids(sortItems(items, "recent", marks)), ["Old", "Apple", "Bank", "Mail", "Shop", "Zoo"]);
  assert.deepEqual(ids(sortItems(items, "favorites", marks)), ["Bank", "Apple", "Mail", "Old", "Shop", "Zoo"]);
});
