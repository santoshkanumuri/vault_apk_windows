import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ITEM_LOCKED, LOCKABLE, LOCK_FEATURE, LOCK_MARK, PLAIN_KEYS, asksFor, isEasyCode, isItemLocked, isLockedEntry, keypadKey, keypadOrder, lockItems, needsName, randomBelow, selection, withDigit } from "./lock.ts";
import { lockText } from "../text/lock.ts";

// The same file as in the Android repository and in src-tauri/fixtures.
const shared = JSON.parse(readFileSync(new URL("../../docs/lock/lock-code-v1.json", import.meta.url), "utf8"));

/** Random bytes that repeat: the same shuffle every time. */
const bytes = (...values) => { let at = 0; return (into) => { for (let index = 0; index < into.length; index++) into[index] = values[at++ % values.length]; }; };

test("the feature, the mark and the lockable types are the shared ones", () => {
  assert.equal(LOCK_FEATURE, shared.feature);
  assert.equal(LOCK_MARK, shared.mark);
  assert.deepEqual([...LOCKABLE], shared.lockableTypes);
});

test("easy codes are the ones the phone calls easy", () => {
  for (const { code, easy } of shared.easy) assert.equal(isEasyCode(code), easy, code);
});

test("a random number throws the last, unfinished round of a byte away", () => {
  // 256 = 25 * 10 + 6: 250 to 255 would make 0 to 5 more likely.
  assert.equal(randomBelow(10, bytes(255, 250, 249)), 9);
  assert.equal(randomBelow(10, bytes(250, 7)), 7);
  assert.equal(randomBelow(3, bytes(255, 254)), 2);
  assert.equal(randomBelow(8, bytes(255)), 7, "8 divides 256, so every byte counts");
});

test("the keypad holds each digit once, wherever it lands", () => {
  for (let round = 0; round < 200; round++) assert.deepEqual([...keypadOrder(true)].sort(), [...PLAIN_KEYS].sort());
  assert.deepEqual(keypadOrder(false), [1, 2, 3, 4, 5, 6, 7, 8, 9, 0], "a telephone's order without scrambling");
  assert.notEqual(keypadOrder(false), PLAIN_KEYS, "never the shared list itself");
});

test("every digit is as likely on every key", () => {
  const rounds = 20_000;
  const seen = Array.from({ length: 10 }, () => new Array(10).fill(0));
  for (let round = 0; round < rounds; round++) keypadOrder(true).forEach((digit, key) => { seen[key][digit]++; });
  // Chi-squared over the hundred cells: 81 degrees of freedom. 160 is passed by chance far less than once in a million runs.
  const expected = rounds / 10;
  const chi = seen.flat().reduce((sum, count) => sum + (count - expected) ** 2 / expected, 0);
  assert.ok(chi < 160, `chi-squared ${chi}`);
});

test("the shuffle is Fisher-Yates from the last key down", () => {
  assert.deepEqual(keypadOrder(true, bytes(0)), [2, 3, 4, 5, 6, 7, 8, 9, 0, 1]);
});

test("the PC's own keys type, delete, and otherwise do nothing", () => {
  for (const key of "0123456789") assert.equal(keypadKey({ key }), key);
  assert.equal(keypadKey({ key: "Backspace" }), "delete");
  assert.equal(keypadKey({ key: "a" }), null);
  assert.equal(keypadKey({ key: "F5" }), null);
  assert.equal(keypadKey({ key: "\u0663" }), null, "an Arabic digit isn't on the keypad");
  assert.equal(keypadKey({ key: "5", ctrlKey: true }), null);
  assert.equal(withDigit("123", "4", 4), "1234");
  assert.equal(withDigit("1234", "5", 4), "1234", "a full code takes no more");
});

test("only notes, questions and PINs can be chosen, and what is locked is told apart", () => {
  const items = lockItems([{ id: "n2", title: "b", locked: true }, { id: "n1", title: "a" }],
    [{ id: "q", type: "QUESTION", title: "Bank", network: "LOCKED" }, { id: "c", type: "CARD", title: "Card", network: "LOCKED" }, { id: "p", type: "PASSWORD", title: "Site" }],
    [{ id: "pin", title: "Door", locked: false }]);
  assert.deepEqual(items.map((item) => [item.id, item.type, item.locked]), [["n1", "NOTE", false], ["n2", "NOTE", true], ["q", "QUESTION", true], ["pin", "PIN", false]]);
  assert.deepEqual(selection(items, new Set(["n1", "n2", "q", "gone"])), { lock: ["n1"], remove: ["n2", "q"] });
  assert.equal(isLockedEntry({ type: "CARD", network: "LOCKED" }), false, "a card's network is no lock");
});

test("a question named after itself is offered a name", () => {
  const question = (title, primaryValue, more = {}) => ({ id: "q", type: "QUESTION", title, primaryValue, ...more });
  assert.equal(needsName(question("First pet?", "First pet?")), true);
  assert.equal(needsName(question("first  pet", "First pet?")), true, "as the backend compares them");
  const long = `${"What was the name of the street ".repeat(5)}?`;
  assert.equal(needsName(question(long.slice(0, 120), long)), true, "cut at 120 characters, as a save does");
  for (const title of ["First pet? copy", "first pet copy copy", "\"First pet?\"", "First p…", "- First pet"]) assert.equal(needsName(question(title, "First pet?")), true, title);
  assert.equal(needsName(question(`${long.slice(0, 120)} copy`, long)), true);
  for (const title of ["Copy", "Bank copy", "é copy"]) assert.equal(needsName(question(title, "First pet?")), false, title);
  assert.equal(needsName(question("Bank", "First pet?")), false);
  assert.equal(needsName(question("Bank: first pet?", "First pet?")), true, "it holds the whole question");
  assert.equal(needsName(question("First", "First pet?")), false, "a short name that starts alike is a name");
  assert.equal(needsName(question("Security question", "", { covered: true })), false, "a covered copy has no question to compare");
  assert.equal(needsName({ id: "l", type: "PASSWORD", title: "", primaryValue: "" }), false);
});

test("the keypad asks for the code, and for the master password when the code can't open anything", () => {
  assert.equal(asksFor(false, { state: "on", passwordOnly: false }), "nothing");
  assert.equal(asksFor(true, { state: "off", passwordOnly: false }), "nothing");
  assert.equal(asksFor(true, { state: "on", passwordOnly: false }), "code");
  assert.equal(asksFor(true, { state: "on", passwordOnly: true }), "password");
  assert.equal(asksFor(true, { state: "unknown", passwordOnly: true }), "password");
  assert.equal(asksFor(true, null), "password", "never open while nothing is known");
});

test("a refusal is recognized by the backend's own words", () => {
  const backend = readFileSync(new URL("../../src-tauri/src/lib.rs", import.meta.url), "utf8");
  assert.ok(backend.includes(`const ITEM_LOCKED: &str = "${ITEM_LOCKED}";`));
  assert.equal(isItemLocked(ITEM_LOCKED), true);
  assert.equal(isItemLocked(new Error(ITEM_LOCKED)), true);
  assert.equal(isItemLocked("Something else"), false);
});

test("no text calls the lock code a PIN", () => {
  const words = [];
  const collect = (value) => { if (typeof value === "string") words.push(value); else if (value && typeof value === "object") Object.values(value).forEach(collect); };
  collect(lockText);
  for (const line of words) assert.ok(!/\b(lock|enter|your) PIN\b/i.test(line), line);
  assert.equal(lockText.wrongCode(1), "Wrong code. 1 try left.");
  assert.equal(lockText.removeCount(2), "Remove 2 locks");
});
