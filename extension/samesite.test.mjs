import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("./samesite.js", import.meta.url), "utf8"), context);
const S = context.NuvoriSameSite;

test("a site label is a host name with an optional port, lowercased; anything else is empty", () => {
  assert.equal(S.siteLabel("Accounts.Example.com"), "accounts.example.com");
  assert.equal(S.siteLabel("example.com:8443"), "example.com:8443");
  assert.equal(S.siteLabel("192.168.1.10"), "192.168.1.10");
  assert.equal(S.siteLabel("xn--bcher-kva.example"), "xn--bcher-kva.example");
  for (const odd of ["", "example", "example.com/path", "https://example.com", "evil.test <b>", "a‮b.com", "example.com.", 7, null, "a.".repeat(200) + "com"]) {
    assert.equal(S.siteLabel(odd), "", String(odd));
  }
});

test("the listing keeps labelled same-site choices with tokens, marks them, and caps the rows", () => {
  const rows = S.listing({ status: "ok", credentials: [
    { id: "a", title: "Mail", username: "alice", selectionToken: "t1", related: true, site: "mail.example.com", passkey: true, mostUsed: true, favorite: true },
    { id: "b", title: "Exact", username: "bob", selectionToken: "t2", site: "example.com" },
    { id: "c", title: "No label", username: "carol", selectionToken: "t3", related: true, site: "" },
    { id: "d", title: "No token", username: "dave", related: true, site: "id.example.com" },
    { id: "", title: "No id", selectionToken: "t5", related: true, site: "id.example.com" },
    { id: "f", title: 5, username: null, selectionToken: "t6", related: true, site: "ID.example.com", mostUsed: "yes" },
  ] });
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { id: "a", title: "Mail", username: "alice", site: "mail.example.com", passkey: true, mostUsed: true, favorite: true, selectionToken: "t1", sameSite: true },
    { id: "f", title: "", username: "", site: "id.example.com", passkey: false, mostUsed: false, favorite: false, selectionToken: "t6", sameSite: true },
  ]);
  const many = Array.from({ length: 40 }, (_, index) => ({ id: `id-${index}`, selectionToken: `t${index}`, related: true, site: "a.example.com" }));
  assert.equal(S.listing({ status: "ok", credentials: many }).length, S.MAX_ROWS);
  assert.equal(S.listing({ status: "locked" }), null);
  assert.equal(S.listing({ status: "ok" }), null);
  assert.equal(S.listing(undefined), null);
});

test("the status line says what the list is, or why there is none", () => {
  assert.match(S.statusText([{}]), /saved for the address shown/);
  assert.equal(S.statusText([]), "No logins are saved for other pages of this site.");
  assert.equal(S.statusText(null, { status: "locked" }), "Unlock Nuvori on Windows to see these logins.");
  assert.equal(S.statusText(null, { status: "desktop_unavailable" }), "Open Nuvori on Windows to see these logins.");
  assert.equal(S.statusText(null, { status: "invalid_request" }), "Could not list logins from other pages of this site.");
  assert.equal(S.statusText(null), "Could not list logins from other pages of this site.");
});
