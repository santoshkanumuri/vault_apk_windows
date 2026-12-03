import test from "node:test";
import assert from "node:assert/strict";
import {
  attentionCard, cardGroup, cardMatches, detectNetwork, displayNetwork, expiryState, formatExpiry, groupDigits, keptStillHolds, luhnValid,
  maskedParts, networkKey, networkWord, pairKey, parseExpiry, renewalMap, renewalOf, replacedBy, securityCodeLength, typeExpiry,
} from "./cardRules.ts";
import { cardExpiryKind } from "./cardExpiry.ts";

const now = new Date(2026, 11, 1, 10, 0).getTime(); // 1 December 2026, 10:00, this PC's time

const card = (id, fields = {}) => ({
  id, title: "Travel rewards", primaryValue: "5425230001181881", secondaryValue: "ASHA VERMA", tertiaryValue: "10/31",
  network: "", updatedAt: 0, ...fields,
});

test("Luhn: valid numbers pass, a changed digit fails", () => {
  for (const number of ["4111111111111111", "5425230001181881", "378282246310005", "6011000990139424", "3530111333300000", "6521600006006120"]) {
    assert.equal(luhnValid(number), true, number);
  }
  assert.equal(luhnValid("4111 1111 1111 1111"), true);
  assert.equal(luhnValid("4111111111111112"), false);
  assert.equal(luhnValid("6521530012345679"), false);
  assert.equal(luhnValid(""), false);
});

test("networks from the first digits, with RuPay before Discover", () => {
  const cases = {
    "4111": "Visa", "51": "Mastercard", "55": "Mastercard", "2221": "Mastercard", "2720": "Mastercard", "2721": "",
    "34": "American Express", "37": "American Express",
    "6011": "Discover", "6012": "RuPay", "6070": "RuPay", "6521": "", "652150": "RuPay", "653149": "RuPay",
    "652149": "Discover", "653150": "Discover", "6500": "", "650000": "Discover", "508": "RuPay", "8100": "RuPay", "8212": "RuPay",
    "644": "Discover", "649": "Discover", "622126": "Discover", "622925": "Discover", "622926": "UnionPay", "6200": "UnionPay",
    "3528": "JCB", "3589": "JCB", "3590": "", "300": "Diners Club", "305": "Diners Club", "36": "Diners Club", "38": "Diners Club", "39": "Diners Club",
    "": "", "1234": "", "9": "",
  };
  for (const [prefix, network] of Object.entries(cases)) assert.equal(detectNetwork(prefix), network, prefix);
  // RuPay's 60 and Discover's 65 wait for enough digits instead of guessing.
  assert.equal(detectNetwork("60"), "");
  assert.equal(detectNetwork("601"), "");
  assert.equal(detectNetwork("65215"), "");
  assert.equal(detectNetwork("4111 1111"), "Visa");
});

test("a saved network wins over the number, and names reduce to one key", () => {
  assert.equal(displayNetwork({ network: " RuPay ", primaryValue: "4111" }), "RuPay");
  assert.equal(displayNetwork({ network: "", primaryValue: "6521530012345679" }), "RuPay");
  assert.equal(networkKey("American Express"), "amex");
  assert.equal(networkKey("master-card"), "mastercard");
  assert.equal(networkKey("Diners Club"), "diners");
  assert.equal(networkKey("China UnionPay"), "unionpay");
  assert.equal(networkKey("Maestro"), "other");
  assert.equal(networkWord("American Express"), "Amex");
  assert.equal(networkWord(" Maestro "), "Maestro");
  assert.equal(networkWord(""), "");
  assert.equal(securityCodeLength("American Express"), 4);
  assert.equal(securityCodeLength("RuPay"), 3);
  assert.equal(securityCodeLength(""), 3);
});

test("expiry reads MM/YY, M/YYYY, MMYY and common separators", () => {
  assert.deepEqual(parseExpiry("08/29"), { month: 8, year: 2029, valid: true });
  assert.deepEqual(parseExpiry(" 8/2029 "), { month: 8, year: 2029, valid: true });
  assert.deepEqual(parseExpiry("0829"), { month: 8, year: 2029, valid: true });
  assert.deepEqual(parseExpiry("08-29"), { month: 8, year: 2029, valid: true });
  assert.deepEqual(parseExpiry("08.29"), { month: 8, year: 2029, valid: true });
  assert.deepEqual(parseExpiry("08 / 29"), { month: 8, year: 2029, valid: true });
  assert.deepEqual(parseExpiry("13/29"), { month: 13, year: 2029, valid: false });
  assert.deepEqual(parseExpiry("00/29"), { month: 0, year: 2029, valid: false });
  for (const unreadable of ["", "Dec 29", "12/", "12/2", "12/202", "123/29", "12/29x", "1.5/26"]) assert.equal(parseExpiry(unreadable), null, unreadable);
  assert.equal(formatExpiry("8/2029"), "08/29");
  assert.equal(formatExpiry("0829"), "08/29");
  assert.equal(formatExpiry(" Dec 29 "), "Dec 29");
});

test("expiry states: valid through the last moment of the month", () => {
  assert.equal(expiryState("11/26", now), "expired");
  assert.equal(expiryState("12/26", now), "month");
  const lastMoment = new Date(2026, 11, 31, 23, 59, 59, 999).getTime();
  assert.equal(expiryState("12/26", lastMoment), "month");
  assert.equal(expiryState("12/26", lastMoment + 1), "expired");
  assert.equal(expiryState("01/27", now), "soon");
  assert.equal(expiryState("02/27", now), "soon"); // ends 28 February, 89 days away
  assert.equal(expiryState("03/27", now), "ok");
  assert.equal(expiryState("13/27", now), "unknown");
  assert.equal(expiryState("", now), "unknown");
  assert.equal(cardGroup("11/26", now), "expired");
  assert.equal(cardGroup("12/26", now), "soon");
  assert.equal(cardGroup("02/27", now), "soon");
  assert.equal(cardGroup("03/27", now), "use");
  assert.equal(cardGroup("someday", now), "use");
});

test("expired and expiring agree with Home's cardExpiryKind wherever both can read the date", () => {
  for (const when of [now, new Date(2027, 2, 31, 23, 0).getTime(), new Date(2026, 1, 28, 12, 0).getTime()]) {
    for (let year = 25; year <= 28; year++) {
      for (let month = 1; month <= 12; month++) {
        const text = `${String(month).padStart(2, "0")}/${year}`;
        const state = expiryState(text, when);
        const kind = cardExpiryKind(text, when);
        assert.equal(kind === "error", state === "expired", `${text} expired`);
        assert.equal(kind === "warning", state === "month" || state === "soon", `${text} warning`);
      }
    }
  }
});

test("kept for records holds until the card gets a later expiry", () => {
  // Kept on 1 December 2026 while the card had expired in October.
  assert.equal(keptStillHolds("10/26", now), true);
  assert.equal(keptStillHolds("09/2026", now), true);
  // Fixed to another past month: still kept.
  assert.equal(keptStillHolds("11/26", now), true);
  // Renewed (or still running this month): reminded again.
  assert.equal(keptStillHolds("12/26", now), false);
  assert.equal(keptStillHolds("10/31", now), false);
  assert.equal(keptStillHolds("", now), false);
  assert.equal(keptStillHolds("13/26", now), false);
});

test("typing an expiry adds the slash and pads a one-digit month", () => {
  assert.equal(typeExpiry("0"), "0");
  assert.equal(typeExpiry("08"), "08");
  assert.equal(typeExpiry("082"), "08/2");
  assert.equal(typeExpiry("08/29"), "08/29");
  assert.equal(typeExpiry("8/"), "08");
  assert.equal(typeExpiry("8/2"), "08/2");
  assert.equal(typeExpiry("08/2929"), "08/29");
  assert.equal(typeExpiry("ab"), "");
});

test("numbers group as printed and mask all but the last four", () => {
  assert.equal(groupDigits("4111111111111111"), "4111 1111 1111 1111");
  assert.equal(groupDigits("378282246310005"), "3782 822463 10005");
  assert.equal(groupDigits("3782", true), "3782");
  assert.equal(groupDigits("37828224", true), "3782 8224");
  assert.equal(groupDigits("4111111111111111111"), "4111 1111 1111 1111 111");
  assert.equal(groupDigits(""), "");
  assert.deepEqual(maskedParts("4111 1111 1111 1234"), { dots: "•••• •••• •••• ", last: "1234" });
  assert.deepEqual(maskedParts("378282246310005"), { dots: "•••• •••••• •", last: "0005" });
  assert.deepEqual(maskedParts("41"), { dots: "•••• •••• •••• ", last: "41••" });
});

test("an expired card is renewed by the same number with a later expiry", () => {
  const old = card("old", { tertiaryValue: "10/26" });
  const renewed = card("new", { tertiaryValue: "10/31" });
  assert.deepEqual(renewalOf(old, [old, renewed], now), { card: renewed, match: "number" });
  // The new card is in use, so it has no renewal of its own, and it replaced the old one.
  assert.equal(renewalOf(renewed, [old, renewed], now), null);
  const map = renewalMap([old, renewed], now);
  assert.deepEqual(replacedBy("new", [old, renewed], map).map((item) => item.id), ["old"]);
});

test("a renewal needs the same network and name on the card", () => {
  const old = card("old", { tertiaryValue: "10/26" });
  assert.equal(renewalOf(old, [old, card("other-holder", { secondaryValue: "RAVI VERMA" })], now), null);
  assert.equal(renewalOf(old, [old, card("other-network", { network: "Visa" })], now), null);
  // Names compare without case or extra spaces; "Amex" is "American Express".
  assert.equal(renewalOf(old, [old, card("spaced", { secondaryValue: "  asha   verma " })], now)?.card.id, "spaced");
  const amexOld = card("a-old", { primaryValue: "378282246310005", network: "Amex", tertiaryValue: "11/26" });
  const amexNew = card("a-new", { primaryValue: "378282246310005", network: "American Express", tertiaryValue: "11/30" });
  assert.equal(renewalOf(amexOld, [amexOld, amexNew], now)?.card.id, "a-new");
});

test("a renewal must still be valid and expire later", () => {
  const old = card("old", { tertiaryValue: "10/26" });
  assert.equal(renewalOf(old, [old, card("also-expired", { tertiaryValue: "11/26" })], now), null);
  assert.equal(renewalOf(old, [old, card("earlier", { tertiaryValue: "09/26" })], now), null);
  assert.equal(renewalOf(old, [old, card("unreadable", { tertiaryValue: "soon" })], now), null);
  // A card that is merely expiring can be renewed too.
  const expiring = card("expiring", { tertiaryValue: "12/26" });
  assert.equal(renewalOf(expiring, [expiring, card("next", { tertiaryValue: "12/30" })], now)?.card.id, "next");
  // Cards in use are never matched, and an unreadable expiry has no renewal.
  const inUse = card("in-use", { tertiaryValue: "05/28" });
  assert.equal(renewalOf(inUse, [inUse, card("later", { tertiaryValue: "05/31" })], now), null);
});

test("the strongest match wins: number, then last four, then name; ties go to the later expiry", () => {
  const old = card("old", { tertiaryValue: "10/26" });
  const byTitle = card("by-title", { primaryValue: "5425230009990001", tertiaryValue: "12/32" });
  const byLast4 = card("by-last4", { title: "Travel", primaryValue: "5425239999991881", tertiaryValue: "12/31" });
  const byNumber = card("by-number", { title: "Lounge", tertiaryValue: "10/29" });
  assert.deepEqual(renewalOf(old, [old, byTitle, byLast4, byNumber], now), { card: byNumber, match: "number" });
  assert.deepEqual(renewalOf(old, [old, byTitle, byLast4], now), { card: byLast4, match: "last4" });
  assert.deepEqual(renewalOf(old, [old, byTitle], now), { card: byTitle, match: "title" });
  const later = card("later", { tertiaryValue: "10/32" });
  assert.equal(renewalOf(old, [old, byNumber, later], now)?.card.id, "later");
  // Same expiry: the more recently edited card wins.
  const edited = card("edited", { tertiaryValue: "10/29", updatedAt: 5 });
  assert.equal(renewalOf(old, [old, byNumber, edited], now)?.card.id, "edited");
  // Nothing shared but the network and holder: no match.
  const unrelated = card("unrelated", { title: "Groceries", primaryValue: "5425230009990002" });
  assert.equal(renewalOf(old, [old, unrelated], now), null);
});

test("cards without numbers or names never match on emptiness", () => {
  const old = card("old", { title: "", primaryValue: "", tertiaryValue: "10/26" });
  assert.equal(renewalOf(old, [old, card("new", { title: "", primaryValue: "" })], now), null);
});

test("Not the replacement skips that pair only", () => {
  const old = card("old", { tertiaryValue: "10/26" });
  const first = card("first", { tertiaryValue: "10/31" });
  const second = card("second", { title: "Travel", primaryValue: "5425239999991881", tertiaryValue: "10/30" });
  const unlinked = new Set([pairKey("old", "first")]);
  assert.equal(renewalOf(old, [old, first, second], now, unlinked)?.card.id, "second");
  unlinked.add(pairKey("old", "second"));
  assert.equal(renewalOf(old, [old, first, second], now, unlinked), null);
});

test("the calm line names an unrenewed expired card first, then the next to expire", () => {
  const expiredOld = card("expired-old", { title: "Old fuel", primaryValue: "4000005551009054", tertiaryValue: "03/25" });
  const expiredRecent = card("expired-recent", { title: "Fuel", primaryValue: "4000005551009055", tertiaryValue: "09/26" });
  const renewedOld = card("renewed-old", { tertiaryValue: "10/26" });
  const renewedNew = card("renewed-new", { tertiaryValue: "10/31" });
  const soon = card("soon", { title: "Work", primaryValue: "378282246310005", tertiaryValue: "02/27" });
  const month = card("month", { title: "Groceries", primaryValue: "6521600006006120", tertiaryValue: "12/26" });
  const all = [expiredOld, expiredRecent, renewedOld, renewedNew, soon, month];
  const renewals = renewalMap(all, now);
  assert.equal(renewals.get("renewed-old")?.card.id, "renewed-new");
  assert.deepEqual(attentionCard(all, now, renewals, () => false), { card: expiredRecent, state: "expired" });
  const kept = new Set(["expired-old", "expired-recent"]);
  assert.deepEqual(attentionCard(all, now, renewals, (item) => kept.has(item.id)), { card: month, state: "month" });
  assert.deepEqual(attentionCard([renewedOld, renewedNew, soon], now, renewalMap([renewedOld, renewedNew, soon], now), () => false), { card: soon, state: "soon" });
  assert.equal(attentionCard([renewedOld, renewedNew], now, renewalMap([renewedOld, renewedNew], now), () => false), null);
});

test("the filter matches name, network, cardholder and last four digits", () => {
  const rupay = card("rupay", { title: "Groceries", primaryValue: "6521600006006120", secondaryValue: "Asha Verma" });
  assert.equal(cardMatches(rupay, ""), true);
  assert.equal(cardMatches(rupay, "groc"), true);
  assert.equal(cardMatches(rupay, "rupay"), true);
  assert.equal(cardMatches(rupay, "VERMA"), true);
  assert.equal(cardMatches(rupay, "6120"), true);
  assert.equal(cardMatches(rupay, "6521"), false);
  assert.equal(cardMatches(card("amex", { primaryValue: "378282246310005" }), "amex"), true);
});
