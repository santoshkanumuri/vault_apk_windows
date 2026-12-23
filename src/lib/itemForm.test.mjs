import test from "node:test";
import assert from "node:assert/strict";
import { checkItem, hasMoreDetails, nameToSave, siteName, unusualCodeSettings } from "./itemForm.ts";

const base = { type: "PASSWORD", title: "", primaryValue: "", secondaryValue: "", tertiaryValue: "", fourthValue: "", cardKind: "CREDIT", network: "",
  totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30, linkedAuthenticatorId: "", autofillOrigins: "", notes: "", tags: "", favorite: false, groupIds: [] };

test("a login's site gives it a name when the name is left empty", () => {
  assert.equal(siteName("https://www.GitHub.com/login"), "github.com");
  assert.equal(siteName("example.org/path"), "example.org");
  assert.equal(siteName(""), "");
  assert.equal(nameToSave({ ...base, tertiaryValue: "https://www.github.com" }), "github.com");
  assert.equal(nameToSave({ ...base, title: "  Work GitHub ", tertiaryValue: "https://github.com" }), "Work GitHub");
});

test("a login needs a name or a website, and a password", () => {
  assert.deepEqual(checkItem(base), { title: "nameOrSite", secondaryValue: "password" });
  assert.deepEqual(checkItem({ ...base, tertiaryValue: "github.com", secondaryValue: "x" }), {});
});

test("a question is named by its question when the name is empty", () => {
  const draft = { ...base, type: "QUESTION", primaryValue: "First pet?", secondaryValue: "" };
  assert.equal(nameToSave(draft), "First pet?");
  assert.deepEqual(checkItem(draft), { secondaryValue: "answer" });
  assert.deepEqual(checkItem({ ...draft, primaryValue: "" }), { title: "name", primaryValue: "question", secondaryValue: "answer" });
});

test("a code needs a name, a valid key and usable settings", () => {
  const draft = { ...base, type: "AUTHENTICATOR", title: "GitHub", secondaryValue: "JBSWY3DPEHPK3PXP" };
  assert.deepEqual(checkItem(draft), {});
  assert.deepEqual(checkItem({ ...draft, title: "", secondaryValue: "nope!", totpDigits: 9, totpPeriod: 0 }),
    { title: "name", secondaryValue: "setupKey", totpDigits: "digits", totpPeriod: "period" });
  // An unfinished key is named as such; bits left over after the last byte are fine.
  assert.deepEqual(checkItem({ ...draft, secondaryValue: "JBSWY3DPEHPK3PX" }), { secondaryValue: "setupKeyIncomplete" });
  assert.deepEqual(checkItem({ ...draft, secondaryValue: "JBSWY3DPEHPK3PXPA" }), { secondaryValue: "setupKeyIncomplete" });
  assert.deepEqual(checkItem({ ...draft, secondaryValue: "JBSWY3DPEHPK3PXPPB" }), {});
  // A code saved with an unusual key can still be renamed; a new unusual key is checked.
  assert.deepEqual(checkItem({ ...draft, title: "Renamed", secondaryValue: "JBSWY3DP" }, "JBSWY3DP"), {});
  assert.deepEqual(checkItem({ ...draft, secondaryValue: "JBSWY3DPE" }, "JBSWY3DP"), { secondaryValue: "setupKeyIncomplete" });
  assert.equal(unusualCodeSettings(draft), false);
  assert.equal(unusualCodeSettings({ ...draft, totpDigits: 8 }), true);
});

test("a profile needs a name and at least one detail", () => {
  const draft = { ...base, type: "AUTOFILL", title: "Home", primaryValue: JSON.stringify({ city: "" }) };
  assert.deepEqual(checkItem(draft), { primaryValue: "profileEmpty" });
  assert.deepEqual(checkItem({ ...draft, primaryValue: JSON.stringify({ city: "Austin" }) }), {});
});

test("More details starts open only when the item already has something there", () => {
  assert.equal(hasMoreDetails(base), false);
  assert.equal(hasMoreDetails({ ...base, notes: "hi" }), true);
  assert.equal(hasMoreDetails({ ...base, groupIds: ["g"] }), true);
  assert.equal(hasMoreDetails({ ...base, autofillOrigins: "https://a.example" }), true);
  assert.equal(hasMoreDetails({ ...base, type: "QUESTION", autofillOrigins: "https://a.example" }), false);
});
