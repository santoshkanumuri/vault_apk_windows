// Run with `npm test`. Node strips the TypeScript types of extensionStores.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { asksForOtherStores, EXTENSION_STORE_URLS, offerExtension, storeFor } from "./extensionStores.ts";
import { browserExtensionText } from "../text/browser-extension.ts";

const browser = (patch = {}) => ({ id: "chrome", name: "Google Chrome", family: "chromium", connected: true, askAtStart: true, lastSeen: null, registered: true, ...patch });

test("Chromium browsers get the Chrome Web Store, Firefox and its forks Firefox Add-ons", () => {
  assert.equal(storeFor({ family: "chromium" }), "chrome");
  assert.equal(storeFor({ family: "firefox" }), "firefox");
  assert.equal(storeFor({ family: "unknown" }), null);
  assert.equal(storeFor({ family: "" }), null);
});

test("the extension is offered only to a connected browser that never reached Nuvori", () => {
  assert.equal(offerExtension(browser()), "chrome");
  assert.equal(offerExtension(browser({ id: "msedge", name: "Microsoft Edge" })), "chrome", "Edge uses the Chrome Web Store");
  assert.equal(offerExtension(browser({ id: "zen", name: "Zen Browser", family: "firefox" })), "firefox");
  assert.equal(offerExtension(browser({ lastSeen: 1_700_000_000_000 })), null, "used the extension: it's installed");
  assert.equal(offerExtension(browser({ connected: false })), null, "turned off in Nuvori");
  assert.equal(offerExtension(browser({ family: "unknown", connected: false })), null, "family not known yet");
  assert.equal(offerExtension(browser({ family: "unknown" })), null);
});

test("only Edge gets the 'allow extensions from other stores' note", () => {
  assert.equal(asksForOtherStores({ id: "msedge" }), true);
  for (const id of ["chrome", "brave", "vivaldi", "opera", "firefox"]) assert.equal(asksForOtherStores({ id }), false, id);
});

test("store addresses are the same as the README's and the website's", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const site = readFileSync(new URL("../../landing/index.html", import.meta.url), "utf8");
  assert.ok(readme.includes(`[Chrome Web Store](${EXTENSION_STORE_URLS.chrome})`));
  assert.ok(readme.includes(`[Firefox Add-ons](${EXTENSION_STORE_URLS.firefox})`));
  for (const url of Object.values(EXTENSION_STORE_URLS)) {
    assert.ok(url.startsWith("https://"), url);
    assert.ok(site.includes(url), `${url} is on the website`);
  }
});

test("the new text keeps the app's style: no exclamation marks, no developer steps for store users", () => {
  const text = browserExtensionText;
  const words = Object.values(text).map((value) => typeof value === "function" ? value("Google Chrome") : value);
  for (const value of words) assert.doesNotMatch(value, /!/, value);
  assert.equal(text.addItTo("Brave"), "Add the extension to Brave to fill logins there.");
  assert.equal(text.getButtonLabel("Brave"), "Get the extension for Brave");
  assert.ok(text.getButtonLabel("Brave").startsWith(text.getTheExtension), "the accessible name starts with the visible label");
  assert.doesNotMatch(text.installStep, /Load unpacked|register-native-host/);
  assert.match(text.developerNote, /Load unpacked/);
});
