// Run with `npm test`. Node strips the TypeScript types of searchEverything.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  arrange, entryResultType, field, groupPlaces, helpPlaces, pageScope, passkeyPlaces, recentlyOpened, scoreFields, settingsPlaces, signInPlaces,
} from "./searchEverything.ts";
import { SETTINGS_SECTIONS, resolveSettingsSection } from "./settingsSections.ts";
import { tokenize } from "./text.ts";
import { pinPlaces } from "./searchEverything.ts";

const types = { a: "PASSWORD", c: "CARD", q: "QUESTION" };
const typeOf = (id) => types[id];

test("each list page narrows search to its own group; Codes also covers passkeys", () => {
  assert.deepEqual(pageScope({ page: "list", category: "logins" }), { type: "passwords", types: ["passwords"] });
  assert.deepEqual(pageScope({ page: "list", category: "cards" }), { type: "cards", types: ["cards"] });
  assert.deepEqual(pageScope({ page: "list", category: "questions" }), { type: "questions", types: ["questions"] });
  assert.deepEqual(pageScope({ page: "list", category: "autofill" }), { type: "autofill", types: ["autofill"] });
  // Codes and passkeys are separate pages, so Ctrl+F on each searches only its own.
  assert.deepEqual(pageScope({ page: "codes" }), { type: "codes", types: ["codes"] });
  assert.deepEqual(pageScope({ page: "passkeys" }), { type: "passkeys", types: ["passkeys"] });
  assert.deepEqual(pageScope({ page: "pins" }), { type: "pins", types: ["pins"] });
  for (const page of ["notes", "note", "note-edit"]) assert.equal(pageScope({ page, id: "n" })?.type, "notes");
  assert.equal(pageScope({ page: "signins" })?.type, "signins");
  assert.equal(pageScope({ page: "settings" })?.type, "settings");
  assert.equal(pageScope({ page: "help" })?.type, "help");
});

test("an item's page and its editor narrow to the item's own type", () => {
  assert.equal(pageScope({ page: "item", id: "c" }, typeOf)?.type, "cards");
  assert.equal(pageScope({ page: "edit", id: "q", category: "logins" }, typeOf)?.type, "questions");
  assert.equal(pageScope({ page: "edit", category: "autofill" }, typeOf)?.type, "autofill");
  assert.equal(pageScope({ page: "item", id: "gone" }, typeOf), null);
});

test("pages that aren't a list of something search everything", () => {
  for (const page of ["home", "sync", "activity", "trash", "backups", "more", "health", "conflicts", "updates", "update-reminder"]) assert.equal(pageScope({ page }), null);
  assert.equal(entryResultType("AUTHENTICATOR"), "codes");
  assert.equal(entryResultType("SOMETHING_NEW"), null);
});

test("every word has to match; the start of a field counts most, and the title most of all", () => {
  const fields = [field("GitHub", 10), field("octocat@example.com", 5)];
  assert.equal(scoreFields(fields, tokenize("git octo"), "GitHub"), 3 * 10 + 3 * 5);
  assert.equal(scoreFields(fields, tokenize("git"), "GitHub"), 3 * 10 + 30);
  assert.equal(scoreFields(fields, tokenize("github"), "GitHub"), 3 * 10 + 60);
  assert.equal(scoreFields(fields, tokenize("example"), "GitHub"), 2 * 5);
  assert.equal(scoreFields(fields, tokenize("hub"), "GitHub"), 1 * 10);
  assert.equal(scoreFields(fields, tokenize("git nothing"), "GitHub"), 0);
  assert.equal(scoreFields(fields, [], "GitHub"), 0);
  assert.equal(scoreFields(fields, tokenize("hub"), "GitHub", true), 12);
});

test("a PIN is found by its name and its linked item's title, and never by the PIN", () => {
  const [linked, plain, sameName] = pinPlaces([{ id: "a", title: "Travel card PIN", linked: "Travel card", pin: "4821" }, { id: "b", title: "Front door", linked: "" }, { id: "c", title: "Streamly", linked: "Streamly" }]);
  assert.deepEqual([linked.type, linked.title, linked.subtitle, linked.target], ["pins", "Travel card PIN", "Travel card", { kind: "pin", id: "a" }]);
  assert.deepEqual([plain.subtitle, sameName.subtitle], ["PIN", "PIN"]);
  assert.ok(scoreFields(linked.fields, tokenize("travel card"), linked.title) > 0);
  assert.ok(scoreFields(plain.fields, tokenize("pin door"), plain.title) > 0);
  assert.equal(scoreFields(linked.fields, tokenize("4821"), linked.title), 0);
  assert.ok(!JSON.stringify(linked).includes("4821"));
});

test("a passkey is found by its site and user name, and nothing from its key", () => {
  const [place] = passkeyPlaces([{ id: "p1", rpId: "github.com", username: "octocat", displayName: "The Octocat", createdAt: 1, credentialId: "c2VjcmV0", privateKey: "do-not-index" }]);
  assert.equal(place.type, "passkeys");
  assert.equal(place.title, "github.com");
  assert.equal(place.subtitle, "Passkey for The Octocat");
  assert.deepEqual(place.target, { kind: "passkey", id: "p1" });
  assert.ok(scoreFields(place.fields, tokenize("octocat"), place.title) > 0);
  assert.ok(scoreFields(place.fields, tokenize("passkey github"), place.title) > 0);
  assert.equal(scoreFields(place.fields, tokenize("do-not-index"), place.title), 0);
  assert.equal(scoreFields(place.fields, tokenize("c2VjcmV0"), place.title), 0);
  assert.ok(!JSON.stringify(place).includes("do-not-index"));
});

test("sign-in methods are one result per site, most recent first, naming providers and accounts", () => {
  const name = (id) => ({ google: "Google", github: "GitHub" })[id] ?? id;
  const places = signInPlaces([
    { site: "example.com", provider: "github", account: "", lastUsedAt: 10 },
    { site: "news.org", provider: "google", account: "me@example.com", lastUsedAt: 50 },
    { site: "example.com", provider: "google", account: "me@example.com", lastUsedAt: 30 },
  ], name);
  assert.deepEqual(places.map((place) => place.title), ["news.org", "example.com"]);
  assert.equal(places[1].subtitle, "Signs in with Google (me@example.com), GitHub");
  assert.deepEqual(places[1].target, { kind: "signin", site: "example.com" });
  assert.ok(scoreFields(places[1].fields, tokenize("github"), places[1].title) > 0);
  assert.ok(scoreFields(places[0].fields, tokenize("me@example"), places[0].title) > 0);
  assert.equal(scoreFields(places[0].fields, tokenize("github"), places[0].title), 0);
});

test("settings places open a Settings page or a place on one, Recently deleted or Check for updates", () => {
  const sections = new Set(SETTINGS_SECTIONS);
  const places = settingsPlaces();
  assert.ok(places.length >= 10);
  for (const place of places) {
    assert.equal(place.type, "settings");
    assert.equal(place.target.kind, "settings");
    if (place.target.page === "settings") assert.ok(sections.has(place.target.section), place.key);
    else assert.ok(["trash", "updates"].includes(place.target.page), place.key);
  }
  const find = (query) => places.filter((place) => scoreFields(place.fields, tokenize(query), place.title) > 0).map((place) => place.key);
  assert.ok(find("dark").includes("settings:theme"));
  assert.ok(find("fingerprint").includes("settings:hello"));
  assert.ok(find("clipboard").includes("settings:clipboard"));
  assert.ok(find("restore").includes("settings:trash"));
  assert.ok(find("update").includes("settings:updates"));
  assert.ok(find("recovery kit").includes("settings:recoveryKit"));
  assert.ok(find("duplicate").includes("settings:duplicates"));
  assert.ok(find("autofill").includes("settings:browser"));
  // Each place opens a page, never the bare list.
  for (const place of places) if (place.target.page === "settings") assert.ok(resolveSettingsSection(place.target.section).page, place.key);
});

test("help answers are found by their question, section or answer", () => {
  const places = helpPlaces([
    { section: "Getting started", question: "How do I pair my phone?", answer: "Open Devices and scan the code." },
    { section: "Security", question: "What if I forget my master password?", answer: "Reset it with your phone." },
  ]);
  assert.equal(places[0].subtitle, "Help · Getting started");
  assert.deepEqual(places[1].target, { kind: "help", question: "What if I forget my master password?" });
  const score = (place, query) => scoreFields(place.fields, tokenize(query), place.title);
  assert.ok(score(places[0], "scan") > 0);
  assert.ok(score(places[1], "forget") > score(places[1], "reset"));
  assert.equal(score(places[0], "forget"), 0);
});

const hit = (type, score, id, updatedAt = 0) => ({ type, score, id, updatedAt });

test("the page's group comes first, then groups by their best result, and Go to last", () => {
  const hits = [hit("goto", 0, "g"), hit("notes", 9, "n"), hit("passwords", 40, "p1"), hit("cards", 20, "c"), hit("passwords", 5, "p2")];
  const all = arrange(hits);
  assert.deepEqual(all.groups.map((group) => group.type), ["passwords", "cards", "notes", "goto"]);
  assert.deepEqual(all.groups[0].items.map((item) => item.id), ["p1", "p2"]);
  const onNotes = arrange(hits, { first: ["notes"] });
  assert.deepEqual(onNotes.groups.map((group) => group.type), ["notes", "passwords", "cards", "goto"]);
  // Go to on its own still shows.
  assert.deepEqual(arrange([hit("goto", 0, "g")]).groups.map((group) => group.type), ["goto"]);
});

test("equal scores keep the newest first, then the order they came in", () => {
  const ranked = arrange([hit("passwords", 5, "old", 1), hit("passwords", 5, "new", 9), hit("passwords", 5, "also-old", 1)]);
  assert.deepEqual(ranked.groups[0].items.map((item) => item.id), ["new", "old", "also-old"]);
});

test("type chips count every result; a chip shows one group; a gone group falls back to All", () => {
  const hits = [...Array.from({ length: 7 }, (_, i) => hit("passwords", 10 - i, `p${i}`)), hit("cards", 3, "c")];
  const all = arrange(hits);
  assert.deepEqual(all.chips, [{ type: "all", count: 8 }, { type: "passwords", count: 7 }, { type: "cards", count: 1 }]);
  assert.equal(all.groups[0].items.length, 5);
  assert.equal(all.groups[0].total, 7);
  const cards = arrange(hits, { show: "cards" });
  assert.equal(cards.show, "cards");
  assert.deepEqual(cards.groups.map((group) => group.type), ["cards"]);
  const passwords = arrange(hits, { show: "passwords" });
  assert.equal(passwords.groups[0].items.length, 7);
  const gone = arrange(hits, { show: "notes" });
  assert.equal(gone.show, "all");
  assert.equal(gone.groups.length, 2);
});

test("a narrowed search keeps only the page's groups and shows all of them", () => {
  const hits = [...Array.from({ length: 8 }, (_, i) => hit("codes", 10, `k${i}`)), hit("passkeys", 4, "pk"), hit("passwords", 50, "p"), hit("goto", 0, "g")];
  const codes = arrange(hits, { first: ["codes", "passkeys"], scope: ["codes", "passkeys"] });
  assert.deepEqual(codes.groups.map((group) => group.type), ["codes", "passkeys"]);
  assert.equal(codes.total, 9);
  assert.equal(codes.groups[0].items.length, 8);
  assert.deepEqual(arrange(hits, { scope: ["notes"] }).groups, []);
  assert.equal(arrange(hits, { max: 3, scope: ["codes"] }).groups[0].items.length, 3);
});

test("recently opened keeps the newest first, skips what's gone and repeats, and stops at the limit", () => {
  const items = ["a", "b", "c", "d"].map((id) => ({ id }));
  assert.deepEqual(recentlyOpened(items, ["c", "gone", "a", "c", "b"]).map((item) => item.id), ["c", "a", "b"]);
  assert.deepEqual(recentlyOpened(items, ["d", "c", "b", "a"], 2).map((item) => item.id), ["d", "c"]);
  assert.deepEqual(recentlyOpened(items, []), []);
});

test("equal matches: the flame, then a passkey, come before the more recently changed", () => {
  const hits = [
    { type: "passwords", score: 30, updatedAt: 9, id: "recent" },
    { type: "passwords", score: 30, updatedAt: 1, marks: 1, id: "passkey" },
    { type: "passwords", score: 30, updatedAt: 1, marks: 2, id: "flame" },
    { type: "passwords", score: 30, updatedAt: 1, marks: 3, id: "both" },
    { type: "passwords", score: 32, updatedAt: 0, id: "better match" },
  ];
  assert.deepEqual(arrange(hits).groups[0].items.map((hit) => hit.id), ["better match", "both", "flame", "passkey", "recent"]);
});

test("groups are found by name and notes, after every kind of item; a group's page has no scope of its own", () => {
  const [bank] = groupPlaces([{ id: "g1", name: "Northbank", notes: "Joint account", summary: "1 card · 2 passwords" }]);
  assert.deepEqual([bank.title, bank.subtitle, bank.target], ["Northbank", "1 card · 2 passwords", { kind: "group", id: "g1" }]);
  const score = (query) => scoreFields(bank.fields, tokenize(query), bank.title);
  assert.ok(score("north") > score("joint"));
  assert.ok(score("joint") > 0);
  assert.equal(score("passwords"), 0, "the count line isn't searched");
  const hits = [hit("groups", 50, "g1"), hit("passwords", 9, "p"), hit("cards", 5, "c"), hit("passkeys", 3, "k")];
  assert.deepEqual(arrange(hits).groups.map((group) => group.type), ["passwords", "cards", "groups", "passkeys"]);
  assert.equal(pageScope({ page: "groups" })?.type, "groups");
  assert.equal(pageScope({ page: "group", id: "g1" }), null);
});
