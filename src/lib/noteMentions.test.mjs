// Run with `npm test`. Mentions of vault items in a note (nuvori-build spec note-mentions.md): the span's
// JSON, what older readers keep, the editor's one-piece chips, pasted HTML, and "Mentioned in".
// The same rules run in the Android app's NoteMentionsTest.kt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, encode, load, mentionText, normalize, plainText, sanitizeText, span, storageFields, textBlock } from "./richNote.ts";
import { fromNodes, toHtml } from "./richNoteHtml.ts";
import { clearFormatting, deleteRange, insertMention, insertText, marksAt, slice, splitLine, toggleMark } from "./richNoteEdit.ts";
import { mentionIndex, mentionIndexOf, mentionedIds, withCurrentNames } from "./noteMentions.ts";
import { parse } from "./richNoteHtml.test.mjs";

const A = "5d0c3a52-6c1e-4a8e-9a39-0f1f0b7f2d11";
const B = "8b1f2c3d-0000-4000-8000-000000000001";
const doc = (...blocks) => ({ blocks });
const p = (...spans) => textBlock("paragraph", spans);
const mention = (id = A, text = "Airline login") => span(text, { item: id });
const at = (slot, offset) => ({ slot, offset });
const sel = (start, end = start) => ({ start, end });
const texts = (document) => document.blocks[0].spans.map((s) => [s.text, s.marks.item ?? ""]);

test("a mention is written as text then item, with no other marks", () => {
  const json = encode(doc(p(span("Use "), span("Airline login", { item: A, bold: true, link: "https://example.com/", color: "red" }))));
  assert.ok(json.includes(`{"text":"Airline login","item":"${A}"}`), json);
  assert.deepEqual(decode(json).document.blocks[0].spans[1], { text: "Airline login", marks: { item: A } });
});

test("two mentions side by side stay two, while plain neighbours still merge", () => {
  const document = normalize(doc(p(span("a"), span("b"), mention(), mention())));
  assert.deepEqual(texts(document), [["ab", ""], ["Airline login", A], ["Airline login", A]]);
});

test("an invalid item id is dropped on read and the text stays", () => {
  for (const bad of ["", "../x", "a b", "x".repeat(65), "<b>"]) {
    const json = JSON.stringify({ format: "nuvori.richnote", version: 1, plainHash: "", blocks: [{ type: "paragraph", spans: [{ text: "Bank", item: bad, bold: true }] }] });
    assert.deepEqual(decode(json).document.blocks[0].spans, [{ text: "Bank", marks: { bold: true } }], bad);
  }
});

test("the plain text is the name; a note with a mention is stored as JSON", () => {
  const [plain, json] = storageFields(doc(p(span("Check in with "), mention(), span(" first"))));
  assert.equal(plain, "Check in with Airline login first");
  assert.notEqual(json, "");
  assert.equal(load(plain, json).source, "rich");
});

test("an older app that drops the item key keeps the name as text and the rest of the note", () => {
  const [plain, json] = storageFields(doc(textBlock("heading", [span("Trip")], { level: 1 }), p(span("Use "), mention(), span(" here", { bold: true }))));
  const root = JSON.parse(json);
  for (const block of root.blocks) for (const s of block.spans ?? []) delete s.item;
  const old = load(plain, JSON.stringify(root));
  assert.equal(old.source, "rich");
  assert.equal(plainText(old.document), plain);
  // Saved again by that app: plain text, nothing else lost.
  const [againPlain] = storageFields(old.document);
  assert.equal(againPlain, plain);
});

test("the name rule", () => {
  assert.equal(mentionText("  Air\tline\n  login  "), "Air line login");
  assert.equal(mentionText("\u202Esafe"), "safe");
  assert.equal(mentionText("   "), "Untitled");
  assert.equal(mentionText("x".repeat(250)).length, 200);
  // Never half an emoji.
  assert.equal(mentionText("x".repeat(199) + "😀😀").length, 199);
  assert.equal(sanitizeText(mentionText("a\u0007b")), "ab");
});

test("typing next to a mention never extends it", () => {
  const document = doc(p(span("Use "), mention()));
  assert.deepEqual(marksAt(document, at(0, 17)), {});
  const typed = insertText(document, at(0, 17), "!", marksAt(document, at(0, 17)));
  assert.deepEqual(texts(typed.document), [["Use ", ""], ["Airline login", A], ["!", ""]]);
  const start = doc(p(mention(), span(" x")));
  assert.deepEqual(marksAt(start, at(0, 0)), {});
});

test("text typed inside a mention goes after it", () => {
  const typed = insertText(doc(p(mention())), at(0, 3), "!", {});
  assert.deepEqual(texts(typed.document), [["Airline login", A], ["!", ""]]);
  assert.deepEqual(typed.selection.start, at(0, 14));
});

test("deleting part of a mention deletes all of it", () => {
  const document = doc(p(span("Use "), mention(), span(" now")));
  const removed = deleteRange(document, sel(at(0, 10), at(0, 18)));
  assert.deepEqual(texts(removed.document), [["Use now", ""]]);
  assert.deepEqual(removed.selection.start, at(0, 4));
  const backspace = deleteRange(document, sel(at(0, 16), at(0, 17)));
  assert.deepEqual(texts(backspace.document), [["Use  now", ""]]);
});

test("Enter inside a mention splits after it", () => {
  const split = splitLine(doc(p(mention(), span(" x"))), sel(at(0, 5)));
  assert.deepEqual(split.document.blocks.map((b) => b.spans.map((s) => s.text).join("")), ["Airline login", " x"]);
});

test("formatting buttons leave a mention as it is", () => {
  const document = doc(p(span("a "), mention()));
  const bold = toggleMark(document, sel(at(0, 0), at(0, 15)), "bold");
  assert.deepEqual(bold.blocks[0].spans, [{ text: "a ", marks: { bold: true } }, { text: "Airline login", marks: { item: A } }]);
  const cleared = clearFormatting(bold, sel(at(0, 0), at(0, 15)));
  assert.deepEqual(cleared.blocks[0].spans[1], { text: "Airline login", marks: { item: A } });
});

test("inserting a mention adds a space unless one follows", () => {
  const first = insertMention(doc(p(span("Use"))), sel(at(0, 3)), A, "Airline\nlogin");
  assert.deepEqual(texts(first.document), [["Use", ""], ["Airline login", A], [" ", ""]]);
  assert.deepEqual(first.selection.start, at(0, 17));
  const second = insertMention(doc(p(span("Use  now"))), sel(at(0, 4)), B, "Travel card");
  assert.deepEqual(texts(second.document), [["Use ", ""], ["Travel card", B], [" now", ""]]);
  assert.deepEqual(second.selection.start, at(0, 16));
  const replaced = insertMention(doc(p(span("the airline"))), sel(at(0, 4), at(0, 11)), A, "Airline login");
  assert.deepEqual(texts(replaced.document), [["the ", ""], ["Airline login", A], [" ", ""]]);
  assert.equal(insertMention(doc(p(span("x"))), sel(at(0, 1)), "bad id", "Nope").document.blocks[0].spans.length, 1);
});

test("the editor's own chips read back; pasted HTML never makes a mention", () => {
  const document = doc(p(span("Use "), mention(), span(" now")), textBlock("bullet", [mention(B, "Travel card")]));
  const html = toHtml(document);
  assert.ok(html.includes(`<span class="rn-item" contenteditable="false" data-item="${A}">Airline login</span>`), html);
  const own = fromNodes(parse(html), { preserveSpace: true, photos: true, mentions: true });
  assert.deepEqual(own.blocks.map((b) => b.spans.map((s) => [s.text, s.marks.item ?? ""])),
    [[["Use ", ""], ["Airline login", A], [" now", ""]], [["Travel card", B]]]);
  // The same markup pasted from anywhere: text only.
  const pasted = fromNodes(parse(html));
  assert.equal(pasted.blocks.flatMap((b) => b.spans).some((s) => s.marks.item), false);
  assert.equal(plainText(pasted), "Use Airline login now\n• Travel card");
  const foreign = fromNodes(parse(`<p>Pay <span class="rn-item" data-item="${A}" item="${A}">Bank</span></p>`));
  assert.deepEqual(foreign.blocks[0].spans, [{ text: "Pay Bank", marks: {} }]);
  // A chip whose text the page split in two is still one mention.
  const split = parse(`<p class="rn-slot"><span class="rn-item" contenteditable="false" data-item="${A}">Airline</span></p>`);
  split.childNodes[0].childNodes[0].childNodes.push({ nodeType: 3, nodeName: "#text", nodeValue: " login", childNodes: [] });
  assert.deepEqual(fromNodes(split, { preserveSpace: true, mentions: true }).blocks[0].spans, [{ text: "Airline login", marks: { item: A } }]);
});

test("mentioned ids, in tables too, each once", () => {
  const table = { type: "table", header: false, rows: [[[mention(B, "Card")], [span("x")]]] };
  assert.deepEqual(mentionedIds(doc(p(mention(), mention()), table)), [A, B]);
});

test("saving writes each mention's current name; one not on this PC keeps its name", () => {
  const document = doc(p(mention(A, "Old name"), span(" and "), mention(B, "Gone card")));
  const renamed = withCurrentNames(document, (id) => (id === A ? "  New\nname " : undefined));
  assert.deepEqual(texts(renamed), [["New name", A], [" and ", ""], ["Gone card", B]]);
});

const note = (id, document, updatedAt = 1) => { const [body, rich] = storageFields(document); return { id, body, rich, updatedAt }; };

test("Mentioned in: rich notes only, never the note itself, newest first", () => {
  const older = note("n1", doc(p(span("See "), mention())), 1);
  const newer = note("n2", doc(p(mention(), span(" and "), mention(B, "Card"))), 5);
  const self = note(B, doc(p(mention(B, "Me"))), 9);
  // Edited by an older app: its text no longer matches, so it shows as plain text and doesn't count.
  const diverged = { ...note("n3", doc(p(mention()))), body: "Airline login, changed" };
  const plain = { id: "n4", body: "Airline login", rich: "", updatedAt: 3 };
  const index = mentionIndex([older, newer, self, diverged, plain]);
  assert.deepEqual(index.get(A), ["n2", "n1"]);
  assert.deepEqual(index.get(B), ["n2"]);
  assert.equal(index.size, 2);
});

test("Mentioned in is built once per list of notes", () => {
  const notes = [note("n1", doc(p(mention())))];
  assert.equal(mentionIndexOf(notes), mentionIndexOf(notes));
  assert.notEqual(mentionIndexOf([...notes]), mentionIndexOf(notes));
});

test("the editor chips' style rules take only checked values", async () => {
  const { cssString, mentionRules } = await import("./mentionChips.ts");
  assert.equal(cssString('A"}'), '"\\41 \\22 \\7d "');
  const looks = new Map([
    [A, { kind: "letter", text: "A", background: "var(--tint-2-bg)", color: "var(--tint-2-fg)" }],
    [B, { kind: "image", src: "data:image/png;base64,iVBORw0KGgo=" }],
    ["c0ffee00-0000-4000-8000-000000000002", { kind: "brand", hex: "181717", path: "M0 0h24v24H0z", glyph: "#FFFFFF", border: false }],
    ["gone-0000", null],
    ["bad id", { kind: "letter", text: "X", background: "red", color: "blue" }],
    ["d0000000-0000-4000-8000-000000000003", { kind: "image", src: "https://example.com/a.png" }],
    ["e0000000-0000-4000-8000-000000000004", { kind: "letter", text: "Y", background: "red;}*{x:y", color: "#000000" }],
    ["f0000000-0000-4000-8000-000000000005", { kind: "brand", hex: "181717", path: "M0 0\"/><script>", glyph: "#FFFFFF", border: false }],
  ]);
  const css = mentionRules(looks);
  assert.ok(css.includes(`.rn-item[data-item="${A}"]::before{content:"\\41 ";background:var(--tint-2-bg)`), css);
  assert.ok(css.includes(`url("data:image/png;base64,iVBORw0KGgo=")`));
  assert.ok(css.includes("data:image/svg+xml,"));
  for (const left of ["gone-0000", "bad id", "d0000000", "e0000000", "f0000000", "example.com", "script"]) assert.equal(css.includes(left), false, left);
});

test("copying part of a mention copies all of it", () => {
  const document = doc(p(span("Use "), mention(), span(" now")));
  const part = slice(document, sel(at(0, 2), at(0, 9)));
  assert.deepEqual(texts(part), [["e ", ""], ["Airline login", A]]);
});
