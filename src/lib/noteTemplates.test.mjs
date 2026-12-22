// Run with `npm test`. The templates (note-templates.json) and the vectors (docs/rich-notes/note-template-vectors.json)
// are byte-identical in Nuvori for Android, whose tests run the same checks (spec: note-templates.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decode, encode, plainText, sameDocument, storageFields } from "./richNote.ts";
import { asTemplate, expiryLine, expiryText, findExpiry, hasTicked, noteExpiryText, parseExpiry, readTemplates, untickAll } from "./noteTemplates.ts";

const raw = readFileSync(new URL("./note-templates.json", import.meta.url), "utf8");
const file = JSON.parse(raw);
const vectors = JSON.parse(readFileSync(new URL("../../docs/rich-notes/note-template-vectors.json", import.meta.url), "utf8"));
const doc = (object) => decode(JSON.stringify(object)).document;
const asDate = (date) => date === null ? {} : date.day === null
  ? { month: `${date.year}-${String(date.month).padStart(2, "0")}` }
  : { date: `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}` };

test("the templates file is the one Android ships", () => {
  const sha = createHash("sha256").update(raw.replace(/\r\n/g, "\n"), "utf8").digest("hex");
  assert.equal(sha, vectors.templatesSha256);
});

test("every template reads as a rich note and writes the same bytes", () => {
  const templates = readTemplates(file);
  assert.equal(templates.length, file.templates.length);
  assert.deepEqual(templates.map((t) => t.id), ["trip", "home", "car", "health", "moving", "passport", "driving-licence", "id-card", "insurance", "wifi", "licence-key"]);
  for (const [index, template] of templates.entries()) {
    const stored = file.templates[index];
    assert.equal(plainText(template.document), stored.plain, template.id);
    assert.equal(encode(template.document), stored.encoded, template.id);
    assert.deepEqual(storageFields(template.document), [stored.plain, stored.encoded], template.id);
  }
});

test("templates hold labels only, start with a heading and have no photos, links or ticks", () => {
  for (const template of readTemplates(file)) {
    const first = template.document.blocks[0];
    assert.equal(first.type === "text" && first.kind, "heading", template.id);
    assert.equal(first.level, 1, template.id);
    for (const block of template.document.blocks) {
      assert.notEqual(block.type, "photo", template.id);
      if (block.type === "text") {
        assert.ok(!block.checked, template.id);
        assert.ok(block.spans.every((s) => !s.marks.link), template.id);
      }
      if (block.type === "table") {
        assert.ok(block.header, template.id);
        // Value cells are empty: a template never holds data.
        if (block.rows[0].length === 2 && block.rows[0][0][0]?.text === "Detail") assert.ok(block.rows.slice(1).every((row) => row[1].length === 0), template.id);
      }
    }
    // The list preview starts with the heading, then a heading, a check item or a table's header row: never a value.
    assert.equal(plainText(template.document).split("\n")[0], template.title, template.id);
  }
});

test("a broken or unknown templates file gives no templates", () => {
  assert.deepEqual(readTemplates(null), []);
  assert.deepEqual(readTemplates({ ...file, version: 2 }), []);
  assert.deepEqual(readTemplates({ ...file, format: "other" }), []);
  const tampered = { ...file, templates: [{ ...file.templates[0], plain: "Changed" }, file.templates[1]] };
  assert.deepEqual(readTemplates(tampered).map((t) => t.id), ["home"]);
});

test("shared expiry values", () => {
  for (const vector of vectors.expiryValues) {
    const { input, ...expected } = vector;
    assert.deepEqual(asDate(parseExpiry(input)), expected, input);
  }
});

test("shared expiry rows in notes", () => {
  for (const vector of vectors.expiryNotes) {
    const { plain, ...expected } = vector;
    assert.deepEqual(asDate(findExpiry(plain)), expected, plain);
  }
});

test("shared expiry lines", () => {
  for (const vector of vectors.expiryLines) {
    const [year, month, day] = vector.today.split("-").map(Number);
    const date = parseExpiry(vector.date ?? vector.month);
    const line = expiryLine(date, { year, month, day });
    assert.deepEqual(line, { kind: vector.kind, count: vector.count, label: vector.label }, `${vector.today} ${vector.date ?? vector.month}`);
    assert.equal(expiryText(line), vector.text);
  }
});

test("the note page's line uses the device's date", () => {
  assert.equal(noteExpiryText("Passport\nExpires | 2027-04-30", new Date(2026, 11, 21, 23, 59)), "Expires in 4 months · 30 Apr 2027");
  assert.equal(noteExpiryText("Passport\nNumber | X"), null);
});

test("shared Untick all and Use as template", () => {
  for (const vector of vectors.untick) {
    const before = doc(vector.before);
    assert.ok(sameDocument(untickAll(before), doc(vector.untick)), vector.name);
    assert.ok(sameDocument(asTemplate(before), doc(vector.asTemplate)), vector.name);
    // After Untick all, the list's "4 of 12" reads "0 of 12": no line counts as ticked.
    assert.equal(hasTicked(plainText(untickAll(before))), false, vector.name);
  }
  assert.equal(hasTicked(plainText(doc(vectors.untick[0].before))), true);
  assert.equal(hasTicked(plainText(doc(vectors.untick[1].before))), false);
});
