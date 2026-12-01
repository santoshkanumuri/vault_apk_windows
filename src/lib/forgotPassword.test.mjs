// Run with `npm test`. Node strips the TypeScript types of forgotPassword.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FORGOT_SECTION, forgotRoute, helloCanceled, MIN_PASSWORD_LENGTH, newPasswordProblem } from "./forgotPassword.ts";

const on = (helloUnlock, extra = {}) => ({ helloEnabled: true, helloUnlock, ...extra });

test("Windows Hello stands in only while it could open the vault and Windows can use it", () => {
  assert.equal(forgotRoute(on("ready"), true), "hello");
  assert.equal(forgotRoute(on("ready"), false), "unavailable");
  assert.equal(forgotRoute(on("ready"), null), "checking");
  assert.equal(forgotRoute(on("password"), true), "closed");
  assert.equal(forgotRoute(on("everyUnlock"), true), "everyUnlock");
  assert.equal(forgotRoute(on("off"), true), "off");
  assert.equal(forgotRoute({ helloEnabled: false, helloUnlock: "off" }, true), "off");
  assert.equal(forgotRoute({ helloEnabled: false }, null), "off", "no need to ask Windows when it's off");
});

test("the window decides before Windows Hello availability, as on the lock screen", () => {
  assert.equal(forgotRoute(on("password"), false), "closed");
  assert.equal(forgotRoute(on("password"), null), "closed");
  assert.equal(forgotRoute(on("everyUnlock"), null), "everyUnlock");
});

test("a build without helloUnlock counts as inside the window", () => {
  assert.equal(forgotRoute({ helloEnabled: true }, true), "hello");
  assert.equal(forgotRoute({ helloEnabled: true }, false), "unavailable");
});

test("a paired PC follows Change master password: only the phone changes it, Windows Hello or not", () => {
  assert.equal(forgotRoute(on("ready", { enrolled: true }), true), "paired");
  assert.equal(forgotRoute({ helloEnabled: false, enrolled: true }, false), "paired");
  // While locked the snapshot says enrolled: false, so the lock screen still offers Windows Hello;
  // Settings then shows the paired rule and the backend refuses.
  assert.equal(forgotRoute(on("ready", { enrolled: false }), true), "hello");
});

test("the new password follows the Change master password checks", () => {
  assert.equal(MIN_PASSWORD_LENGTH, 12);
  assert.equal(newPasswordProblem("", ""), "tooShort");
  assert.equal(newPasswordProblem("elevenchars", "elevenchars"), "tooShort");
  assert.equal(newPasswordProblem("twelve chars", "twelve chars"), "");
  assert.equal(newPasswordProblem("twelve chars", "twelve char"), "mismatch");
  assert.equal(newPasswordProblem("twelve chars", ""), "mismatch");
  assert.equal(newPasswordProblem("Twelve chars", "twelve chars"), "mismatch", "case matters");
});

test("a canceled Windows Hello prompt is told apart from other failures", () => {
  assert.equal(helloCanceled("Windows Hello was canceled"), true);
  assert.equal(helloCanceled(new Error("Windows Hello was cancelled")), true);
  assert.equal(helloCanceled("Windows Hello could not verify you. Use your master password."), false);
  assert.equal(helloCanceled("Couldn't set the new master password. Your current password still works."), false);
  assert.equal(helloCanceled(undefined), false);
  assert.equal(helloCanceled({ message: "canceled" }), false, "only strings and errors, as the backend sends");
});

test("the Settings section matches the element the page scrolls to", () => {
  assert.equal(FORGOT_SECTION, "forgot-password");
  assert.match(`settings-${FORGOT_SECTION}`, /^settings-[a-z-]+$/);
});
