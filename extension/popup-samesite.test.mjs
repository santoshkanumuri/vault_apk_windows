// "same_site_logins" in the popup: logins from other pages of this site are listed only after a
// click, labelled with the address each is saved for, filled with a token asked for on that click,
// and never copied. The pending list offers "Save as new" for a match found only on another page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("./popup.js", import.meta.url), "utf8");
const sameSiteSource = readFileSync(new URL("./samesite.js", import.meta.url), "utf8");

/** Compact copy of popup.test.mjs's fake element. */
class FakeElement {
  constructor(name) {
    this.name = name;
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.own = {};
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.value = "";
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener(type, callback) { this.own[type] = callback; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => { for (const child of node.children || []) { if (selector === "button" && child.tag === "button") found.push(child); walk(child); } };
    walk(this);
    return found;
  }
  allText() { return [this.textContent, ...this.children.map((child) => child.allText?.() ?? "")].join(" "); }
}

async function popup(hostReply, { features = ["same_site_logins"], pending = { pending: 0, items: [] }, messageReply = () => undefined, frames = [{ frameId: 0, result: { fillable: true } }] } = {}) {
  const requests = [];
  const messages = [];
  const injections = [];
  const elements = {};
  const element = (selector) => (elements[selector] ||= new FakeElement(selector));
  const tabs = ["site", "pending", "settings"].map((view) => { const tab = element(`[data-view=${view}]`); tab.dataset.view = view; return tab; });
  const context = vm.createContext({
    URL,
    Date,
    setTimeout: () => 0,
    clearTimeout() {},
    confirm: () => true,
    crypto: { randomUUID: () => "test-request" },
    navigator: { clipboard: { writeText: async () => {} } },
    document: {
      querySelector: element,
      querySelectorAll: (selector) => selector === "[data-view]" ? tabs : [],
      createElement: (tag) => { const node = new FakeElement(`<${tag}>`); node.tag = tag; return node; },
    },
    chrome: {
      tabs: { query: async () => [{ id: 1, url: "https://accounts.example.com/login" }] },
      runtime: {
        id: "abcdefghijklmnopabcdefghijklmnop",
        sendNativeMessage: async (_name, request) => { requests.push(request); return hostReply(request); },
        sendMessage: async (message) => {
          messages.push(message);
          return messageReply(message) ?? (message.action === "host_features" ? { features }
            : message.action === "pending_status" ? pending : { status: "ok", pending: 0, items: [] });
        },
      },
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener() {} },
      },
      scripting: { executeScript: async (injection) => { injections.push(injection); return injections.length % 2 === 1 ? frames : [{ result: { filled: true } }]; } },
    },
  });
  vm.runInContext(sameSiteSource, context);
  vm.runInContext(readFileSync(new URL("./browsersettings.js", import.meta.url), "utf8"), context);
  vm.runInContext(source, context);
  for (let turn = 0; turn < 5; turn++) await new Promise(setImmediate);
  return { context, elements, requests, messages, injections };
}

const buttons = (node) => {
  const found = [];
  const walk = (parent) => { for (const child of parent.children || []) { if (child.tag === "button") found.push(child); walk(child); } };
  walk(node);
  return found;
};
const named = (node, label) => buttons(node).find((button) => button.attributes["aria-label"] === label || button.textContent === label);
const settle = async () => { for (let turn = 0; turn < 5; turn++) await new Promise(setImmediate); };

const OTHER = { id: "www", title: "Example", username: "alice", related: true, site: "example.com" };
function host({ locked = false } = {}) {
  let token = 0;
  return (request) => {
    if (request.action === "query_credentials") {
      if (locked && request.sameSite) return { status: "locked" };
      return { status: "ok", credentials: request.sameSite ? [{ ...OTHER, selectionToken: `token-${++token}` }] : [] };
    }
    if (request.action === "fill_credential") {
      return request.selectionToken === `token-${token}` ? { status: "ok", credential: { id: "www", username: "alice", password: "secret" } } : { status: "selection_expired" };
    }
    return { status: "ok" };
  };
}

test("logins from other pages of this site are listed only after a click, labelled, and filled with a fresh token", async () => {
  const state = await popup(host());
  const section = state.elements["#same-site-section"];
  assert.equal(section.hidden, false);
  assert.equal(state.requests.some((request) => request.sameSite), false, "nothing is listed before the click");
  assert.equal(state.elements["#choices"].children.length, 0, "the page's own list never has them");

  await state.elements["#same-site-show"].own.click();
  const listed = state.requests.filter((request) => request.sameSite === true);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].action, "query_credentials");
  assert.equal(listed[0].origin, "https://accounts.example.com");
  const rows = state.elements["#same-site"].children;
  assert.equal(rows.length, 1);
  assert.match(rows[0].allText(), /alice · example\.com/);
  assert.equal(named(rows[0], "Copy password"), undefined, "never copied");
  assert.ok(named(rows[0], "Copy username"));
  assert.equal(state.elements["#same-site-results"].hidden, false);
  assert.equal(state.elements["#same-site-show"].attributes["aria-expanded"], "true");
  assert.match(state.elements["#same-site-status"].textContent, /saved for the address shown/);

  // Two fills: each asks for a token on its click, so the first one's spent token is never reused.
  for (const round of [1, 2]) {
    await named(rows[0], "Fill").own.click();
    await settle();
    const fill = state.requests.filter((request) => request.action === "fill_credential").at(-1);
    assert.equal(fill.selectionToken, `token-${round + 1}`);
    assert.match(state.elements["#message"].textContent, /Filled the selected account/);
  }
  assert.equal(state.injections.filter((injection) => injection.args[0]?.password === "secret").length, 2);

  await state.elements["#same-site-show"].own.click();
  assert.equal(state.elements["#same-site"].children.length, 0);
  assert.equal(state.elements["#same-site-results"].hidden, true);
  assert.equal(state.elements["#same-site-show"].attributes["aria-expanded"], "false");
});

test("an app without the feature shows no section; a locked vault says so", async () => {
  const old = await popup(host(), { features: [] });
  assert.equal(old.elements["#same-site-section"].hidden, true);

  const locked = await popup(host({ locked: true }));
  await locked.elements["#same-site-show"].own.click();
  assert.equal(locked.elements["#same-site"].children.length, 0);
  assert.equal(locked.elements["#same-site-results"].hidden, true);
  assert.equal(locked.elements["#same-site-status"].textContent, "Unlock Nuvori on Windows to see these logins.");
  assert.equal(locked.elements["#same-site-show"].attributes["aria-expanded"], "false");
});

test("a pending update found only on another page names it and offers Save as new", async () => {
  const item = { id: "p1", origin: "https://accounts.example.com", state: "review", username: "alice", canUpdate: true, canSaveNew: true,
    choices: [{ id: "www", title: "Example", username: "alice", related: true, site: "example.com" }] };
  const state = await popup(host(), {
    pending: { pending: 1, review: 1, items: [item] },
    messageReply: (message) => message.action === "flush_pending" ? { status: "saved", pending: 0 } : undefined,
  });
  const row = state.elements["#pending"].children[0];
  assert.match(row.allText(), /A different password is saved for alice on example\.com/);
  await named(row, "Save as new").own.click();
  await settle();
  assert.deepEqual(state.messages.filter((message) => ["approve_pending", "flush_pending"].includes(message.action)).map((message) => message.action),
    ["approve_pending", "flush_pending"]);
  assert.equal(state.elements["#message"].textContent, "Login saved.");

  const mine = await popup(host(), { pending: { pending: 1, review: 1, items: [{ ...item, canSaveNew: false, choices: [{ id: "own", title: "Accounts", username: "alice" }] }] } });
  assert.equal(named(mine.elements["#pending"].children[0], "Save as new"), undefined);
});
