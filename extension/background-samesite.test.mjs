// "same_site_logins" in the background worker: a password saved on another page of the site finds
// the account to update (with "Save as new" when it may be another account), and only hosts that
// list the feature get the new `sameSite` field.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("./background.js", import.meta.url), "utf8");

function area(data) {
  return {
    get: async (keys) => {
      const list = keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => key in data).map((key) => [key, structuredClone(data[key])]));
    },
    set: async (value) => Object.assign(data, structuredClone(value)),
  };
}

/** The worker with a fake browser; `host` answers native requests. Compact copy of background.test.mjs's harness. */
async function worker(host) {
  const data = {};
  const session = {};
  const requests = [];
  let listener;
  let uuid = 0;
  const ignore = { addListener() {} };
  const chrome = {
    storage: { local: area(data), session: area(session) },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async () => {}, openPopup: async () => {} },
    scripting: { executeScript: async () => [] },
    tabs: { sendMessage: async () => ({ status: "ok" }), query: async () => [], get: async (id) => ({ id, url: "https://accounts.example.com/login" }),
      onActivated: ignore, onUpdated: ignore, onRemoved: ignore },
    alarms: { create: async () => {}, onAlarm: ignore },
    runtime: {
      onMessage: { addListener: (callback) => { listener = callback; } },
      onStartup: ignore,
      sendNativeMessage: async (_host, request) => { requests.push(request); return host(request); },
    },
  };
  vm.runInNewContext(source, { chrome, URL, setTimeout: () => 0, crypto: { randomUUID: () => `id-${++uuid}` } });
  await new Promise(setImmediate);
  const send = (message, sender = {}) => new Promise((resolve) => { if (!listener(message, sender, resolve)) resolve({ status: "rejected" }); });
  return { data, requests, send };
}

const PAGE = "https://accounts.example.com";
const page = (url = `${PAGE}/login`, tab = 1) => ({ tab: { id: tab }, frameId: 0, url });
const FEATURES = ["status_no_origin", "login_title", "password_only", "multi_update", "same_site_logins"];
const elsewhere = { id: "www", title: "Example", username: "alice", selectionToken: "w".repeat(64), related: true, site: "example.com" };
const exact = { id: "own", title: "Accounts", username: "alice", selectionToken: "o".repeat(64) };

function host({ features = FEATURES, review = () => ({ status: "account_exists", credentials: [elsewhere] }), update = () => ({ status: "saved" }) } = {}) {
  return (request) => {
    if (request.action === "status") return features ? { status: "ok", features } : { status: "ok" };
    if (request.action === "seal_login") return { status: "sealed", sealedLogin: "protected-login" };
    if (request.action === "review_login") return review(request);
    if (request.action === "update_login") return update(request);
    if (request.action === "commit_login") return { status: "saved" };
    if (request.action === "query_credentials") return { status: "ok", credentials: [] };
    return { status: "ok" };
  };
}

const capture = (state) => state.send({ action: "capture_submitted_login", username: "alice", password: "new-secret" }, page());

test("a capture is checked against the account on another page of the site, and the card names that page", async () => {
  const state = await worker(host());
  const { prompt } = await capture(state);
  const review = state.requests.find((request) => request.action === "review_login");
  assert.equal(review.sameSite, true);
  assert.equal(prompt.kind, "update");
  assert.deepEqual(prompt.choices.map((choice) => ({ ...choice })), [{ id: "www", title: "Example", username: "alice", related: true, site: "example.com" }]);
  assert.equal(prompt.canSaveNew, true);
  assert.equal(prompt.keepsHistory, true);
  assert.equal(JSON.stringify(prompt).includes("w".repeat(64)), false, "tokens stay in the worker");

  const updated = await state.send({ action: "inline_approve", id: prompt.id, decision: "update" }, page());
  assert.equal(updated.status, "updated");
  const update = state.requests.find((request) => request.action === "update_login");
  assert.deepEqual({ id: update.credentialId, token: update.selectionToken, sameSite: update.sameSite }, { id: "www", token: "w".repeat(64), sameSite: undefined });
  assert.equal(state.requests.some((request) => request.action === "commit_login"), false, "no duplicate");
});

test("Save as new is offered only when every match is on another page, and saves through the exact commit", async () => {
  const state = await worker(host());
  const { prompt } = await capture(state);
  const saved = await state.send({ action: "inline_approve", id: prompt.id, decision: "save" }, page());
  assert.equal(saved.status, "saved");
  const commit = state.requests.find((request) => request.action === "commit_login");
  assert.equal(commit.origin, PAGE);
  assert.equal("sameSite" in commit, false);
  assert.equal(state.requests.some((request) => request.action === "update_login"), false);

  const mixed = await worker(host({ review: () => ({ status: "account_exists", credentials: [exact, elsewhere] }) }));
  const { prompt: both } = await capture(mixed);
  assert.equal(both.canSaveNew, false);
  assert.deepEqual([...both.choices.map((choice) => choice.site ?? null)], [null, "example.com"]);
  const refused = await mixed.send({ action: "inline_approve", id: both.id, decision: "save" }, page());
  assert.equal(refused.status, "error");
  assert.equal(mixed.requests.some((request) => request.action === "commit_login"), false);
});

test("an older host gets no sameSite field and no history line; odd site labels are dropped", async () => {
  const old = await worker(host({ features: ["multi_update"], review: () => ({ status: "account_exists", credentials: [exact] }) }));
  const { prompt } = await capture(old);
  assert.equal("sameSite" in old.requests.find((request) => request.action === "review_login"), false);
  assert.equal(prompt.keepsHistory, false);
  assert.equal(prompt.canSaveNew, false);

  const odd = await worker(host({ review: () => ({ status: "account_exists", credentials: [
    { ...elsewhere, site: "evil.test/<b>x</b>" }, { ...exact, related: "yes", site: "example.com" }] }) }));
  const { prompt: shown } = await capture(odd);
  assert.deepEqual(shown.choices.map((choice) => ({ ...choice })), [
    { id: "www", title: "Example", username: "alice", related: true, site: "" },
    { id: "own", title: "Accounts", username: "alice" }]);
});

test("an expired update is reviewed again with sameSite, never retried", async () => {
  let updates = 0;
  const state = await worker(host({ update: () => (++updates, { status: "selection_expired" }) }));
  const { prompt } = await capture(state);
  const result = await state.send({ action: "inline_approve", id: prompt.id, decision: "update" }, page());
  assert.equal(result.status, "review");
  assert.equal(updates, 1);
  assert.deepEqual([...state.requests.filter((request) => request.action === "review_login").map((request) => request.sameSite)], [true, true]);
});

test("the popup's pending list names the page, refreshes with sameSite, and can save a same-site match as new", async () => {
  const state = await worker(host());
  state.data.pendingLogins = [
    { id: "other", origin: PAGE, sealed: "s1", state: "review", approved: true, updateChoices: [elsewhere] },
    { id: "mine", origin: PAGE, sealed: "s2", state: "review", approved: true, updateChoices: [exact] },
  ];
  const status = await state.send({ action: "pending_status" });
  assert.deepEqual([...status.items.map((item) => item.canSaveNew)], [true, false]);
  assert.equal(status.items[0].choices[0].site, "example.com");
  assert.equal(JSON.stringify(status).includes("w".repeat(64)), false);

  assert.equal((await state.send({ action: "retry_pending", id: "other" })).status, "ok");
  assert.equal(state.requests.find((request) => request.action === "review_login").sameSite, true);

  assert.equal((await state.send({ action: "approve_pending", id: "mine" })).status, "error", "an account saved for this page is updated, not saved twice");
  assert.equal((await state.send({ action: "approve_pending", id: "other" })).status, "ok");
  const approved = state.data.pendingLogins.find((item) => item.id === "other");
  assert.equal(approved.state, undefined);
  assert.equal(approved.updateChoices, undefined, "the update tokens are dropped");
  const flushed = await state.send({ action: "flush_pending" });
  assert.equal(flushed.pending, 1);
  assert.equal(state.requests.filter((request) => request.action === "commit_login").length, 1);
  assert.deepEqual([...state.data.pendingLogins.map((item) => item.id)], ["mine"]);
});

test("a login saved from the popup is checked against other pages of the site before it is committed", async () => {
  const state = await worker(host());
  const queued = await state.send({ action: "queue_login", origin: PAGE, sealed: "sealed-in-popup" });
  assert.deepEqual({ status: queued.status, pending: queued.pending, review: queued.review }, { status: "review", pending: 1, review: 1 });
  assert.equal(state.requests.find((request) => request.action === "review_login").sameSite, true);
  assert.equal(state.requests.some((request) => request.action === "commit_login"), false);
  const status = await state.send({ action: "pending_status" });
  assert.equal(status.items[0].canSaveNew, true);

  const saved = await worker(host({ review: () => ({ status: "already_saved" }) }));
  assert.equal((await saved.send({ action: "queue_login", origin: PAGE, sealed: "sealed-in-popup" })).status, "already_saved");
  assert.equal(saved.data.pendingLogins, undefined, "nothing is queued");

  const fresh = await worker(host({ review: () => ({ status: "needs_save" }) }));
  assert.equal((await fresh.send({ action: "queue_login", origin: PAGE, sealed: "sealed-in-popup" })).status, "saved");

  const old = await worker(host({ features: ["multi_update"] }));
  assert.equal((await old.send({ action: "queue_login", origin: PAGE, sealed: "sealed-in-popup" })).status, "saved");
  assert.equal(old.requests.some((request) => request.action === "review_login"), false, "an older host gets the same calls as before");
});
