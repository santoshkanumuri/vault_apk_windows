// Run with `npm test`. Node strips the TypeScript types of strength.ts and passwordHealth.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { passwordStrength } from "./strength.ts";
import { healthView, IGNORED_KEY, MAX_IGNORED, parseIgnored, setIgnored } from "./passwordHealth.ts";

const vectors = JSON.parse(readFileSync(new URL("../../src-tauri/fixtures/password-strength-v1.json", import.meta.url), "utf8")).vectors;

test("the vault's weak check scores passwords exactly as the editor's meter", () => {
  // password_health.rs ports passwordStrength; its Rust test checks the same vectors.
  assert.ok(vectors.length > 100);
  for (const { password, score } of vectors) assert.equal(passwordStrength(password).score, score, JSON.stringify(password));
  // Every score, and the awkward characters, are covered.
  assert.deepEqual([...new Set(vectors.map((vector) => vector.score))].sort(), [0, 1, 2, 3, 4]);
  for (const sample of ["\n", " ", "😀", "ß", "K"]) assert.ok(vectors.some((vector) => vector.password.includes(sample)), sample);
});

test("the ignored list is read defensively", () => {
  assert.equal(IGNORED_KEY, "nuvori.passwordHealth.ignored");
  assert.deepEqual(parseIgnored(null), []);
  assert.deepEqual(parseIgnored(""), []);
  assert.deepEqual(parseIgnored("not json"), []);
  assert.deepEqual(parseIgnored("{\"a\":1}"), []);
  assert.deepEqual(parseIgnored(JSON.stringify(["a", "b", "a", 7, null, "", "x".repeat(201)])), ["a", "b"]);
  assert.equal(parseIgnored(JSON.stringify(Array.from({ length: MAX_IGNORED + 10 }, (_, i) => `id-${i}`))).length, MAX_IGNORED);
});

test("ignoring adds a login once, newest first, and undo takes it out", () => {
  assert.deepEqual(setIgnored([], "a", true), ["a"]);
  assert.deepEqual(setIgnored(["a", "b"], "b", true), ["b", "a"]);
  assert.deepEqual(setIgnored(["a", "b"], "a", false), ["b"]);
  assert.deepEqual(setIgnored(["a"], "z", false), ["a"]);
});

const report = {
  checked: 7,
  logins: [
    { id: "a", title: "Mail", site: "example.com", canOpen: true },
    { id: "b", title: "Shop", site: "example.net", canOpen: true },
    { id: "c", title: "Bank", site: "example.org", canOpen: true },
    { id: "d", title: "Forum", site: "example.io", canOpen: false },
    { id: "e", title: "alpha", site: "", canOpen: false },
    { id: "f", title: "Router", site: "192.168.1.1", canOpen: true },
  ],
  reused: [{ id: "a", logins: ["c", "a", "b"], sites: 3 }, { id: "d", logins: ["d", "e"], sites: 2 }],
  weak: ["d", "f"],
  old: [{ id: "f", changedAt: 1, changed: false }, { id: "b", changedAt: 2, changed: true }],
};

const vault = report.logins.map(({ id, title }) => ({ id, title })).concat([{ id: "g", title: "Calm" }]);

test("with nothing ignored, every list is shown as the vault made it", () => {
  const view = healthView(report, new Set(), vault);
  assert.deepEqual(view.reused, [
    { id: "a", total: 3, ignored: 0, logins: ["c", "a", "b"] },
    { id: "d", total: 2, ignored: 0, logins: ["d", "e"] },
  ]);
  assert.deepEqual(view.weak, ["d", "f"]);
  assert.deepEqual(view.old.map((login) => login.id), ["f", "b"]);
  assert.deepEqual(view.ignored, []);
  assert.deepEqual(view.counts, { reused: 5, weak: 2, old: 2 });
  assert.equal(view.attention, 6);
});

test("an ignored login leaves every list, and its group still says how many share the password", () => {
  const view = healthView(report, new Set(["d", "b", "g", "deleted"]), vault);
  assert.deepEqual(view.reused, [
    { id: "a", total: 3, ignored: 1, logins: ["c", "a"] },
    { id: "d", total: 2, ignored: 1, logins: ["e"] },
  ]);
  assert.deepEqual(view.weak, ["f"]);
  assert.deepEqual(view.old.map((login) => login.id), ["f"]);
  // Every ignored login still in the vault, by title, with what would list it; a deleted one is skipped.
  assert.deepEqual(view.ignored, [
    { id: "g", reasons: [] },
    { id: "d", reasons: ["reused", "weak"] },
    { id: "b", reasons: ["reused", "old"] },
  ]);
  assert.deepEqual(view.counts, { reused: 3, weak: 1, old: 1 });
  assert.equal(view.attention, 4);
});

test("a group whose logins are all ignored is left out", () => {
  const view = healthView(report, new Set(["d", "e"]), vault);
  assert.deepEqual(view.reused.map((group) => group.id), ["a"]);
  assert.deepEqual(view.ignored.map((row) => row.id), ["e", "d"]);
});
