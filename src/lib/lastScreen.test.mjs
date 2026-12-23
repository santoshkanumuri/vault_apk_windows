// Run with `npm test`. Node strips the TypeScript types of lastScreen.ts on load.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { LAST_SCREEN_KEY, hasLastScreen, readLastScreen, restorableRoute, restorableStack, saveLastScreen } from "./lastScreen.ts";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: (key) => { store.delete(key); },
};
beforeEach(() => store.clear());

test("pages, lists, items and notes come back as they were", () => {
  for (const route of [{ page: "codes" }, { page: "pins" }, { page: "sync" }, { page: "trash" }, { page: "help" }, { page: "list", category: "logins" },
    { page: "list", category: "cards", card: "c1" }, { page: "item", id: "a1b2" }, { page: "note", id: "n1" },
    { page: "settings" }, { page: "settings", section: "lock" }, { page: "settings", section: "general" }]) {
    assert.deepEqual(restorableRoute(route), route);
  }
});

test("a Settings page comes back as the page that holds it now, without its one-time request", () => {
  assert.deepEqual(restorableRoute({ page: "settings", section: "security" }), { page: "settings", section: "lock" });
  assert.deepEqual(restorableRoute({ page: "settings", section: "colors" }), { page: "settings", section: "appearance" });
  assert.deepEqual(restorableRoute({ page: "settings", section: "forgot-password" }), { page: "settings", section: "lock" });
  assert.deepEqual(restorableRoute({ page: "settings", section: "recovery-kit" }), { page: "settings", section: "kit" });
  assert.deepEqual(restorableRoute({ page: "settings", section: "devices" }), { page: "settings" });
  assert.deepEqual(restorableRoute({ page: "settings", section: "unknown-page" }), { page: "settings" });
});

test("a Settings page comes back with the list under it", () => {
  assert.deepEqual(restorableStack([{ page: "home" }, { page: "settings", section: "security" }]),
    [{ page: "home" }, { page: "settings" }, { page: "settings", section: "lock" }]);
  assert.deepEqual(restorableStack([{ page: "home" }, { page: "settings" }, { page: "settings", section: "kit" }]),
    [{ page: "home" }, { page: "settings" }, { page: "settings", section: "kit" }], "not twice");
});

test("an editor comes back as its item, and a new item's editor or the update reminder not at all", () => {
  assert.deepEqual(restorableRoute({ page: "edit", id: "a1", category: "logins" }), { page: "item", id: "a1" });
  assert.deepEqual(restorableRoute({ page: "note-edit", id: "n1" }), { page: "note", id: "n1" });
  assert.equal(restorableRoute({ page: "edit", category: "logins" }), null);
  assert.equal(restorableRoute({ page: "note-edit" }), null);
  assert.equal(restorableRoute({ page: "update-reminder", source: "store", version: "9", current: "1" }), null);
});

test("anything odd from storage is left out", () => {
  for (const bad of [null, 1, "home", [], { page: 3 }, { page: "nope" }, { page: "list", category: "codes" }, { page: "list", category: "x" },
    { page: "item" }, { page: "item", id: "" }, { page: "item", id: 5 }, { page: "item", id: "a\nb" }, { page: "item", id: "x".repeat(201) }]) {
    assert.equal(restorableRoute(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(restorableRoute({ page: "settings", section: "<script>" }), { page: "settings" });
  // Only the page's own fields come back.
  assert.deepEqual(restorableRoute({ page: "item", id: "a1", password: "secret" }), { page: "item", id: "a1" });
});

test("the history starts at Home, keeps the latest pages, and Home alone is nothing to restore", () => {
  assert.equal(restorableStack([{ page: "home" }]), null);
  assert.equal(restorableStack([]), null);
  assert.equal(restorableStack("x"), null);
  assert.deepEqual(restorableStack([{ page: "list", category: "logins" }, { page: "item", id: "a" }]),
    [{ page: "home" }, { page: "list", category: "logins" }, { page: "item", id: "a" }]);
  assert.deepEqual(restorableStack([{ page: "home" }, { page: "item", id: "a" }, { page: "edit", id: "a", category: "logins" }]),
    [{ page: "home" }, { page: "item", id: "a" }], "the editor folds into the item below it");
  const long = Array.from({ length: 20 }, (_, index) => ({ page: "item", id: `i${index}` }));
  const kept = restorableStack([{ page: "home" }, ...long]);
  assert.equal(kept.length, 8);
  assert.deepEqual(kept.at(-1), { page: "item", id: "i19" });
});

test("saving and reading back", () => {
  saveLastScreen([{ page: "home" }, { page: "settings" }, { page: "settings", section: "lock" }]);
  assert.deepEqual(readLastScreen(), [{ page: "home" }, { page: "settings" }, { page: "settings", section: "lock" }]);
  assert.ok(hasLastScreen());
  saveLastScreen([{ page: "home" }]);
  assert.equal(store.has(LAST_SCREEN_KEY), false, "back on Home forgets it");
  assert.equal(readLastScreen(), null);
  store.set(LAST_SCREEN_KEY, "{not json");
  assert.equal(readLastScreen(), null);
  assert.equal(hasLastScreen(), false);
});

test("Groups and a group's page come back, without their one-time requests", () => {
  assert.deepEqual(restorableStack([{ page: "home" }, { page: "groups", create: true }, { page: "group", id: "g1", add: true }, { page: "item", id: "a" }]),
    [{ page: "home" }, { page: "groups" }, { page: "group", id: "g1" }, { page: "item", id: "a" }]);
  assert.equal(restorableRoute({ page: "group" }), null);
});
