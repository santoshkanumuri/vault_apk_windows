// Run with `npm test`. Node strips the TypeScript types of recoveryKit.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KEY_SYMBOLS, kitGroups, kitProblem, readKitField, spelled } from "./recoveryKit.ts";

const vectors = JSON.parse(readFileSync(new URL("../../src-tauri/fixtures/recovery-kit-v1.json", import.meta.url), "utf8"));

test("every spelling the app accepts counts 28 characters and has no problem", () => {
  for (const { note, input } of vectors.parse.valid) {
    assert.deepEqual(readKitField(input), { symbols: KEY_SYMBOLS, bad: "", tooLong: false }, note);
    assert.equal(kitProblem(input, true), null, note);
  }
});

test("the field finds the vectors' mistakes in the app's order, and leaves typos to the app", () => {
  const expected = { "invalid-character": "invalid", "too-short": "tooShort", "too-long": "tooLong", checksum: null };
  for (const { note, input, error } of vectors.parse.invalid) {
    const problem = kitProblem(input, true);
    assert.equal(problem ? problem.kind : null, expected[error], note);
  }
});

test("a wrong character is named as the app reads it", () => {
  assert.deepEqual(kitProblem("UHKW-5JJK-QVC0-P1KV-C82K-V4SH-68V7", true), { kind: "invalid", character: "U" });
  assert.deepEqual(kitProblem("uhkw-5jjk-qvc0-p1kv-c82k-v4sh-68v7", true), { kind: "invalid", character: "U" });
  assert.deepEqual(kitProblem("7HKW.5JJK", true), { kind: "invalid", character: "." });
  assert.deepEqual(kitProblem("７ＨＫＷ＃", true), { kind: "invalid", character: "#" });
  assert.deepEqual(kitProblem("7HKW😀", true), { kind: "invalid", character: "😀" });
});

test("errors wait for the whole key or for the person to submit", () => {
  assert.equal(kitProblem("7HKW-U", false), null, "still typing");
  assert.deepEqual(kitProblem("7HKW-U", true), { kind: "invalid", character: "U" });
  assert.equal(kitProblem("7HKW-5JJK", false), null);
  assert.deepEqual(kitProblem("7HKW-5JJK", true), { kind: "tooShort" });
  assert.deepEqual(kitProblem("7HKW-5JJK-QVC0-P1KV-C82K-V4SH-68V7X", false), { kind: "tooLong" });
  assert.equal(readKitField("7hkw 5jj").symbols, 7);
  assert.equal(readKitField("").symbols, 0);
});

test("the key shows as 7 groups that a screen reader spells", () => {
  const groups = kitGroups(vectors.keys[0].text ?? "7HKW-5JJK-QVC0-P1KV-C82K-V4SH-68V7");
  assert.equal(groups.length, 7);
  assert.ok(groups.every((group) => group.length === 4));
  assert.equal(spelled("7HKW"), "7, H, K, W");
});
