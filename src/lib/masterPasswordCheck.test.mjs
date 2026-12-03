// Run with `npm test`. Node strips the TypeScript types of masterPasswordCheck.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { masterPasswordCheckText as text } from "../text/master-password-check.ts";
import { CHANGE_PASSWORD_SECTION, meterView, refusalText } from "./masterPasswordCheck.ts";
import { FORGOT_SECTION } from "./forgotPassword.ts";

const refused = (reason, score = 1) => ({ acceptable: false, score, reason });

test("a refused password says why in plain words, and how to make a strong one", () => {
  assert.equal(refusalText(refused("wordAndYear", 2)), "A common word plus a year is easy to guess. Try four or more random words.");
  assert.equal(refusalText(refused("personal")), `${text.personal} ${text.tryWords}`);
  // Too short says what to do already.
  assert.equal(refusalText(refused("tooShort", 0)), "Use at least 12 characters.");
  assert.equal(refusalText({ acceptable: true, score: 4, reason: null }), "");
});

test("a reason this version doesn't know reads as the general one", () => {
  assert.equal(refusalText(refused("somethingNew")), `${text.tooSimple} ${text.tryWords}`);
  assert.equal(refusalText(refused("toString")), `${text.tooSimple} ${text.tryWords}`);
  assert.equal(refusalText(refused(null)), `${text.tooSimple} ${text.tryWords}`);
});

test("every reason the backend can give has its own words", () => {
  // `Reason` in master_password_rule.rs, serialized in camelCase.
  const source = readFileSync(new URL("../../src-tauri/src/master_password_rule.rs", import.meta.url), "utf8");
  const body = source.match(/pub enum Reason \{([\s\S]*?)\n\}/)[1];
  const variants = [...body.matchAll(/^\s{4}([A-Z]\w*),$/gm)].map((match) => match[1][0].toLowerCase() + match[1].slice(1));
  assert.ok(variants.length >= 13, variants.join());
  for (const reason of variants) {
    assert.equal(typeof text[reason], "string", reason);
    assert.ok(refusalText(refused(reason)).startsWith(text[reason]), reason);
  }
});

test("the bar shows Strong only when the rule accepts the password", () => {
  assert.deepEqual(meterView({ acceptable: true, score: 4, reason: null }), { score: 4, tone: "success", label: "Very strong", hint: "" });
  assert.deepEqual(meterView({ acceptable: true, score: 3, reason: null }), { score: 3, tone: "success", label: "Strong", hint: "" });
  // A passphrase passes on its own test: never shown below Strong.
  assert.equal(meterView({ acceptable: true, score: 2, reason: null }).score, 3);
  const year = meterView(refused("wordAndYear", 2));
  assert.equal(year.label, "Weak");
  assert.equal(year.tone, "warning");
  assert.equal(year.score, 2);
  assert.equal(year.hint, refusalText(refused("wordAndYear", 2)));
  // Refused is never shown as Strong, whatever the score says.
  assert.equal(meterView(refused("tooShort", 4)).score, 2);
  assert.equal(meterView(refused("commonPassword", 0)).tone, "error");
  assert.equal(meterView(refused("commonPassword", Number.NaN)).score, 0);
});

test("the prompt opens Change master password, not the forgotten-password dialog", () => {
  assert.notEqual(CHANGE_PASSWORD_SECTION, FORGOT_SECTION);
  assert.match(CHANGE_PASSWORD_SECTION, /^[a-z-]+$/);
});

test("the wording follows the app's style", () => {
  for (const [key, value] of Object.entries(text)) {
    assert.ok(!value.includes("!"), key);
    assert.equal(value, value.trim(), key);
    assert.ok(/^[A-Z]/.test(value), key);
  }
});
