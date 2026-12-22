import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("./ready.js", import.meta.url), "utf8"), context);
const R = context.NuvoriReady;

test("the browser is named by itself: Firefox forks by their own name, Chromium browsers by their brand", () => {
  assert.equal(R.browserName({ firefox: "Zen" }), "Zen");
  assert.equal(R.browserName({ firefox: "LibreWolf" }), "LibreWolf");
  assert.equal(R.browserName({ brave: true, brands: [{ brand: "Chromium" }] }), "Brave");
  assert.equal(R.browserName({ brands: [{ brand: "Not)A;Brand" }, { brand: "Chromium" }, { brand: "Google Chrome" }] }), "Chrome");
  assert.equal(R.browserName({ brands: [{ brand: "Microsoft Edge" }, { brand: "Chromium" }] }), "Edge");
  assert.equal(R.browserName({ brands: [{ brand: "Chromium" }], userAgent: "Mozilla/5.0 ... Vivaldi/7.0" }), "Vivaldi");
  assert.equal(R.browserName({ brands: [{ brand: "Chromium" }] }), "");
  // A name that isn't plain words is not shown.
  assert.equal(R.browserName({ firefox: "<img src=x>" }), "");
  assert.equal(R.browserName({ firefox: "x".repeat(60) }), "");
});

test("the heading, the switch and the pin line read plainly for any browser", () => {
  assert.deepEqual({ ...R.heading("Zen") }, { title: "Ready in Zen", lead: "Your vault is the same here." });
  assert.equal(R.heading("").title, "Ready in this browser");
  assert.equal(R.savingLabel("Brave"), "Let Nuvori save passwords instead of Brave");
  assert.equal(R.savingLabel(""), "Let Nuvori save passwords instead of the browser");
  assert.match(R.pinLine("chrome"), /the pin next to Nuvori Password Fill/);
  assert.match(R.pinLine("brave"), /the pin next to/);
  assert.match(R.pinLine("edge"), /the eye next to/);
  assert.match(R.pinLine("firefox"), /Pin to Toolbar/);
  assert.equal(R.pinLine("chrome", true), "Nuvori is on the toolbar.");
  for (const kind of ["chrome", "edge", "firefox"]) assert.doesNotMatch(R.pinLine(kind), /!/);
});

test("usual sites keep only https origins, at most 8, with names", () => {
  const sites = R.sites({ status: "ok", sites: [
    { name: "GitHub", origin: "https://github.com", icon: "iVBORw0KGgo=" },
    { name: "", origin: "https://mail.example.com:8443" },
    { name: "Evil", origin: "javascript:alert(1)" },
    { name: "Plain", origin: "http://plain.example" },
    { name: "Path", origin: "https://x.example/login" },
    ...Array.from({ length: 10 }, (_, index) => ({ name: `Site ${index}`, origin: `https://s${index}.example` })),
  ] });
  assert.deepEqual(sites.slice(0, 2).map((site) => ({ ...site })), [
    { name: "GitHub", host: "github.com", origin: "https://github.com", icon: "iVBORw0KGgo=" },
    { name: "mail.example.com:8443", host: "mail.example.com:8443", origin: "https://mail.example.com:8443", icon: "" },
  ]);
  assert.ok(sites.length <= 8);
  assert.ok(sites.every((site) => site.origin.startsWith("https://") && !site.origin.includes("/", 8)));
  assert.equal(R.sites({ status: "locked", sites: [{ name: "A", origin: "https://a.example" }] }).length, 0);
  assert.equal(R.sites(null).length, 0);
});

test("the switch's result says what happened, and never claims a change that didn't happen", () => {
  assert.equal(R.savingMessage("ok", true), "");
  assert.match(R.savingMessage("denied", true), /Nothing was changed/);
  assert.match(R.savingMessage("error", true), /Nothing was changed/);
  assert.match(R.savingMessage("not_controllable", true), /organization/);
  assert.match(R.savingMessage("cleared", false), /back under the browser's own settings/);
});
