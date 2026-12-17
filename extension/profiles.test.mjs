import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("./profiles.js", import.meta.url), "utf8"), context);
const P = context.NuvoriProfiles;
const plain = (value) => JSON.parse(JSON.stringify(value));
// The rule shared with Nuvori for Windows (profile_merge.rs) and Android: one file, identical copies.
const vectors = JSON.parse(readFileSync(new URL("../shared/profile-merge-vectors.json", import.meta.url), "utf8"));

test("shared vectors: the tables and parts are the spec's", () => {
  assert.equal(vectors.version, 1);
  assert.deepEqual(plain(P.STORED), vectors.parts);
  assert.deepEqual(plain(P.TABLES), vectors.tables);
});

test("shared vectors: two values of a part are the same", () => {
  for (const entry of vectors.same) {
    const left = { [entry.part]: entry.a, country: entry.aCountry ?? "" };
    const right = { [entry.part]: entry.b, country: entry.bCountry ?? "" };
    if (entry.part === "country") { left.country = entry.a; right.country = entry.b; }
    assert.equal(P.samePart(entry.part, left, right), entry.same, entry.note);
    assert.equal(P.samePart(entry.part, right, left), entry.same, `${entry.note} (swapped)`);
  }
});

test("shared vectors: classifying a capture and merging it", () => {
  const blank = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === "string" && value.trim()));
  for (const entry of vectors.classify) {
    const { merged, ...expected } = entry.expected;
    const got = plain(P.classify(entry.capture, entry.saved));
    assert.deepEqual(got, expected, entry.note);
    if (merged) {
      const target = entry.saved.find((saved) => saved.id === got.target);
      assert.deepEqual(blank(plain(P.merge(target.values, entry.capture, got.add, got.replace))), merged, entry.note);
    }
  }
});

test("shared vectors: the fill menu lists each value once", () => {
  for (const entry of vectors.menu) {
    const items = entry.profiles.map((profile) => ({ id: profile.id, title: profile.id, subtitle: "", preview: profile.values }));
    assert.deepEqual(plain(P.uniqueForPart(items, entry.part).map((item) => item.id)), entry.expected, entry.note);
  }
});

test("values compare as a person reads them", () => {
  assert.equal(P.keyOf("phone", "+1 (512) 555-0100"), P.keyOf("phone", "512.555.0100", "US"));
  assert.notEqual(P.keyOf("phone", "+1 212 555 0100"), P.keyOf("phone", "+91 212 555 0100"));
  assert.notEqual(P.keyOf("phone", "512 555 0100"), P.keyOf("phone", "512 555 0199"));
  assert.equal(P.keyOf("email", "Test.Person@Example.com "), P.keyOf("email", "test.person@example.com"));
  assert.equal(P.keyOf("postalCode", "78701-1234"), P.keyOf("postalCode", "78701"));
  assert.equal(P.keyOf("postalCode", "sw1a 1aa"), P.keyOf("postalCode", "SW1A1AA"));
  assert.equal(P.keyOf("state", "TX"), P.keyOf("state", "Texas"));
  assert.equal(P.keyOf("country", "US"), P.keyOf("country", "United States"));
  assert.equal(P.keyOf("country", "USA"), P.keyOf("country", "us"));
  assert.equal(P.keyOf("address1", "1  Sample Road,"), P.keyOf("address1", "1 sample road"));
  assert.equal(P.keyOf("city", ""), "");
});

const item = (id, preview, extra = {}) => ({ id, title: id, subtitle: "", preview, ...extra });

test("a field lists each different value once, from the address with the most details", () => {
  const items = [
    item("a", { name: "Test Person", email: "test@example.com" }),
    item("b", { name: "Test Person", email: "TEST@example.com", phone: "5125550100", city: "Austin" }),
    item("c", { name: "Other Person", email: "other@example.com" }),
    item("d", { name: "Test Person", city: "Austin" }), // no email: not listed for an email field
  ];
  assert.deepEqual(plain(P.uniqueForPart(items, "email").map((entry) => entry.id)), ["b", "c"]);
  assert.deepEqual(plain(P.uniqueForPart(items, "city").map((entry) => entry.id)), ["b"]);
  // A first-name field reads the first word of each name.
  assert.deepEqual(plain(P.uniqueForPart(items, "given").map((entry) => entry.id)), ["b", "c"]);
});

test("with no part, or no values from an older app, addresses that read the same are listed once", () => {
  const same = [item("a", { name: "Test Person", city: "Austin" }), item("b", { name: "test person", city: "AUSTIN" }), item("c", { name: "Test Person", city: "Dallas" })];
  assert.deepEqual(plain(P.uniqueForPart(same, "").map((entry) => entry.id)), ["a", "c"]);
  // No address has a phone: every distinct address is still offered for the phone field.
  assert.deepEqual(plain(P.uniqueForPart(same, "phone").map((entry) => entry.id)), ["a", "c"]);
  const older = [{ id: "a", title: "Home", subtitle: "Test Person · Austin" }, { id: "b", title: "Home", subtitle: "Test Person · Austin" }, { id: "c", title: "Work", subtitle: "Test Person" }];
  assert.deepEqual(plain(P.uniqueForPart(older, "email").map((entry) => entry.id)), ["a", "c"]);
  assert.deepEqual(plain(P.uniqueForPart([], "email")), []);
});

test("a captured address counts as saved only when every value is saved somewhere", () => {
  const previews = [
    { name: "Test Person", email: "home@example.com", phone: "(512) 555-0100", city: "Austin", state: "TX", country: "United States" },
    { name: "Test Person", email: "work@example.com" },
  ];
  assert.equal(P.alreadySaved({ name: "TEST PERSON", email: "work@example.com", phone: "512-555-0100", state: "Texas", country: "US" }, previews), true);
  assert.equal(P.alreadySaved({ name: "Test Person", email: "new@example.com" }, previews), false);
  assert.deepEqual(plain(P.newParts({ name: "Test Person", email: "new@example.com", city: "Dallas" }, previews)), ["email", "city"]);
  assert.equal(P.alreadySaved({ name: "Test Person" }, []), false, "nothing saved: offer it");
  assert.equal(P.alreadySaved({}, previews), false, "an empty capture is never 'saved' (it is never captured either)");
});
