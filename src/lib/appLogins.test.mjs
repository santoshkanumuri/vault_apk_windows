// Run with `npm test`. Node strips the TypeScript types of appLogins.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { androidPackage, appLoginIconSite, appSiteGuess, isAndroidAppLogin, matchesLoginSource } from "./appLogins.ts";

const vectors = JSON.parse(readFileSync(new URL("./app-login-vectors.json", import.meta.url), "utf8")).cases;

test("every shared vector reads the same package and guesses the same site", () => {
  assert.ok(vectors.length >= 20);
  for (const { website, package: packageName, site } of vectors) {
    assert.equal(androidPackage(website), packageName, website);
    assert.equal(packageName === null ? null : appSiteGuess(packageName), site, website);
  }
});

test("only a login saved for an app counts as an app login", () => {
  const login = (tertiaryValue, type = "PASSWORD") => ({ type, tertiaryValue });
  assert.equal(isAndroidAppLogin(login("android://hash@com.hulu.plus/")), true);
  assert.equal(isAndroidAppLogin(login("https://hulu.com")), false);
  assert.equal(isAndroidAppLogin(login("")), false);
  assert.equal(isAndroidAppLogin(login("android://hash@com.hulu.plus/", "NOTE")), false);

  const app = login("android://hash@com.hulu.plus/");
  const site = login("https://www.hulu.com/login");
  assert.deepEqual([app, site].filter((entry) => matchesLoginSource(entry, "apps")), [app]);
  assert.deepEqual([app, site].filter((entry) => matchesLoginSource(entry, "websites")), [site]);
  assert.deepEqual([app, site].filter((entry) => matchesLoginSource(entry, "all")), [app, site]);
});

test("an app login's logo comes from the website it also fills on, else from the guessed site", () => {
  assert.equal(appLoginIconSite({ tertiaryValue: "android://hash@com.hulu.plus/" }), "hulu.com");
  assert.equal(appLoginIconSite({ tertiaryValue: "android://hash@com.hulu.plus/", autofillOrigins: "https://www.hulu.com\nhttps://auth.hulu.com" }), "https://www.hulu.com");
  assert.equal(appLoginIconSite({ tertiaryValue: "android://hash@com.hulu.plus/", autofillOrigins: "not a site\n" }), "hulu.com");
  assert.equal(appLoginIconSite({ tertiaryValue: "android://hash@air.com.example.game/" }), undefined);
  assert.equal(appLoginIconSite({ tertiaryValue: "https://hulu.com" }), undefined, "a website login keeps its own logo");
});
