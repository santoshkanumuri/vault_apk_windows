// Run with `npm test`. The same vectors as Android `SetupKeyTest` (fixtures/setup-key-v1.json, byte-identical there).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupKeyProblem, setupKeyToSave } from "./setupKey.ts";
import { totpAt } from "./totp.ts";

const vectors = JSON.parse(readFileSync(new URL("../../src-tauri/fixtures/setup-key-v1.json", import.meta.url), "utf8"));

test("a new setup key is saved in the one spelling every phone reads, or named as invalid or incomplete", () => {
  for (const { name, input, saved, problem } of vectors.new) {
    assert.equal(setupKeyToSave(input), saved ?? null, name);
    assert.equal(setupKeyProblem(input), problem ?? null, name);
    if (saved) assert.equal(setupKeyToSave(saved), saved, `${name}: saving again changes nothing`);
  }
});

test("a key that is already saved gives its code, however it is spelled", async () => {
  for (const { name, secret, algorithm, digits, period, time, code } of vectors.read) {
    const made = await totpAt({ secondaryValue: secret, totpAlgorithm: algorithm, totpDigits: digits, totpPeriod: period }, time * 1000);
    assert.equal(made?.value ?? null, code, name);
  }
});

test("zeroing the spare bits never changes a code", async () => {
  for (const { name, input, saved } of vectors.new.filter((item) => item.saved)) {
    const at = (secondaryValue) => totpAt({ secondaryValue, totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30 }, 1234567890000);
    assert.equal((await at(input.replace(/[^A-Za-z2-7]/g, ""))).value, (await at(saved)).value, name);
  }
});
