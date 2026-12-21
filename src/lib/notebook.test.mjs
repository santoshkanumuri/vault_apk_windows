// Run with `npm test`. The same cases as Nuvori for Android's NotebookListTest.kt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checklistProgress, hasTag, notePreview, pinnedFirst, PREVIEW_CHARS, splitTags, tagCounts } from "./notebook.ts";

test("checklist progress counts ticked items", () => {
  const plain = "Packing\n☑ Passport\n☐ Charger\n  ☑ Adapter\n☐\nNotes ☐ not an item";
  assert.deepEqual(checklistProgress(plain), { done: 2, total: 4 });
});

test("no checklist, no progress", () => {
  assert.equal(checklistProgress("Car insurance\nPolicy 12-34"), null);
  assert.equal(checklistProgress(""), null);
});

test("the preview skips blank lines, dividers and photos", () => {
  assert.equal(notePreview("  First   line \n\n———\n(photo)\nSecond line\n"), "First line\nSecond line");
});

test("the preview is cut without splitting an emoji", () => {
  const preview = notePreview("a".repeat(PREVIEW_CHARS - 1) + "\u{1F600} tail");
  assert.ok(preview.length <= PREVIEW_CHARS);
  const last = preview.charCodeAt(preview.length - 1);
  assert.ok(!(last >= 0xd800 && last <= 0xdbff));
});

test("tags are trimmed and once each", () => {
  assert.deepEqual(splitTags(" Travel, work ,, travel ,"), ["Travel", "work"]);
  assert.deepEqual(splitTags(""), []);
  assert.deepEqual(splitTags(undefined), []);
});

test("hasTag ignores case and needs the whole tag", () => {
  assert.equal(hasTag("Travel, Work", "work"), true);
  assert.equal(hasTag("Travel, Workshop", "work"), false);
  assert.equal(hasTag("Travel", " "), false);
});

test("tag counts by name", () => {
  assert.deepEqual(tagCounts(["Travel, work", "travel", "", "Bank"]),
    [{ tag: "Bank", count: 1 }, { tag: "Travel", count: 2 }, { tag: "work", count: 1 }]);
});

test("pinned first keeps the sort inside each group", () => {
  const [pinned, rest] = pinnedFirst([["a", false], ["b", true], ["c", false], ["d", true]], (item) => item[1]);
  assert.deepEqual(pinned.map((item) => item[0]), ["b", "d"]);
  assert.deepEqual(rest.map((item) => item[0]), ["a", "c"]);
});
