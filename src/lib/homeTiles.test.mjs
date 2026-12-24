import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { homeTiles, itemsInVault, noItems } from "./homeTiles.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// home_counts.rs has the test that every item type counts under one of these.
test("Home shows a tile for everything the backend counts", () => {
  const fields = source("../../src-tauri/src/home_counts.rs").match(/pub struct Counts \{([^}]*)\}/)[1];
  const counted = [...fields.matchAll(/pub (\w+): u32/g)].map((match) => match[1]);
  assert.ok(counted.includes("pins"));
  assert.deepEqual([...homeTiles].sort(), counted.sort());
  assert.deepEqual(Object.keys(noItems).sort(), counted);
});

test("the tiles add up to the items in the vault", () => {
  assert.equal(itemsInVault(noItems), 0);
  assert.equal(itemsInVault({ cards: 1, logins: 2, codes: 3, questions: 4, autofill: 5, notes: 6, pins: 7 }), 28);
});
