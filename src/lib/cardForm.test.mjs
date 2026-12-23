import test from "node:test";
import assert from "node:assert/strict";
import { cardToSave, checkCard, draftNetwork, editCardDraft, hasProblems, isCardDirty, networkFieldOpen, newCardDraft, suggestedName, typeCode } from "./cardForm.ts";

const NOW = Date.UTC(2026, 11, 16);
const words = { withNetwork: (network, last4) => `${network} ending ${last4}`, plain: (last4) => `Card ending ${last4}` };
const entry = (fields = {}) => ({
  id: "c1", type: "CARD", title: "Travel", primaryValue: "4242424242424242", secondaryValue: "Sam Lee", tertiaryValue: "8/2029", fourthValue: "",
  cardKind: "CREDIT", network: "Visa", totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30, linkedAuthenticatorId: "", notes: "", tags: "",
  favorite: false, color: 0xff315b8c, groupIds: [], createdAt: 1, updatedAt: 2, hasSecurityCode: true, ...fields,
});
const base = { type: "CARD", title: "", primaryValue: "", secondaryValue: "", tertiaryValue: "", fourthValue: "", cardKind: "CREDIT", network: "",
  totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30, linkedAuthenticatorId: "", notes: "", tags: "", favorite: false, groupIds: [] };

test("a new card's number is named only after Save, and a short one stops it", () => {
  const draft = { ...newCardDraft(null, []), number: "4242" };
  assert.equal(checkCard(draft, NOW).number, null);
  assert.equal(checkCard({ ...draft, attempted: true }, NOW).number, "short");
  assert.equal(checkCard({ ...draft, number: "", attempted: true }, NOW).number, "empty");
  assert.equal(hasProblems(checkCard({ ...draft, number: "4242424242424242", attempted: true }, NOW)), false);
});

test("a month past 12 is named as soon as it's typed; a half-typed expiry only after Save", () => {
  const draft = newCardDraft(null, []);
  assert.equal(checkCard({ ...draft, expiry: "13" }, NOW).expiry, "month");
  assert.equal(checkCard({ ...draft, expiry: "00/" }, NOW).expiry, "month");
  assert.equal(checkCard({ ...draft, expiry: "08/2" }, NOW).expiry, null);
  assert.equal(checkCard({ ...draft, expiry: "08/2", attempted: true }, NOW).expiry, "format");
  assert.equal(checkCard({ ...draft, expiry: "", attempted: true }, NOW).expiry, null);
});

test("a typo-looking number and a past date are warnings, not problems", () => {
  const checks = checkCard({ ...newCardDraft(null, []), number: "4242424242424241", expiry: "01/24", attempted: true }, NOW);
  assert.deepEqual(checks.warnings, ["number", "expiry"]);
  assert.equal(hasProblems(checks), false);
});

test("editing never names a number or expiry the user didn't touch", () => {
  const draft = { ...editCardDraft(entry({ primaryValue: "12345678", tertiaryValue: "01/20" }), []), attempted: true };
  const checks = checkCard(draft, NOW);
  assert.equal(checks.number, null);
  assert.equal(checks.expiry, null);
  assert.deepEqual(checks.warnings, []);
  assert.equal(checkCard({ ...draft, number: "123456789" }, NOW).number, "short");
});

test("the suggested name uses the network's short word and the last four digits", () => {
  assert.equal(suggestedName("American Express", "378282246310005", words), "Amex ending 0005");
  assert.equal(suggestedName("", "1234567812345678", words), "Card ending 5678");
  assert.equal(suggestedName("Visa", "424", words), null);
});

test("the Network field opens when changing, typed, or not detected after six digits", () => {
  assert.equal(networkFieldOpen({ changingNetwork: false, typedNetwork: null, number: "4242" }), false);
  assert.equal(networkFieldOpen({ changingNetwork: true, typedNetwork: null, number: "4242" }), true);
  assert.equal(networkFieldOpen({ changingNetwork: false, typedNetwork: "Elo", number: "" }), true);
  assert.equal(networkFieldOpen({ changingNetwork: false, typedNetwork: null, number: "999999" }), true);
  assert.equal(draftNetwork({ typedNetwork: null, number: "4242424242424242" }), "Visa");
});

test("a new card saves the same fields the old form did", () => {
  const draft = { ...newCardDraft(null, []), number: "4242424242424242", holder: "Sam Lee", expiry: "08/29", code: "123", notes: "n" };
  const save = cardToSave(draft, base, "Visa ending 4242", []);
  assert.equal(save.title, "Visa ending 4242");
  assert.equal(save.primaryValue, "4242424242424242");
  assert.equal(save.tertiaryValue, "08/29");
  assert.equal(save.fourthValue, "123");
  assert.equal(save.network, "Visa");
  assert.equal(save.securityCodeChanged, true);
  assert.equal(cardToSave({ ...draft, code: "" }, base, "x", []).securityCodeChanged, undefined);
});

test("an edit keeps the stored number, expiry and code unless changed", () => {
  const saved = entry();
  const draft = editCardDraft(saved, []);
  assert.equal(draft.expiry, "08/29");
  assert.equal(draft.typedNetwork, null);
  assert.equal(isCardDirty(draft), false);
  const same = cardToSave({ ...draft, title: "Trips" }, saved, "Trips", []);
  assert.equal(same.tertiaryValue, "8/2029");
  assert.equal(same.primaryValue, "4242424242424242");
  assert.equal(same.fourthValue, "");
  assert.equal(same.securityCodeChanged, undefined);
  assert.equal(same.id, "c1");
  const typed = { ...draft, ...typeCode(draft, "98a7") };
  assert.deepEqual([typed.code, typed.codeChanged], ["987", true]);
  assert.equal(isCardDirty(typed), true);
  const withCode = cardToSave(typed, saved, "Travel", []);
  assert.deepEqual([withCode.fourthValue, withCode.securityCodeChanged], ["987", true]);
});

test("clearing a code keeps the saved one, unless the saved code was shown first", () => {
  const draft = editCardDraft(entry(), []);
  assert.equal(typeCode(draft, "").codeChanged, false);
  assert.equal(typeCode({ ...draft, codeShown: true }, "").codeChanged, true);
  assert.equal(typeCode(newCardDraft(null, []), "12").codeChanged, false);
});

test("a saved network the number doesn't show stays typed; notes open More details", () => {
  const draft = editCardDraft(entry({ network: "Elo", notes: "kept" }), []);
  assert.equal(draft.typedNetwork, "Elo");
  assert.equal(draft.moreOpen, true);
});

test("a card's groups: the changes made here, on the groups it has now; a new card keeps the old card's", () => {
  const groups = ["g1", "g2", "g3"].map((id) => ({ id, name: id, notes: "", folderType: "" }));
  const save = (draft, base) => cardToSave(draft, base, "x", groups).groupIds;
  const draft = editCardDraft(entry({ groupIds: ["g1"] }), []);
  assert.deepEqual(save({ ...draft, groupIds: ["g2"] }, entry({ groupIds: ["g1", "g3"] })), ["g3", "g2"]);
  assert.deepEqual(save(draft, entry({ groupIds: [] })), undefined, "taken out elsewhere while it was open");
  assert.deepEqual(save(newCardDraft({ groupIds: ["g1"] }, []), base), ["g1"], "The number changed");
});
