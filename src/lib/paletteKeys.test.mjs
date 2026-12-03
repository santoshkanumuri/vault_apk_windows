// Run with `npm test`. Node strips the TypeScript types of paletteKeys.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paletteCopyFor, paletteCopyTarget } from "./paletteKeys.ts";

const press = (key, code, modifiers = {}) => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...modifiers });
const ctrl = (key, code, more = {}) => press(key, code, { ctrlKey: true, ...more });

test("Ctrl+C copies the username, Ctrl+Shift+C the password, Ctrl+T the code", () => {
  assert.equal(paletteCopyFor(ctrl("c", "KeyC"), false), "username");
  assert.equal(paletteCopyFor(ctrl("C", "KeyC", { shiftKey: true }), false), "password");
  assert.equal(paletteCopyFor(ctrl("t", "KeyT"), false), "code");
  // Caps Lock on.
  assert.equal(paletteCopyFor(ctrl("C", "KeyC"), false), "username");
});

test("Ctrl+C with text selected in the search box copies that text instead", () => {
  assert.equal(paletteCopyFor(ctrl("c", "KeyC"), true), null);
  // The password key doesn't copy selected text, so it still copies the password.
  assert.equal(paletteCopyFor(ctrl("C", "KeyC", { shiftKey: true }), true), "password");
});

test("AltGr (Ctrl+Alt) and other keys are never copy keys", () => {
  // AltGr+C types "ć" on a Polish keyboard.
  assert.equal(paletteCopyFor(ctrl("ć", "KeyC", { altKey: true }), false), null);
  assert.equal(paletteCopyFor(ctrl("c", "KeyC", { altKey: true, shiftKey: true }), false), null);
  assert.equal(paletteCopyFor(press("c", "KeyC"), false), null);
  assert.equal(paletteCopyFor(press("C", "KeyC", { shiftKey: true }), false), null);
  assert.equal(paletteCopyFor(ctrl("T", "KeyT", { shiftKey: true }), false), null);
  assert.equal(paletteCopyFor(ctrl("v", "KeyV"), false), null);
  assert.equal(paletteCopyFor(ctrl("Enter", "Enter"), false), null);
});

test("the keys follow the letter the layout types, and the key's place on non-Latin layouts", () => {
  // Dvorak: the letter C is where QWERTY has I.
  assert.equal(paletteCopyFor(ctrl("c", "KeyI"), false), "username");
  assert.equal(paletteCopyFor(ctrl("y", "KeyT"), false), null);
  // Russian: the C key types "с" (Cyrillic) and the T key "е".
  assert.equal(paletteCopyFor(ctrl("с", "KeyC"), false), "username");
  assert.equal(paletteCopyFor(ctrl("е", "KeyT"), false), "code");
  // Mac-style Meta counts like Ctrl.
  assert.equal(paletteCopyFor(press("c", "KeyC", { metaKey: true }), false), "username");
});

const item = (draft) => ({ id: "x", type: "PASSWORD", title: "", primaryValue: "", linkedAuthenticatorId: "", ...draft });

test("username and password come from a login only", () => {
  const login = item({ id: "p1", primaryValue: "octocat" });
  assert.deepEqual(paletteCopyTarget("username", login, [login]), { entry: login, action: "username" });
  assert.deepEqual(paletteCopyTarget("password", login, [login]), { entry: login, action: "password" });
  for (const type of ["CARD", "AUTHENTICATOR", "QUESTION", "AUTOFILL"]) {
    const other = item({ id: "o1", type });
    assert.equal(paletteCopyTarget("username", other, [other]), null, type);
    assert.equal(paletteCopyTarget("password", other, [other]), null, type);
  }
});

test("the code is a code item's own, or a login's linked code", () => {
  const code = item({ id: "c1", type: "AUTHENTICATOR", title: "GitHub" });
  const login = item({ id: "p1", linkedAuthenticatorId: "c1" });
  const entries = [code, login];
  assert.deepEqual(paletteCopyTarget("code", code, entries), { entry: code, action: "code" });
  assert.deepEqual(paletteCopyTarget("code", login, entries), { entry: code, action: "code" });
  // No link, a deleted code, or a link to something that isn't a code: nothing to copy.
  assert.equal(paletteCopyTarget("code", item({ id: "p2" }), entries), null);
  assert.equal(paletteCopyTarget("code", login, [login]), null);
  assert.equal(paletteCopyTarget("code", item({ id: "p3", linkedAuthenticatorId: "p1" }), entries), null);
  assert.equal(paletteCopyTarget("code", item({ id: "k1", type: "CARD" }), entries), null);
});
