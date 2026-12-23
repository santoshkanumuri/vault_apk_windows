// Run with `npm test`. One Google account for Drive sync: what the Google Drive card and the status
// card say, for the states of the spec (S2 offer, S4 this PC differs, S6 other devices differ).
import { test } from "node:test";
import assert from "node:assert/strict";
import { connectedToast, driveAccountCard, driveAccountNote } from "./driveAccount.ts";

const view = (extra = {}) => ({ groupEmail: "ada@example.com", expectedEmail: "ada@example.com", state: "none", differing: [], managerName: "Pixel 8", ...extra });
const status = (extra = {}) => ({ connected: true, account: "ada@example.com", ...extra });
const nothing = { offer: null, differs: null, peers: null };

test("without a group account, or on an older build, the card stays as it was", () => {
  assert.deepEqual(driveAccountCard(status({ driveAccount: undefined })), nothing);
  assert.deepEqual(driveAccountCard(status({ connected: false, account: "", driveAccount: undefined })), nothing);
  assert.deepEqual(driveAccountCard(status({ driveAccount: view({ groupEmail: "", expectedEmail: "" }) })), nothing);
  assert.equal(driveAccountNote(status({ driveAccount: undefined })), "");
  assert.equal(driveAccountNote(null), "");
});

test("S2: not connected while the group syncs with an account, the card offers that account", () => {
  const card = driveAccountCard(status({ connected: false, account: "", driveAccount: view({ state: "offer" }) }));
  assert.deepEqual(card.offer, {
    sub: "Use ada@example.com for sync, like your other devices.",
    point: "Use ada@example.com, the account your other devices sync with.",
    connect: "Connect ada@example.com",
    waiting: "Choose ada@example.com and allow Nuvori to use its own app folder. This card updates by itself.",
  });
  assert.equal(card.differs, null);
  assert.equal(driveAccountNote(status({ connected: false, driveAccount: view({ state: "offer" }) })), "", "not syncing through Drive yet is a choice, not a fault");
});

test("S4: this PC on another account gets a switch to the group's account and the managing phone's name", () => {
  const differs = status({ account: "bob@example.com", driveAccount: view({ state: "differs" }) });
  assert.deepEqual(driveAccountCard(differs).differs, {
    title: "This PC uses a different Google account",
    body: "Your devices use ada@example.com for Google Drive sync, so changes from this PC don't reach them through Drive. Wi-Fi sync still works.",
    action: "Switch to ada@example.com",
    hint: "To use bob@example.com on every device instead, change it on Pixel 8, the managing device. If you lost it, see Managing device below.",
  });
  const unknownManager = status({ account: "bob@example.com", driveAccount: view({ state: "differs", managerName: "" }) });
  assert.equal(driveAccountCard(unknownManager).differs.hint, "To use bob@example.com on every device instead, change it on the managing device. If you lost it, see Managing device below.");
  assert.equal(driveAccountNote(differs), "Drive sync can't reach your other devices: this PC uses a different Google account.");
  assert.equal(driveAccountCard(differs).offer, null);
});

test("S6: other devices on another account are named, or counted", () => {
  const one = status({ driveAccount: view({ state: "matches", differing: ["Studio PC"] }) });
  assert.deepEqual(driveAccountCard(one).peers, {
    title: "Studio PC uses a different Google account",
    body: "Drive sync works only when every device uses ada@example.com. On Studio PC, open Devices & sync and switch to that account.",
  });
  assert.equal(driveAccountNote(one), "Drive sync can't reach Studio PC: it uses a different Google account.");
  const two = status({ driveAccount: view({ state: "matches", differing: ["Studio PC", "Tablet"] }) });
  assert.deepEqual(driveAccountCard(two).peers, {
    title: "2 devices use a different Google account",
    body: "Drive sync works only when every device uses ada@example.com. On each of them, open Devices & sync and switch to that account.",
  });
  assert.equal(driveAccountNote(two), "Drive sync can't reach 2 devices: they use a different Google account.");
  // The banner shows on the card connected or not; the status note only when this PC is connected and matches.
  const offline = status({ connected: false, account: "", driveAccount: view({ state: "offer", differing: ["Studio PC"] }) });
  assert.equal(driveAccountCard(offline).peers.title, "Studio PC uses a different Google account");
  assert.equal(driveAccountNote(offline), "");
});

test("the connected toast names the group's account only when one was expected", () => {
  const fallback = "Google Drive connected as ada@example.com. Now connect the same account on your phone.";
  assert.equal(connectedToast(status({ connected: false, driveAccount: view({ state: "offer" }) }), "ada@example.com", fallback),
    "Google Drive connected as ada@example.com, the account your other devices use.");
  assert.equal(connectedToast(status({ connected: false, driveAccount: view({ expectedEmail: "" }) }), "ada@example.com", fallback), fallback);
  assert.equal(connectedToast(null, "ada@example.com", fallback), fallback);
});
