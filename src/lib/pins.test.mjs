import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PINS_FEATURE, PIN_LIMITS, PIN_TYPE, groupPins, linkedItem, matchesPin, nameTooLong, normalizePin, pinIcon, pinIconRules, pinLabel, pinsLinkedTo, pinsStayNote, pinsWaitingLine, shownSecondsLeft, slotRows, alsoPinsStay, spokenCharacter, startingName, typePin } from "./pins.ts";

// The same file as in the Android repository, which tests its own rules against it.
const shared = JSON.parse(readFileSync(new URL("../../docs/pins/pins.json", import.meta.url), "utf8"));

test("the type, the feature and every limit are the shared ones", () => {
  assert.equal(PIN_TYPE, shared.type);
  assert.equal(PINS_FEATURE, shared.feature);
  assert.deepEqual({ ...PIN_LIMITS }, shared.limits);
});

test("a typed PIN is cleaned and checked as on the phone", () => {
  for (const { typed, pin, reason } of shared.normalize) {
    assert.deepEqual(normalizePin(typed), pin === null ? { pin: null, reason } : { pin }, JSON.stringify(typed));
  }
  assert.deepEqual(normalizePin("12\t34"), { pin: null, reason: "character" }, "only spaces and hyphens go");
});

test("labels on the linked item's page", () => {
  for (const { title, linked, label } of shared.label) assert.equal(pinLabel(title, linked), label, title);
  assert.equal(pinLabel("Travel card - ATM", "Travel card"), "ATM PIN");
  assert.equal(pinLabel("Bank of Example app", "Bank of Example"), "App PIN");
  assert.equal(pinLabel("  ", ""), "PIN");
});

test("icons by name", () => {
  assert.deepEqual(pinIconRules.words, shared.iconWords);
  assert.deepEqual([...pinIconRules.order], shared.iconOrder);
  for (const { title, icon } of shared.icon) assert.equal(pinIcon(title), icon, title);
});

test("why adding waits", () => {
  for (const { devices, line } of shared.waiting) assert.equal(pinsWaitingLine(devices), line);
  assert.equal(pinsWaitingLine([]), null);
});

test("typing never drops a character silently", () => {
  assert.deepEqual(typePin("48", "48 2-1"), { value: "4821", problem: null });
  assert.deepEqual(typePin("48", "48."), { value: "48", problem: "character" });
  assert.deepEqual(typePin("", "12345678901234567"), { value: "", problem: "long" }, "a pasted PIN that is too long isn't cut");
  assert.deepEqual(typePin("4821", ""), { value: "", problem: null });
});

const entries = [
  { id: "c1", type: "CARD", title: "Travel card" },
  { id: "l1", type: "PASSWORD", title: "Streamly" },
  { id: "q1", type: "QUESTION", title: "Pet" },
];
const pin = (id, title, linkedId = "") => ({ id, title, linkedId, updatedAt: 1 });

test("a link to nothing, or to another kind, reads as not linked", () => {
  assert.equal(linkedItem(pin("a", "A", "c1"), entries)?.id, "c1");
  assert.equal(linkedItem(pin("a", "A", "gone"), entries), null);
  assert.equal(linkedItem(pin("a", "A", "q1"), entries), null);
  assert.equal(linkedItem(pin("a", "A"), entries), null);
});

test("two groups, each by name", () => {
  const pins = [pin("1", "gym"), pin("2", "Travel card PIN", "c1"), pin("3", "Door 10"), pin("4", "Door 2"), pin("5", "Streamly", "l1"), pin("6", "Atm", "c1")];
  const { cards, others } = groupPins(pins, entries);
  assert.deepEqual(cards.map(({ pin }) => pin.title), ["Atm", "Travel card PIN"]);
  assert.deepEqual(others.map(({ pin }) => pin.title), ["Door 2", "Door 10", "gym", "Streamly"]);
  assert.deepEqual(pinsLinkedTo(pins, entries[0]).map(({ id }) => id), ["2", "6"], "the card's plain PIN before the others");
  assert.equal(matchesPin(cards[1], "travel pin"), true);
  assert.equal(matchesPin(cards[0], "travel"), true, "the linked item's title counts");
  assert.equal(matchesPin(others[0], "travel"), false);
  assert.equal(matchesPin(others[0], "  "), true);
});

test("names", () => {
  assert.equal(startingName("Travel card"), "Travel card PIN");
  assert.equal(startingName(" "), "");
  assert.equal(nameTooLong(startingName("n".repeat(300))), false);
  assert.equal(nameTooLong("\u{1F511}".repeat(120)), false, "characters, as the backend counts");
  assert.equal(nameTooLong("n".repeat(121)), true);
  assert.equal(pinsStayNote(0), "");
  assert.equal(alsoPinsStay(0), "");
  assert.equal(alsoPinsStay(2), " Its 2 PINs stay in PINs.");
  assert.equal(pinsStayNote(1), "Its PIN stays in PINs.");
  assert.equal(pinsStayNote(3), "Its 3 PINs stay in PINs.");
});

test("a shown PIN goes after 15 seconds on either clock", () => {
  const from = { wall: 1_000_000, steady: 500 };
  const left = (wall, steady) => shownSecondsLeft(from, { wall: from.wall + wall, steady: from.steady + steady });
  assert.equal(left(0, 0), 15);
  assert.equal(left(250, 250), 15);
  assert.equal(left(1000, 1000), 14);
  assert.equal(left(14_999, 14_999), 1);
  assert.equal(left(15_000, 15_000), 0);
  assert.equal(left(-3_600_000, 15_000), 0, "the clock was set back an hour");
  assert.equal(left(-3_600_000, 2_000), 13);
  assert.equal(left(60_000, 100), 0, "the PC slept");
});

test("slots: one row up to 8, two even rows up to 16", () => {
  const rows = (count) => slotRows(Array.from({ length: count }, () => "1")).map((row) => row.length);
  assert.deepEqual(rows(4), [4]);
  assert.deepEqual(rows(8), [8]);
  assert.deepEqual(rows(9), [5, 4]);
  assert.deepEqual(rows(16), [8, 8]);
  assert.equal(spokenCharacter("A"), "Capital A");
  assert.equal(spokenCharacter("a"), "a");
  assert.equal(spokenCharacter("*"), "Star");
  assert.equal(spokenCharacter("#"), "Hash");
  assert.equal(spokenCharacter("7"), "7");
});
