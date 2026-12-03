// Run with `npm test`. Node strips the TypeScript types of importEverything.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { codeNotes, extrasLine, extrasResult, loginMarks, notImportedLine, skippedCards, skippedLabel, withSkipped } from "./importEverything.ts";

const none = { notes: 0, identities: 0, other: 0, withoutPassword: 0, passkeys: 0, cardsWithoutNumber: 0 };

test("the review counts each kind it imports and leaves out empty ones", () => {
  const cards = [{ row: 0, title: "Travel", label: "Visa •••• 1111 · 08/29", status: "new" },
    { row: 1, title: "Old", label: "Visa •••• 4242 · 01/30", status: "alreadySaved" }];
  assert.equal(extrasLine({ codes: 23, folders: 4, cards, newCards: 1, cardsAlreadySaved: 1, favorites: 1, linkedWebsites: 0 }),
    "Also imported: 23 2FA codes, 4 folders as tags, 1 card, 1 favorite.", "a card already saved isn't counted");
  assert.equal(extrasLine({ codes: 1 }), "Also imported: 1 2FA code.");
  assert.equal(extrasLine({}), "", "an older build's review has no extras");
  assert.deepEqual(codeNotes({ codesForSavedLogins: 2, codesOnTheirOwn: 1, codesInNotes: 1 }), [
    "2 2FA codes go to logins you already saved. Nothing else of them changes.",
    "1 2FA code from items without a password is added as a code on its own.",
    "1 2FA code Nuvori can't use (HOTP, Steam or a damaged key) is kept in its login's notes.",
  ]);
  assert.deepEqual(codeNotes({}), []);
});

test("the review says plainly what isn't imported", () => {
  assert.equal(notImportedLine({ ...none, notes: 3, identities: 1, passkeys: 2, withoutPassword: 1, cardsWithoutNumber: 1, other: 2 }),
    "Not imported: 3 notes, 1 identity, 2 passkeys, 1 login without a password, 1 card without a number, 2 other items.");
  assert.equal(notImportedLine(none), "");
  assert.equal(notImportedLine(undefined), "");
});

test("a login shows its code and further websites; unticked new cards are skipped", () => {
  assert.deepEqual(loginMarks({ code: true, websites: ["login.example.com", "example.org"] }), ["2FA code", "Also fills on login.example.com, example.org"]);
  assert.deepEqual(loginMarks({}), []);
  const cards = [
    { row: 0, title: "A", label: "Visa •••• 1111", status: "new" },
    { row: 1, title: "B", label: "Visa •••• 4444", status: "alreadySaved" },
    { row: 2, title: "C", label: "Visa •••• 0005", status: "new" },
  ];
  assert.deepEqual(skippedCards(cards, new Set([1, 2])), [2]);
  assert.deepEqual(skippedCards(undefined, new Set([0])), []);
});

test("the results add codes, cards and skipped accounts", () => {
  assert.equal(extrasResult({ codes: 3, cards: 1 }), "Added 3 2FA codes and 1 card.");
  assert.equal(extrasResult({ codes: 0, cards: 0, codesSkipped: 1 }), "1 2FA code couldn't be saved; its login was saved without one.");
  assert.equal(extrasResult({}), "");
  assert.equal(skippedLabel({ label: "Bank: me", reason: "hotp" }), "Bank: me · HOTP isn't supported");
  assert.equal(skippedLabel({ label: "Line 4", reason: "notALink" }), "Line 4 · Not an otpauth link");
  assert.deepEqual(withSkipped({ message: "Imported 2 authenticator accounts.", tone: "success" }, 1),
    { message: "Imported 2 authenticator accounts. 1 account couldn't be imported.", tone: "warning" });
  assert.deepEqual(withSkipped({ message: "x", tone: "info" }, 0), { message: "x", tone: "info" });
});
