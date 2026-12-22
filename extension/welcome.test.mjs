import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = (name) => readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
const settle = async () => { for (let index = 0; index < 6; index++) await new Promise(setImmediate); };

// --- The welcome page (welcome.html + connect.js + welcome.js) with a fake DOM -----------------

class FakeElement {
  constructor(name) {
    this.name = name;
    this.dataset = {};
    this.children = [];
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.listeners = {};
  }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  replaceChildren(...nodes) { this.children = nodes; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { (this.attributes ||= {})[name] = String(value); }
  allText() { return [this.textContent, ...this.children.map((child) => child.allText?.() ?? "")].join(" "); }
}

async function welcome({ os = "win", replies = [{ status: "ok", features: [] }], unlock = { status: "locked" }, ready = null } = {}) {
  const elements = {};
  const element = (selector) => (elements[selector] ||= new FakeElement(selector));
  const messages = [];
  const documentListeners = {};
  const windowListeners = {};
  let reply = 0;
  const doc = {
    visibilityState: "visible",
    querySelector: element,
    createElement: (tag) => new FakeElement(`<${tag}>`),
    addEventListener: (type, callback) => { documentListeners[type] = callback; },
  };
  const context = vm.createContext({
    document: doc,
    window: { addEventListener: (type, callback) => { windowListeners[type] = callback; } },
    Date,
    chrome: {
      runtime: {
        getPlatformInfo: async () => ({ os }),
        ...(ready?.runtime || {}),
        sendMessage: async (message) => {
          messages.push(message);
          if (message.action === "unlock_app") return unlock;
          if (message.action === "usual_sites") return ready?.sites ?? { status: "locked", sites: [] };
          const next = replies[Math.min(reply, replies.length - 1)];
          reply++;
          if (next instanceof Error) throw next;
          return next;
        },
      },
    },
  });
  vm.runInContext(read("connect.js"), context);
  if (ready) {
    Object.assign(context, { navigator: ready.navigator || {}, browser: ready.browser, atob });
    Object.assign(context.chrome, ready.chrome || {});
    for (const name of ["avatar.js", "browsersettings.js", "ready.js"]) vm.runInContext(read(name), context);
  }
  vm.runInContext(read("welcome.js"), context);
  await settle();
  const pings = () => messages.filter((message) => message.action === "connection_status").length;
  return { elements, messages, pings, doc, documentListeners, windowListeners, text: (selector) => elements[selector].textContent };
}

test("welcome: connected shows how to fill, with no Store link", async () => {
  const page = await welcome();
  assert.equal(page.text("#state-title"), "Nuvori is connected");
  assert.equal(page.elements["#state-chip"].dataset.state, "ready");
  assert.equal(page.elements["#get-app"].hidden, true);
  assert.equal(page.elements["#start-app"].hidden, true);
  assert.equal(page.elements["#check-again"].hidden, false);
  assert.ok(page.elements["#state-steps"].children.some((item) => /sign-in page/.test(item.textContent)));
  assert.equal(page.pings(), 1, "one status check on open");
});

test("welcome: not installed links to the Microsoft Store, and Check again finds it", async () => {
  const page = await welcome({ replies: [{ status: "host_missing", hostError: "missing" }, { status: "locked" }] });
  assert.equal(page.text("#state-title"), "Get Nuvori for Windows");
  assert.equal(page.elements["#get-app"].hidden, false);
  assert.equal(page.text("#get-app"), "Get it from the Microsoft Store");
  assert.equal(page.elements["#state-note"].hidden, false, "the 'Already installed?' steps show");
  await page.elements["#check-again"].listeners.click();
  assert.equal(page.text("#state-title"), "Nuvori is connected. Unlock it to fill");
  assert.equal(page.elements["#get-app"].hidden, true);
  assert.equal(page.elements["#start-app"].hidden, false);
  assert.equal(page.text("#start-app"), "Unlock Nuvori");
});

test("welcome: an older app gets Update, a stopped app gets Start Nuvori, a silent host gets steps", async () => {
  const outdated = await welcome({ replies: [{ status: "host_missing", hostError: "forbidden" }] });
  assert.equal(outdated.text("#state-title"), "Update Nuvori for Windows");
  assert.equal(outdated.text("#get-app"), "Open the Microsoft Store");
  const stopped = await welcome({ replies: [{ status: "desktop_unavailable" }, { status: "locked" }], unlock: { status: "starting" } });
  assert.equal(stopped.text("#state-title"), "Start Nuvori for Windows");
  assert.equal(stopped.elements["#get-app"].hidden, true);
  await stopped.elements["#start-app"].listeners.click();
  assert.ok(stopped.messages.some((message) => message.action === "unlock_app"));
  assert.match(stopped.text("#check-message"), /starting/);
  assert.equal(stopped.text("#state-title"), "Nuvori is connected. Unlock it to fill", "checks again after starting");
  const silent = await welcome({ replies: [{ status: "offline", hostError: "failed" }] });
  assert.equal(silent.text("#state-title"), "Nuvori for Windows isn't answering");
  const broken = await welcome({ replies: [new Error("Could not establish connection.")] });
  assert.equal(broken.text("#state-title"), "Nuvori for Windows isn't answering");
});

test("welcome: off Windows it says so and never pings the host", async () => {
  for (const os of ["mac", "linux", "cros"]) {
    const page = await welcome({ os, replies: [{ status: "host_missing" }] });
    assert.equal(page.text("#state-title"), "Nuvori for Windows runs only on Windows for now", os);
    assert.equal(page.elements["#state-chip"].dataset.state, "unsupported");
    assert.equal(page.elements["#get-app"].hidden, true, "no Windows Store link on this computer");
    assert.equal(page.elements["#check-again"].hidden, true);
    assert.equal(page.pings(), 0);
    page.documentListeners.visibilitychange();
    await settle();
    assert.equal(page.pings(), 0);
  }
});

test("welcome: coming back to the tab checks again, but not twice in a row", async () => {
  const page = await welcome({ replies: [{ status: "host_missing" }, { status: "ok" }] });
  assert.equal(page.pings(), 1);
  page.documentListeners.visibilitychange();
  await settle();
  assert.equal(page.pings(), 1, "a check that just ran isn't repeated");
  const realNow = Date.now;
  Date.now = () => realNow() + 5000;
  try {
    page.doc.visibilityState = "hidden";
    page.documentListeners.visibilitychange();
    await settle();
    assert.equal(page.pings(), 1, "hiding the tab checks nothing");
    page.doc.visibilityState = "visible";
    page.documentListeners.visibilitychange();
    await settle();
    assert.equal(page.pings(), 2);
    assert.equal(page.text("#state-title"), "Nuvori is connected");
  } finally { Date.now = realNow; }
});

test("welcome: Check again says when nothing changed", async () => {
  const page = await welcome({ replies: [{ status: "host_missing" }] });
  await page.elements["#check-again"].listeners.click();
  assert.match(page.text("#check-message"), /Still not connected/);
});

test("welcome.html: the same Store link as the README, scripts in order, nothing inline", () => {
  const html = read("welcome.html");
  const store = html.match(/<a id="get-app"[^>]* href="([^"]+)"/)[1];
  const readme = readFileSync(fileURLToPath(new URL("../README.md", import.meta.url)), "utf8");
  assert.ok(readme.includes(`[Microsoft Store](${store})`));
  assert.match(html, /<a id="get-app"[^>]* target="_blank" rel="noopener noreferrer"/);
  const order = ["appearance-palette.js", "appearance.js", "connect.js", "welcome.js"].map((name) => html.indexOf(`<script src="${name}">`));
  assert.ok(order.every((index, position) => index > 0 && (position === 0 || index > order[position - 1])));
  assert.doesNotMatch(html, /<script>|\son[a-z]+="/, "MV3 pages run no inline script");
  for (const id of ["state-chip", "state-chip-text", "state-title", "state-lead", "state-steps", "state-note", "get-app", "start-app", "check-again", "check-message", "theme"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});

// --- The background: welcome on install, the welcome page's two messages, the toolbar icon ------

const background = read("background.js");

async function worker(hostReply, { extensionUrl = "chrome-extension://abc/" } = {}) {
  const local = {};
  const session = {};
  const area = (data) => ({
    get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in data).map((key) => [key, structuredClone(data[key])])),
    set: async (value) => Object.assign(data, structuredClone(value)),
  });
  const badge = { global: {}, tabs: {} };
  const record = (field) => async ({ tabId, ...value }) => { Object.assign(tabId === undefined ? badge.global : (badge.tabs[tabId] ||= {}), { [field]: Object.values(value)[0] }); };
  const created = [];
  const requests = [];
  let listener;
  let installed;
  let startup;
  let activeTabs = [];
  const chrome = {
    storage: { local: area(local), session: area(session) },
    action: { setBadgeText: record("text"), setBadgeBackgroundColor: record("color"), setBadgeTextColor: record("textColor"), setTitle: record("title"), openPopup: async () => {} },
    scripting: { executeScript: async () => [] },
    tabs: {
      create: async (details) => { created.push(details); return { id: 9 }; },
      query: async () => activeTabs, get: async (id) => ({ id, url: "https://example.com/" }), sendMessage: async () => ({}),
      onActivated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
    },
    alarms: { create: async () => {}, onAlarm: { addListener() {} } },
    runtime: {
      getURL: (path) => extensionUrl + path,
      onMessage: { addListener: (callback) => { listener = callback; } },
      onStartup: { addListener: (callback) => { startup = callback; } },
      onInstalled: { addListener: (callback) => { installed = callback; } },
      sendNativeMessage: async (_host, request) => { requests.push(request); return hostReply(request); },
    },
  };
  let uuid = 0;
  vm.runInNewContext(background, { chrome, URL, Date, setTimeout: () => 0, crypto: { randomUUID: () => `id-${++uuid}` } });
  await settle();
  const send = (message, sender = {}) => new Promise((resolve) => { if (!listener(message, sender, resolve)) resolve({ status: "rejected" }); });
  return { badge, created, requests, session, local, send, install: (reason) => installed({ reason }), startup: () => startup(), setActiveTabs: (tabs) => { activeTabs = tabs; } };
}

test("background: a new install opens the welcome page; updates and reloads don't", async () => {
  const state = await worker(() => ({ status: "ok" }));
  state.install("update");
  state.install("chrome_update");
  await settle();
  assert.equal(state.created.length, 0);
  state.install("install");
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(state.created)), [{ url: "chrome-extension://abc/welcome.html" }]);
});

test("background: the manifest asks for no new permission for the welcome page", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.deepEqual([...manifest.permissions].sort(), ["alarms", "clipboardWrite", "nativeMessaging", "offscreen", "scripting", "storage", "webRequest"]);
  assert.equal(manifest.web_accessible_resources, undefined, "no web page can load or frame the welcome page");
  assert.equal(manifest.action.default_title, "Fill with Nuvori", "TITLE_DEFAULT in background.js restores this");
});

test("background: the welcome page in a tab may check the connection and ask to unlock, nothing more", async () => {
  const state = await worker((request) => request.action === "status" ? { status: "locked", features: ["status_no_origin", "unlock_prompt"] }
    : request.action === "unlock_prompt" ? { status: "locked" } : { status: "locked" });
  const welcomeTab = { tab: { id: 4 }, frameId: 0, url: "chrome-extension://abc/welcome.html" };
  assert.equal((await state.send({ action: "connection_status" }, welcomeTab)).status, "locked");
  assert.equal((await state.send({ action: "unlock_app" }, welcomeTab)).status, "locked");
  // Anything else from a tab is refused, even from the welcome page.
  assert.equal((await state.send({ action: "pending_status" }, welcomeTab)).status, "rejected");
  assert.equal((await state.send({ action: "connection_seen", status: "ok" }, welcomeTab)).status, "rejected");
  // A web page, or another extension page in a tab, can't use the welcome page's messages.
  for (const sender of [
    { tab: { id: 5 }, frameId: 0, url: "https://evil.example/welcome.html" },
    { tab: { id: 5 }, frameId: 0, url: "chrome-extension://abc/popup.html" },
    { tab: { id: 5 }, frameId: 3, url: "chrome-extension://abc/welcome.html" },
    { tab: { id: 5 }, frameId: 0, url: "chrome-extension://other/welcome.html" },
  ]) {
    assert.equal((await state.send({ action: "connection_status" }, sender)).status, "rejected", sender.url);
  }
  assert.equal((await state.send({ action: "connection_status" }, { ...welcomeTab, url: "chrome-extension://abc/welcome.html#again" })).status, "locked");
});

test("background: connection_status says why the host couldn't start", async () => {
  for (const [message, status, hostError] of [
    ["Specified native messaging host not found.", "host_missing", "missing"],
    ["Access to the specified native messaging host is forbidden.", "host_missing", "forbidden"],
    ["No such native application com.nuvori.desktop", "host_missing", "missing"],
    ["Native host has exited.", "offline", "failed"],
  ]) {
    const state = await worker(() => { throw new Error(message); });
    const reply = await state.send({ action: "connection_status" });
    assert.equal(reply.status, status, message);
    assert.equal(reply.hostError, hostError, message);
  }
  const state = await worker(() => ({ status: "desktop_unavailable" }));
  const reply = await state.send({ action: "connection_status" });
  assert.deepEqual([reply.status, "hostError" in reply], ["desktop_unavailable", false]);
});

test("background: the toolbar icon shows × while Nuvori can't be reached and clears once it answers", async () => {
  let reply = () => { throw new Error("Specified native messaging host not found."); };
  const state = await worker((request) => reply(request));
  await state.send({ action: "connection_status" });
  await settle();
  assert.deepEqual(state.badge.global, { text: "×", color: "#5F665D", textColor: "#FFFFFF", title: "Nuvori: not connected. Click for setup steps." });
  assert.equal(state.session.hostConnection, "not_connected");
  reply = () => ({ status: "locked" });
  await state.send({ action: "connection_status" });
  await settle();
  assert.equal(state.badge.global.text, "");
  assert.equal(state.badge.global.title, "Fill with Nuvori");
  // Not running counts as not connected: nothing can fill until Nuvori starts.
  reply = () => ({ status: "desktop_unavailable" });
  await state.send({ action: "connection_status" });
  await settle();
  assert.equal(state.badge.global.text, "×");
});

test("background: the icon is set only when the answer changes", async () => {
  const state = await worker(() => { throw new Error("Specified native messaging host not found."); });
  await state.send({ action: "connection_status" });
  await settle();
  assert.equal(state.badge.global.text, "×");
  state.badge.global = {};
  for (let index = 0; index < 3; index++) await state.send({ action: "connection_status" });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(state.badge.global)), {}, "no badge calls while the answer stays the same");
});

test("background: a login waiting for review keeps its ! over the not-connected ×", async () => {
  // Nuvori isn't running: only the host answers, and it seals the capture by itself.
  const state = await worker((request) => request.action === "seal_login" ? { status: "sealed", sealedLogin: "sealed" } : { status: "desktop_unavailable" });
  await state.send({ action: "connection_status" });
  await settle();
  assert.equal(state.badge.global.text, "×");
  const page = { tab: { id: 1 }, frameId: 0, url: "https://example.com/login" };
  const { prompt } = await state.send({ action: "capture_submitted_login", username: "u", password: "p" }, page);
  assert.ok(prompt);
  await settle();
  assert.equal(state.badge.global.text, "!");
  assert.equal(state.badge.global.title, "Nuvori: review a captured login");
  await state.send({ action: "inline_approve", id: prompt.id, decision: "dismiss" }, page);
  await settle();
  assert.equal(state.badge.global.text, "×", "back to not connected once nothing waits");
});

test("background: a page's own badge shows × when not connected, not the empty 'no logins' look", async () => {
  for (const [error, text] of [["Specified native messaging host not found.", "×"], ["Native host has exited.", "×"]]) {
    const state = await worker(() => { throw new Error(error); });
    state.setActiveTabs([{ id: 7, url: "https://example.com/" }]);
    await state.send({ action: "page_status" }, { tab: { id: 7 }, frameId: 0, url: "https://example.com/" });
    await settle();
    assert.equal(state.badge.tabs[7]?.text, text, error);
    assert.equal(state.badge.tabs[7]?.title, "Nuvori: not connected. Click for setup steps.");
    assert.equal(state.badge.tabs[7]?.color, "#5F665D");
  }
  const ok = await worker((request) => request.action === "query_credentials" ? { status: "ok", credentials: [] } : { status: "ok" });
  await ok.send({ action: "page_status" }, { tab: { id: 7 }, frameId: 0, url: "https://example.com/" });
  await settle();
  assert.equal(ok.badge.tabs[7]?.text, "", "connected with no login stays empty");
  assert.equal(ok.badge.tabs[7]?.title, "Nuvori: no saved login for this site");
});

test("background: the popup's report sets the icon, and a page can't send one", async () => {
  const state = await worker(() => ({ status: "ok" }));
  await state.send({ action: "connection_seen", status: "host_missing" });
  await settle();
  assert.equal(state.badge.global.text, "×");
  await state.send({ action: "connection_seen", status: "anything" });
  await settle();
  assert.equal(state.badge.global.text, "×", "unknown words change nothing");
  assert.equal((await state.send({ action: "connection_seen", status: "ok" }, { tab: { id: 1 }, frameId: 0, url: "https://example.com/" })).status, "rejected");
  assert.equal(state.badge.global.text, "×");
  await state.send({ action: "connection_seen", status: "ok" });
  await settle();
  assert.equal(state.badge.global.text, "");
});

test("background: browser start with the unlock prompt off still checks once for the icon", async () => {
  const state = await worker(() => { throw new Error("Specified native messaging host not found."); });
  state.local.unlockOnStartup = false;
  state.startup();
  await settle();
  assert.deepEqual(state.requests.map((request) => request.action), ["status"]);
  assert.equal(state.badge.global.text, "×");
});

test("background: a restarted service worker remembers the last answer", async () => {
  const state = await worker(() => ({ status: "ok" }));
  state.session.hostConnection = "not_connected";
  await state.send({ action: "connection_seen", status: "host_missing" });
  await settle();
  assert.equal(state.badge.global.text, undefined, "already known: no badge call");
});

// --- Ready in this browser (ready.js) ------------------------------------------------------------

const LOGO = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");

test("welcome: connected and unlocked reads Ready in Zen, with saving, pinning and the usual sites", async () => {
  const page = await welcome({ ready: {
    browser: { runtime: { getBrowserInfo: async () => ({ name: "Zen" }) } },
    runtime: { getURL: (path) => `moz-extension://abc/${path}` },
    sites: { status: "ok", sites: [
      { name: "GitHub", origin: "https://github.com", icon: LOGO },
      { name: "Mail", origin: "https://mail.example.com" },
      { name: "Bad", origin: "javascript:alert(1)" },
    ] },
  } });
  await settle();
  assert.equal(page.text("#state-title"), "Ready in Zen");
  assert.equal(page.text("#state-lead"), "Your vault is the same here.");
  assert.equal(page.elements["#ready"].hidden, false);
  assert.equal(page.elements["#state-note"].hidden, true, "pinning is a row of its own");
  assert.equal(page.text("#ready-saving-title"), "Let Nuvori save passwords instead of Zen");
  assert.match(page.text("#ready-pin"), /gear next to Nuvori Password Fill/);
  const links = page.elements["#ready-sites"].children.map((item) => item.children[0]);
  assert.deepEqual(links.map((link) => link.href), ["https://github.com/", "https://mail.example.com/"]);
  assert.ok(links.every((link) => link.target === "_blank" && link.rel === "noopener noreferrer"));
  assert.equal(links[0].children[0].children[0].src, `data:image/png;base64,${LOGO}`);
  assert.equal(links[1].children[0].textContent, "M");
  assert.match(links[1].allText(), /Mail.*mail\.example\.com/);
  assert.equal(page.elements["#ready-sites-row"].hidden, false);
  assert.equal(page.messages.filter((message) => message.action === "usual_sites").length, 1);
});

test("welcome: while locked there is no Ready card and no usual sites", async () => {
  const page = await welcome({ replies: [{ status: "locked" }], ready: { navigator: { userAgentData: { brands: [{ brand: "Not A(Brand" }, { brand: "Brave" }] } } } });
  await settle();
  assert.equal(page.elements["#ready"].hidden, true);
  assert.equal(page.messages.some((message) => message.action === "usual_sites"), false);
});

test("welcome: Chromium browsers are named by their brand, and a locked answer hides the sites row", async () => {
  const page = await welcome({ ready: { navigator: { userAgentData: { brands: [{ brand: "Chromium" }, { brand: "Microsoft Edge" }] } } } });
  await settle();
  assert.equal(page.text("#state-title"), "Ready in Edge");
  assert.match(page.text("#ready-pin"), /the eye next to/);
  assert.equal(page.elements["#ready-sites-row"].hidden, true);
});
