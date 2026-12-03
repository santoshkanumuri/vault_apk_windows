// Run with `npm test`. Node strips the TypeScript types of pairingNetwork.ts on load.
import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestsHotspot } from "./pairingNetwork.ts";
import { pairingNetworkText as words } from "../text/pairing-network.ts";

const status = (change = {}) => ({ stage: "failed", confirmation: "", message: "The phone did not answer.", invitation: "", ...change });

test("the hotspot is suggested only when the phone never answered", () => {
  assert.equal(suggestsHotspot(status({ phoneUnreachable: true })), true);
  assert.equal(suggestsHotspot(status({ phoneUnreachable: false })), false);
  // An older backend, or any other failure, says nothing new.
  assert.equal(suggestsHotspot(status()), false);
});

test("nothing is suggested while pairing runs, after it worked, or before it started", () => {
  for (const stage of ["", "connecting", "offering", "confirm", "transferring", "canceling", "paired"]) {
    assert.equal(suggestsHotspot(status({ stage, phoneUnreachable: true })), false, stage);
  }
  assert.equal(suggestsHotspot(null), false);
  assert.equal(suggestsHotspot(undefined), false);
});

test("the hint names the fix and what it costs", () => {
  assert.match(words.body, /hotspot/);
  assert.match(words.body, /new QR/);
  assert.match(words.mobileData, /mobile data/);
  for (const sentence of Object.values(words)) assert.doesNotMatch(sentence, /!/);
});
