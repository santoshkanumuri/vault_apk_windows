// Run with `npm test`. Node strips the TypeScript types of groups.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyChange, difference, folderOf, foldersFor, groupItems, groupsAmong, groupsByName, idsToSave, isChanged, isGroup, listFilter, membersByGroup, pickerSections, sectionsOf, settled, suggestItems, suggestionsFor, withFolder } from "./groups.ts";
import { groupsText } from "../text/groups.ts";

const vectors = JSON.parse(readFileSync(new URL("./group-suggestions.json", import.meta.url), "utf8"));
const ids = (list) => list.map((item) => item.id);
const entry = (id, type, title, more = {}) => ({ id, type, title, primaryValue: "", tertiaryValue: "", linkedAuthenticatorId: "", favorite: false, updatedAt: 0, groupIds: [], ...more });
const group = (id, name, folderType = "") => ({ id, name, notes: "", folderType });
const groups = [group("g2", "travel"), group("f1", "Work", "PASSWORD"), group("g10", "Bank 10"), group("n1", "Ideas", "NOTE"), group("g1", "Bank 2"), group("f0", "Private", "PASSWORD")];

test("suggestions follow the rule both apps share", () => {
  assert.equal(vectors.format, "nuvori-group-suggestions-v1");
  assert.ok(vectors.cases.length >= 12);
  for (const { name, group: title, members, candidates, suggested } of vectors.cases) assert.deepEqual(suggestItems(title, members, candidates), suggested, name);
});

test("suggestions from the vault: lately opened first, then lately changed; only a login has a website", () => {
  const items = groupItems([
    entry("old", "PASSWORD", "Acme old", { updatedAt: 1 }), entry("new", "PASSWORD", "Acme new", { updatedAt: 9 }), entry("opened", "CARD", "Acme card"),
    entry("site", "PASSWORD", "Portal", { tertiaryValue: "https://www.acme.example/login" }), entry("number", "CARD", "Other", { tertiaryValue: "acme.example" }), entry("in", "CARD", "Acme in"),
  ], [{ id: "note", title: "Acme note", body: "", updatedAt: 5 }]);
  assert.deepEqual(suggestionsFor("Acme", items, new Set(["in"]), ["opened"]), ["opened", "new", "note", "old", "site"]);
});

test("a group has a blank type, a folder belongs to one list", () => {
  assert.equal(isGroup(group("a", "A", " ")), true);
  assert.equal(isGroup(group("a", "A", "CARD")), false);
  assert.deepEqual(ids(groupsByName(groups)), ["g1", "g10", "g2"], "by name, numbers as numbers, case ignored");
  assert.deepEqual(ids(foldersFor(groups, "PASSWORD")), ["f1", "f0"]);
  assert.deepEqual(ids(foldersFor(groups, "CARD")), []);
  assert.deepEqual(ids(groupsAmong(["g2", "f1", "gone", "g1"], groups)), ["g1", "g2"]);
  assert.deepEqual(groupsAmong(undefined, groups), []);
});

test("the folder is one choice: the lowest id of two, and choosing keeps every id that isn't a folder of this kind", () => {
  assert.equal(folderOf(["f1", "g1", "f0", "n1"], groups, "PASSWORD"), "f0");
  assert.equal(folderOf(["g1", "gone"], groups, "PASSWORD"), "");
  assert.deepEqual(withFolder(["f1", "g1", "f0", "n1", "gone"], groups, "PASSWORD", "f1"), ["g1", "n1", "gone", "f1"]);
  assert.deepEqual(withFolder(["f1", "g1"], groups, "PASSWORD", ""), ["g1"]);
});

test("saving an editor writes one folder, keeps unknown ids, and keeps what synced meanwhile", () => {
  const save = (start, draft, latest) => idsToSave({ start, draft, latest, groups, type: "PASSWORD" });
  assert.deepEqual(save(["f1", "f0", "gone"], ["f1", "f0", "gone"], ["f1", "f0", "gone"]), undefined, "untouched: the vault keeps what it has");
  assert.deepEqual(save(["f1", "f0", "gone"], ["f1", "f0", "gone", "g1"], ["f1", "f0", "gone"]), ["gone", "g1", "f0"], "two folders become one");
  assert.deepEqual(save([], ["deleted", "g1"], []), ["g1"], "a chosen group that was deleted meanwhile");
  assert.deepEqual(save(["deleted", "g1"], ["deleted", "g1"], undefined), ["g1"], "a new item from one whose group is gone");
  assert.deepEqual(save(["f0", "gone"], ["gone", "f1", "g1"], ["f0", "gone", "g2"]), ["gone", "g2", "g1", "f1"], "folder and group chosen, g2 arrived");
  assert.deepEqual(save(["g1"], ["g1"], []), undefined, "taken out of g1 elsewhere, not put back");
  assert.deepEqual(save(["g1", "f0"], ["f0"], ["g1", "f1"]), ["f1"], "g1 removed here, the folder changed elsewhere");
  assert.deepEqual(save([], ["g1", "f1"], undefined), ["g1", "f1"], "a new item");
  assert.deepEqual(save(["g1"], ["g1"], undefined), ["g1"], "a new item that starts in a group");
});

test("only the user's own changes are sent", () => {
  assert.deepEqual(difference(["a", "b"], new Set(["b", "c"])), { add: ["c"], remove: ["a"] });
  assert.equal(isChanged(difference(["a", "b"], ["b", "a"])), false);
  assert.deepEqual(applyChange(["a", "b", "x"], { add: ["c", "b"], remove: ["a"] }), ["b", "x", "c"]);
  const start = ["a", "b"];
  assert.equal(settled(start, ["b", "a"]), start, "put back in another order");
  assert.deepEqual(settled(start, ["b"]), ["b"]);
});

test("a list's filter: its folders, the groups holding one of its items, and a choice that is gone lets go", () => {
  const items = [{ groupIds: ["g2", "f1"] }, { groupIds: ["g2", "gone"] }, {}];
  const filter = (chosen) => { const found = listFilter(groups, "PASSWORD", items, chosen); return [ids(found.folders), ids(found.groups), found.chosen]; };
  assert.deepEqual(filter(""), [["f1", "f0"], ["g2"], ""]);
  assert.deepEqual(filter("f0"), [["f1", "f0"], ["g2"], "f0"]);
  assert.deepEqual(filter("g1"), [["f1", "f0"], ["g1", "g2"], "g1"], "an empty group stays while chosen");
  assert.deepEqual(filter("gone"), [["f1", "f0"], ["g2"], ""]);
});

const vault = groupItems([
  entry("p2", "PASSWORD", "beta", { groupIds: ["g1"] }), entry("p1", "PASSWORD", "Alpha", { groupIds: ["g1", "g2"] }), entry("p3", "PASSWORD", "Zed", { favorite: true, groupIds: ["g1"] }),
  entry("s", "PASS", "Library", { groupIds: ["g1"] }), entry("c", "CARD", "Visa", { groupIds: ["g1"] }), entry("t", "AUTHENTICATOR", "Code", { groupIds: ["g1"] }), entry("x", "FUTURE", "Later", { groupIds: ["g1"] }), entry("q", "QUESTION", "Pet"),
], [{ id: "n", title: "Notes", body: "", updatedAt: 0, groupIds: ["g1"] }, { id: "n2", title: "Another", body: "", updatedAt: 0 }]);

test("members by group: cards, passwords, codes, other cards, notes; favorites first; unknown types left out", () => {
  const members = membersByGroup(vault);
  assert.deepEqual(ids(members.get("g1")), ["c", "p3", "p1", "p2", "t", "s", "n"]);
  assert.deepEqual(ids(members.get("g2")), ["p1"]);
  assert.equal(members.get("g9"), undefined);
  assert.deepEqual(sectionsOf(members.get("g1")).map((section) => [section.kind, section.items.length]), [["cards", 1], ["logins", 3], ["codes", 1], ["other", 1], ["notes", 1]]);
});

test("the picker's sections: members, suggestions, the rest by name, and nothing twice", () => {
  const read = (sections) => sections.map((section) => [section.key, ...ids(section.items)]);
  const members = new Set(["p1", "c"]);
  assert.deepEqual(read(pickerSections(vault, members, ["t", "p1", "gone"], "all")), [["members", "c", "p1"], ["suggested", "t"], ["rest", "n2", "p2", "s", "n", "q", "p3"]]);
  assert.deepEqual(read(pickerSections(vault, members, ["p2"], "logins")), [["members", "p1"], ["rest", "p2", "p3"]], "one kind: no suggestions");
  assert.deepEqual(read(pickerSections(vault, new Set(), [], "questions")), [["rest", "q"]]);
});

test("the count line", () => {
  const counts = sectionsOf(membersByGroup(vault).get("g1")).map(({ kind, items }) => ({ kind, count: items.length }));
  assert.equal(groupsText.countLine(counts), "1 card · 3 passwords · 1 code · 1 other card · 1 note");
  assert.equal(groupsText.countLine([]), "No items yet");
  assert.equal(groupsText.items(1), "1 item");
  assert.equal(groupsText.items(0), "No items yet");
});
