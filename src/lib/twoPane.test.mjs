// Run with `npm test`. Node strips the TypeScript types of twoPane.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isEditorRoute, isMenuKey, listKindOf, menuPosition, nextRowIndex, paneLayout, rowCopyKey, rowCopyTarget, tabStopIndex, TWO_PANE_MIN_WIDTH, twoPaneQuery } from "./twoPane.ts";

const types = { p1: "PASSWORD", p2: "PASSWORD", c1: "AUTHENTICATOR", q1: "QUESTION", a1: "AUTOFILL", k1: "CARD" };
const typeOf = (id) => types[id];
const home = { page: "home" };
const logins = { page: "list", category: "logins" };

test("the two panes start where the sidebar does", () => {
  assert.equal(TWO_PANE_MIN_WIDTH, 1100);
  assert.equal(twoPaneQuery, "(min-width: 1100px)");
});

test("lists of logins, questions, autofill, codes and notes show in two panes; Cards and other pages don't", () => {
  assert.equal(listKindOf(logins), "logins");
  assert.equal(listKindOf({ page: "list", category: "questions" }), "questions");
  assert.equal(listKindOf({ page: "list", category: "autofill" }), "autofill");
  assert.equal(listKindOf({ page: "codes" }), "codes");
  assert.equal(listKindOf({ page: "notes" }), "notes");
  assert.equal(listKindOf({ page: "list", category: "cards" }), null);
  assert.equal(listKindOf({ page: "list", category: "cards", card: "k1" }), null);
  assert.equal(listKindOf(home), null);
  assert.equal(listKindOf({ page: "settings" }), null);
  assert.equal(listKindOf({ page: "signins" }), null);
});

test("a list on its own shows with an empty pane", () => {
  assert.deepEqual(paneLayout([home, logins], typeOf), { listIndex: 1, kind: "logins", selectedId: null, editing: false });
  assert.deepEqual(paneLayout([home, { page: "notes" }], typeOf), { listIndex: 1, kind: "notes", selectedId: null, editing: false });
});

test("an item on top of its list is the selected row; its editor too", () => {
  assert.deepEqual(paneLayout([home, logins, { page: "item", id: "p1" }], typeOf), { listIndex: 1, kind: "logins", selectedId: "p1", editing: false });
  assert.deepEqual(paneLayout([home, logins, { page: "item", id: "p1" }, { page: "edit", id: "p1", category: "logins" }], typeOf),
    { listIndex: 1, kind: "logins", selectedId: "p1", editing: true });
  // A copy opened from an item, and a new item's editor (no row to select).
  assert.deepEqual(paneLayout([home, logins, { page: "item", id: "p1" }, { page: "item", id: "p2" }], typeOf), { listIndex: 1, kind: "logins", selectedId: "p2", editing: false });
  assert.deepEqual(paneLayout([home, logins, { page: "edit", category: "logins" }], typeOf), { listIndex: 1, kind: "logins", selectedId: null, editing: true });
  assert.deepEqual(paneLayout([home, { page: "codes" }, { page: "item", id: "c1" }], typeOf), { listIndex: 1, kind: "codes", selectedId: "c1", editing: false });
  assert.deepEqual(paneLayout([home, { page: "notes" }, { page: "note", id: "n1" }, { page: "note-edit", id: "n1" }], typeOf), { listIndex: 1, kind: "notes", selectedId: "n1", editing: true });
  assert.deepEqual(paneLayout([home, { page: "notes" }, { page: "note-edit" }], typeOf), { listIndex: 1, kind: "notes", selectedId: null, editing: true });
});

test("an item of another kind, or with no list under it, shows on its own page as today", () => {
  // Opened from Home or quick search.
  assert.equal(paneLayout([home, { page: "item", id: "p1" }], typeOf), null);
  // A code opened over the logins list (quick search), a note over a login.
  assert.equal(paneLayout([home, logins, { page: "item", id: "c1" }], typeOf), null);
  assert.equal(paneLayout([home, logins, { page: "item", id: "p1" }, { page: "note", id: "n1" }], typeOf), null);
  assert.equal(paneLayout([home, { page: "notes" }, { page: "item", id: "p1" }], typeOf), null);
  // Cards keep their own page.
  assert.equal(paneLayout([home, { page: "list", category: "cards" }], typeOf), null);
  assert.equal(paneLayout([home, { page: "list", category: "cards" }, { page: "item", id: "k1" }], typeOf), null);
  assert.equal(paneLayout([home, logins, { page: "item", id: "k1" }], typeOf), null);
  assert.equal(paneLayout([home, logins, { page: "edit", category: "cards" }], typeOf), null);
  // Other pages, and nothing at all.
  assert.equal(paneLayout([home], typeOf), null);
  assert.equal(paneLayout([home, { page: "settings" }], typeOf), null);
  assert.equal(paneLayout([home, logins, { page: "sync" }], typeOf), null);
  assert.equal(paneLayout([], typeOf), null);
  assert.equal(paneLayout([{ page: "item", id: "p1" }], typeOf), null);
});

test("an item deleted elsewhere stays in its list's pane, which says it is gone", () => {
  assert.deepEqual(paneLayout([home, logins, { page: "item", id: "gone" }], typeOf), { listIndex: 1, kind: "logins", selectedId: "gone", editing: false });
  // The editor's own category counts when the item is gone.
  assert.equal(paneLayout([home, { page: "codes" }, { page: "edit", id: "gone", category: "logins" }], typeOf), null);
  assert.deepEqual(paneLayout([home, { page: "codes" }, { page: "edit", id: "gone", category: "codes" }], typeOf), { listIndex: 1, kind: "codes", selectedId: "gone", editing: true });
});

test("editor routes keep the layout through a resize", () => {
  assert.equal(isEditorRoute({ page: "edit", category: "logins" }), true);
  assert.equal(isEditorRoute({ page: "note-edit" }), true);
  assert.equal(isEditorRoute({ page: "item", id: "p1" }), false);
  assert.equal(isEditorRoute(undefined), false);
});

test("Up, Down, Home and End move between rows and stop at the ends", () => {
  assert.equal(nextRowIndex("ArrowDown", 0, 3), 1);
  assert.equal(nextRowIndex("ArrowDown", 2, 3), 2);
  assert.equal(nextRowIndex("ArrowUp", 1, 3), 0);
  assert.equal(nextRowIndex("ArrowUp", 0, 3), 0);
  assert.equal(nextRowIndex("Home", 2, 3), 0);
  assert.equal(nextRowIndex("End", 0, 3), 2);
  // An index left over from a longer list.
  assert.equal(nextRowIndex("ArrowUp", 9, 3), 1);
  assert.equal(nextRowIndex("ArrowDown", -1, 3), 1);
  assert.equal(nextRowIndex("ArrowDown", 0, 0), null);
  assert.equal(nextRowIndex("Enter", 0, 3), null);
  assert.equal(nextRowIndex("PageDown", 0, 3), null);
});

test("the tab stop stays on the row last focused, near it when it went, then on the selected row", () => {
  const ids = ["a", "b", "c", "d"];
  assert.equal(tabStopIndex(ids, { id: "c", index: 2 }, "a"), 2);
  assert.equal(tabStopIndex(ids, null, "b"), 1);
  assert.equal(tabStopIndex(ids, null, null), 0);
  assert.equal(tabStopIndex(ids, null, "gone"), 0);
  // The focused row was deleted: the selected row, else the row now at its place.
  assert.equal(tabStopIndex(ids, { id: "x", index: 2 }, "d"), 3);
  assert.equal(tabStopIndex(ids, { id: "x", index: 2 }, null), 2);
  assert.equal(tabStopIndex(ids, { id: "x", index: 9 }, null), 3);
  assert.equal(tabStopIndex([], { id: "a", index: 0 }, "a"), -1);
});

const press = (key, code, modifiers = {}) => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers });
const ctrl = (key, code, more = {}) => press(key, code, { ctrlKey: true, ...more });

test("the copy keys match quick search: Ctrl+C username, Ctrl+Shift+C password, Ctrl+T code", () => {
  assert.equal(rowCopyKey(ctrl("c", "KeyC"), false), "username");
  assert.equal(rowCopyKey(ctrl("C", "KeyC", { shiftKey: true }), false), "password");
  assert.equal(rowCopyKey(ctrl("t", "KeyT"), false), "code");
  // Caps Lock on.
  assert.equal(rowCopyKey(ctrl("C", "KeyC"), false), "username");
});

test("Ctrl+C with text selected copies that text instead", () => {
  assert.equal(rowCopyKey(ctrl("c", "KeyC"), true), null);
  // The password key doesn't copy selected text, so it still copies the password.
  assert.equal(rowCopyKey(ctrl("C", "KeyC", { shiftKey: true }), true), "password");
  assert.equal(rowCopyKey(ctrl("t", "KeyT"), true), "code");
});

test("AltGr (Ctrl+Alt) and other keys are never copy keys", () => {
  // AltGr+C types "ć" on a Polish keyboard.
  assert.equal(rowCopyKey(ctrl("ć", "KeyC", { altKey: true }), false), null);
  assert.equal(rowCopyKey(ctrl("c", "KeyC", { altKey: true }), false), null);
  assert.equal(rowCopyKey(ctrl("c", "KeyC", { altKey: true, shiftKey: true }), false), null);
  assert.equal(rowCopyKey(ctrl("t", "KeyT", { altKey: true }), false), null);
  assert.equal(rowCopyKey(press("c", "KeyC"), false), null);
  assert.equal(rowCopyKey(press("C", "KeyC", { shiftKey: true }), false), null);
  assert.equal(rowCopyKey(ctrl("T", "KeyT", { shiftKey: true }), false), null);
  assert.equal(rowCopyKey(ctrl("v", "KeyV"), false), null);
  assert.equal(rowCopyKey(ctrl("a", "KeyA"), false), null);
});

test("the copy keys follow the letter the layout types, and the key's place on non-Latin layouts", () => {
  // Dvorak: the letter C is where QWERTY has I.
  assert.equal(rowCopyKey(ctrl("c", "KeyI"), false), "username");
  assert.equal(rowCopyKey(ctrl("y", "KeyT"), false), null);
  // Russian: the C key types "с" (Cyrillic) and the T key "е".
  assert.equal(rowCopyKey(ctrl("с", "KeyC"), false), "username");
  assert.equal(rowCopyKey(ctrl("е", "KeyT"), false), "code");
});

const entry = (draft) => ({ id: "x", type: "PASSWORD", title: "", primaryValue: "", linkedAuthenticatorId: "", favorite: false, ...draft });

test("a copy key copies from the row's login, its linked code, or a code item", () => {
  const code = entry({ id: "c1", type: "AUTHENTICATOR", title: "GitHub" });
  const login = entry({ id: "p1", title: "GitHub", primaryValue: "octocat", linkedAuthenticatorId: "c1" });
  const plain = entry({ id: "p2", title: "Mail" });
  const question = entry({ id: "q1", type: "QUESTION" });
  const entries = [code, login, plain, question];
  assert.deepEqual(rowCopyTarget("username", login, entries), { entry: login, action: "username" });
  assert.deepEqual(rowCopyTarget("password", login, entries), { entry: login, action: "password" });
  assert.deepEqual(rowCopyTarget("code", login, entries), { entry: code, action: "code" });
  assert.deepEqual(rowCopyTarget("code", code, entries), { entry: code, action: "code" });
  // Nothing of the kind: a login with no linked code, and the login keys on other items.
  assert.equal(rowCopyTarget("code", plain, entries), null);
  assert.equal(rowCopyTarget("username", question, entries), null);
  assert.equal(rowCopyTarget("password", code, entries), null);
  assert.equal(rowCopyTarget("code", question, entries), null);
});

test("Shift+F10 and the Menu key open the row's menu", () => {
  assert.equal(isMenuKey(press("F10", "F10", { shiftKey: true })), true);
  assert.equal(isMenuKey(press("ContextMenu", "ContextMenu")), true);
  assert.equal(isMenuKey(press("ContextMenu", "ContextMenu", { shiftKey: true })), true);
  assert.equal(isMenuKey(press("F10", "F10")), false);
  assert.equal(isMenuKey(press("F10", "F10", { shiftKey: true, ctrlKey: true })), false);
  assert.equal(isMenuKey(press("F10", "F10", { shiftKey: true, altKey: true })), false);
  assert.equal(isMenuKey(press("Enter", "Enter", { shiftKey: true })), false);
});

test("a menu opens at the pointer and stays inside the window", () => {
  assert.deepEqual(menuPosition({ x: 100, y: 100 }, 240, 300, 1280, 800), { left: 100, top: 100 });
  // Near the right edge it opens to the left of the pointer; near the bottom, above it.
  assert.deepEqual(menuPosition({ x: 1200, y: 100 }, 240, 300, 1280, 800), { left: 960, top: 100 });
  assert.deepEqual(menuPosition({ x: 100, y: 700 }, 240, 300, 1280, 800), { left: 100, top: 400 });
  // Under a row it flips above the row's top.
  assert.deepEqual(menuPosition({ x: 100, y: 700, flipY: 644 }, 240, 300, 1280, 800), { left: 100, top: 344 });
  // A window smaller than the menu: pinned to the margin.
  assert.deepEqual(menuPosition({ x: 50, y: 50 }, 240, 900, 1280, 800), { left: 50, top: 8 });
  assert.deepEqual(menuPosition({ x: 2, y: 2 }, 240, 300, 1280, 800), { left: 8, top: 8 });
});
