// Run with `npm test`. Node strips the TypeScript types of startAtSignIn.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startAtSignInView } from "./startAtSignIn.ts";
import { startAtSignInText } from "../text/start-at-sign-in.ts";

test("the switch follows what Windows reports", () => {
  assert.deepEqual(startAtSignInView("off"), { checked: false, canChange: true, startupApps: false });
  assert.deepEqual(startAtSignInView("on"), { checked: true, canChange: true, startupApps: false });
});

test("an entry the user turned off in Windows shows off and points to Windows", () => {
  assert.deepEqual(startAtSignInView("disabledByUser"), { checked: false, canChange: false, startupApps: true });
});

test("a policy's choice shows but can't be changed in Nuvori", () => {
  assert.deepEqual(startAtSignInView("disabledByPolicy"), { checked: false, canChange: false, startupApps: false });
  assert.deepEqual(startAtSignInView("enabledByPolicy"), { checked: true, canChange: false, startupApps: false });
});

test("a state this build doesn't know shows no row", () => {
  assert.equal(startAtSignInView("later"), null);
  assert.equal(startAtSignInView(""), null);
});

test("every known state has its own description", () => {
  for (const state of ["off", "on", "disabledByUser", "disabledByPolicy", "enabledByPolicy"]) {
    assert.ok(startAtSignInView(state));
    assert.equal(typeof startAtSignInText[state], "string", state);
  }
});
