// Run with `npm test`. Node strips the TypeScript types of firstRun.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  firstRunView, forgetPairingPassword, heldPairingPassword, holdPairingPassword, keepPairingPassword, MIN_MASTER_PASSWORD, PAIRING_HOLD_MS,
  phonePasswordProblem, releasePairingPassword
} from "./firstRun.ts";

test("a PC with a vault keeps its unlock screens; without one the choice comes first", () => {
  for (const vaultState of ["locked", "unlocked"]) {
    for (const path of ["", "phone", "new"]) {
      assert.equal(firstRunView({ vaultState }, path), null, `${vaultState} ${path}`);
    }
  }
  const none = { vaultState: "notConfigured" };
  assert.equal(firstRunView(none, ""), "choose");
  assert.equal(firstRunView(none, "phone"), "phone");
  assert.equal(firstRunView(none, "new"), "new");
  // Back from either path is the choice again.
  assert.equal(firstRunView(none, /** @type {any} */ ("later")), "choose");
});

test("the phone's master password is checked for length like vault.rs and pairing", () => {
  assert.equal(MIN_MASTER_PASSWORD, 12);
  assert.equal(phonePasswordProblem(""), "empty");
  assert.equal(phonePasswordProblem("a".repeat(11)), "short");
  assert.equal(phonePasswordProblem("a".repeat(12)), "");
  assert.equal(phonePasswordProblem("correct horse battery staple"), "");
  // Spaces count, as on the phone: nothing is trimmed.
  assert.equal(phonePasswordProblem(" ".repeat(12)), "");
  // Counted in characters, as Rust's chars().count(): six emoji are 12 UTF-16 units but 6 characters.
  assert.equal("😀".repeat(6).length, 12);
  assert.equal(phonePasswordProblem("😀".repeat(6)), "short");
  assert.equal(phonePasswordProblem("😀".repeat(12)), "");
  assert.equal(phonePasswordProblem("Fußgängerübergang"), "");
});

test("the phone path's password waits briefly for the pairing form, then is forgotten", () => {
  forgetPairingPassword();
  assert.equal(heldPairingPassword(), "", "nothing held at start");

  const start = 1_000_000;
  holdPairingPassword("phone master password", start);
  assert.equal(heldPairingPassword(start), "phone master password");
  assert.equal(heldPairingPassword(start + PAIRING_HOLD_MS), "phone master password", "still there at the limit");
  // Reading doesn't use it up: React may build the pairing form twice before it opens.
  assert.equal(heldPairingPassword(start + 1), "phone master password");

  // Pairing started: forgotten.
  forgetPairingPassword();
  assert.equal(heldPairingPassword(start + 2), "");

  // Too late: gone, also for a later read with an earlier clock.
  holdPairingPassword("phone master password", start);
  assert.equal(heldPairingPassword(start + PAIRING_HOLD_MS + 1), "");
  assert.equal(heldPairingPassword(start), "");

  // Holding nothing clears it.
  holdPairingPassword("phone master password", start);
  holdPairingPassword("", start);
  assert.equal(heldPairingPassword(start), "");
});

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 5));

test("the copy stays while the pairing form is open, also across React's remount in dev", async () => {
  forgetPairingPassword();
  holdPairingPassword("phone master password");
  keepPairingPassword(); // the form opens
  releasePairingPassword(); // StrictMode closes it
  keepPairingPassword(); // and opens it again at once
  await nextTurn();
  assert.equal(heldPairingPassword(), "phone master password");

  // The form really closes: gone on the next turn.
  releasePairingPassword();
  await nextTurn();
  assert.equal(heldPairingPassword(), "");

  // A release that already ran doesn't touch a later hold.
  holdPairingPassword("phone master password");
  keepPairingPassword();
  await nextTurn();
  assert.equal(heldPairingPassword(), "phone master password");
  forgetPairingPassword();
});

test("the hold is short: the pairing form opens right after the vault is created", () => {
  assert.ok(PAIRING_HOLD_MS > 0 && PAIRING_HOLD_MS <= 5 * 60_000);
});
