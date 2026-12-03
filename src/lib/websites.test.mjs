// Run with `npm test`. Node strips the TypeScript types of websites.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_LINKED_WEBSITES, addLinkedWebsite, httpsOrigin, linkedWebsites, openableUrl, originHost, removeLinkedWebsite, websiteOrigin } from "./websites.ts";

test("an https address becomes the exact origin both apps compare", () => {
  assert.equal(httpsOrigin("https://login.example.com"), "https://login.example.com");
  assert.equal(httpsOrigin("https://Login.Example.COM/sign-in?next=/home#top"), "https://login.example.com", "case, path, query and fragment go");
  assert.equal(httpsOrigin("https://example.com:443/"), "https://example.com", "the default port goes");
  assert.equal(httpsOrigin("https://example.com:8443"), "https://example.com:8443");
  assert.equal(httpsOrigin("https://bücher.example"), "https://xn--bcher-kva.example", "another script becomes punycode, as in the browser");
  assert.equal(httpsOrigin("https://192.168.1.10"), "https://192.168.1.10");
  assert.equal(httpsOrigin("https://a-b.example.co.uk"), "https://a-b.example.co.uk");
});

test("anything Android or Windows wouldn't fill on is not an origin", () => {
  for (const value of [
    "", "http://example.com", "ftp://example.com", "example.com", "https://localhost", "https://intranet",
    "https://user@example.com", "https://user:pw@example.com", "https://bank.example@evil.example",
    "https://example.com.", "https://[2001:db8::1]", "https://under_score.example.com", "https://-bad.example.com",
    "https://bad-.example.com", "https://example.com:0", "https://example.com:70000", "https:example.com", "https:///example.com",
    "https://exa mple.com", " https://example.com", "https://example.com\n", "https://example.com\\@evil.example",
    "https://ex%61mple.com", "https://0x7f.0.0.1", "https://127.1", "https://999.1.1.1", `https://${"a".repeat(64)}.example`,
    `https://example.com/${"a".repeat(2048)}`,
  ]) {
    assert.equal(httpsOrigin(value), null, JSON.stringify(value));
  }
});

test("a login's own website counts as https, a bare host too, never http", () => {
  assert.equal(websiteOrigin("https://github.com/login"), "https://github.com");
  assert.equal(websiteOrigin("  netflix.com "), "https://netflix.com");
  assert.equal(websiteOrigin("netflix.com/browse"), "https://netflix.com");
  assert.equal(websiteOrigin("http://router.example"), null);
  assert.equal(websiteOrigin("android://com.example.app"), null);
  assert.equal(websiteOrigin(""), null);
});

test("stored lines are read as Android writes them, blank lines skipped", () => {
  const sites = linkedWebsites("https://accounts.example.com\n\nhttps://example.org:8443\r\n  \nnot a website");
  assert.deepEqual(sites.map((site) => site.host), ["accounts.example.com", "example.org:8443", "not a website"]);
  assert.deepEqual(sites.map((site) => site.origin), ["https://accounts.example.com", "https://example.org:8443", null]);
  assert.equal(sites[1].line, "https://example.org:8443\r", "the line is kept as stored");
  assert.deepEqual(linkedWebsites(""), []);
  assert.deepEqual(linkedWebsites(undefined), []);
  assert.equal(originHost("https://xn--bcher-kva.example"), "xn--bcher-kva.example", "shown as punycode, so a look-alike stays visible");
});

test("adding a website appends its exact origin and keeps the other lines as they were", () => {
  const stored = "https://accounts.example.com\n\nhttps://Weird.Example.org";
  const added = addLinkedWebsite(stored, "  login.example.net/sign-in ", "https://example.com");
  assert.deepEqual(added, { ok: true, value: "https://accounts.example.com\nhttps://Weird.Example.org\nhttps://login.example.net", origin: "https://login.example.net", host: "login.example.net" });
  assert.deepEqual(addLinkedWebsite("", "https://Login.Example.net:443/x", ""), { ok: true, value: "https://login.example.net", origin: "https://login.example.net", host: "login.example.net" });
  assert.deepEqual(addLinkedWebsite(undefined, "https://bücher.example", ""), { ok: true, value: "https://xn--bcher-kva.example", origin: "https://xn--bcher-kva.example", host: "xn--bcher-kva.example" });
});

test("adding says why a website can't be linked", () => {
  const stored = "https://accounts.example.com\nhttps://Weird.Example.org";
  assert.deepEqual(addLinkedWebsite(stored, "   ", ""), { ok: false, error: "empty" });
  assert.deepEqual(addLinkedWebsite(stored, "http://login.example.com", ""), { ok: false, error: "notHttps" });
  assert.deepEqual(addLinkedWebsite(stored, "HTTP://login.example.com", ""), { ok: false, error: "notHttps" });
  for (const input of ["Netflix", "ftp://example.com", "https://user@example.com", "javascript:alert(1)", "mailto:me@example.com", "https://localhost"]) {
    assert.deepEqual(addLinkedWebsite(stored, input, ""), { ok: false, error: "invalid" }, input);
  }
  assert.deepEqual(addLinkedWebsite(stored, "accounts.example.com", ""), { ok: false, error: "alreadyLinked", host: "accounts.example.com" });
  assert.deepEqual(addLinkedWebsite(stored, "https://weird.example.org/x", ""), { ok: false, error: "alreadyLinked", host: "weird.example.org" }, "a line stored in another case is the same website");
  assert.deepEqual(addLinkedWebsite(stored, "https://github.com", "github.com/login"), { ok: false, error: "isItsWebsite", host: "github.com" });
  // An http website isn't an https one, so linking the https one is allowed.
  assert.equal(addLinkedWebsite(stored, "https://router.example", "http://router.example").ok, true);
  const full = Array.from({ length: MAX_LINKED_WEBSITES }, (_, index) => `https://site${index}.example`).join("\n");
  assert.deepEqual(addLinkedWebsite(full, "https://one-more.example", ""), { ok: false, error: "full", host: "one-more.example" });
});

test("removing a website drops only that line", () => {
  const stored = "https://a.example\n\nhttps://B.example\r\nhttps://c.example";
  assert.equal(removeLinkedWebsite(stored, 1), "https://a.example\nhttps://c.example");
  assert.equal(removeLinkedWebsite(stored, 0), "https://B.example\r\nhttps://c.example");
  assert.equal(removeLinkedWebsite("https://a.example", 0), "");
  assert.equal(removeLinkedWebsite(stored, 9), "https://a.example\nhttps://B.example\r\nhttps://c.example", "an index past the end changes nothing but blank lines");
  // Add then remove gives back what was there.
  const added = addLinkedWebsite("https://a.example", "b.example", "");
  assert.equal(added.ok && removeLinkedWebsite(added.value, 1), "https://a.example");
});

test("Open website opens http and https addresses only", () => {
  assert.equal(openableUrl("https://github.com/login"), "https://github.com/login");
  assert.equal(openableUrl("netflix.com"), "https://netflix.com/", "a bare host opens as https");
  assert.equal(openableUrl(" netflix.com/browse?x=1 "), "https://netflix.com/browse?x=1");
  assert.equal(openableUrl("example.com:8443/app"), "https://example.com:8443/app");
  assert.equal(openableUrl("http://router.local/admin"), "http://router.local/admin", "an http website opens as saved");
  assert.equal(openableUrl("HTTPS://EXAMPLE.COM"), "https://example.com/");
  assert.equal(openableUrl("https://intranet/"), "https://intranet/", "a typed scheme needs no dot");
  for (const value of [
    "", "   ", "Netflix", "localhost:8080", "mailto:me@example.com", "javascript:alert(1)", "data:text/html,<b>x</b>",
    "file:///C:/Windows/System32/calc.exe", "android://com.example.app", "ms-settings:privacy", "\\\\server\\share",
    "https://bank.example@evil.example", "https://user:pw@example.com", "user@example.com", "https://exa mple.com",
    "https://example.com/\"onload", "https://example.com/<x>", "https://example.com/\u0000", "https://",
    `https://example.com/${"a".repeat(2048)}`,
  ]) {
    assert.equal(openableUrl(value), null, JSON.stringify(value));
  }
});

test("every linked origin opens", () => {
  for (const site of linkedWebsites("https://accounts.example.com\nhttps://example.org:8443\nhttps://xn--bcher-kva.example")) {
    assert.ok(site.origin && openableUrl(site.origin), site.line);
  }
});
