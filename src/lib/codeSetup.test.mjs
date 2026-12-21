// Run with `npm test`. Node strips the TypeScript types of codeSetup.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSetupLink, loginForCode, readClipboardFind, readPicture } from "./codeSetup.ts";

const login = (title, url, user = "", extra = {}) => ({ id: `${title}:${user}`, type: "PASSWORD", title, tertiaryValue: url, primaryValue: user, ...extra });
const code = (title, account = "", id = "new") => ({ id, type: "AUTHENTICATOR", title, primaryValue: account, tertiaryValue: "" });

test("a picture is its size then its pixels, and anything else is refused", () => {
  const buffer = new Uint8Array([2, 0, 0, 0, 1, 0, 0, 0, 1, 2, 3, 255, 4, 5, 6, 255]).buffer;
  const picture = readPicture(buffer);
  assert.equal(picture.width, 2);
  assert.equal(picture.height, 1);
  assert.deepEqual([...picture.rgba], [1, 2, 3, 255, 4, 5, 6, 255]);
  assert.equal(readPicture(new Uint8Array([2, 0, 0, 0, 1, 0, 0, 0, 1]).buffer), null);
  assert.equal(readPicture(new ArrayBuffer(4)), null);
  assert.equal(readPicture(new Uint8Array(8).buffer), null);
});

test("the clipboard's answer says what it found", () => {
  assert.deepEqual(readClipboardFind(new ArrayBuffer(0)), { kind: "none" });
  const link = new TextEncoder().encode("otpauth://totp/a");
  assert.deepEqual(readClipboardFind(new Uint8Array([1, ...link]).buffer), { kind: "link", text: "otpauth://totp/a" });
  const picture = readClipboardFind(new Uint8Array([2, 1, 0, 0, 0, 1, 0, 0, 0, 9, 8, 7, 255]).buffer);
  assert.equal(picture.kind, "picture");
  assert.deepEqual([...picture.picture.rgba], [9, 8, 7, 255]);
  assert.deepEqual(readClipboardFind(new Uint8Array([2, 1]).buffer), { kind: "none" });
});

test("only TOTP setup links count", () => {
  assert.ok(isSetupLink("otpauth://totp/GitHub:me?secret=JBSWY3DPEHPK3PXP"));
  assert.ok(isSetupLink("  OTPAUTH://TOTP/x "));
  assert.ok(!isSetupLink("otpauth://hotp/x"));
  assert.ok(!isSetupLink("JBSWY3DPEHPK3PXP"));
});

test("one login for the service is suggested", () => {
  const entries = [login("GitHub", "https://github.com", "octocat"), login("Netflix", "https://netflix.com")];
  assert.equal(loginForCode(code("GitHub", "octocat"), entries)?.title, "GitHub");
  // By the site's name, whatever the login is called.
  assert.equal(loginForCode(code("Microsoft", "me@outlook.com"), [login("Work email", "https://login.microsoft.com", "me@outlook.com")])?.title, "Work email");
  // By a word of the service.
  assert.equal(loginForCode(code("Microsoft account"), [login("Outlook", "https://account.microsoft.com")])?.title, "Outlook");
});

test("several logins narrow to the code's account, or nothing is suggested", () => {
  const entries = [login("GitHub", "https://github.com", "octocat"), login("GitHub", "https://github.com", "work-cat")];
  assert.equal(loginForCode(code("GitHub", "work-cat"), entries)?.primaryValue, "work-cat");
  assert.equal(loginForCode(code("GitHub", "someone"), entries), null);
  assert.equal(loginForCode(code("GitHub"), entries), null);
  assert.equal(loginForCode(code("Steam"), entries), null);
});

test("a login already linked to another code is left alone, unless that code is gone", () => {
  const linked = login("GitHub", "https://github.com", "octocat", { linkedAuthenticatorId: "old" });
  assert.equal(loginForCode(code("GitHub"), [linked, code("GitHub", "", "old")]), null);
  assert.equal(loginForCode(code("GitHub"), [linked])?.title, "GitHub");
});
