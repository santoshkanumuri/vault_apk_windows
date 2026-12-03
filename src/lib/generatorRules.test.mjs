// Run with `npm test`. Node strips the TypeScript types of the .ts files on load.
// The Android app checks the same numbers (security/GeneratorRulesTest.kt).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_SYMBOLS, buildPassword, countBits, DEFAULT_SYMBOLS, fitMinimums, normalizeSymbols, spacedSymbols, SYMBOL_PRESETS, symbolPreset,
} from "./generatorRules.ts";
import { DEFAULT_SETTINGS, entropyBits, generatePasswordWith, normalizeSettings, randomBelow, requiredCount } from "./generator.ts";

/** A seeded source (SplitMix32), so the counts below are the same on every run. */
function seeded(seed) {
  let state = seed >>> 0;
  return (count) => Uint32Array.from({ length: count }, () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  });
}

const count = (text, set) => [...text].filter((c) => set.includes(c)).length;

test("symbol presets: every ASCII symbol, the set Nuvori always used, and none", () => {
  assert.equal(ALL_SYMBOLS.length, 32);
  assert.equal(new Set(ALL_SYMBOLS).size, 32);
  for (let code = 0x21; code <= 0x7e; code++) {
    const c = String.fromCharCode(code);
    assert.equal(ALL_SYMBOLS.includes(c), !/[A-Za-z0-9]/.test(c), c);
  }
  assert.equal(SYMBOL_PRESETS.safe, "!@#$%^&*-_=+?");
  assert.equal(DEFAULT_SYMBOLS, SYMBOL_PRESETS.safe);
  assert.ok(ALL_SYMBOLS.startsWith(SYMBOL_PRESETS.safe), "the safe set leads, so it shows as before");
  assert.equal(SYMBOL_PRESETS.none, "");
  assert.deepEqual(Object.keys(SYMBOL_PRESETS), ["all", "safe", "none"]);
});

test("a typed symbol set keeps symbols only, once each, in display order", () => {
  assert.equal(normalizeSymbols("a!b!@ 9é~\t"), "!@~");
  assert.equal(normalizeSymbols("_-"), "-_");
  assert.equal(normalizeSymbols("abc 123"), "");
  assert.equal(normalizeSymbols(undefined), "");
  assert.equal(spacedSymbols(DEFAULT_SYMBOLS), "! @ # $ % ^ & * - _ = + ?");
  assert.equal(symbolPreset(ALL_SYMBOLS, true), "all");
  assert.equal(symbolPreset("?+=_-*&^%$#@!", true), "safe");
  assert.equal(symbolPreset(DEFAULT_SYMBOLS, false), "none");
  assert.equal(symbolPreset("-_.", true), "custom");
});

test("minimums that don't fit give way: the largest first, then the last", () => {
  assert.deepEqual(fitMinimums([1, 1, 5, 5], 8), [1, 1, 3, 3]);
  assert.deepEqual(fitMinimums([1, 1, 6, 2], 8), [1, 1, 4, 2]);
  assert.deepEqual(fitMinimums([1, 1, 1, 1], 3), [1, 1, 1, 0]);
  assert.deepEqual(fitMinimums([1, 1, 10, 10], 64), [1, 1, 10, 10]);
  assert.deepEqual(fitMinimums([2, 1], 0), [0, 0]);
});

test("built passwords meet every minimum and use only their groups' characters", () => {
  const random = seeded(1);
  const below = (bound) => randomBelow(bound, random);
  const groups = [{ chars: "abc", min: 1 }, { chars: "0123456789", min: 4 }, { chars: "-_", min: 2 }];
  for (let i = 0; i < 2000; i++) {
    const password = buildPassword(groups, 9, below);
    assert.equal(password.length, 9);
    assert.match(password, /^[abc0-9_-]{9}$/);
    assert.ok(count(password, "abc") >= 1 && count(password, "0123456789") >= 4 && count(password, "-_") >= 2, password);
  }
  // Too short for every minimum: the fitted ones are still met.
  for (let i = 0; i < 200; i++) assert.equal(count(buildPassword(groups, 3, below), "0123456789") >= 1, true);
  assert.throws(() => buildPassword([{ chars: "", min: 1 }], 8, below), /Nothing/);
});

test("required characters land anywhere, and every character is as likely as the others", () => {
  const random = seeded(7);
  const below = (bound) => randomBelow(bound, random);
  const lower = "abcdefghijklmnopqrstuvwxyz", digits = "0123456789";
  const rounds = 20_000, length = 12;
  const digitAt = new Array(length).fill(0);
  const seen = new Map();
  for (let i = 0; i < rounds; i++) {
    const password = buildPassword([{ chars: lower, min: 1 }, { chars: digits, min: 3 }], length, below);
    [...password].forEach((c, index) => {
      if (digits.includes(c)) digitAt[index]++;
      seen.set(c, (seen.get(c) ?? 0) + 1);
    });
  }
  // 3 required digits plus 8 free places at 10 in 36: 5.22 of 12 places, 0.435 each. No place is favored.
  for (const hits of digitAt) assert.ok(Math.abs(hits / rounds - 0.435) < 0.02, String(digitAt));
  // Each digit is a tenth of the digits, each letter a 26th of the letters.
  const digitTotal = [...digits].reduce((sum, c) => sum + seen.get(c), 0);
  const letterTotal = [...lower].reduce((sum, c) => sum + seen.get(c), 0);
  for (const c of digits) assert.ok(Math.abs(seen.get(c) / digitTotal - 1 / 10) < 0.01, c);
  for (const c of lower) assert.ok(Math.abs(seen.get(c) / letterTotal - 1 / 26) < 0.005, c);
});

test("settings: minimums and the symbol set shape every password", () => {
  const settings = { ...DEFAULT_SETTINGS, length: 12, minDigits: 5, minSymbols: 4, symbolSet: "-_." };
  for (let i = 0; i < 500; i++) {
    const password = generatePasswordWith(settings);
    assert.equal(password.length, 12);
    assert.ok(count(password, "23456789") >= 5, password);
    assert.ok(count(password, "-_.") >= 4, password);
    assert.doesNotMatch(password, /[!@#$%^&*=+?01lIO]/, password);
  }
  assert.doesNotMatch(generatePasswordWith({ ...DEFAULT_SETTINGS, symbols: false, symbolSet: ALL_SYMBOLS }), /[^A-Za-z0-9]/);
});

test("stored settings: symbol set and minimums stay valid and fit the length", () => {
  const old = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  delete old.symbolSet; delete old.minDigits; delete old.minSymbols;
  assert.deepEqual(normalizeSettings(old), DEFAULT_SETTINGS, "settings saved before these options get the old behavior");
  const odd = normalizeSettings({ ...DEFAULT_SETTINGS, symbolSet: "abc", minDigits: 99, minSymbols: -3 });
  assert.equal(odd.symbolSet, DEFAULT_SYMBOLS);
  assert.equal(odd.minDigits, 10);
  assert.equal(odd.minSymbols, 1);
  const tight = normalizeSettings({ ...DEFAULT_SETTINGS, length: 8, minDigits: 6, minSymbols: 6 });
  assert.equal([tight.minDigits, tight.minSymbols].join(), "3,3");
  assert.equal(requiredCount(tight), 8);
  // A set that's off keeps its minimum for when it's back on.
  assert.equal(normalizeSettings({ ...DEFAULT_SETTINGS, length: 8, digits: false, minDigits: 9 }).minDigits, 9);
});

test("strength counts the passwords that meet the minimums: the same numbers as on Android", () => {
  // Brute force: 4 characters from {a,b} and {c,d,e}, at least 1 and 2 of them: 216 + 216 = 432.
  assert.ok(Math.abs(countBits([2, 3], [1, 2], 4) - Math.log2(432)) < 1e-9);
  const bits = (patch) => entropyBits({ ...DEFAULT_SETTINGS, ...patch }, 7776);
  assert.equal(bits({}), 122);
  assert.equal(bits({ minDigits: 5, minSymbols: 5 }), 116);
  assert.equal(bits({ symbolSet: ALL_SYMBOLS }), 129);
  assert.equal(bits({ length: 8, minDigits: 4, minSymbols: 4 }), 39);
  assert.equal(bits({ symbolSet: "-_", length: 16 }), 92);
  assert.equal(bits({ length: 10, uppercase: false, lowercase: false, digits: false, symbolSet: ALL_SYMBOLS }), 50, "exactly 5 bits each");
});
