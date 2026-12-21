// Run with `npm test`. Photos placed in a note (nuvori-build spec note-photo-block.md): the block's
// JSON, its plain text, what older readers skip, and how the editor's markup and pasted HTML treat it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, encode, isPhotoId, load, placedPhotoIds, plainText, storageFields, textBlock, span, withoutPhotos } from "./richNote.ts";
import { fromNodes, toHtml } from "./richNoteHtml.ts";
import { backspaceAtLineStart, deleteAtLineEnd, insertBlock } from "./richNoteEdit.ts";
import { parse } from "./richNoteHtml.test.mjs";

const ID = "3f0c6a52-6c1e-4a8e-9a39-0f1f0b7f2d11";
const doc = (...blocks) => ({ blocks });
const photo = (id = ID) => ({ type: "photo", id });

test("a photo block is written as type then id, and reads back", () => {
  const json = encode(doc(textBlock("paragraph", [span("Passport")]), photo()));
  assert.ok(json.includes(`{"type":"photo","id":"${ID}"}`));
  const back = decode(json);
  assert.deepEqual(back.document.blocks[1], photo());
});

test("its plain text is (photo), and it restarts numbering like a divider", () => {
  const document = doc(textBlock("numbered", [span("A")]), photo(), textBlock("numbered", [span("B")]));
  assert.equal(plainText(document), "1. A\n(photo)\n1. B");
});

test("a note with only a photo is still stored as rich JSON", () => {
  const [plain, json] = storageFields(doc(photo()));
  assert.equal(plain, "(photo)");
  assert.notEqual(json, "");
  assert.equal(load(plain, json).source, "rich");
});

test("invalid ids are skipped on read and dropped on save", () => {
  for (const bad of ["", "../x", "a b", "x".repeat(65), 12, null, "<img>"]) {
    assert.equal(isPhotoId(bad), false, String(bad));
    const json = `{"format":"nuvori.richnote","version":1,"plainHash":"x","blocks":[{"type":"photo","id":${JSON.stringify(bad)}},{"type":"paragraph","spans":[{"text":"a"}]}]}`;
    assert.deepEqual(decode(json).document.blocks.map((b) => b.type), ["text"]);
  }
  assert.ok(isPhotoId(ID));
  assert.equal(encode(doc(photo("bad id"), textBlock("paragraph", [span("a")]))).includes("photo"), false);
});

test("an older reader that skips the block keeps the rest: the hash still matches", () => {
  const [plain, json] = storageFields(doc(textBlock("heading", [span("Trip")], { level: 1 }), photo(), textBlock("paragraph", [span("Booking", { bold: true })])));
  // What an app without photo blocks does: drop unknown block types, keep the stored hash.
  const root = JSON.parse(json);
  root.blocks = root.blocks.filter((b) => b.type !== "photo");
  const old = load(plain, JSON.stringify(root));
  assert.equal(old.source, "rich");
  assert.equal(old.document.blocks.length, 2);
});

test("placed ids and removing a deleted photo's blocks", () => {
  const other = "8b1f2c3d-0000-4000-8000-000000000001";
  const document = doc(photo(), textBlock("paragraph", [span("x")]), photo(other), photo());
  assert.deepEqual(placedPhotoIds(document), [ID, other]);
  assert.deepEqual(placedPhotoIds(withoutPhotos(document, [ID])), [other]);
});

test("the editor's figure reads back as the block, pasted HTML never makes one", () => {
  const document = doc(textBlock("paragraph", [span("a")]), photo(), textBlock("paragraph", [span("b")]));
  const html = toHtml(document);
  assert.ok(html.includes(`data-photo="${ID}"`) && html.includes('contenteditable="false"') && !html.includes("<img"));
  const own = fromNodes(parse(html), { preserveSpace: true, photos: true });
  assert.deepEqual(own.blocks.map((b) => b.type), ["text", "photo", "text"]);
  // The same markup pasted from anywhere is text only.
  const pasted = fromNodes(parse(html));
  assert.equal(pasted.blocks.some((b) => b.type === "photo"), false);
  const foreign = fromNodes(parse(`<p>x</p><figure class="rn-photo" data-photo="${ID}"><img src="https://example.com/a.png"></figure>`));
  assert.equal(foreign.blocks.some((b) => b.type === "photo"), false);
});

test("Backspace after a photo and Delete before one remove the block, not the text", () => {
  const document = doc(textBlock("paragraph", [span("a")]), photo(), textBlock("paragraph", [span("b")]));
  const back = backspaceAtLineStart(document, { slot: 1, offset: 0 });
  assert.deepEqual(back.document.blocks.map((b) => b.type), ["text", "text"]);
  const forward = deleteAtLineEnd(document, { slot: 0, offset: 1 });
  assert.deepEqual(forward.document.blocks.map((b) => b.type), ["text", "text"]);
});

test("a photo is inserted after the caret's line with a line to type after it", () => {
  const document = doc(textBlock("paragraph", [span("Passport")]));
  const caret = { start: { slot: 0, offset: 8 }, end: { slot: 0, offset: 8 } };
  const edited = insertBlock(document, caret, photo());
  assert.deepEqual(edited.document.blocks.map((b) => b.type), ["text", "photo", "text"]);
  assert.deepEqual(edited.selection.start, { slot: 1, offset: 0 });
});
