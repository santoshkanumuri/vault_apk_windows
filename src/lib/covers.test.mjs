// Run with `npm test`. The same rules as Nuvori for Android's CoverRulesTest.kt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COVER_EDGE_PX, coverHint, showsCover, squareCrop } from "./covers.ts";

test("notes, details and questions show covers; others keep their own look", () => {
  for (const type of ["NOTE", "AUTOFILL", "QUESTION"]) assert.equal(showsCover(type), true, type);
  for (const type of ["PASSWORD", "CARD", "AUTHENTICATOR"]) assert.equal(showsCover(type), false, type);
  assert.deepEqual(coverHint({ id: "a", type: "QUESTION" }), { coverOf: "a" });
  assert.deepEqual(coverHint({ id: "b", type: "PASSWORD" }), {});
});

test("the picture is the centred square, at most the tile's size", () => {
  assert.deepEqual(squareCrop(480, 360), { sx: 60, sy: 0, side: 360, out: COVER_EDGE_PX });
  assert.deepEqual(squareCrop(270, 480), { sx: 0, sy: 105, side: 270, out: COVER_EDGE_PX });
  // A small photo is never made larger.
  assert.deepEqual(squareCrop(100, 80), { sx: 10, sy: 0, side: 80, out: 80 });
  assert.deepEqual(squareCrop(0, 0), { sx: 0, sy: 0, side: 0, out: 0 });
});
