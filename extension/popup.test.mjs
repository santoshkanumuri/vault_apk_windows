import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const source = readFileSync(fileURLToPath(new URL("./popup.js", import.meta.url)), "utf8");
const searchSource = readFileSync(fileURLToPath(new URL("./loginsearch.js", import.meta.url)), "utf8");
const connectSource = readFileSync(fileURLToPath(new URL("./connect.js", import.meta.url)), "utf8");
const avatarSource = readFileSync(fileURLToPath(new URL("./avatar.js", import.meta.url)), "utf8");

class FakeElement {
  constructor(name, events) {
    this.name = name;
    this.events = events;
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.type = "";
    this.checked = false;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener(type, callback) { this.events[`${this.name}:${type}`] = callback; (this.own ||= {})[type] = callback; }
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

async function popup(frameResults, hostReply, url = "https://www.seedr.cc/", { local = {}, session = {}, messageReply = () => undefined, chromeExtra = {}, navigatorExtra = {}, search = false, platform, avatars = false } = {}) {
  const timers = [];
  const events = {};
  const requests = [];
  const injections = [];
  const messages = [];
  const clipboard = [];
  const elements = {};
  const element = (selector) => (elements[selector] ||= new FakeElement(selector, events));
  element("#review-password").type = "password";
  const tabs = ["site", "pending", "settings"].map((view) => { const tab = element(`[data-view=${view}]`); tab.dataset.view = view; return tab; });
  const context = vm.createContext({
    URL,
    Date,
    atob,
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
    clearTimeout() {},
    confirm: () => true,
    crypto: { randomUUID: () => "test-request" },
    navigator: { clipboard: { writeText: async (text) => { clipboard.push(text); } }, ...navigatorExtra },
    document: {
      querySelector: element,
      querySelectorAll: (selector) => selector === "[data-view]" ? tabs : [],
      createElement: (tag) => { const node = new FakeElement(`<${tag}>`, {}); node.tag = tag; return node; },
    },
    chrome: {
      tabs: { query: async () => [{ id: 1, url }] },
      runtime: {
        id: "abcdefghijklmnopabcdefghijklmnop",
        ...(platform ? { getPlatformInfo: async () => ({ os: platform }) } : {}),
        sendNativeMessage: async (_name, request) => {
          requests.push(request);
          return hostReply(request, requests.length);
        },
        sendMessage: async (message) => { messages.push(message); return messageReply(message) ?? { pending: 0, items: [] }; },
      },
      storage: {
        local: { get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in local).map((key) => [key, local[key]])), set: async (value) => Object.assign(local, value) },
        session: { get: async (key) => ({ [key]: session[key] }), set: async (value) => Object.assign(session, value) },
        onChanged: { addListener() {} },
      },
      ...chromeExtra,
      scripting: { executeScript: async (injection) => {
        injections.push(injection);
        return injections.length === 1 ? frameResults : [{ result: { filled: true } }];
      } },
    },
  });
  if (search) vm.runInContext(searchSource, context);
  if (avatars) vm.runInContext(avatarSource, context);
  vm.runInContext(connectSource, context);
  vm.runInContext(readFileSync(new URL("./browsersettings.js", import.meta.url), "utf8"), context);
  vm.runInContext(source, context);
  await new Promise(setImmediate);
  return { context, elements, requests, injections, timers, events, messages, clipboard, local, session };
}

const button = (row, label) => {
  const found = [];
  const walk = (node) => { for (const child of node.children || []) { if (child.tag === "button") found.push(child); walk(child); } };
  walk(row);
  return found.find((node) => node.attributes["aria-label"] === label || node.textContent === label);
};

test("an expired selection refreshes only the chosen account and fills one frame", async () => {
  const state = await popup(
    [{ frameId: 2, documentId: "login-document", result: { fillable: true } },
      { frameId: 3, result: { filled: false } }],
    (request, number) => number === 1 ? { status: "ok", credentials: [] }
      : number === 2 ? { status: "selection_expired" }
      : number === 3 ? { status: "ok", credentials: [
        { id: "chosen", selectionToken: "fresh" }, { id: "other", selectionToken: "unused" },
      ] } : { status: "ok", credential: { id: "chosen", username: "alice", password: "secret" } },
  );
  await state.context.fillSelected({ id: "chosen", selectionToken: "expired" });
  assert.deepEqual(state.requests.map((request) => request.action),
    ["query_credentials", "fill_credential", "query_credentials", "fill_credential"]);
  assert.equal(state.requests[3].credentialId, "chosen");
  assert.equal(state.requests[3].selectionToken, "fresh");
  assert.equal(state.injections[1].target.tabId, 1);
  assert.equal(state.injections[1].target.documentIds[0], "login-document");
  assert.equal(state.injections[1].target.documentIds.length, 1);
  assert.equal(state.injections[0].args[0], null);
  assert.equal(state.injections[1].args[0].password, "secret");
  assert.match(state.elements["#message"].textContent, /Filled the selected account/);
});

test("no visible form does not request a password", async () => {
  const state = await popup([{ frameId: 0, result: { filled: false } }],
    () => ({ status: "ok", credentials: [] }));
  await state.context.fillSelected({ id: "chosen", selectionToken: "token" });
  assert.deepEqual(state.requests.map((request) => request.action), ["query_credentials"]);
  assert.match(state.elements["#message"].textContent, /No supported sign-in form/);
});

test("a login iframe is usable only when it is in front", async () => {
  const state = await popup([], () => ({ status: "ok" }));
  const top = {};
  top.top = top;
  const frame = {
    ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: "visible" }) }, elementFromPoint: () => frame },
    getBoundingClientRect: () => ({ x: 10, y: 10, width: 200, height: 100 }),
  };
  const password = {
    type: "password", disabled: false, readOnly: false,
    getBoundingClientRect: () => ({ x: 20, y: 20, width: 100, height: 30 }),
    getRootNode: () => ({ elementFromPoint: () => password }),
  };
  state.context.window = { top, parent: top, frameElement: frame };
  state.context.location = { origin: "https://www.seedr.cc" };
  state.context.getComputedStyle = () => ({ display: "block", visibility: "visible" });
  state.context.document.querySelectorAll = (selector) => selector === "input" ? [password] : [];
  assert.equal(state.context.fillLoginForm(null, "https://www.seedr.cc").fillable, true);
  frame.ownerDocument.elementFromPoint = () => ({ id: "covering-dialog" });
  assert.equal(state.context.fillLoginForm(null, "https://www.seedr.cc").fillable, undefined);
});

test("a locked vault retries queries after unlock without automatically filling", async () => {
  let locked = true;
  const state = await popup([], () => locked ? { status: "locked" } : { status: "ok", credentials: [] });
  assert.equal(state.elements["#connection"].dataset.state, "locked");
  assert.equal(state.elements["#connection-text"].textContent, "Locked");
  assert.equal(state.timers[0].delay, 2000);
  locked = false;
  await state.timers[0].callback();
  assert.equal(state.elements["#connection"].dataset.state, "ready");
  assert.equal(state.elements["#connection-text"].textContent, "Connected · Unlocked");
  assert.deepEqual(state.requests.map(request => request.action), ["query_credentials", "query_credentials"]);
  assert.equal(state.injections.length, 0);
  assert.equal(state.elements["#accounts-empty"].hidden, false);
});

test("missing native host gives setup guidance and bounded retry delays", async () => {
  const state = await popup([], () => { throw new Error("Specified native messaging host not found."); });
  assert.equal(state.elements["#connection"].dataset.state, "offline");
  assert.equal(state.elements["#connection-text"].textContent, "Not connected");
  assert.equal(state.elements["#setup"].hidden, false);
  assert.equal(state.elements["#setup-title"].textContent, "Get Nuvori for Windows");
  assert.match(state.elements["#setup-lead"].textContent, /can't find Nuvori for Windows/);
  assert.equal(state.elements["#setup-store"].hidden, false, "the Microsoft Store link shows");
  assert.equal(state.elements["#unlock-app"].hidden, true, "nothing to unlock without a host");
  assert.match(state.elements["#message"].textContent, /isn't connected to this browser/);
  for (let index = 0; index < 5; index++) await state.timers[index].callback();
  assert.deepEqual(state.timers.map(timer => timer.delay), [2000, 4000, 8000, 15000, 15000, 15000]);
  const logged = state.messages.filter((entry) => entry.action === "log_event");
  assert.ok(logged.length > 0);
  assert.equal(logged[0].event.status, "host_missing");
});

test("capture starts hidden and cancel clears both the password and capture", async () => {
  const state = await popup([{ result: { username: "synthetic-user", password: "synthetic-password" } }], () => ({ status: "ok", credentials: [] }));
  await state.events["#capture:click"]();
  assert.equal(state.elements["#review-password"].type, "password");
  assert.equal(state.elements["#review-password"].value, "synthetic-password");
  state.events["#show-password:click"]();
  assert.equal(state.elements["#review-password"].type, "text");
  assert.equal(state.elements["#show-password"].attributes["aria-pressed"], "true");
  state.events["#cancel-save:click"]();
  assert.equal(state.elements["#review-password"].value, "");
  assert.equal(state.elements["#review-password"].type, "password");
  assert.equal(state.elements["#save-review"].hidden, true);
  await state.events["#save:click"]();
  assert.deepEqual(state.requests.map(request => request.action), ["query_credentials"]);
});

test("HTTP pages disable capture and never request credentials, but still show the connection", async () => {
  const state = await popup([], () => { throw new Error("Must not call the host"); }, "http://example.com/",
    { messageReply: (message) => message.action === "connection_status" ? { status: "locked", features: [] } : undefined });
  assert.equal(state.elements["#capture"].disabled, true);
  assert.equal(state.elements["#find"].disabled, true);
  assert.equal(state.requests.length, 0, "the background pings status; the popup asks for nothing");
  assert.ok(state.messages.some((message) => message.action === "connection_status"));
  assert.equal(state.elements["#connection"].dataset.state, "locked");
  assert.equal(state.elements["#site"].textContent, "Not a secure site");
});

test("Test connection reports a missing host with setup steps", async () => {
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { messageReply: (message) => message.action === "connection_status" ? { status: "host_missing", hostError: "missing", features: [] } : undefined });
  assert.equal(state.elements["#setup"].hidden, true, "connected at first");
  await state.events["#test-connection:click"]();
  assert.equal(state.elements["#connection"].dataset.state, "offline");
  assert.equal(state.elements["#setup"].hidden, false);
  assert.equal(state.elements["#setup-title"].textContent, "Get Nuvori for Windows");
  assert.match(state.elements["#setup-lead"].textContent, /Microsoft Store/);
});

// --- Setup notice (connect.js): no developer script, the same states as the welcome page ---------

test("setup: each way the connection fails gets its own next step", async () => {
  const cases = [
    // A host that doesn't list this extension (an older Nuvori in Chrome).
    [() => { throw new Error("Access to the specified native messaging host is forbidden."); }, "Update Nuvori for Windows", { store: false, unlock: true }],
    // Firefox's word for a missing host.
    [() => { throw new Error("No such native application com.nuvori.desktop"); }, "Get Nuvori for Windows", { store: false, unlock: true }],
    // The host started but didn't answer.
    [() => { throw new Error("Native host has exited."); }, "Nuvori for Windows isn't answering", { store: false, unlock: false }],
    // The host answered: Nuvori isn't running.
    [() => ({ status: "desktop_unavailable" }), "Start Nuvori for Windows", { store: true, unlock: false }],
  ];
  for (const [reply, title, hidden] of cases) {
    const state = await popup([], reply);
    assert.equal(state.elements["#setup"].hidden, false, title);
    assert.equal(state.elements["#setup-title"].textContent, title);
    assert.equal(state.elements["#setup-store"].hidden, hidden.store, `${title}: store link`);
    assert.equal(state.elements["#unlock-app"].hidden, hidden.unlock, `${title}: unlock button`);
    assert.doesNotMatch(state.elements["#setup-lead"].textContent, /register|native host|ps1/i);
  }
});

test("setup: Firefox's missing host is logged as host_missing", async () => {
  const state = await popup([], () => { throw new Error("No such native application com.nuvori.desktop"); });
  const logged = state.messages.filter((entry) => entry.action === "log_event");
  assert.equal(logged[0].event.status, "host_missing");
});

test("setup: off Windows the notice says Nuvori for Windows is needed, with no store link", async () => {
  const state = await popup([], () => { throw new Error("Specified native messaging host not found."); }, "https://www.seedr.cc/", { platform: "mac" });
  await new Promise(setImmediate);
  assert.equal(state.elements["#setup"].hidden, false);
  assert.equal(state.elements["#setup-title"].textContent, "Windows only for now");
  assert.match(state.elements["#setup-lead"].textContent, /Nuvori for Windows/);
  assert.equal(state.elements["#setup-store"].hidden, true);
  assert.equal(state.elements["#unlock-app"].hidden, true);
});

test("setup: a connected or locked vault on any platform hides the notice", async () => {
  for (const [platform, status, chip] of [["win", "ok", "ready"], ["linux", "ok", "ready"], ["win", "locked", "locked"]]) {
    const state = await popup([], () => ({ status, credentials: [] }), "https://www.seedr.cc/", { platform });
    await new Promise(setImmediate);
    assert.equal(state.elements["#connection"].dataset.state, chip);
    assert.equal(state.elements["#setup"].hidden, true, `${platform} ${status}`);
  }
});

test("setup: the popup tells the background what it saw, once per change, for the toolbar icon", async () => {
  let fail = true;
  const state = await popup([], () => { if (fail) throw new Error("Specified native messaging host not found."); return { status: "ok", credentials: [] }; });
  await state.timers[0].callback();
  fail = false;
  await state.timers[1].callback();
  const seen = state.messages.filter((message) => message.action === "connection_seen").map((message) => message.status);
  assert.deepEqual(seen, ["host_missing", "ok"]);
});

test("setup: popup.html has no developer script step, and links to the welcome page and the Store", () => {
  const html = readFileSync(fileURLToPath(new URL("./popup.html", import.meta.url)), "utf8");
  assert.doesNotMatch(html, /register-native-host|ExtensionId|ext-id/);
  assert.match(html, /<a id="setup-help"[^>]* href="welcome\.html" target="_blank"/);
  const store = html.match(/<a id="setup-store"[^>]* href="([^"]+)"/)[1];
  const readme = readFileSync(fileURLToPath(new URL("../README.md", import.meta.url)), "utf8");
  assert.ok(readme.includes(`[Microsoft Store](${store})`), "the same Store link as the README");
  assert.ok(html.indexOf('<script src="connect.js">') < html.indexOf('<script src="popup.js">'));
});

const ALL = ["status_no_origin", "login_title", "password_only", "multi_update"];

test("the manual save sends a name and allows no username only when the host supports it", async () => {
  for (const features of [[], ALL]) {
    const state = await popup([{ result: { username: "", password: "synthetic-password" } }],
      (request) => request.action === "seal_login" ? { status: "sealed", sealedLogin: "sealed" } : { status: "ok", credentials: [] },
      "https://www.seedr.cc/", { messageReply: (message) => message.action === "host_features" ? { features } : message.action === "queue_login" ? { status: "saved" } : undefined });
    await state.events["#capture:click"]();
    assert.equal(state.injections[0].args[1], features.includes("password_only"));
    assert.equal(state.elements["#save-name-row"].hidden, !features.includes("login_title"));
    assert.equal(state.elements["#save-name"].value, "seedr.cc");
    state.elements["#save-name"].value = "Seedr\tmedia";
    await state.events["#save:click"]();
    const seal = state.requests.find((request) => request.action === "seal_login");
    if (features.length) {
      assert.equal(seal.title, "Seedr media");
      assert.equal(seal.username, "");
      assert.match(state.elements["#save-summary"].textContent, /no username/);
    } else {
      assert.equal("title" in seal, false, "older hosts never see a title");
    }
  }
});

test("several saved accounts: the Pending view needs a pick before Update", async () => {
  const items = [{ id: "multi", origin: "https://example.com", state: "review", canUpdate: true,
    choices: [{ id: "a", title: "Personal", username: "u" }, { id: "b", title: "Work", username: "u" }] }];
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { messageReply: (message) => message.action === "pending_status" ? { pending: 1, items } : message.action === "update_pending" ? { status: "saved" } : undefined });
  const [row] = state.elements["#pending"].children;
  const picker = row.children.find((child) => child.className === "choice-list");
  assert.equal(picker.children.length, 2);
  assert.match(picker.children[1].allText(), /Work/);
  const update = row.children.find((child) => child.className === "actions").children.find((child) => child.textContent === "Update");
  assert.equal(update.disabled, true);
  await update.own.click();
  assert.equal(state.messages.some((message) => message.action === "update_pending"), false);
  const radio = picker.children[1].children[0];
  radio.checked = true;
  radio.own.change();
  assert.equal(update.disabled, false);
  await update.own.click();
  const sent = state.messages.find((message) => message.action === "update_pending");
  assert.equal(sent.credentialId, "b");
  assert.equal(JSON.stringify(sent).includes("selectionToken"), false);
});

test("a strong password kept from a sign-up form waits in Pending until Save or Discard", async () => {
  const items = [{ id: "made", origin: "https://example.com", state: "generated", createdAt: Date.now(), choices: [], canUpdate: false }];
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { messageReply: (message) => message.action === "pending_status" ? { pending: 1, review: 0, items } : message.action === "flush_pending" ? { status: "saved" } : { status: "ok" } });
  const [row] = state.elements["#pending"].children;
  assert.match(row.allText(), /A strong password Nuvori filled here\. If you used it, choose Save to keep it as a login\./);
  assert.equal(state.elements["#retry-pending"].hidden, true, "nothing to retry: it waits for the user");
  const save = row.children.find((child) => child.className === "actions").children.find((child) => child.textContent === "Save");
  await save.own.click();
  const asked = state.messages.filter((message) => ["approve_pending", "flush_pending"].includes(message.action)).map((message) => message.action);
  assert.deepEqual(asked.slice(-2), ["approve_pending", "flush_pending"]);
  assert.equal(state.messages.find((message) => message.action === "approve_pending").id, "made");
});

test("account rows offer Fill and copy actions; copying a password uses a one-use release", async () => {
  const state = await popup([], (request) => request.action === "query_credentials"
    ? { status: "ok", credentials: [{ id: "a", title: "Work", username: "alice", selectionToken: "token-1" }] }
    : { status: "ok", credential: { id: "a", username: "alice", password: "synthetic-secret" } });
  const [row] = state.elements["#choices"].children;
  assert.match(row.allText(), /Work/);
  assert.match(row.allText(), /alice/);
  assert.ok(button(row, "Fill"));
  await button(row, "Copy username").own.click();
  assert.deepEqual(state.clipboard, ["alice"]);
  await button(row, "Copy password").own.click();
  assert.deepEqual(state.clipboard, ["alice", "synthetic-secret"]);
  const fill = state.requests.find((request) => request.action === "fill_credential");
  assert.equal(fill.selectionToken, "token-1");
  assert.equal(fill.origin, "https://www.seedr.cc");
  assert.ok(state.messages.some((entry) => entry.action === "clipboard_clear_later"));
  // An app without "copy_secret": the browser's copy can land in clipboard history, and the popup says so.
  assert.equal(state.elements["#message"].textContent, "Password copied. It may appear in Windows clipboard history.");
  assert.equal(JSON.stringify(state.messages).includes("synthetic-secret"), false, "the password never reaches extension messages");
  assert.equal(JSON.stringify(state.messages.filter((entry) => entry.action === "log_event")).includes("alice"), false);
});

test("Most used: the login the app marks shows a flame named Most used after its title, and only a true value counts", async () => {
  const state = await popup([], (request) => request.action === "query_credentials"
    ? { status: "ok", credentials: [
      { id: "a", title: "Work", username: "alice", selectionToken: "token-1", mostUsed: true },
      { id: "b", title: "Home", username: "bob", selectionToken: "token-2", mostUsed: "yes" },
      { id: "c", title: "Old app", username: "carol", selectionToken: "token-3" }] }
    : { status: "ok" });
  const marksOf = (row) => {
    const found = [];
    const walk = (node) => { for (const child of node.children || []) { if (child.attributes?.role === "img") found.push(child); walk(child); } };
    walk(row);
    return found;
  };
  const [work, home, old] = state.elements["#choices"].children;
  const [mark] = marksOf(work);
  assert.equal(mark.attributes["aria-label"], "Most used");
  assert.equal(mark.className, "most-used");
  assert.equal(mark.title, "One of the logins you use most");
  assert.match(work.allText(), /Work/);
  assert.equal(marksOf(home).length, 0);
  assert.equal(marksOf(old).length, 0);
});

test("passkey_mark: a login with a passkey shows a fingerprint named Passkey saved after the star and before the flame, not the word Passkey", async () => {
  const state = await popup([], (request) => request.action === "query_credentials"
    ? { status: "ok", credentials: [
      { id: "a", title: "Work", username: "alice", selectionToken: "token-1", passkey: true, mostUsed: true, favorite: true },
      { id: "b", title: "Home", username: "bob", selectionToken: "token-2", passkey: true },
      { id: "c", title: "Old app", username: "carol", selectionToken: "token-3", passkey: "yes", favorite: "yes" }] }
    : { status: "ok" });
  const marksOf = (row) => {
    const found = [];
    const walk = (node) => { for (const child of node.children || []) { if (child.attributes?.role === "img") found.push(child); walk(child); } };
    walk(row);
    return found;
  };
  const [work, home, old] = state.elements["#choices"].children;
  // The Windows app's order: title, star, passkey, flame.
  assert.deepEqual(marksOf(work).map((mark) => [mark.className, mark.attributes["aria-label"]]),
    [["favorite-mark", "Favorite"], ["passkey-mark", "Passkey saved"], ["most-used", "Most used"]]);
  assert.deepEqual(marksOf(home).map((mark) => mark.className), ["passkey-mark"]);
  assert.equal(marksOf(old).length, 0, "only a true value counts");
  for (const row of [work, home, old]) assert.doesNotMatch(row.allText(), /Passkey/);
});

const LOGO = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");
const avatarOf = (row) => row.children[0];

test("logos: this site's rows show the logo the app sent, else the tinted letter the apps draw", async () => {
  let icon = LOGO;
  const state = await popup([{ frameId: 0, documentId: "doc", result: { fillable: true } }], (request) => request.action === "query_credentials"
    ? { status: "ok", icon, credentials: [{ id: "a", title: "GitHub", username: "octocat", selectionToken: "token-1" }] }
    : { status: "ok", credential: { id: "a", username: "octocat", password: "synthetic-secret" } }, "https://www.seedr.cc/", { avatars: true });
  let [row] = state.elements["#choices"].children;
  let avatar = avatarOf(row);
  assert.equal(avatar.className, "avatar avatar-site");
  assert.equal(avatar.attributes["aria-hidden"], "true");
  assert.equal(avatar.children[0].tag, "img");
  assert.equal(avatar.children[0].src, `data:image/png;base64,${LOGO}`);
  assert.equal(avatar.children[0].alt, "");
  // A logo that fails to decode turns back into the letter.
  avatar.children[0].own.error();
  assert.match(avatar.className, /^avatar tint-[0-5]$/);
  assert.equal(avatar.textContent, "G");
  // The Fill button of this site's rows fills that login.
  await button(row, "Fill").own.click();
  assert.equal(state.requests.find((request) => request.action === "fill_credential")?.selectionToken, "token-1");

  // "Website icons" off, Nuvori locked or an older app: no icon, so the letter in the login's own tint.
  for (const value of [undefined, "data:image/png;base64,abc", 7]) {
    icon = value;
    await state.events["#find:click"]();
    [row] = state.elements["#choices"].children;
    avatar = avatarOf(row);
    assert.equal(avatar.className, `avatar tint-${state.context.NuvoriAvatar.tintIndex("GitHub")}`);
    assert.equal(avatar.textContent, "G");
  }
});

test("logos: search results show the icon of each login's own saved site, and letters where none came", async () => {
  const state = await searchPopup({ avatars: true, icons: { "bank.test": LOGO, "mail.example.com": "not an icon" } });
  await state.type("alice");
  const rows = state.elements["#search-results"].children;
  const byTitle = (title) => rows.find((row) => row.allText().includes(title));
  assert.equal(avatarOf(byTitle("My Bank")).children[0].src, `data:image/png;base64,${LOGO}`);
  assert.equal(avatarOf(byTitle("Example Mail")).textContent, "E");
  assert.equal(avatarOf(byTitle("Seedr")).textContent, "S");
});

test("Most used: search results keep the mark from the app's listing", async () => {
  const state = await searchPopup({ listing: LISTING.map((item) => item.id === "bank" ? { ...item, mostUsed: true } : item) });
  await state.type("alice");
  const rows = state.elements["#search-results"].children;
  const marked = rows.filter((row) => JSON.stringify(row, (key, value) => key === "events" || key === "own" ? undefined : value).includes('"aria-label":"Most used"'));
  assert.equal(marked.length, 1);
  assert.match(marked[0].allText(), /My Bank/);
});

// "copy_secret": Nuvori for Windows copies the password itself, out of clipboard history.
async function copyPopup(copyReply, { features = ["copy_secret"] } = {}) {
  let listings = 0;
  return popup([], (request) => {
    if (request.action === "query_credentials") return { status: "ok", credentials: [{ id: "a", title: "Work", username: "alice", selectionToken: `token-${++listings}` }] };
    if (request.action === "copy_secret") return copyReply(request);
    if (request.action === "fill_credential") return { status: "ok", credential: { id: "a", username: "alice", password: "synthetic-secret" } };
    return { status: "ok" };
  }, "https://www.seedr.cc/", { messageReply: (message) => message.action === "host_features" ? { status: "ok", features } : undefined });
}

test("copy_secret: Nuvori copies the password, and it never reaches the extension", async () => {
  const state = await copyPopup(() => ({ status: "ok", message: "" }));
  const [row] = state.elements["#choices"].children;
  await button(row, "Copy password").own.click();
  const copy = state.requests.find((request) => request.action === "copy_secret");
  assert.deepEqual([copy.credentialId, copy.selectionToken, copy.origin, copy.kind, copy.password], ["a", "token-1", "https://www.seedr.cc", undefined, undefined]);
  assert.equal(state.requests.some((request) => request.action === "fill_credential"), false, "no password is released to the browser");
  assert.deepEqual(state.clipboard, [], "the browser's clipboard is never used");
  assert.equal(state.messages.some((entry) => entry.action === "clipboard_clear_later"), false, "Nuvori clears its own copy; no blind overwrite");
  assert.equal(state.elements["#message"].textContent, "Password copied.");
  // Copy username stays a plain browser copy.
  await button(row, "Copy username").own.click();
  assert.deepEqual(state.clipboard, ["alice"]);
});

test("copy_secret: an expired choice is refreshed once from its own listing", async () => {
  const state = await copyPopup((request) => request.selectionToken === "token-1" ? { status: "selection_expired" } : { status: "ok" });
  await button(state.elements["#choices"].children[0], "Copy password").own.click();
  const copies = state.requests.filter((request) => request.action === "copy_secret");
  assert.deepEqual(copies.map((request) => request.selectionToken), ["token-1", "token-2"]);
  assert.equal(state.elements["#message"].textContent, "Password copied.");
  assert.deepEqual(state.clipboard, []);
});

test("copy_secret: an older host falls back to the browser's copy, with the history note", async () => {
  const state = await copyPopup(() => ({ status: "invalid_request", message: "Malformed JSON request." }));
  const [row] = state.elements["#choices"].children;
  await button(row, "Copy password").own.click();
  const fill = state.requests.find((request) => request.action === "fill_credential");
  assert.equal(fill.selectionToken, "token-1", "the refused request left the token unused");
  assert.deepEqual(state.clipboard, ["synthetic-secret"]);
  assert.ok(state.messages.some((entry) => entry.action === "clipboard_clear_later"));
  assert.equal(state.elements["#message"].textContent, "Password copied. It may appear in Windows clipboard history.");
  // The rest of this popup copies in the browser without asking again.
  await button(row, "Copy password").own.click();
  assert.equal(state.requests.filter((request) => request.action === "copy_secret").length, 1);
});

test("copy_secret: a busy clipboard or a locked vault says so and never copies in the browser", async () => {
  const busy = await copyPopup(() => ({ status: "copy_failed", message: "The clipboard is busy. Try again." }));
  await button(busy.elements["#choices"].children[0], "Copy password").own.click();
  assert.equal(busy.elements["#message"].textContent, "The clipboard is busy. Try again.");
  assert.deepEqual(busy.clipboard, []);
  assert.equal(busy.requests.some((request) => request.action === "fill_credential"), false);
  assert.equal(busy.elements["#connection"].dataset.state, "ready");

  const locked = await copyPopup(() => ({ status: "locked", message: "Unlock Nuvori for Windows to use browser filling." }));
  await button(locked.elements["#choices"].children[0], "Copy password").own.click();
  assert.equal(locked.elements["#message"].textContent, "Unlock Nuvori for Windows to use browser filling.");
  assert.deepEqual(locked.clipboard, []);
  assert.equal(locked.elements["#connection"].dataset.state, "locked");
});

// Like the native host: an empty token is refused (as for a fill), and each token works once.
function strictHost({ copy = () => ({ status: "ok", message: "" }) } = {}) {
  let listings = 0;
  const used = new Set();
  return (request) => {
    if (["copy_secret", "fill_credential"].includes(request.action)) {
      if (!request.selectionToken) return { status: "invalid_request", requestId: request.requestId, message: "The browser request is incomplete." };
      if (used.has(request.selectionToken)) return { status: "selection_expired", requestId: request.requestId };
      used.add(request.selectionToken);
    }
    if (request.action === "query_credentials") {
      listings++;
      return { status: "ok", credentials: [{ id: "a", title: "Work", username: "alice", selectionToken: `a-${listings}` }, { id: "b", title: "Home", username: "bob", selectionToken: `b-${listings}` }] };
    }
    if (request.action === "copy_secret") return copy(request);
    if (request.action === "fill_credential") return { status: "ok", credential: { id: request.credentialId, username: "x", password: "synthetic-secret" } };
    return { status: "ok" };
  };
}

test("copy_secret: copying the same row twice asks for a fresh token and never moves to the browser's clipboard", async () => {
  const state = await popup([], strictHost(), "https://www.seedr.cc/", { messageReply: (message) => message.action === "host_features" ? { status: "ok", features: ["copy_secret"] } : undefined });
  const [rowA, rowB] = state.elements["#choices"].children;
  await button(rowA, "Copy password").own.click();
  await button(rowA, "Copy password").own.click();
  assert.equal(state.elements["#message"].textContent, "Password copied.");
  await button(rowB, "Copy password").own.click();
  assert.equal(state.elements["#message"].textContent, "Password copied.");
  const copies = state.requests.filter((request) => request.action === "copy_secret").map((request) => [request.credentialId, request.selectionToken]);
  assert.deepEqual(copies, [["a", "a-1"], ["a", "a-2"], ["b", "b-1"]]);
  assert.equal(state.requests.some((request) => request.action === "fill_credential"), false);
  assert.deepEqual(state.clipboard, [], "no password goes through the browser's clipboard while Nuvori offers copy_secret");
});

test("copy_secret: after 'The clipboard is busy', trying again copies in Nuvori with a fresh token", async () => {
  let copies = 0;
  const state = await popup([], strictHost({ copy: () => ++copies === 1 ? { status: "copy_failed", message: "The clipboard is busy. Try again." } : { status: "ok", message: "" } }),
    "https://www.seedr.cc/", { messageReply: (message) => message.action === "host_features" ? { status: "ok", features: ["copy_secret"] } : undefined });
  const [row] = state.elements["#choices"].children;
  await button(row, "Copy password").own.click();
  assert.equal(state.elements["#message"].textContent, "The clipboard is busy. Try again.");
  await button(row, "Copy password").own.click();
  assert.equal(state.elements["#message"].textContent, "Password copied.");
  assert.deepEqual(state.requests.filter((request) => request.action === "copy_secret").map((request) => request.selectionToken), ["a-1", "a-2"]);
  assert.deepEqual(state.clipboard, []);
});

test("copy_secret: only an older host's unread refusal falls back; any other refusal is an error", async () => {
  const state = await copyPopup(() => ({ status: "invalid_request", requestId: "test-request", message: "The browser request is incomplete." }));
  const [row] = state.elements["#choices"].children;
  await button(row, "Copy password").own.click();
  assert.equal(state.elements["#message"].textContent, "The browser request is incomplete.");
  assert.equal(state.requests.some((request) => request.action === "fill_credential"), false);
  assert.deepEqual(state.clipboard, []);
  // copy_secret stays on for the next try.
  await button(row, "Copy password").own.click();
  assert.equal(state.requests.filter((request) => request.action === "copy_secret").length, 2);
  assert.deepEqual(state.clipboard, []);
});

test("an app without copy_secret: a second copy or fill of the same row asks for a fresh token", async () => {
  const state = await popup([], strictHost(), "https://www.seedr.cc/", { messageReply: () => undefined });
  const [row] = state.elements["#choices"].children;
  await button(row, "Copy password").own.click();
  await button(row, "Copy password").own.click();
  assert.equal(state.elements["#message"].textContent, "Password copied. It may appear in Windows clipboard history.");
  assert.deepEqual(state.requests.filter((request) => request.action === "fill_credential").map((request) => request.selectionToken), ["a-1", "a-2"]);
  assert.deepEqual(state.clipboard, ["synthetic-secret", "synthetic-secret"]);
});

test("codes: a code Nuvori copied never reaches the popup; an older app's copy carries the history note", async () => {
  for (const [reply, clipboard, text, clears] of [
    [{ status: "copied", secondsLeft: 12 }, [], "Code copied. It changes in 12 s.", false],
    [{ status: "copied", secondsLeft: 31, next: true }, [], "Next code copied. The current one was about to expire.", false],
    [{ status: "ok", value: "287082", secondsLeft: 12 }, ["287082"], "Code copied. It changes in 12 s. It may appear in Windows clipboard history.", true],
    [{ status: "copy_failed", message: "The clipboard is busy. Try again." }, [], "The clipboard is busy. Try again.", false],
  ]) {
    const state = await popup([], (request) => request.action === "query_credentials" ? { status: "ok", credentials: [] } : { status: "ok" },
      "https://www.seedr.cc/", { messageReply: (message) => message.action === "popup_codes" ? { status: "ok", items: [{ id: "k1", title: "Seedr", subtitle: "" }] }
        : message.action === "popup_copy_code" ? structuredClone(reply) : undefined });
    const [row] = state.elements["#codes"].children;
    await button(row, "Copy code").own.click();
    assert.deepEqual(state.clipboard, clipboard);
    assert.equal(state.elements["#message"].textContent, text);
    assert.equal(state.messages.some((entry) => entry.action === "clipboard_clear_later"), clears);
  }
});

test("settings toggle inline suggestions and manage site lists", async () => {
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { local: { inlineSuggestions: true, neverSave: ["https://a.example", "https://b.example"], noSuggest: [] } });
  assert.equal(state.elements["#inline-toggle"].checked, true);
  assert.equal(state.elements["#never-list"].children.length, 2);
  assert.equal(state.elements["#never-empty"].hidden, true);
  assert.equal(state.elements["#nosuggest-empty"].hidden, false);
  state.elements["#inline-toggle"].checked = false;
  state.events["#inline-toggle:change"]();
  assert.equal(state.local.inlineSuggestions, false);
  await button(state.elements["#never-list"].children[0], "Remove").own.click();
  await new Promise(setImmediate);
  assert.deepEqual(state.local.neverSave, ["https://b.example"]);
});

test("diagnostics show action, status, host and time only", async () => {
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { session: { diagnostics: [{ at: 1, action: "fill_credential", status: "ok", host: "example.com" }, { at: 2, action: "query_credentials", status: "locked", host: "example.com" }] } });
  state.events["[data-view=settings]:click"]();
  await new Promise(setImmediate);
  const rows = state.elements["#diag-list"].children;
  assert.equal(rows.length, 2);
  assert.match(rows[0].allText(), /Release login · example\.com/);
  assert.equal(rows[1].children[2].dataset.tone, "warning");
  assert.equal(state.elements["[data-view=settings]"].attributes["aria-selected"], "true");
  assert.equal(state.elements["#view-site"].hidden, true);
});

// --- Security review regressions ----------------------------------------------

test("L4: the popup's manual-save name drops format characters such as bidi overrides", async () => {
  const state = await popup([{ result: { username: "u", password: "synthetic-password" } }],
    (request) => request.action === "seal_login" ? { status: "sealed", sealedLogin: "sealed" } : { status: "ok", credentials: [] },
    "https://www.seedr.cc/", { messageReply: (message) => message.action === "host_features" ? { features: ["login_title"] } : message.action === "queue_login" ? { status: "saved" } : undefined });
  await state.events["#capture:click"]();
  state.elements["#save-name"].value = "Seedr‮​ Media\u0007";
  await state.events["#save:click"]();
  assert.equal(state.requests.find((request) => request.action === "seal_login").title, "Seedr Media");
});

test("M2: Update while locked tells the user it was kept for later", async () => {
  const items = [{ id: "one", origin: "https://example.com", state: "review", canUpdate: true, choices: [{ id: "a", title: "T", username: "u" }] }];
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { messageReply: (message) => message.action === "pending_status" ? { pending: 1, items } : message.action === "update_pending" ? { status: "queued_update" } : undefined });
  const [row] = state.elements["#pending"].children;
  await row.children.find((child) => child.className === "actions").children.find((child) => child.textContent === "Update").own.click();
  assert.match(state.elements["#message"].textContent, /Saved for later/);
});

test("without activeTab, a tab whose URL is hidden is treated as not secure and never queried", async () => {
  const state = await popup([], () => { throw new Error("Must not query"); }, null,
    { messageReply: (message) => message.action === "connection_status" ? { status: "ok", features: [] } : undefined });
  assert.equal(state.requests.length, 0);
  assert.equal(state.elements["#site"].textContent, "Not a secure site");
  assert.match(state.elements["#message"].textContent, /secure website/);
});

test("manifest: least privilege, HTTPS-only hosts, no activeTab", () => {
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("./manifest.json", import.meta.url)), "utf8"));
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/); // the release script checks the exact number
  // The Chrome Web Store needs a 128 px icon in the package; every listed icon must exist.
  assert.equal(manifest.icons["128"], "icons/icon-128.png");
  for (const path of [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)]) {
    assert.ok(existsSync(fileURLToPath(new URL(`./${path}`, import.meta.url))), `${path} exists`);
  }
  assert.match(manifest.key, /^[A-Za-z0-9+/]+=*$/, "a public key fixes the extension ID in every folder");
  assert.deepEqual(manifest.host_permissions, ["https://*/*"]);
  // "webRequest" (non-blocking, no install warning): sign-in methods see a provider's authorize request even
  // when it redirects at once and never shows a page. Not "webNavigation", which warns "Read your browsing history".
  assert.deepEqual([...manifest.permissions].sort(), ["alarms", "clipboardWrite", "nativeMessaging", "offscreen", "scripting", "storage", "webRequest"]);
  assert.deepEqual(manifest.optional_permissions, ["privacy"], "privacy is asked for only when the user turns the switch on");
  assert.equal(manifest.minimum_chrome_version, "127");
  // guard.js runs first, at document_start in the top page only: its window listeners must come
  // before the page's own, so the page never sees keys typed into Nuvori's UI.
  const [guard, main] = manifest.content_scripts;
  assert.deepEqual(guard, { matches: ["https://*/*"], js: ["guard.js"], run_at: "document_start" });
  assert.deepEqual(main.matches, ["https://*/*"]);
  assert.deepEqual(main.js, ["fields.js", "profiles.js", "appearance-palette.js", "signins.js", "avatar.js", "suggestions.js"]);
  // Frames get the script for card, address and code forms; no permission was added for it.
  assert.equal(main.all_frames, true);
  assert.equal(main.match_about_blank, undefined);
});

// --- Browser password manager (chrome.privacy) -------------------------------

const PRIVACY_NAMES = ["passwordSavingEnabled", "autofillAddressEnabled", "autofillCreditCardEnabled"];

function browserMocks({ answer = true, granted = false, levels = {} } = {}) {
  const calls = [];
  const values = {};
  const permissions = {
    granted,
    requests: 0,
    removed: 0,
    contains: async () => permissions.granted,
    request: async ({ permissions: list }) => { permissions.requests++; calls.push(["request", ...list]); permissions.granted = answer; return answer; },
    remove: async () => { permissions.removed++; return true; },
  };
  const setting = (name) => ({
    get: async () => name in values
      ? { value: values[name], levelOfControl: "controlled_by_this_extension" }
      : { value: true, levelOfControl: levels[name] || "controllable_by_this_extension" },
    set: async ({ value }) => { calls.push(["set", name, value]); values[name] = value; },
    clear: async () => { calls.push(["clear", name]); delete values[name]; },
  });
  const privacy = { services: Object.fromEntries(PRIVACY_NAMES.map((name) => [name, setting(name)])) };
  return { calls, values, permissions, chromeExtra: { permissions, privacy } };
}

const settle = () => new Promise(setImmediate);

test("turning on 'Use Nuvori' asks for the privacy permission from the click and turns off browser saving", async () => {
  const mocks = browserMocks();
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/", { chromeExtra: mocks.chromeExtra });
  assert.equal(state.elements["#browser-saving-toggle"].checked, false, "off by default");
  assert.equal(state.elements["#browser-chip"].hidden, true);
  state.elements["#browser-saving-toggle"].checked = true;
  await state.events["#browser-saving-toggle:change"]();
  assert.equal(mocks.permissions.requests, 1);
  assert.deepEqual(mocks.calls.filter((call) => call[0] !== "request"), [["set", "passwordSavingEnabled", false]]);
  assert.equal(state.elements["#browser-saving-toggle"].checked, true);
  assert.equal(state.elements["#browser-chip"].hidden, false);
  assert.equal(state.elements["#browser-autofill-toggle"].disabled, false);
  const logged = state.messages.filter((message) => message.action === "log_event").map((message) => message.event);
  assert.ok(logged.some((event) => event.action === "browser_saving_on" && event.status === "ok"));
});

test("a refused permission changes nothing", async () => {
  const mocks = browserMocks({ answer: false });
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/", { chromeExtra: mocks.chromeExtra });
  state.elements["#browser-saving-toggle"].checked = true;
  await state.events["#browser-saving-toggle:change"]();
  assert.equal(mocks.calls.some((call) => call[0] === "set"), false);
  assert.equal(state.elements["#browser-saving-toggle"].checked, false);
  assert.match(state.elements["#browser-pm-note"].textContent, /needs permission/);
});

test("settings controlled by policy or another extension are reported, never claimed", async () => {
  for (const [level, text] of [["not_controllable", /organization controls/], ["controlled_by_other_extensions", /Another extension controls/]]) {
    const mocks = browserMocks({ levels: { passwordSavingEnabled: level } });
    const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/", { chromeExtra: mocks.chromeExtra });
    state.elements["#browser-saving-toggle"].checked = true;
    await state.events["#browser-saving-toggle:change"]();
    assert.equal(mocks.calls.some((call) => call[0] === "set"), false, level);
    assert.equal(state.elements["#browser-saving-toggle"].checked, false);
    assert.equal(state.elements["#browser-saving-toggle"].disabled, true);
    assert.match(state.elements["#browser-pm-note"].textContent, text);
    assert.equal(state.elements["#browser-pm-note"].hidden, false);
    assert.equal(state.elements["#browser-chip"].hidden, true);
    assert.doesNotMatch(state.elements["#message"].textContent, /won't offer/);
    const event = state.messages.filter((message) => message.action === "log_event").at(-1).event;
    assert.deepEqual({ ...event }, { action: "browser_saving_on", status: level, origin: "" });
  }
});

test("address and card autofill follow the second switch, and turning everything off clears our values", async () => {
  const mocks = browserMocks({ granted: true });
  mocks.values.passwordSavingEnabled = false; // already ours from an earlier session
  const state = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/", { chromeExtra: mocks.chromeExtra });
  await settle();
  assert.equal(state.elements["#browser-saving-toggle"].checked, true, "the switch reflects the real browser state");
  assert.equal(state.elements["#browser-chip"].hidden, false);
  state.elements["#browser-autofill-toggle"].checked = true;
  await state.events["#browser-autofill-toggle:change"]();
  assert.deepEqual(mocks.calls.filter((call) => call[0] === "set").map((call) => call[1]), ["autofillAddressEnabled", "autofillCreditCardEnabled"]);
  assert.equal(state.elements["#browser-autofill-toggle"].checked, true);
  state.elements["#browser-saving-toggle"].checked = false;
  await state.events["#browser-saving-toggle:change"]();
  assert.deepEqual(mocks.calls.filter((call) => call[0] === "clear").map((call) => call[1]).sort(), [...PRIVACY_NAMES].sort());
  assert.equal(mocks.permissions.removed, 0, "the permission stays so the switch can be turned on again without a prompt");
  assert.equal(mocks.permissions.requests, 0);
  assert.equal(state.elements["#browser-chip"].hidden, true);
  assert.equal(state.elements["#browser-autofill-toggle"].disabled, true);
});

test("the password-export hint opens Chrome's page only on Chrome and shows the path elsewhere", async () => {
  const opened = [];
  const chromeMocks = browserMocks();
  const chromeState = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { chromeExtra: { ...chromeMocks.chromeExtra, tabs: { query: async () => [{ id: 1, url: "https://www.seedr.cc/" }], create: async ({ url }) => { opened.push(url); } } } });
  await settle();
  assert.equal(chromeState.elements["#browser-pm-path"].textContent, "chrome://password-manager/settings");
  assert.equal(chromeState.elements["#open-password-settings"].hidden, false);
  await chromeState.events["#open-password-settings:click"]();
  assert.deepEqual(opened, ["chrome://password-manager/settings"]);
  const edge = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { chromeExtra: browserMocks().chromeExtra, navigatorExtra: { userAgent: "Mozilla/5.0 Chrome/130.0 Safari/537.36 Edg/130.0" } });
  await settle();
  assert.equal(edge.elements["#browser-pm-path"].textContent, "edge://wallet/passwords");
  assert.equal(edge.elements["#open-password-settings"].hidden, true);
  const brave = await popup([], () => ({ status: "ok", credentials: [] }), "https://www.seedr.cc/",
    { chromeExtra: browserMocks().chromeExtra, navigatorExtra: { brave: {} } });
  await settle();
  assert.equal(brave.elements["#browser-pm-path"].textContent, "brave://password-manager/settings");
  assert.equal(brave.elements["#open-password-settings"].hidden, true);
});

// ---------------------------------------------------------------------------
// Search all logins (popup only)

const LISTING = [
  { id: "mail", title: "Example Mail", username: "alice@example.com", site: "mail.example.com", selectionToken: "t-mail" },
  { id: "bank", title: "My Bank", username: "alice", site: "bank.test", selectionToken: "t-bank" },
  { id: "seedr", title: "Seedr", username: "alice2", site: "seedr.cc", selectionToken: "t-seedr" },
  { id: "nosite", title: "Router", username: "admin", site: "", selectionToken: "t-router" },
];

async function searchPopup({ features = ["all_logins"], listing = LISTING, extraReply, icons, avatars = false } = {}) {
  const state = await popup(
    [{ frameId: 0, documentId: "doc", result: { fillable: true } }],
    (request) => {
      const extra = extraReply?.(request);
      if (extra) return extra;
      if (request.action === "query_credentials") return { status: "ok", credentials: request.all ? listing : [], ...(request.all && icons ? { icons } : {}) };
      if (request.action === "fill_credential") {
        const chosen = listing.find((item) => item.id === request.credentialId);
        return { status: "ok", credential: { id: chosen.id, username: chosen.username, password: "pw-" + chosen.id } };
      }
      return { status: "ok" };
    },
    "https://www.seedr.cc/login",
    { search: true, avatars, messageReply: (message) => message.action === "host_features" || message.action === "connection_status" ? { status: "ok", features } : undefined },
  );
  const type = async (text) => {
    state.elements["#login-search"].value = text;
    state.events["#login-search:input"]();
    await state.timers.at(-1).callback();
  };
  return { ...state, type };
}

test("search: shown only when the app lists every login, and asks for the listing once", async () => {
  const hidden = await searchPopup({ features: [] });
  assert.equal(hidden.elements["#search-section"].hidden, true);

  const state = await searchPopup();
  assert.equal(state.elements["#search-section"].hidden, false);
  assert.equal(state.requests.filter((request) => request.all).length, 0, "nothing is listed before the user types");
  await state.type("bank");
  await state.type("alice");
  const listings = state.requests.filter((request) => request.action === "query_credentials" && request.all === true);
  assert.equal(listings.length, 1);
  assert.equal(listings[0].origin, "https://www.seedr.cc");
  const text = state.elements["#search-results"].allText();
  assert.match(text, /Example Mail/);
  assert.match(text, /bank\.test/);
  assert.doesNotMatch(text, /pw-/);
});

test("search: a login for this site fills straight away", async () => {
  const state = await searchPopup();
  await state.type("seedr");
  await button(state.elements["#search-results"].children[0], "Fill").own.click();
  assert.equal(state.elements["#search-confirm"].hidden, true);
  const fill = state.requests.find((request) => request.action === "fill_credential");
  assert.equal(fill.credentialId, "seedr");
  assert.equal(fill.selectionToken, "t-seedr");
  assert.equal(state.injections.at(-1).args[0].password, "pw-seedr");
});

test("search: a login for another site needs Fill anyway, and Cancel fills nothing", async () => {
  const state = await searchPopup();
  await state.type("bank");
  await button(state.elements["#search-results"].children[0], "Fill").own.click();
  assert.equal(state.elements["#search-confirm"].hidden, false);
  assert.match(state.elements["#search-confirm-text"].textContent, /saved for bank\.test, not seedr\.cc/);
  assert.equal(state.requests.some((request) => request.action === "fill_credential"), false, "no password before the second confirm");
  assert.equal(state.injections.length, 0);

  state.events["#search-confirm-cancel:click"]();
  assert.equal(state.elements["#search-confirm"].hidden, true);
  await state.events["#search-confirm-fill:click"]();
  assert.equal(state.requests.some((request) => request.action === "fill_credential"), false, "Cancel forgot the choice");

  await button(state.elements["#search-results"].children[0], "Fill").own.click();
  await state.events["#search-confirm-fill:click"]();
  const fill = state.requests.filter((request) => request.action === "fill_credential");
  assert.equal(fill.length, 1);
  assert.equal(fill[0].credentialId, "bank");
  assert.equal(fill[0].origin, "https://www.seedr.cc", "the token is for this tab's site only");
  assert.equal(state.injections.at(-1).args[1], "https://www.seedr.cc");
});

test("search: a login with no website saved also needs the second confirm", async () => {
  const state = await searchPopup();
  await state.type("router");
  await button(state.elements["#search-results"].children[0], "Fill").own.click();
  assert.equal(state.elements["#search-confirm"].hidden, false);
  assert.match(state.elements["#search-confirm-text"].textContent, /no website saved/);
});

test("search: an expired token is refreshed from the full listing, and copy needs no confirm", async () => {
  let expired = true;
  const state = await searchPopup({ extraReply: (request) => {
    if (request.action === "fill_credential" && expired) { expired = false; return { status: "selection_expired" }; }
    return undefined;
  } });
  await state.type("bank");
  await button(state.elements["#search-results"].children[0], "Copy password").own.click();
  const listings = state.requests.filter((request) => request.action === "query_credentials" && request.all === true);
  assert.equal(listings.length, 2, "the refresh asked for every login again");
  assert.deepEqual(state.clipboard, ["pw-bank"]);
  assert.ok(state.messages.some((message) => message.action === "clipboard_clear_later"));
});

test("search: copy_secret copies a login from every login in Nuvori, refreshing from the full listing", async () => {
  let expired = true;
  const state = await searchPopup({ features: ["all_logins", "copy_secret"], extraReply: (request) => {
    if (request.action === "copy_secret" && expired) { expired = false; return { status: "selection_expired" }; }
    return request.action === "copy_secret" ? { status: "ok" } : undefined;
  } });
  await state.type("bank");
  await button(state.elements["#search-results"].children[0], "Copy password").own.click();
  const copies = state.requests.filter((request) => request.action === "copy_secret");
  assert.equal(copies.length, 2);
  assert.ok(copies.every((request) => request.credentialId === "bank" && request.origin === "https://www.seedr.cc"));
  assert.equal(state.requests.filter((request) => request.action === "query_credentials" && request.all === true).length, 2, "the refresh asked for every login again");
  assert.equal(state.requests.some((request) => request.action === "fill_credential"), false);
  assert.deepEqual(state.clipboard, []);
  assert.equal(state.elements["#message"].textContent, "Password copied.");
});

test("search: a refused or locked listing shows why and lists nothing", async () => {
  const state = await searchPopup({ extraReply: (request) => request.all ? { status: "invalid", message: "Too many requests. Try again in a minute." } : undefined });
  await state.type("bank");
  assert.equal(state.elements["#search-results"].hidden, true);
  assert.match(state.elements["#search-status"].textContent, /Too many requests/);
});

test("search: the popup loads it, and no content script does", () => {
  const html = readFileSync(fileURLToPath(new URL("./popup.html", import.meta.url)), "utf8");
  assert.ok(html.indexOf('<script src="loginsearch.js">') > 0);
  assert.ok(html.indexOf('<script src="loginsearch.js">') < html.indexOf('<script src="popup.js">'));
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("./manifest.json", import.meta.url)), "utf8"));
  const scripts = (manifest.content_scripts || []).flatMap((entry) => entry.js || []);
  assert.equal(scripts.includes("loginsearch.js"), false);
  assert.equal(JSON.stringify(manifest.web_accessible_resources || []).includes("loginsearch"), false);
});

test("while the accounts load or a locked vault is retried, only Find waits; the other buttons stay usable", async () => {
  let release;
  const state = await popup([], (request) => request.action === "query_credentials" && !release
    ? new Promise((resolve) => { release = () => resolve({ status: "ok", credentials: [] }); })
    : { status: "ok", credentials: [] });
  assert.equal(typeof release, "function", "the lookup is still running");
  assert.equal(state.elements["#find"].disabled, true);
  for (const name of ["#capture", "#retry-pending", "#show-password"]) assert.equal(state.elements[name].disabled, false, name);
  release();
  await new Promise(setImmediate);
  assert.equal(state.elements["#find"].disabled, false);
});

// ---------------------------------------------------------------------------
// The login Fill goes through the page's own Nuvori script (fillTargets and setValue there).

test("Fill sends the login to the page's Nuvori script in the checked frame, and says when only the username went in", async () => {
  const fillWith = async (answer) => {
    const sent = [];
    const state = await popup(
      [{ frameId: 2, documentId: "login-document", result: { fillable: true } }],
      (request) => request.action === "fill_credential" ? { status: "ok", credential: { id: "chosen", username: "alice", password: "secret" } } : { status: "ok", credentials: [] },
      "https://www.seedr.cc/",
      { chromeExtra: { tabs: { query: async () => [{ id: 1, url: "https://www.seedr.cc/" }], sendMessage: async (tab, message, options) => { sent.push({ tab, message: { ...message }, options }); return answer; } } } },
    );
    await state.context.fillSelected({ id: "chosen", selectionToken: "token" });
    return { ...state, sent, text: state.elements["#message"].textContent };
  };
  const filled = await fillWith({ status: "ok", filled: 2 });
  assert.equal(filled.sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(filled.sent[0])), { tab: 1, options: { documentId: "login-document" },
    message: { target: "nuvori-frame", action: "popup_login", origin: "https://www.seedr.cc", username: "alice", password: "secret" } });
  assert.equal(filled.injections.length, 1, "only the check for a sign-in form runs in the page; no second fill routine");
  assert.match(filled.text, /Filled the selected account/);
  assert.match((await fillWith({ status: "ok", filled: 1, withheld: "http" })).text, /without encryption, so Nuvori filled only the username/);
  assert.match((await fillWith({ status: "none", withheld: "text" })).text, /shows what is typed, so Nuvori didn't fill it/);
  assert.match((await fillWith({ status: "error", wrongOrigin: true })).text, /The page changed before filling/);
  assert.match((await fillWith({ status: "none", multiplePasswordFields: true })).text, /multiple sign-in forms/);
  // No Nuvori script in the page (opened before Nuvori was installed): the popup fills it itself.
  const fallback = await fillWith(undefined);
  assert.equal(fallback.injections.length, 2);
  assert.equal(fallback.injections[1].args[0].password, "secret");
});

const popupJsdom = await (async () => {
  try {
    const { createRequire } = await import("node:module");
    return createRequire(import.meta.url)(process.env.NUVORI_JSDOM || "jsdom");
  } catch {
    return null;
  }
})();

test("a page without Nuvori's script: the fallback fills the box before the password, never a header search box", { skip: popupJsdom ? false : "jsdom is not available" }, () => {
  const fill = source.slice(source.indexOf("function fillLoginForm("), source.indexOf("\nfunction accountRow("));
  const run = (html) => {
    const dom = new popupJsdom.JSDOM(`<!doctype html><body>${html}</body>`, { url: "https://login.example/", runScripts: "outside-only" });
    const { window } = dom;
    const order = new Map();
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      if (!order.has(this)) order.set(this, order.size);
      const top = order.get(this) * 30;
      return { x: 0, y: top, left: 0, top, width: 100, height: 20 };
    };
    const fields = [...window.document.querySelectorAll("input")];
    fields.forEach((field) => field.getBoundingClientRect());
    window.Document.prototype.elementFromPoint = (_x, y) => fields.find((field) => field.getBoundingClientRect().top + 10 === y) || null;
    const events = [];
    window.document.addEventListener("input", (event) => events.push(`${event.constructor.name}:${event.target.id}:${event.composed}`), true);
    window.eval(fill);
    const result = window.fillLoginForm({ username: "test@example.com", password: "Dummy-pass-1" }, "https://login.example");
    const values = Object.fromEntries(fields.map((field) => [field.id, field.value]));
    window.close();
    return { result: { ...result }, values, events };
  };
  const formless = run(`<header><input id=search placeholder="Search products"></header><div><input id=user><input id=pw type=password></div>`);
  assert.deepEqual(formless.values, { search: "", user: "test@example.com", pw: "Dummy-pass-1" });
  assert.deepEqual(formless.events, ["InputEvent:user:true", "InputEvent:pw:true"]);
  const member = run(`<form><input id=member placeholder="Member number"><input id=login name=login><input id=pw type=password></form>`);
  assert.deepEqual(member.values, { member: "", login: "test@example.com", pw: "Dummy-pass-1" });
  const clear = run(`<form action="http://login.example/session"><input id=user><input id=pw type=password></form>`);
  assert.deepEqual(clear.result, { filled: true, withheld: "http" });
  assert.deepEqual(clear.values, { user: "test@example.com", pw: "" });
});
