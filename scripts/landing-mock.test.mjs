// Tests for the website's mock engine (landing/features/mock.js): authenticator codes, site initials,
// the password generator. Run: node --test scripts/landing-mock.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../landing/features/mock.js", import.meta.url), "utf8");
const context = { crypto: globalThis.crypto, Math, Date, Object, String, Number, Array, Map, Set, Promise, Uint8Array, Uint32Array, DataView, ArrayBuffer, Error };
context.window = context;
vm.createContext(context);
vm.runInContext(source, context);
const M = context.window.NuvoriMock;

// RFC 6238, appendix B (8 digits, 30-second steps).
const vectors = [
  [59, "94287082", "46119246", "90693936"],
  [1111111109, "07081804", "68084774", "25091201"],
  [1111111111, "14050471", "67062674", "99943326"],
  [1234567890, "89005924", "91819424", "93441116"],
  [2000000000, "69279037", "90698825", "38618901"],
  [20000000000, "65353130", "77737706", "47863826"],
];
const keys = Object.fromEntries(M.sample.codes.filter((c) => c.secret.startsWith("GEZ")).map((c) => [c.algo, c.secret]));

test("the sample code secrets are the RFC 6238 test keys", () => {
  const ascii = (bytes) => Buffer.from(bytes).toString("latin1");
  assert.equal(ascii(M.base32(keys["SHA-1"])), "12345678901234567890");
  assert.equal(ascii(M.base32(keys["SHA-256"])), "12345678901234567890123456789012");
  assert.equal(ascii(M.base32(keys["SHA-512"])), "1234567890".repeat(6) + "1234");
});

test("codes match RFC 6238 for SHA-1, SHA-256 and SHA-512", async () => {
  for (const [time, sha1, sha256, sha512] of vectors) {
    assert.equal(await M.totp(keys["SHA-1"], { time, digits: 8 }), sha1, `SHA-1 at ${time}`);
    assert.equal(await M.totp(keys["SHA-256"], { time, digits: 8, algo: "SHA256" }), sha256, `SHA-256 at ${time}`);
    assert.equal(await M.totp(keys["SHA-512"], { time, digits: 8, algo: "sha-512" }), sha512, `SHA-512 at ${time}`);
  }
});

test("six-digit codes, the next code and the widely published example key", async () => {
  assert.equal(await M.totp(keys["SHA-1"], { time: 59 }), "287082");
  assert.equal(await M.totp(keys["SHA-1"], { time: 29, offset: 1 }), "287082");
  assert.match(await M.totp("JBSWY3DPEHPK3PXP", { time: 0 }), /^\d{6}$/);
  assert.match(await M.totp("jbsw y3dp ehpk 3pxp", {}), /^\d{6}$/);
  assert.throws(() => M.base32("not base32!"));
});

test("codes are grouped as the apps group them", () => {
  assert.equal(M.groupCode("287082"), "287 082");
  assert.equal(M.groupCode("1234567"), "123 4567");
  assert.equal(M.groupCode("94287082"), "9428 7082");
  assert.equal(M.groupCode("12345"), "12345");
});

test("site initials and tints match the apps' hash", () => {
  const expected = { "Northwind Mail": ["N", 0], "Lakeside Library": ["L", 5], "Juniper Cloud": ["J", 0], "Larkspur Games": ["L", 3],
    "Tidewater Energy": ["T", 1], "Pinecrest Bank": ["P", 1], "Harbor Books": ["H", 0], "Wi-Fi at home": ["W", 4],
    "Travel checklist": ["T", 2], "Home": ["H", 5], "Name of your first school?": ["N", 2], "Google": ["G", 3] };
  for (const [title, [letter, tint]] of Object.entries(expected)) {
    assert.equal(M.monogram(title), letter, title);
    assert.equal(M.tint(title), tint, title);
  }
  assert.equal(M.monogram("https://mail.northwind.example"), "M");
  assert.equal(M.monogram(""), "?");
  for (const login of M.sample.logins) assert.equal(M.tint(login.title), login.tint, login.title);
  for (const note of M.sample.notes) assert.equal(M.tint(note.title), note.tint, note.title);
  assert.equal(M.tint(M.sample.question.title), M.sample.question.tint);
  assert.equal(M.tint(M.sample.address.title), M.sample.address.tint);
});

test("sample data is fictional and frozen", () => {
  for (const login of M.sample.logins) assert.match(login.site, /\.example$/);
  assert.ok(Object.isFrozen(M.sample.logins[0]));
  // Published test card numbers pass the Luhn check.
  for (const card of M.sample.cards) {
    const digits = card.number.replace(/\s/g, "").split("").reverse().map(Number);
    const sum = digits.reduce((acc, d, i) => acc + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0);
    assert.equal(sum % 10, 0, card.title);
  }
});

test("the generator follows the app's rules", () => {
  for (let i = 0; i < 200; i++) {
    const { value, bits, strength } = M.generate({});
    assert.equal(value.length, 20);
    assert.match(value, /[a-z]/); assert.match(value, /[A-Z]/); assert.match(value, /[2-9]/); assert.match(value, /[!@#$%^&*\-_=+?]/);
    assert.doesNotMatch(value, /[lIO01]/);
    assert.equal(bits, Math.floor(20 * Math.log2(25 + 24 + 8 + 13)));
    assert.equal(strength, "Very strong");
  }
  assert.equal(M.generate({ length: 3 }).value.length, 8);
  assert.equal(M.generate({ length: 99 }).value.length, 64);
  const digitsOnly = M.generate({ lowercase: false, uppercase: false, symbols: false, length: 8 });
  assert.match(digitsOnly.value, /^[2-9]{8}$/);
  assert.equal(digitsOnly.strength, "Weak");
  const phrase = M.generate({ mode: "passphrase", words: 5 });
  assert.equal(phrase.value.split("-").length, 5);
  assert.match(phrase.value, /\d/);
  assert.equal(phrase.bits, Math.floor(5 * Math.log2(7776) + Math.log2(10) + Math.log2(5)));
});
