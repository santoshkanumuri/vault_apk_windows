import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const fieldsSource = readFileSync(new URL("./fields.js", import.meta.url), "utf8");
const source = readFileSync(new URL("./suggestions.js", import.meta.url), "utf8");
const guardSource = readFileSync(new URL("./guard.js", import.meta.url), "utf8");
const profilesSource = readFileSync(new URL("./profiles.js", import.meta.url), "utf8");
const avatarSource = readFileSync(new URL("./avatar.js", import.meta.url), "utf8");

// --- A tiny DOM with real prototype chains (EventTarget > Node > Element / Document /
// DocumentFragment > ShadowRoot), so the script's captured prototype methods work and
// own-property "clobbering" on document or a form can be simulated.

function makeDom() {
  let doc;
  const silent = (node, event) => { for (const callback of node.listeners[event.type] || []) callback(event); };
  const captures = new WeakMap(); // target -> callbacks added for the capture phase
  /**
   * dispatchEvent as the browser does it: capture from the window down, the target, then bubbling up,
   * through a shadow root to its host. Listeners outside a closed shadow root see the host as the
   * target and a path that starts at it. stopPropagation and stopImmediatePropagation work.
   */
  function propagate(target, event) {
    const path = [];
    for (let node = target; node; node = node instanceof ShadowRootF ? node.host : node.parent) path.push(node);
    if (path[path.length - 1] === doc._root) { path.push(doc); if (doc.window) path.push(doc.window); }
    const shadow = path.findIndex((node) => node instanceof ShadowRootF);
    let stopped = false;
    let immediate = false;
    event.cancelBubble = false;
    event.stopPropagation = () => { stopped = true; event.cancelBubble = true; };
    event.stopImmediatePropagation = () => { stopped = true; immediate = true; event.cancelBubble = true; };
    const call = (node, index, phase) => {
      const set = captures.get(node);
      const seen = shadow < 0 || index <= shadow ? { target, path } : { target: path[shadow].host, path: path.slice(shadow + 1) };
      for (const callback of [...(node.listeners[event.type] || [])]) {
        const capture = Boolean(set?.has(callback));
        if ((phase === "capture" && !capture) || (phase === "bubble" && capture)) continue;
        event.target = seen.target;
        event.currentTarget = node;
        event.composedPath = () => seen.path;
        callback(event);
        if (immediate) return;
      }
    };
    for (let index = path.length - 1; index > 0 && !stopped; index--) call(path[index], index, "capture");
    if (!stopped) call(path[0], 0, "target");
    if (event.bubbles !== false) for (let index = 1; index < path.length && !stopped; index++) call(path[index], index, "bubble");
  }
  class EventTargetF {
    constructor() { this.listeners = {}; }
    addEventListener(type, callback, options) {
      (this.listeners[type] ||= []).push(callback);
      if (options === true || options?.capture) { if (!captures.has(this)) captures.set(this, new Set()); captures.get(this).add(callback); }
    }
    dispatchEvent(event) {
      (this.dispatched ||= []).push(event.type);
      propagate(this, event);
      return true;
    }
  }
  class NodeF extends EventTargetF {
    constructor() { super(); this.children = []; this.parent = null; this.nodeType = 1; this._text = ""; }
    get parentElement() { return this.parent instanceof ElementF ? this.parent : null; }
    get isConnected() {
      let node = this;
      while (node) {
        if (node === doc._root) return true;
        node = node instanceof ShadowRootF ? node.host : node.parent;
      }
      return false;
    }
    get textContent() { return this._text + this.children.map((child) => child.textContent).join(""); }
    set textContent(value) { this._text = String(value); this.children = []; }
    getRootNode() { let node = this; while (node.parent) node = node.parent; return node instanceof ShadowRootF ? node : doc; }
    append(...nodes) { for (const node of nodes) { if (node.parent) node.remove(); node.parent = this; this.children.push(node); } }
    replaceChildren(...nodes) { for (const child of this.children) child.parent = null; this.children = []; this.append(...nodes); }
    remove() { if (!this.parent) return; this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    contains(node) { for (; node; node = node.parent) if (node === this) return true; return false; }
    querySelectorAll(selector) {
      const tags = selector.split(",").map((part) => part.trim().toUpperCase());
      return [...this.descendants()].filter((node) => tags.includes("*") ? node._tag !== undefined : tags.includes(node._tag));
    }
    *descendants() { for (const child of this.children) { yield child; yield* child.descendants(); } }
  }
  class ElementF extends NodeF {
    constructor(tag = "div") {
      super();
      this._tag = tag.toUpperCase();
      this.attrs = {};
      this.className = "";
      this.style = {};
      this.computed = { visibility: "visible", display: "block", opacity: "1", overflow: "visible" };
    }
    get tagName() { return this._tag; }
    get previousElementSibling() {
      const siblings = this.parent ? this.parent.children.filter((node) => node instanceof ElementF) : [];
      return siblings[siblings.indexOf(this) - 1] || null;
    }
    // ":modal", tag names and [attribute=value], each alone or in a comma list.
    matches(selector) {
      if (selector === ":modal") return Boolean(this.modal);
      return selector.split(",").map((part) => part.trim()).some((part) => {
        const attribute = /^\[([a-z-]+)=([a-z]+)\]$/.exec(part);
        if (attribute) return this.attrs[attribute[1]] === attribute[2];
        return /^[a-z]+$/.test(part) && part.toUpperCase() === this._tag;
      });
    }
    get shadowRoot() { return null; }
    setAttribute(name, value) { this.attrs[name] = String(value); this.mutated?.(name); }
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
    removeAttribute(name) { delete this.attrs[name]; }
    getAttributeNames() { return Object.keys(this.attrs); }
    attachShadow() { return new ShadowRootF(this); }
    getBoundingClientRect() { return this.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    focus() { doc.focusNode(this); }
    showPopover() { this.popoverOpen = true; }
    hidePopover() { this.popoverOpen = false; }
  }
  class DocumentFragmentF extends NodeF {
    querySelectorAll(selector) { return NodeF.prototype.querySelectorAll.call(this, selector); }
  }
  class ShadowRootF extends DocumentFragmentF {
    constructor(host) { super(); this.host = host; host.closedRoot = this; }
    get activeElement() { const focused = doc.focused; return focused && this.contains(focused) ? focused : null; }
    // The element under the pointer inside this root: the one a test clicks.
    elementFromPoint(x, y) { return doc.pointed && this.contains(doc.pointed) ? doc.pointed : doc.hit(x, y); }
  }
  class DocumentF extends NodeF {
    constructor() { super(); this._root = new ElementF("html"); this._body = new ElementF("body"); this._root.append(this._body); this._active = null; this._visibility = "visible"; }
    get documentElement() { return this._root; }
    get body() { return this._body; }
    get activeElement() { return this._active; }
    get visibilityState() { return this._visibility; }
    createElement(tag) { const node = new (tag === "input" ? Input : ElementF)(tag); this.created?.push(node); return node; }
    createElementNS(_ns, tag) { return new ElementF(tag); }
    querySelector() { return null; }
    querySelectorAll(selector) { return this._root.querySelectorAll(selector); }
    elementFromPoint(x, y) { return this.hit(x, y); }
    hit(x, y) {
      if (this.cover) return this.cover;
      const hosts = this._root.children.filter((child) => child.closedRoot);
      if (hosts.length) return hosts[hosts.length - 1];
      return [...this._root.descendants()].find((node) => node instanceof Input && node.rect.width &&
        x >= node.rect.left && x <= node.rect.right && y >= node.rect.top && y <= node.rect.bottom) || null;
    }
    fire(type, init = {}) {
      const event = { type, isTrusted: true, defaultPrevented: false, detail: 0, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...init };
      event.composedPath ||= () => [event.target];
      silent(this, event);
      return event;
    }
    outer(node) {
      let root = node;
      while (root.parent) root = root.parent;
      return root instanceof ShadowRootF ? this.outer(root.host) : node;
    }
    bubble(node, type, relatedTarget) {
      for (let current = node; current && !(current instanceof DocumentF); current = current.parent) {
        silent(current, { type, target: node, relatedTarget, isTrusted: true });
      }
    }
    focusNode(node) {
      const previousInner = this.focused;
      const previousOuter = this._active;
      const outer = this.outer(node);
      this.focused = node;
      if (previousInner && previousInner !== node) this.bubble(previousInner, "focusout", node);
      if (previousOuter && previousOuter !== outer) this.fire("focusout", { target: previousOuter });
      this._active = outer;
      this.bubble(node, "focusin", previousInner);
      this.fire("focusin", { target: outer });
    }
  }
  class Input extends ElementF {
    constructor(type, attrs = {}, value = "") {
      super("input");
      if (typeof type === "string" && type !== "input") this.type = type; else this.type = "text";
      this._value = value;
      this.disabled = false;
      this.readOnly = false;
      this.form = null;
      this.nativeSets = 0;
      Object.assign(this.attrs, attrs);
      this.rect = { left: 100, top: 100, right: 400, bottom: 130, width: 300, height: 30 };
    }
    getClientRects() { return this.rect.width ? [this.rect] : []; }
    scrollIntoView() { this.scrolled = (this.scrolled || 0) + 1; if (this.scrollTo) this.rect = this.scrollTo; }
  }
  Object.defineProperty(Input.prototype, "value", {
    get() { return this._value; },
    set(value) { this.nativeSets++; this._value = value; },
    configurable: true,
  });
  class Form extends ElementF {
    constructor() { super("form"); this.submitted = 0; }
    submit() { this.submitted++; }
  }
  class Label extends ElementF {}
  doc = new DocumentF();
  return { doc, Node: NodeF, Element: ElementF, Input, Form, Label, ShadowRoot: ShadowRootF, DocumentFragment: DocumentFragmentF, Document: DocumentF, EventTarget: EventTargetF };
}

async function page({ protocol = "https:", reply = () => ({ status: "none" }), build, before, intersection = true, firefox = false, guard = false, lateReports = false } = {}) {
  const dom = makeDom();
  const { doc, Input, Form } = dom;
  const form = new Form();
  const username = new Input("email", { name: "email" }, "");
  const password = new Input("password", { name: "password" }, "");
  username.form = form;
  password.form = form;
  username.rect = { left: 100, top: 100, right: 400, bottom: 130, width: 300, height: 30 };
  password.rect = { left: 100, top: 140, right: 400, bottom: 170, width: 300, height: 30 };
  form.append(username, password);
  doc.body.append(form);
  build?.(dom, { form, username, password });
  const requests = [];
  const timers = [];
  const clock = { now: 1000 };
  const created = [];
  doc.created = created;
  const visibility = { visible: true };
  const observers = [];
  const intersections = [];
  const userActivation = { isActive: true };
  const window = Object.assign(new dom.EventTarget(), { innerWidth: 1200, innerHeight: 800 });
  window.top = window;
  doc.window = window;
  const context = vm.createContext({
    window, document: doc, location: { protocol, host: "example.com" }, crypto: globalThis.crypto,
    navigator: { userActivation },
    Document: dom.Document, ShadowRoot: dom.ShadowRoot, DocumentFragment: dom.DocumentFragment, Element: dom.Element,
    Node: dom.Node, EventTarget: dom.EventTarget,
    HTMLInputElement: Input, HTMLFormElement: Form, HTMLLabelElement: dom.Label,
    getComputedStyle: (node) => node.computed,
    performance: { now: () => clock.now },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cancelled = true; },
    MutationObserver: class { constructor(callback) { this.callback = callback; observers.push(this); } observe(node) { node.mutated = (name, target = node) => this.active && this.callback([{ target, attributeName: name }]); this.active = true; } disconnect() { this.active = false; } },
    ...(intersection ? { IntersectionObserver: class {
      constructor(callback) { this.callback = callback; intersections.push(this); }
      // lateReports: the test sends each report itself (report()), as a real observer does after its delay.
      observe(target) { this.target = target; if (!lateReports) queueMicrotask(() => this.callback([{ target, isVisible: visibility.visible, isIntersecting: true }])); }
      unobserve() {}
    }, IntersectionObserverEntry: class { get isVisible() { return false; } } } : {}),
    // Firefox: IntersectionObserver v1 only (no isVisible, no trackVisibility).
    ...(firefox ? { IntersectionObserver: class { constructor() {} observe() {} unobserve() {} }, IntersectionObserverEntry: class {} } : {}),
    Event: class { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } },
    chrome: { runtime: { sendMessage: async (message) => { requests.push(message); return reply(message); } } },
  });
  // guard.js runs at document_start, before any page script; the page's listeners come next.
  if (guard) vm.runInContext(guardSource, context);
  before?.(dom, { form, username, password, context });
  vm.runInContext(fieldsSource, context);
  vm.runInContext(profilesSource, context);
  vm.runInContext(source, context);
  await settle();
  const hosts = () => doc._root.children.filter((child) => child.closedRoot);
  const inside = (host) => [...host.closedRoot.descendants()];
  return {
    ...dom, doc, window, form, username, password, requests, timers, clock, created, hosts, inside, visibility, userActivation,
    // A real submit follows a key press or click: that is the user activation a capture consumes.
    submit: async (isTrusted, { activate = true } = {}) => {
      if (activate) doc.fire("keydown", { key: "Enter", target: password });
      doc.fire("submit", { isTrusted, target: form });
      await settle();
    },
    focus: async (node) => { node.focus(); await settle(); },
    report: async (isVisible) => { for (const io of intersections) if (io.target) io.callback([{ target: io.target, isVisible, isIntersecting: true }]); await settle(); },
    runTimers: async () => { for (const timer of timers.splice(0)) if (!timer.cancelled) timer.callback(); await settle(); },
    find: (host, predicate) => inside(host).find(predicate),
    click: async (node, init = {}) => { doc.pointed = node; node.dispatchEvent({ type: "click", isTrusted: true, detail: 1, clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {}, ...init }); doc.pointed = null; await settle(); },
    key: async (node, key, init = {}) => { node.dispatchEvent({ type: "keydown", key, isTrusted: true, preventDefault() {}, stopPropagation() {}, ...init }); await settle(); },
  };
}

const settle = () => new Promise(setImmediate);
const textOf = (node) => node.textContent;

test("HTTP pages do not suggest or capture accounts", async () => {
  const state = await page({ protocol: "http:" });
  assert.equal(state.requests.length, 0);
  assert.equal(state.created.length, 0);
});

test("capture rejects scripted submits and mismatched confirmation passwords", async () => {
  const state = await page({ reply: (message) => message.action === "capture_submitted_login" ? { status: "already_saved" } : { status: "none" } });
  state.username._value = "synthetic-user";
  state.password._value = "synthetic-password";
  await state.submit(false);
  assert.equal(state.requests.some(request => request.action === "capture_submitted_login"), false);
  const newPassword = new state.Input("password", { autocomplete: "new-password" }, "new-synthetic-password");
  const confirmation = new state.Input("password", { autocomplete: "new-password" }, "different-password");
  state.form.append(newPassword, confirmation);
  await state.submit(true);
  assert.equal(state.requests.some(request => request.action === "capture_submitted_login"), false);
  confirmation._value = newPassword._value;
  await state.submit(true);
  const captures = state.requests.filter(request => request.action === "capture_submitted_login");
  assert.equal(captures.length, 1);
  assert.equal(captures[0].password, "new-synthetic-password");
  assert.equal(captures[0].username, "synthetic-user");
  assert.equal(captures[0].origin, undefined, "the page never names its own origin");
  await state.submit(true);
  assert.equal(state.requests.filter(request => request.action === "capture_submitted_login").length, 1, "the same submit is captured once");
  assert.equal(state.form.submitted, 0);
});

const savePrompt = { id: "item-1", kind: "save", host: "example.com", username: "synthetic-user", locked: false };
// The page after a sign-in went through: no sign-in form on it (an Update card waits for that).
const signedIn = (_dom, { form }) => form.remove();

test("a submitted login shows a save card that stays after the form disappears", async () => {
  const state = await page({ reply: (message) => message.action === "capture_submitted_login" ? { status: "review", prompt: savePrompt, theme: "dark" } : { status: "none" } });
  state.username._value = "synthetic-user";
  state.password._value = "synthetic-password";
  await state.submit(true);
  const [card] = state.hosts();
  assert.ok(card, "card shown");
  const text = textOf(card.closedRoot);
  assert.match(text, /Save login for example\.com\?/);
  assert.match(text, /synthetic-user/);
  assert.equal(text.includes("synthetic-password"), false, "the password is masked");
  assert.match(card.getAttribute("style"), /opacity:1 !important/);
  state.form.remove();
  await state.runTimers();
  assert.equal(card.isConnected, true);
});

test("the save card is re-shown after navigation and needs a trusted, delayed click", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt }
    : message.action === "inline_approve" ? { status: "saved" } : { status: "none" } });
  assert.equal(state.requests[0].action, "inline_pending");
  const [card] = state.hosts();
  const save = state.find(card, (node) => node.attrs["data-decision"] === "save");
  await state.click(save, { isTrusted: false });
  await state.click(save);
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "too soon and untrusted clicks are ignored");
  state.clock.now += 450;
  await state.click(save, { isTrusted: false });
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "synthetic clicks never count");
  state.doc.cover = { id: "page-overlay" };
  await state.click(save, { detail: 1, clientX: 10, clientY: 10 });
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "a covered card is not clickable");
  state.doc.cover = null;
  await state.click(save);
  const approvals = state.requests.filter((request) => request.action === "inline_approve");
  assert.deepEqual(approvals.map(({ id, decision }) => ({ id, decision })), [{ id: "item-1", decision: "save" }]);
  assert.match(textOf(card.closedRoot), /Saved ✓/);
  await state.runTimers();
  assert.equal(card.isConnected, false, "feedback hides itself");
});

test("restyling the card from the page restarts the activation delay", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [card] = state.hosts();
  state.clock.now += 450;
  card.setAttribute("style", "opacity:0");
  assert.match(card.getAttribute("style"), /opacity:1 !important/, "style is repaired");
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false);
});

test("an update prompt offers Update and switches to a fresh review when approval expires", async () => {
  let approvals = 0;
  const state = await page({ build: signedIn, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, kind: "update" } }
    : message.action === "inline_approve" ? (++approvals === 1 ? { status: "review", message: "Approval expired.", prompt: { ...savePrompt, kind: "update" } } : { status: "updated" })
    : { status: "none" } });
  const [card] = state.hosts();
  assert.match(textOf(card.closedRoot), /Update password for synthetic-user\?/);
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "update"));
  assert.match(textOf(card.closedRoot), /Approval expired/);
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "update"));
  assert.equal(approvals, 1, "the new button needs its own delay");
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "update"));
  assert.match(textOf(card.closedRoot), /Updated ✓/);
});

const accounts = { status: "ok", theme: "system", accounts: [{ id: "a", title: "Work", username: "alice@example.com" }, { id: "b", title: "Home", username: "bob" }] };

test("logos: rows show the tinted letter, and the site's logo on a canvas in the closed root when the page's list carries one", async () => {
  const LOGO = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");
  const decoded = [];
  const withAvatars = (icon) => ({
    reply: (message) => message.action === "inline_query" ? { ...accounts, ...(icon ? { icon } : {}) } : { status: "none" },
    before: (dom, { context }) => {
      context.window.devicePixelRatio = 2;
      Object.assign(context, { atob, Blob,
        createImageBitmap: async (blob) => { decoded.push(blob.type); return { width: 32, height: 32 }; } });
      dom.Element.prototype.getContext = function () { this.drawn = []; return { drawImage: (...args) => this.drawn.push(args) }; };
      vm.runInContext(avatarSource, context);
    },
  });
  const lettered = await page(withAvatars(null));
  await lettered.focus(lettered.password);
  await settle();
  let options = lettered.inside(lettered.hosts()[0]).filter((node) => node.attrs.role === "option");
  const tint = vm.runInNewContext(`${avatarSource}; NuvoriAvatar.tintIndex("Work")`);
  assert.equal(options[0].children[0].className, `avatar tint-${tint}`);
  assert.equal(options[0].children[0].attrs["aria-hidden"], "true");
  assert.equal(textOf(options[0].children[0]), "W");
  assert.equal(decoded.length, 0);

  const logo = await page(withAvatars(LOGO));
  await logo.focus(logo.password);
  for (let i = 0; i < 5; i++) await settle();
  options = logo.inside(logo.hosts()[0]).filter((node) => node.attrs.role === "option");
  for (const option of options) {
    const avatar = option.children[0];
    assert.equal(avatar.className, "avatar site");
    const [canvas] = avatar.children;
    assert.equal(canvas._tag, "CANVAS");
    assert.equal(canvas.attrs.width, "44", "22 CSS pixels at the screen's density");
    assert.equal(canvas.drawn.length, 1);
  }
  assert.deepEqual(decoded, ["image/png"], "decoded once for the list");
});

test("focusing a password field shows matching accounts under it and fills on a trusted, delayed click", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice@example.com", password: "synthetic-secret" } : { status: "none" } });
  await state.focus(state.password);
  assert.ok(state.requests.some((request) => request.action === "inline_query"));
  const [dropdown] = state.hosts();
  assert.match(dropdown.getAttribute("style"), /top:174px !important;left:100px !important;width:300px/);
  const options = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  assert.equal(options.length, 2);
  assert.match(textOf(options[0]), /Work.*alice@example\.com/);
  assert.equal(state.find(dropdown, (node) => node.attrs.role === "listbox") !== undefined, true);
  await state.click(options[0], { isTrusted: false });
  await state.click(options[0]);
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false);
  state.clock.now += 450;
  await state.click(options[0], { isTrusted: false });
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false, "synthetic clicks never fill");
  await state.click(options[0]);
  assert.deepEqual(state.requests.filter((request) => request.action === "inline_fill").map(({ credentialId, want }) => ({ credentialId, want })), [{ credentialId: "a", want: "both" }]);
  assert.equal(state.username.value, "alice@example.com");
  assert.equal(state.password.value, "synthetic-secret");
  assert.ok(state.password.nativeSets > 0, "native value setter used");
  assert.deepEqual(state.password.dispatched, ["input", "change"]);
  assert.equal(state.form.submitted, 0, "never submits");
  assert.equal(dropdown.isConnected, false, "closes after filling");
});

test("keyboard: ArrowDown enters the list, Enter selects, Escape returns to the field", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "bob", password: "synthetic-secret" } : { status: "none" } });
  await state.focus(state.username);
  const [dropdown] = state.hosts();
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  const options = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  assert.equal(options[0].attrs["aria-selected"], "true");
  assert.equal(state.doc.focused, options[0]);
  await state.runTimers();
  assert.equal(dropdown.isConnected, true, "moving focus into the list keeps it open");
  const panel = state.find(dropdown, (node) => node.className === "panel");
  await state.key(panel, "ArrowDown");
  assert.equal(options[1].attrs["aria-selected"], "true");
  await state.key(panel, "Escape");
  assert.equal(dropdown.isConnected, false);
  assert.equal(state.doc.focused, state.username);
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  const [reopened] = state.hosts();
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  const reopenedPanel = state.find(reopened, (node) => node.className === "panel");
  await state.key(reopenedPanel, "Enter");
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false, "Enter right after opening is ignored");
  state.clock.now += 450;
  await state.key(reopenedPanel, "Enter", { isTrusted: false });
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false);
  await state.key(reopenedPanel, "Enter");
  assert.equal(state.requests.filter((request) => request.action === "inline_fill")[0].credentialId, "a");
  assert.equal(state.password.value, "synthetic-secret");
});

test("locked, offline and empty states are shown with their own message", async () => {
  for (const [reply, pattern] of [
    [{ status: "locked" }, /Nuvori is locked\. Unlock it to fill this site\./],
    [{ status: "offline" }, /Nuvori for Windows isn't running\./],
    [{ status: "host_missing" }, /Can't reach Nuvori for Windows/],
  ]) {
    const state = await page({ reply: (message) => message.action === "inline_query" ? reply : { status: "none" } });
    await state.focus(state.password);
    const [dropdown] = state.hosts();
    assert.match(textOf(dropdown.closedRoot), pattern);
    assert.equal(state.find(dropdown, (node) => node.attrs.role === "status").attrs.role, "status");
  }
});

test("Most used: the login the app marks gets a flame named Most used after its title, and only that one", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query"
    ? { status: "ok", accounts: [{ id: "a", title: "Work", username: "alice", mostUsed: true, passkey: true, favorite: true }, { id: "b", title: "Home", username: "bob" }] }
    : { status: "none" } });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  const options = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  const marks = state.inside(dropdown).filter((node) => node.attrs.role === "img");
  // The star, the passkey fingerprint, then the flame, as in the Windows app's Passwords list.
  assert.deepEqual(marks.map((mark) => mark.attrs["aria-label"]), ["Favorite", "Passkey saved", "Most used"]);
  assert.ok(marks.every((mark) => options[0].contains(mark) && !options[1].contains(mark)));
  // Inline SVG, hidden from screen readers itself: the mark's own label names it.
  for (const mark of marks) {
    const [svg] = [...mark.descendants()];
    assert.equal(svg.tagName, "SVG");
    assert.equal(svg.attrs["aria-hidden"], "true");
  }
  // The title still reads as before. The passkey is an icon now, not the word "Passkey".
  assert.match(textOf(options[0]), /Work/);
  assert.doesNotMatch(textOf(options[0]), /Passkey/);
  assert.equal(options[0].children[1].children[0].className, "title-line");
  assert.equal(options[1].children[1].children[0].className, "title");
});

test("passkey_mark: a login with a passkey gets a fingerprint named Passkey saved after its title, not a text tag", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query"
    ? { status: "ok", accounts: [{ id: "a", title: "Work", username: "alice", passkey: true }, { id: "b", title: "Home", username: "bob", passkey: "yes" }] }
    : { status: "none" } });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  const options = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  const marks = state.inside(dropdown).filter((node) => node.attrs.role === "img");
  assert.deepEqual(marks.map((mark) => mark.attrs["aria-label"]), ["Passkey saved"]);
  assert.equal(marks[0].className, "passkey-mark");
  assert.ok(options[0].contains(marks[0]), "only a true value counts");
  assert.equal(options[0].children[1].children[0].className, "title-line");
  assert.equal(options[0].children.length, 2, "no tag after the text");
  assert.equal(options[1].children[1].children[0].className, "title");
});

test("a site with no saved login gets no popup on focus; the Down key asks for the list", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? { status: "ok", accounts: [] } : { status: "none" } });
  await state.focus(state.password);
  assert.ok(state.hosts().every((host) => !host.popoverOpen), "nothing to offer is not worth a popup");
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  const [dropdown] = state.hosts();
  assert.equal(dropdown.popoverOpen, true);
  assert.match(textOf(dropdown.closedRoot), /No login saved for this site yet/);
});

test("the account used on the previous page is marked, and an identifier-first submit is remembered", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query"
    ? { status: "ok", accounts: [{ id: "b", title: "Home", username: "bob", recent: true }, { id: "a", title: "Work", username: "alice" }] }
    : { status: "none" } });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  const options = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  assert.match(textOf(options[0]), /Continue/);
  assert.doesNotMatch(textOf(options[1]), /Continue/);
  const related = await page({ reply: (message) => message.action === "inline_query"
    ? { status: "ok", accounts: [{ id: "c", title: "Login", username: "carol", related: true }] } : { status: "none" } });
  await related.focus(related.password);
  const [relatedList] = related.hosts();
  assert.match(textOf(relatedList.closedRoot), /Same site/);
  assert.doesNotMatch(textOf(relatedList.closedRoot), /Passkey/);
  // "passkey_mark": the row shows the passkey fingerprint after the title, and keeps any other tag.
  const withPasskey = await page({ reply: (message) => message.action === "inline_query"
    ? { status: "ok", accounts: [{ id: "d", title: "Login", username: "dana", related: true, passkey: true }] } : { status: "none" } });
  await withPasskey.focus(withPasskey.password);
  const [passkeyList] = withPasskey.hosts();
  const [passkeyRow] = withPasskey.inside(passkeyList).filter((node) => node.attrs.role === "option");
  assert.match(textOf(passkeyRow), /Same site/);
  assert.ok(withPasskey.inside(passkeyList).some((node) => node.attrs["aria-label"] === "Passkey saved" && passkeyRow.contains(node)));

  // An identifier-first page: only the account field is there.
  const first = await page({ before: (dom, { password }) => password.remove() });
  first.username.value = "bob@example.com";
  await first.submit(true);
  const remembered = first.requests.filter((message) => message.action === "remember_username");
  assert.deepEqual(remembered.map((message) => message.username), ["bob@example.com"]);
  assert.equal(first.requests.some((message) => message.action === "capture_submitted_login"), false);

  // A script submit without a user gesture is not remembered.
  const scripted = await page({ before: (dom, { password }) => password.remove() });
  scripted.username.value = "mallory";
  scripted.userActivation.isActive = false;
  await scripted.submit(true, { activate: false });
  assert.equal(scripted.requests.some((message) => message.action === "remember_username"), false);
});

test("turned-off suggestions stay quiet, and Don't suggest needs a trusted click", async () => {
  const off = await page({ reply: (message) => message.action === "inline_query" ? { status: "disabled" } : { status: "none" } });
  await off.focus(off.password);
  assert.equal(off.hosts().length, 0);
  const state = await page({ reply: (message) => message.action === "inline_query" ? accounts : { status: "ok" } });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  const button = state.find(dropdown, (node) => node.tagName === "BUTTON" && node.textContent === "Don't suggest on this site");
  await state.click(button, { isTrusted: false });
  assert.equal(state.requests.some((request) => request.action === "inline_dont_suggest"), false);
  state.clock.now += 450;
  await state.click(button);
  assert.equal(state.requests.some((request) => request.action === "inline_dont_suggest"), true);
  assert.equal(dropdown.isConnected, false);
});

test("hidden fields are never filled and no password is requested without a visible target", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice", password: "synthetic-secret" } : { status: "none" } });
  await state.focus(state.username);
  const [dropdown] = state.hosts();
  state.form.computed = { visibility: "visible", display: "block", opacity: "0" };
  state.clock.now += 450;
  await state.click(state.inside(dropdown).find((node) => node.attrs.role === "option"));
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false);
  assert.equal(state.password.value, "");
  assert.match(textOf(state.hosts()[0].closedRoot), /No visible sign-in field/);
});

test("a sign-up form never lists saved logins", async () => {
  const state = await page({
    reply: (message) => message.action === "inline_query" ? accounts : { status: "none" },
    build: (_dom, { password }) => { password.attrs.autocomplete = "new-password"; },
  });
  await state.focus(state.password);
  assert.equal(state.requests.some((request) => request.action === "inline_query"), false);
  assert.equal(state.hosts().length, 0);
});

// --- Strong passwords on sign-up and change-password forms ---------------------

/** A sign-up form: email, new password and its confirmation, each with its own box on screen. */
const signUp = (attrs = {}) => (dom, { form, password }) => {
  Object.assign(password.attrs, { autocomplete: "new-password", ...attrs });
  const confirm = new dom.Input("password", { name: "confirm_password" }, "");
  confirm.form = form;
  confirm.rect = { left: 100, top: 180, right: 400, bottom: 210, width: 300, height: 30 };
  form.append(confirm);
};
const confirmOf = (state) => state.form.children.find((node) => node.attrs?.name === "confirm_password");
const generated = (overrides = {}) => (message) => message.action === "generate_offer" ? { status: "ok", theme: "system" }
  : message.action === "generate_password" ? { status: "ok", password: "Gen-erated-Pass-2024", theme: "system", ...overrides } : { status: "none" };

test("sign-up: a new-password field offers a strong password and fills it into both fields on a trusted, delayed click", async () => {
  const state = await page({ reply: generated(), build: signUp({ maxlength: "16", passwordrules: "required: upper; required: digit;" }) });
  state.username.value = " new@example.com ";
  await state.focus(state.password);
  assert.equal(state.requests.some((request) => request.action === "inline_query"), false, "never lists saved logins here");
  const [dropdown] = state.hosts();
  assert.match(textOf(dropdown.closedRoot), /New password.*Use a strong password.*Nuvori keeps a copy until you save it/);
  const [option] = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  await state.click(option);
  state.clock.now += 450;
  await state.click(option, { isTrusted: false });
  assert.equal(state.requests.some((request) => request.action === "generate_password"), false, "only a trusted click after the delay");
  await state.click(option);
  const asked = state.requests.filter((request) => request.action === "generate_password");
  assert.equal(asked.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(asked[0].rules)), { passwordrules: "required: upper; required: digit;", maxLength: 16, minLength: 0 });
  assert.equal(asked[0].username, "new@example.com");
  assert.equal(asked[0].titleHint, "example.com");
  assert.equal(state.password.value, "Gen-erated-Pass-2024");
  assert.equal(confirmOf(state).value, "Gen-erated-Pass-2024");
  assert.deepEqual(confirmOf(state).dispatched, ["input", "change"]);
  assert.equal(state.form.submitted, 0, "never submits");
  assert.equal(dropdown.isConnected, false);
  const card = state.hosts().find((host) => /Strong password filled/.test(textOf(host.closedRoot)));
  assert.match(textOf(card.closedRoot), /Nuvori keeps a copy in Pending until you save the login/);
  // Back in the filled field: no list until the user asks for one.
  const before = state.requests.length;
  await state.focus(state.username);
  await state.focus(state.password);
  assert.equal(state.requests.slice(before).some((request) => request.action === "generate_offer"), false);
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  assert.equal(state.requests.slice(before).some((request) => request.action === "generate_offer"), true, "the Down key asks again");
});

test("sign-up: Enter on the offer makes the password; a note says when the site's rules couldn't be followed", async () => {
  const state = await page({ reply: generated({ note: "rules" }), build: signUp() });
  await state.focus(confirmOf(state));
  const [dropdown] = state.hosts();
  state.doc.fire("keydown", { key: "ArrowDown", target: confirmOf(state) });
  await settle();
  const panel = state.find(dropdown, (node) => node.className === "panel");
  state.clock.now += 450;
  await state.key(panel, "Enter");
  assert.equal(state.password.value, "Gen-erated-Pass-2024");
  assert.equal(confirmOf(state).value, "Gen-erated-Pass-2024");
  assert.ok(state.hosts().some((host) => /couldn't follow all of this site's password rules/.test(textOf(host.closedRoot))));
});

test("sign-in forms and change forms' current password never offer a strong password", async () => {
  const signIn = await page({ reply: (message) => message.action === "inline_query" ? accounts : generated()(message) });
  await signIn.focus(signIn.password);
  assert.equal(signIn.requests.some((request) => request.action === "generate_offer"), false);
  const change = await page({
    reply: (message) => message.action === "inline_query" ? accounts : generated()(message),
    build: (dom, { form, password }) => {
      password.attrs.autocomplete = "current-password";
      for (const [name, top] of [["new_password", 180], ["confirm_password", 220]]) {
        const field = new dom.Input("password", { name }, "");
        field.form = form;
        field.rect = { left: 100, top, right: 400, bottom: top + 30, width: 300, height: 30 };
        form.append(field);
      }
    },
  });
  await change.focus(change.password);
  assert.equal(change.requests.some((request) => request.action === "generate_offer"), false, "the current password lists saved logins");
  assert.equal(change.requests.some((request) => request.action === "inline_query"), true);
  const fresh = change.form.children.find((node) => node.attrs?.name === "new_password");
  await change.focus(fresh);
  assert.equal(change.requests.filter((request) => request.action === "generate_offer").length, 1, "the new password offers one");
  const [dropdown] = change.hosts().filter((host) => /Use a strong password/.test(textOf(host.closedRoot)));
  change.clock.now += 450;
  await change.click(change.inside(dropdown).find((node) => node.attrs.role === "option"));
  assert.equal(fresh.value, "Gen-erated-Pass-2024");
  assert.equal(change.form.children.find((node) => node.attrs?.name === "confirm_password").value, "Gen-erated-Pass-2024");
  assert.equal(change.password.value, "", "the current password is left alone");
});

test("sign-up: turned-off suggestions stay quiet, and a refusal fills nothing and says why", async () => {
  const off = await page({ reply: (message) => message.action === "generate_offer" ? { status: "disabled" } : { status: "none" }, build: signUp() });
  await off.focus(off.password);
  assert.equal(off.hosts().length, 0);
  const missing = await page({ reply: generated({ status: "host_missing", password: undefined }), build: signUp() });
  await missing.focus(missing.password);
  const [dropdown] = missing.hosts();
  missing.clock.now += 450;
  await missing.click(missing.inside(dropdown).find((node) => node.attrs.role === "option"));
  assert.equal(missing.password.value, "");
  assert.match(textOf(missing.hosts()[0].closedRoot), /Can't reach Nuvori for Windows/);
});

test("sign-up: no password is asked for without a visible new-password field", async () => {
  const state = await page({ reply: generated(), build: signUp() });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  state.form.computed = { visibility: "visible", display: "block", opacity: "0" };
  state.clock.now += 450;
  await state.click(state.inside(dropdown).find((node) => node.attrs.role === "option"));
  assert.equal(state.requests.some((request) => request.action === "generate_password"), false);
  assert.equal(state.password.value, "");
  assert.match(textOf(state.hosts()[0].closedRoot), /No visible password field to fill/);
});

// --- Additive host features ---------------------------------------------------

test("a password-only form is offered with an empty username; the card shows No username and an editable name", async () => {
  const prompt = { id: "item-2", kind: "save", host: "router.example", username: "", title: "Router", canTitle: true, choices: [], locked: false };
  const state = await page({
    reply: (message) => message.action === "capture_submitted_login" ? { status: "review", prompt } : message.action === "inline_approve" ? { status: "saved" } : { status: "none" },
    build: (_dom, { form, username }) => { form.children.splice(form.children.indexOf(username), 1); username.parent = null; },
  });
  state.password._value = "synthetic-password";
  await state.submit(true);
  const capture = state.requests.find((request) => request.action === "capture_submitted_login");
  assert.equal(capture.username, "");
  assert.equal(capture.titleHint, "example.com");
  const [card] = state.hosts();
  assert.match(textOf(card.closedRoot), /No username/);
  const name = state.find(card, (node) => node.tagName === "INPUT");
  assert.equal(name.value, "Router");
  name.value = "Home router";
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  const approve = state.requests.find((request) => request.action === "inline_approve");
  assert.equal(approve.title, "Home router");
});

test("without login_title the card has no name field and sends no title", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, canTitle: false } } : { status: "saved" } });
  const [card] = state.hosts();
  assert.equal(state.find(card, (node) => node.tagName === "INPUT"), undefined);
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.equal("title" in state.requests.find((request) => request.action === "inline_approve"), false);
});

test("a numeric PIN with no account field is never captured", async () => {
  const state = await page({ build: (_dom, { form, username, password }) => {
    form.children.splice(form.children.indexOf(username), 1); username.parent = null; password.attrs.inputmode = "numeric";
  } });
  state.password._value = "1234";
  await state.submit(true);
  assert.equal(state.requests.some((request) => request.action === "capture_submitted_login"), false);
});

test("several saved accounts: Update waits until one is picked with a trusted click", async () => {
  const choices = [{ id: "a", title: "Personal", username: "u" }, { id: "b", title: "Work", username: "u" }];
  const state = await page({ build: signedIn, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, kind: "update", choices } }
    : message.action === "inline_approve" ? { status: "updated" } : { status: "none" } });
  const [card] = state.hosts();
  assert.match(textOf(card.closedRoot), /Choose which saved account to update/);
  const rows = state.inside(card).filter((node) => node.attrs.role === "radio");
  assert.equal(rows.length, 2);
  assert.match(textOf(rows[1]), /Work/);
  const update = state.find(card, (node) => node.attrs["data-decision"] === "update");
  state.clock.now += 450;
  await state.click(update);
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "no account picked yet");
  await state.click(rows[1], { isTrusted: false });
  assert.equal(rows[1].attrs["aria-checked"], "false");
  await state.click(rows[1]);
  assert.equal(rows[1].attrs["aria-checked"], "true");
  await state.click(update);
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "picking restarts the delay");
  state.clock.now += 450;
  await state.click(update);
  const approve = state.requests.find((request) => request.action === "inline_approve");
  assert.deepEqual({ decision: approve.decision, credentialId: approve.credentialId }, { decision: "update", credentialId: "b" });
  assert.match(textOf(card.closedRoot), /Updated ✓/);
});

// --- Security review regressions ----------------------------------------------

const captureReply = (status = "review") => (message) => message.action === "capture_submitted_login"
  ? (status === "review" ? { status, prompt: savePrompt } : { status }) : { status: "none" };

/** A button inside the test form: `type` "submit", "button" or "" (a <button> with no type sends its form). */
function formButton(state, type, text, attrs = {}) {
  const button = new state.Element("button");
  button.type = type || "submit";
  button.form = state.form;
  button._text = text;
  Object.assign(button.attrs, attrs);
  state.form.append(button);
  return button;
}
const capturesOf = (state) => state.requests.filter((request) => request.action === "capture_submitted_login");

test("a sign-in button of type=button inside a form captures the login, a show-password toggle never does", async () => {
  const state = await page({ reply: captureReply() });
  state.username._value = "alice@example.com";
  state.password._value = "typed-secret";
  const eye = formButton(state, "button", "", { "aria-label": "Show password" });
  await state.click(eye);
  assert.equal(capturesOf(state).length, 0, "the eye button is not a submit");
  const signIn = formButton(state, "button", "Sign in");
  await state.click(signIn);
  assert.equal(capturesOf(state).length, 1);
  assert.equal(capturesOf(state)[0].username, "alice@example.com");
  assert.equal(capturesOf(state)[0].password, "typed-secret");
  assert.equal(capturesOf(state)[0].kind, "login");
});

test("a submit button whose click the page cancels still captures; an uncancelled one leaves it to submit", async () => {
  const state = await page({ reply: captureReply() });
  state.username._value = "alice";
  state.password._value = "secret-1";
  const submit = formButton(state, "submit", "Log in");
  await state.click(submit);
  await state.runTimers();
  assert.equal(capturesOf(state).length, 0, "the form's own submit event captures it");
  await state.click(submit, { defaultPrevented: true });
  await state.runTimers();
  assert.equal(capturesOf(state).length, 1, "a cancelled click never reaches submit");
});

test("Enter in a form that never fires submit still captures, once", async () => {
  const state = await page({ reply: captureReply() });
  state.username._value = "alice";
  state.password._value = "secret-2";
  await state.key(state.password, "Enter");
  assert.equal(capturesOf(state).length, 0, "waits for the key's own work first");
  await state.runTimers();
  assert.equal(capturesOf(state).length, 1);
  // The same login again in the same gesture is not a second capture.
  state.doc.fire("submit", { isTrusted: true, target: state.form });
  await settle();
  assert.equal(capturesOf(state).length, 1);
});

test("a password shown as text by a show-password button is still captured as the password", async () => {
  const state = await page({ reply: captureReply() });
  await state.focus(state.password); // The page shows it as a password field first.
  state.username._value = "alice";
  state.password._value = "shown-secret";
  state.password.type = "text";
  await state.submit(true);
  assert.equal(capturesOf(state).length, 1);
  assert.equal(capturesOf(state)[0].password, "shown-secret");
});

test("outside a form, a show-password toggle is never a capture; the sign-in button is", async () => {
  const state = await page({ reply: captureReply(), build: (dom, { form, username, password }) => {
    username.form = null;
    password.form = null;
    form.remove();
    dom.doc.body.append(username, password);
  } });
  state.username._value = "alice";
  state.password._value = "formless-secret";
  const eye = new state.Element("button");
  eye.type = "button";
  eye.attrs["aria-label"] = "Toggle password visibility";
  state.doc.body.append(eye);
  await state.click(eye);
  assert.equal(capturesOf(state).length, 0);
  const go = new state.Element("button");
  go.type = "button";
  go._text = "Continue";
  state.doc.body.append(go);
  await state.click(go);
  assert.equal(capturesOf(state).length, 1);
});

test("M1: a script submit without live user activation is never captured", async () => {
  const state = await page({ reply: captureReply() });
  state.username._value = "alice";
  state.password._value = "guess-1";
  state.userActivation.isActive = false;
  await state.submit(true);
  assert.equal(state.requests.some((request) => request.action === "capture_submitted_login"), false);
});

test("M1: one capture per user activation, on every capture path", async () => {
  const state = await page({ reply: captureReply("already_saved") });
  state.username._value = "alice";
  state.password._value = "guess-1";
  await state.submit(true);
  state.password._value = "guess-2";
  await state.submit(true, { activate: false }); // e.g. form.requestSubmit() in the same gesture
  const captures = () => state.requests.filter((request) => request.action === "capture_submitted_login");
  assert.equal(captures().length, 1);
  await state.submit(true);
  assert.equal(captures().length, 2, "a new key press allows the next capture");
  // Formless Enter and button paths need activation too.
  const loose = new state.Input("password", {}, "guess-3");
  state.doc.body.append(loose);
  state.doc.fire("keydown", { key: "Enter", target: loose, isTrusted: true });
  await settle();
  assert.equal(captures().length, 3);
  state.userActivation.isActive = false;
  loose._value = "guess-4";
  state.doc.fire("keydown", { key: "Enter", target: loose, isTrusted: true });
  const button = new state.Element("button");
  state.doc.body.append(button);
  state.doc.fire("click", { target: button, isTrusted: true, detail: 1 });
  await settle();
  assert.equal(captures().length, 3);
});

test("M1: an already-saved login shows the same kind of brief card as other outcomes", async () => {
  const state = await page({ reply: captureReply("already_saved") });
  state.username._value = "alice";
  state.password._value = "right-password";
  await state.submit(true);
  const [card] = state.hosts();
  assert.ok(card, "a card appears");
  assert.match(textOf(card.closedRoot), /Already saved/);
  await state.runTimers();
  assert.equal(card.isConnected, false);
});

test("P1: another popover, dialog or fullscreen change resets activation until visibility is re-confirmed", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [card] = state.hosts();
  const save = state.find(card, (node) => node.attrs["data-decision"] === "save");
  const popover = () => { const node = new state.Element("div"); node.attrs.popover = "auto"; return node; };
  for (const type of ["beforetoggle", "toggle", "fullscreenchange"]) {
    state.clock.now += 450;
    state.visibility.visible = false;
    state.doc.fire(type, { target: type === "fullscreenchange" ? new state.Element("div") : popover() });
    await settle(); // the observer re-reports: now covered
    await state.click(save);
    assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, `${type} blocks activation`);
    state.visibility.visible = true;
  }
  state.doc.fire("toggle", { target: popover() });
  await settle();
  await state.click(save);
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "the delay restarts");
  state.clock.now += 450;
  await state.click(save);
  assert.equal(state.requests.filter((request) => request.action === "inline_approve").length, 1);
});

test("P1: without an IntersectionObserver report, or with a failing hit test, nothing activates", async () => {
  const state = await page({ intersection: false, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [card] = state.hosts();
  state.clock.now += 1000;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false);
  const covered = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [other] = covered.hosts();
  covered.clock.now += 1000;
  covered.doc.cover = { id: "overlay" };
  const button = covered.find(other, (node) => node.attrs["data-decision"] === "save");
  await covered.click(button, { detail: 0 }); // keyboard-style activation is hit-tested too
  button.focus();
  covered.clock.now += 1000;
  await covered.click(button, { detail: 0 });
  assert.equal(covered.requests.some((request) => request.action === "inline_approve"), false);
});

test("L1: clobbered document and form properties don't change what the script sees", async () => {
  const state = await page({
    reply: (message) => message.action === "inline_query" ? accounts
      : message.action === "inline_fill" ? { status: "ok", username: "alice", password: "synthetic-secret" }
      : message.action === "capture_submitted_login" ? { status: "review", prompt: savePrompt } : { status: "none" },
    before: ({ doc, Element, Form }, { form }) => {
      const decoyForm = new Form();
      for (const [name, value] of Object.entries({ elementFromPoint: new Element("img"), documentElement: decoyForm, body: decoyForm,
        visibilityState: new Element("img"), activeElement: new Element("img"), querySelectorAll: new Element("img"),
        querySelector: new Element("img"), createElement: new Element("img"), addEventListener: new Element("img") })) {
        Object.defineProperty(doc, name, { value, configurable: true });
      }
      Object.defineProperty(form, "querySelectorAll", { value: new Element("input"), configurable: true });
    },
  });
  await state.focus(state.password);
  const host = state.doc._root.children.find((child) => child.closedRoot);
  assert.ok(host, "the dropdown is attached to the real document element");
  state.clock.now += 450;
  await state.click(state.inside(host).find((node) => node.attrs.role === "option"));
  assert.equal(state.password.value, "synthetic-secret");
  state.username._value = "alice";
  state.password._value = "new-password";
  await state.submit(true);
  assert.equal(state.requests.filter((request) => request.action === "capture_submitted_login").length, 1);
});

test("L3: off-screen fields are scrolled into view and hit-tested before filling", async () => {
  const fill = (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice", password: "synthetic-secret" } : { status: "none" };
  const state = await page({ reply: fill });
  state.password.rect = { left: 100, top: 2000, right: 400, bottom: 2030, width: 300, height: 30 };
  state.password.scrollTo = { left: 100, top: 600, right: 400, bottom: 630, width: 300, height: 30 };
  await state.focus(state.username);
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  assert.ok(state.password.scrolled >= 1);
  assert.equal(state.password.value, "synthetic-secret");
  const stuck = await page({ reply: fill });
  stuck.password.rect = { left: 100, top: 2000, right: 400, bottom: 2030, width: 300, height: 30 };
  await stuck.focus(stuck.username);
  stuck.clock.now += 450;
  await stuck.click(stuck.inside(stuck.hosts()[0]).find((node) => node.attrs.role === "option"));
  assert.equal(stuck.password.value, "", "a field that stays off screen is never filled");
  assert.equal(stuck.requests.find((request) => request.action === "inline_fill").want, "username");
});

test("P2: Space never chooses; keyboard activation waits after focus enters the list or card", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice", password: "synthetic-secret" } : { status: "none" } });
  await state.focus(state.username);
  const [dropdown] = state.hosts();
  state.clock.now += 1000;
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  const panel = state.find(dropdown, (node) => node.className === "panel");
  await state.key(panel, " ");
  await state.key(panel, "Enter");
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false, "Enter right after focus entered the list waits");
  state.clock.now += 450;
  await state.key(panel, " ");
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false, "Space never chooses");
  await state.key(panel, "Enter");
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), true);

  const cardPage = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [card] = cardPage.hosts();
  cardPage.clock.now += 1000;
  const save = cardPage.find(card, (node) => node.attrs["data-decision"] === "save");
  save.focus();
  await cardPage.click(save, { detail: 0 });
  assert.equal(cardPage.requests.some((request) => request.action === "inline_approve"), false, "keyboard activation right after focus entry waits");
  cardPage.clock.now += 450;
  await cardPage.click(save, { detail: 0 });
  assert.equal(cardPage.requests.filter((request) => request.action === "inline_approve").length, 1);
});

test("L4: the card shows the real host next to the suggested name", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending"
    ? { status: "ok", prompt: { ...savePrompt, host: "evil.example", title: "PayPal", canTitle: true } } : { status: "none" } });
  const [card] = state.hosts();
  const label = state.find(card, (node) => node.className === "name");
  assert.match(textOf(label), /Name.*evil\.example/);
  assert.equal(state.find(card, (node) => node.tagName === "INPUT").value, "PayPal");
});

// --- Cards, addresses and codes ------------------------------------------------

/** A page whose form holds `fields` (built from the Input class) instead of the login pair. */
const detailPage = (fields, options = {}) => page({
  ...options,
  build: (dom, parts) => {
    parts.form.replaceChildren();
    const built = fields(dom.Input);
    built.forEach((input, index) => { input.form = parts.form; input.rect = { left: 100, top: 100 + index * 40, right: 400, bottom: 130 + index * 40, width: 300, height: 30 }; });
    parts.form.append(...built);
  },
});

test("frames: a card frame reports its field and draws nothing; the top page lists cards next to the frame", async () => {
  // Inside a payment frame.
  const listeners = [];
  const posted = [];
  let number; let expiry;
  const inFrame = await detailPage((Input) => [
    number = new Input("tel", { autocomplete: "cc-number" }),
    expiry = new Input("text", { autocomplete: "cc-exp", placeholder: "MM / YY" }),
  ], { before: (dom, { context }) => {
    context.window.top = {};
    context.window.parent = { postMessage: (data) => posted.push(data) };
    context.chrome.runtime.id = "nuvori";
    context.chrome.runtime.onMessage = { addListener: (callback) => listeners.push(callback) };
  } });
  await inFrame.focus(number);
  const report = inFrame.requests.find((message) => message.action === "frame_field");
  assert.deepEqual([report.detail, report.rect.top, report.rect.width], ["card", 100, 300]);
  assert.match(report.nonce, /^[0-9a-f]{32}$/);
  assert.equal(posted.at(-1).nuvoriFrame, report.nonce, "the frame tells its parent window which frame it is");
  assert.equal(inFrame.hosts().length, 0, "no Nuvori UI inside a frame");
  assert.equal(inFrame.requests.some((message) => message.action === "inline_items" || message.action === "inline_pending"), false);
  const reply = (message, sender) => new Promise((resolve) => { for (const listener of listeners) listener(message, sender, resolve); });
  const ignored = await Promise.race([reply({ target: "nuvori-frame", action: "fill_item", kind: "card", card: { number: "4111111111111111", expiry: "07/29" } }, { id: "someone-else" }), settle().then(() => "none")]);
  assert.equal(ignored, "none", "only the extension itself can fill");
  assert.equal(number.value, "");
  const result = await reply({ target: "nuvori-frame", action: "fill_item", kind: "card", card: { number: "4111111111111111", name: "", expiry: "07/29" } }, { id: "nuvori" });
  assert.deepEqual([result.status, result.filled], ["ok", 2]);
  assert.equal(number.value, "4111111111111111");
  assert.equal(expiry.value, "07 / 29");

  // The top page: the list opens next to the frame and the pick goes back through the worker.
  const topListeners = [];
  let frameElement;
  const topPage = await page({
    reply: (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "c1", title: "Travel", subtitle: "Visa · •••• 1111" }] }
      : message.action === "inline_fill_frame" ? { status: "ok", filled: 2, codeLeft: true } : { status: "none" },
    before: (dom, { context }) => {
      frameElement = new dom.Element("iframe");
      frameElement.rect = { left: 50, top: 300, right: 450, bottom: 400, width: 400, height: 100 };
      frameElement.getClientRects = () => [frameElement.rect];
      frameElement.contentWindow = { frame: 3 };
      dom.doc.body.append(frameElement);
      context.chrome.runtime.id = "nuvori";
      context.chrome.runtime.onMessage = { addListener: (callback) => topListeners.push(callback) };
    },
  });
  // The browser marks the frame's message with its window; a message from another window is ignored.
  for (const listener of topPage.window.listeners.message) {
    listener({ data: { nuvoriFrame: report.nonce, dx: 0, dy: 0 }, source: { someone: "else" } });
    listener({ data: { nuvoriFrame: report.nonce, dx: 0, dy: 0 }, source: frameElement.contentWindow });
  }
  const shown = await new Promise((resolve) => topListeners[0]({ target: "nuvori-top", action: "frame_field", frameId: 3, nonce: report.nonce, detail: "card", rect: { left: 10, top: 20, width: 200, height: 30 } }, { id: "nuvori" }, resolve));
  assert.equal(shown.status, "ok");
  await settle();
  const [dropdown] = topPage.hosts();
  assert.match(textOf(dropdown.closedRoot), /Travel/);
  assert.match(dropdown.getAttribute("style"), /top:354px !important;left:60px !important/, "under the field inside the frame");
  const option = topPage.find(dropdown, (node) => node.attrs.role === "option");
  topPage.clock.now += 450;
  await topPage.click(option);
  await settle();
  const fill = topPage.requests.find((message) => message.action === "inline_fill_frame");
  assert.deepEqual([fill.kind, fill.id, fill.frameId], ["card", "c1", 3]);
  assert.equal(topPage.requests.some((message) => message.action === "inline_fill_item"), false, "the top page never receives the card");
});

test("card form: the card list fills number and expiry, then the security code only after approval", async () => {
  let number; let expiry; let code;
  const state = await detailPage((Input) => [
    number = new Input("tel", { autocomplete: "cc-number" }),
    expiry = new Input("text", { autocomplete: "cc-exp", placeholder: "MM / YY" }),
    code = new Input("text", { autocomplete: "cc-csc" }),
  ], { reply: (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "c1", title: "Travel", subtitle: "Visa · •••• 1111", color: 0xff315b8c }] }
    : message.action === "inline_fill_item" ? { status: "ok", card: { number: "4111111111111111", name: "", expiry: "07/29", hasCode: true } }
    : message.action === "inline_card_code" ? { status: "ok", code: "123" } : { status: "none" } });
  await state.focus(number);
  const query = state.requests.find((request) => request.action === "inline_items");
  assert.deepEqual([query.kind, query.all], ["card", false]);
  const [dropdown] = state.hosts();
  assert.match(textOf(dropdown.closedRoot), /Cards.*Travel.*Visa · •••• 1111/);
  const option = state.find(dropdown, (node) => node.attrs.role === "option");
  // The row shows the card in its own color, with its last four digits, instead of a generic icon.
  const swatch = state.find(dropdown, (node) => String(node.className || "").includes("card-swatch"));
  assert.ok(swatch, "card swatch drawn");
  assert.equal(swatch.style.background, "#315b8c");
  assert.equal(swatch.style.color, "#fff");
  assert.match(textOf(swatch), /^1111$/);
  await state.click(option);
  assert.equal(state.requests.some((request) => request.action === "inline_fill_item"), false, "waits for the activation delay");
  state.clock.now += 450;
  await state.click(option);
  await settle();
  assert.equal(number.value, "4111111111111111");
  assert.equal(expiry.value, "07 / 29");
  assert.equal(code.value, "123", "filled after Nuvori approved it");
  const ask = state.requests.find((request) => request.action === "inline_card_code");
  assert.equal(ask.id, "c1");
  assert.equal(state.requests.some((request) => "cvv" in request || "code" in request), false, "the page never sends a code");
});

test("a declined security code leaves the field empty", async () => {
  let number; let code;
  const state = await detailPage((Input) => [number = new Input("tel", { autocomplete: "cc-number" }), code = new Input("text", { autocomplete: "cc-csc" })], {
    reply: (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "c1", title: "Travel", subtitle: "" }] }
      : message.action === "inline_fill_item" ? { status: "ok", card: { number: "4111111111111111", expiry: "", hasCode: true } }
      : message.action === "inline_card_code" ? { status: "denied" } : { status: "none" } });
  await state.focus(number);
  state.clock.now += 450;
  await state.click(state.find(state.hosts()[0], (node) => node.attrs.role === "option"));
  await settle();
  assert.equal(code.value, "");
  assert.ok(state.hosts().some((host) => /Security code not filled/.test(textOf(host.closedRoot))));
});

test("address form: each row shows the value the focused field receives, like the browser's own Autofill", async () => {
  let email; let zip;
  const preview = { name: "Alice Smith", email: "alice@example.com", address1: "12 Main St", postalCode: "78701" };
  let withValues = true;
  const state = await detailPage((Input) => [
    new Input("text", { autocomplete: "name" }),
    email = new Input("email", { autocomplete: "email" }),
    zip = new Input("text", { autocomplete: "postal-code" }),
  ], { reply: (message) => message.action === "inline_items"
    ? { status: "ok", items: [{ id: "p1", title: "Home", subtitle: "Alice Smith · alice@example.com", ...(withValues ? { preview } : {}) }] }
    : message.action === "inline_fill_item" ? { status: "ok", profile: preview } : { status: "none" } });
  const row = () => {
    const nodes = state.inside(state.hosts()[0]);
    const part = (name) => textOf(nodes.find((node) => node.className === name && node.parent?.className === "text"));
    return [part("title"), part("sub")];
  };
  await state.focus(email);
  // The email box could be a sign-in step; with no login saved here, the addresses show.
  assert.deepEqual(state.requests.filter((request) => request.action !== "inline_pending").map((request) => request.action), ["inline_query", "inline_items"]);
  assert.deepEqual(row(), ["alice@example.com", "Home · Alice Smith · 12 Main St"]);
  await state.focus(zip);
  assert.deepEqual(row(), ["78701", "Home · Alice Smith · alice@example.com"]);
  // An older desktop app sends no values: the row shows the address's name and summary as before.
  withValues = false;
  await state.focus(email);
  assert.deepEqual(row(), ["Home", "Alice Smith · alice@example.com"]);
});

test("authenticator code: with no code for this site the page offers no list of every code", async () => {
  let totp;
  const state = await detailPage((Input) => [totp = new Input("text", { name: "totp" })], {
    reply: (message) => message.action === "inline_items" ? (message.all ? { status: "ok", items: [{ id: "k2", title: "Bank", subtitle: "me" }] } : { status: "ok", items: [] })
      : { status: "none" } });
  await state.focus(totp);
  assert.ok(state.requests.some((request) => request.action === "inline_items" && request.kind === "code"));
  assert.equal(state.requests.some((request) => request.all === true), false, "every code is never asked for from the page");
  for (const host of state.hosts()) {
    assert.equal(state.find(host, (node) => node.tagName === "BUTTON" && /Show all codes/.test(textOf(node)) && !("hidden" in node.attrs)), undefined);
  }
});

test("a code box without authenticator wording stays quiet when nothing matches", async () => {
  let box;
  const state = await detailPage((Input) => [box = new Input("text", { name: "verification_code" })], {
    reply: (message) => message.action === "inline_items" ? { status: "ok", items: [] } : { status: "none" } });
  await state.focus(box);
  assert.ok(state.requests.some((request) => request.action === "inline_items" && request.kind === "code"));
  assert.equal(state.hosts().length, 0);
});

test("a submitted address offers Save with an editable name; a card capture never carries a code", async () => {
  const prompt = { id: "d1", kind: "save_profile", host: "example.com", title: "A Person", summary: [["Address", "1 Main Road, Pune"]], canTitle: true, locked: false };
  const state = await detailPage((Input) => [
    new Input("text", { autocomplete: "name" }, "A Person"),
    new Input("text", { autocomplete: "address-line1" }, "1 Main Road"),
    new Input("text", { autocomplete: "address-level2" }, "Pune"),
  ], { reply: (message) => message.action === "capture_details" ? { status: "review", prompt } : message.action === "inline_approve" ? { status: "saved" } : { status: "none" } });
  await state.submit(true);
  const capture = state.requests.find((request) => request.action === "capture_details");
  assert.equal(capture.kind, "profile");
  assert.equal(capture.profile.address1, "1 Main Road");
  assert.equal(capture.profile.city, "Pune");
  const [card] = state.hosts();
  assert.match(textOf(card.closedRoot), /Save this address to Nuvori\?.*1 Main Road, Pune/);
  const name = state.find(card, (node) => node.tagName === "INPUT");
  name.value = "Home";
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  const approve = state.requests.find((request) => request.action === "inline_approve");
  assert.deepEqual([approve.id, approve.decision, approve.title], ["d1", "save", "Home"]);

  const cardState = await detailPage((Input) => [
    new Input("tel", { autocomplete: "cc-number" }, "4111 1111 1111 1111"),
    new Input("text", { autocomplete: "cc-exp" }, "07/29"),
    new Input("text", { autocomplete: "cc-csc" }, "123"),
  ], { reply: () => ({ status: "none" }) });
  await cardState.submit(true);
  const cardCapture = cardState.requests.find((request) => request.action === "capture_details");
  assert.deepEqual([cardCapture.card.number, cardCapture.card.name, cardCapture.card.expiry], ["4111111111111111", "", "07/29"]);
  assert.equal(JSON.stringify(cardCapture).includes("123"), false);
});

test("login_edit: the save card's username can be corrected before saving", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, canTitle: false, canEditUsername: true } } : { status: "saved" } });
  const [card] = state.hosts();
  const username = state.find(card, (node) => node.tagName === "INPUT");
  assert.equal(username.value, "synthetic-user");
  username.value = "fixed-user";
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.equal(state.requests.find((request) => request.action === "inline_approve").username, "fixed-user");
});

test("the save card shows the username full width and takes an optional new password", async () => {
  const prompt = { ...savePrompt, canTitle: false, canEditUsername: true, canEditPassword: true };
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt } : { status: "saved" } });
  const [card] = state.hosts();
  const username = state.find(card, (node) => node.tagName === "INPUT" && node.attrs["aria-label"] === "Username");
  assert.equal(username.parentElement.className, "name", "the username sits under its label, not in a narrow column");
  const password = state.find(card, (node) => node.tagName === "INPUT" && node.attrs.type === "password");
  assert.ok(password, "a password field");
  assert.equal(password.value, "", "the captured password is never shown");
  assert.equal(state.find(card, (node) => node.tagName === "DL"), undefined, "no read-only rows when both can be edited");
  password.value = "corrected-secret";
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  const approve = state.requests.find((request) => request.action === "inline_approve");
  assert.equal(approve.password, "corrected-secret");
  assert.equal(password.value, "", "the typed password is cleared after Save");
});

test("an empty password field sends no password, and an older prompt keeps the masked row", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, canEditPassword: true } } : { status: "saved" } });
  const [card] = state.hosts();
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.equal("password" in state.requests.find((request) => request.action === "inline_approve"), false);

  const older = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [oldCard] = older.hosts();
  assert.equal(older.find(oldCard, (node) => node.tagName === "INPUT" && node.attrs.type === "password"), undefined);
  assert.match(textOf(oldCard.closedRoot), /••••••••/);
});

test("frames: a sign-in frame reports its login field with a one-time code and fills only what the extension sends", async () => {
  const listeners = [];
  const posted = [];
  const inFrame = await page({ before: (dom, { context }) => {
    context.window.top = {};
    context.window.parent = { postMessage: (data) => posted.push(data) };
    context.chrome.runtime.id = "nuvori";
    context.chrome.runtime.onMessage = { addListener: (callback) => listeners.push(callback) };
  } });
  await inFrame.focus(inFrame.password);
  const report = inFrame.requests.find((message) => message.action === "frame_field");
  assert.deepEqual([report.detail, report.want], ["login", "both"]);
  assert.match(report.nonce, /^[0-9a-f]{32}$/);
  assert.equal(posted.at(-1).nuvoriFrame, report.nonce);
  assert.equal(inFrame.hosts().length, 0, "no Nuvori UI inside a frame");
  assert.equal(inFrame.requests.some((message) => message.action === "inline_query"), false, "a frame never asks for logins itself");
  const reply = (message, sender) => new Promise((resolve) => { for (const listener of listeners) listener(message, sender, resolve); });
  const ignored = await Promise.race([reply({ target: "nuvori-frame", action: "fill_login", username: "x", password: "y" }, { id: "someone-else" }), settle().then(() => "none")]);
  assert.equal(ignored, "none", "only the extension itself can fill");
  const result = await reply({ target: "nuvori-frame", action: "fill_login", username: "alice@example.com", password: "synthetic-secret" }, { id: "nuvori" });
  assert.deepEqual([result.status, result.filled], ["ok", 2]);
  assert.equal(inFrame.username.value, "alice@example.com");
  assert.equal(inFrame.password.value, "synthetic-secret");
});

test("frames: a frame passes a child frame's code up to its parent with the child's offset", async () => {
  const posted = [];
  let child;
  const middle = await page({ before: (dom, { context }) => {
    child = new dom.Element("iframe");
    child.rect = { left: 30, top: 40, right: 330, bottom: 240, width: 300, height: 200 };
    child.getClientRects = () => [child.rect];
    child.contentWindow = { child: true };
    dom.doc.body.append(child);
    context.window.top = {};
    context.window.parent = { postMessage: (data) => posted.push(data) };
  } });
  const send = (event) => { for (const listener of middle.window.listeners.message) listener(event); };
  send({ data: { nuvoriFrame: "a".repeat(32), dx: 5, dy: 6 }, source: child.contentWindow });
  assert.equal(JSON.stringify(posted), JSON.stringify([{ nuvoriFrame: "a".repeat(32), dx: 35, dy: 46 }]));
  send({ data: { nuvoriFrame: "b".repeat(32) }, source: { stranger: true } });
  send({ data: { nuvoriFrame: "short" }, source: child.contentWindow });
  send({ data: "nuvori", source: child.contentWindow });
  assert.equal(posted.length, 1, "only codes from this page's own frames are passed on");
});

test("search all logins is not offered in the page: no saved login for this site shows only the empty state", async () => {
  const state = await page({ reply: (message) => {
    if (message.action === "inline_query") return { status: "ok", accounts: [] };
    if (message.action === "inline_all_logins") return { status: "ok", host: "example.com", accounts: [{ id: "s", title: "Seedr", username: "me@example.com", site: "seedr.cc" }] };
    return { status: "none" };
  } });
  await state.focus(state.password);
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  const [dropdown] = state.hosts();
  assert.equal(dropdown.popoverOpen, true);
  assert.match(textOf(dropdown.closedRoot), /No login saved for this site yet/);
  assert.doesNotMatch(textOf(dropdown.closedRoot), /search all your logins/);
  assert.equal(state.find(dropdown, (node) => node._tag === "BUTTON" && node.textContent === "Search all logins" && !("hidden" in node.attrs)), undefined);
  assert.equal(state.requests.some((message) => ["inline_all_logins", "inline_fill_any"].includes(message.action)), false);
});

// ---------------------------------------------------------------------------
// Firefox: no IntersectionObserver v2. The page UI keeps the delay, the trusted event and the hit
// test, and offers only what belongs to the site; cards, addresses and every login go to the popup.

test("Firefox: without a visibility report the card still needs the delay and a clear hit test", async () => {
  const state = await page({ firefox: true, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [card] = state.hosts();
  const button = state.find(card, (node) => node.attrs["data-decision"] === "save");
  await state.click(button);
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "too soon after showing");
  state.clock.now += 1000;
  state.doc.cover = { id: "page-overlay" };
  await state.click(button);
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "covered: the hit test fails");
  state.doc.cover = null;
  await state.click(button);
  assert.ok(state.requests.some((request) => request.action === "inline_approve" && request.decision === "save"));
});

test("Firefox: another overlay re-raises the card and restarts the delay", async () => {
  const state = await page({ firefox: true, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "saved" } });
  const [card] = state.hosts();
  state.clock.now += 1000;
  state.doc.fire("toggle", { target: { id: "page-popover" } });
  assert.equal(card.popoverOpen, true, "still shown, raised again");
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.equal(state.requests.some((request) => request.action === "inline_approve"), false, "the delay restarted");
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  assert.ok(state.requests.some((request) => request.action === "inline_approve"));
});

test("Firefox: the list has this site's logins only, never 'Search all logins'", async () => {
  const state = await page({ firefox: true, reply: (message) => message.action === "inline_query" ? accounts : { status: "none" } });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  assert.equal(dropdown.popoverOpen, true);
  const search = state.find(dropdown, (node) => node._tag === "BUTTON" && node.textContent === "Search all logins");
  assert.ok(!search || search.attrs.hidden !== undefined, "Search all logins stays hidden");
  const empty = await page({ firefox: true, reply: (message) => message.action === "inline_query" ? { status: "ok", accounts: [] } : { status: "none" } });
  await empty.focus(empty.password);
  empty.doc.fire("keydown", { key: "ArrowDown", target: empty.password });
  await settle();
  const [list] = empty.hosts();
  assert.doesNotMatch(textOf(list.closedRoot), /search all your logins/);
  assert.equal(empty.find(list, (node) => node._tag === "BUTTON" && node.className === "btn" && node.textContent === "Search all logins"), undefined);
});

// --- Sign-in prompt ("Remember that you use … ?"): keyboard isolation, focus, and one-click Save ----

const signInPrompt = { id: "signin-1", kind: "signin", provider: "google", providerName: "Google", host: "example.com", account: "", locked: false };
const signInReply = (message) => message.action === "inline_pending" ? { status: "ok", prompt: signInPrompt }
  : message.action === "inline_approve" ? { status: "remembered" } : { status: "none" };

/** A page with its own keyboard shortcuts and a focus trap, like netlify.com's "t" for team search. */
function pageListeners() {
  const seen = [];
  const record = (where) => (event) => seen.push(`${where}:${event.type}:${event.key || ""}`);
  return {
    seen,
    install: ({ doc }, { context }) => {
      for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input", "click", "mousedown", "pointerdown", "focusin", "focusout"]) {
        context.window.addEventListener(type, record("window-capture"), true);
        doc.addEventListener(type, record("document-capture"), true);
        doc.addEventListener(type, record("document"));
        context.window.addEventListener(type, record("window"));
      }
    },
  };
}

async function signInCard(options) {
  const state = await page({ reply: signInReply, ...options });
  const [card] = state.hosts();
  const input = state.find(card, (node) => node._tag === "INPUT" && /Account you used/.test(node.attrs["aria-label"] || ""));
  const save = state.find(card, (node) => node.attrs["data-decision"] === "save");
  return { state, card, input, save };
}

async function typeInto(state, input, text) {
  for (const key of text) {
    await state.key(input, key);
    input._value += key;
    input.dispatchEvent({ type: "input", isTrusted: true, inputType: "insertText", data: key });
    await state.key(input, key, { type: "keyup" });
  }
}

test("sign-in prompt: with guard.js no page listener, in any phase, sees the keys typed or the click on Save", async () => {
  const spy = pageListeners();
  const { state, card, input, save } = await signInCard({ guard: true, before: spy.install });
  assert.ok(input, "the account field is there");
  state.clock.now += 450;
  await state.focus(input);
  await typeInto(state, input, "t@example.com");
  assert.deepEqual(spy.seen.filter((entry) => /key|input/.test(entry)), [], "the page's shortcuts never get a key");
  // Enter in the field still saves (after the keyboard delay), with what was typed.
  state.clock.now += 450;
  await state.key(input, "Enter");
  const approvals = state.requests.filter((request) => request.action === "inline_approve");
  assert.deepEqual(approvals.map(({ decision, account }) => [decision, account]), [["save", "t@example.com"]]);
  assert.match(textOf(card.closedRoot), /Remembered/);
  assert.deepEqual(spy.seen.filter((entry) => /click|mousedown|pointerdown|key/.test(entry)), []);
  // A click on a card button is the surface's alone, too.
  const other = await signInCard({ guard: true, before: spy.install });
  other.state.clock.now += 450;
  spy.seen.length = 0;
  await other.state.click(other.save);
  assert.deepEqual(spy.seen, [], "no page listener saw the click");
  assert.equal(other.state.requests.filter((request) => request.action === "inline_approve").length, 1);
  void save;
});

test("sign-in prompt: without guard.js the shadow root still stops keys before the page's bubbling listeners", async () => {
  const spy = pageListeners();
  const { state, input } = await signInCard({ before: spy.install });
  state.clock.now += 450;
  await state.focus(input);
  await typeInto(state, input, "t");
  const keys = spy.seen.filter((entry) => /key|input/.test(entry));
  // Capture listeners on the page's window and document run before any content script's: only
  // guard.js (document_start) can stop those. Bubbling listeners, where shortcuts live, see nothing.
  assert.ok(keys.length > 0 && keys.every((entry) => /capture/.test(entry)), keys.join(", "));
});

test("sign-in prompt: one click saves after typing, even when the page's own menu closes on that press", async () => {
  const { state, input, save } = await signInCard({ guard: true });
  state.clock.now += 450;
  await state.focus(input);
  await typeInto(state, input, "me@example.com");
  // The press on Save closes a popover of the page (its search, a menu): a closing overlay can't cover us.
  state.doc.fire("beforetoggle", { target: { id: "team-search" }, newState: "closed" });
  state.doc.fire("toggle", { target: { id: "team-search" }, newState: "closed" });
  await settle();
  await state.click(save);
  const approvals = state.requests.filter((request) => request.action === "inline_approve");
  assert.equal(approvals.length, 1, "the first click saves");
  assert.equal(approvals[0].account, "me@example.com");
  // An overlay that opens still restarts the delay (it could sit above the card).
  const other = await signInCard({ guard: true });
  other.state.clock.now += 450;
  other.state.doc.fire("toggle", { target: { id: "page-dialog" }, newState: "open" });
  await settle();
  await other.state.click(other.save);
  assert.equal(other.state.requests.some((request) => request.action === "inline_approve"), false);
});

test("sign-in prompt: a dialog closing (open attribute removed) does not restart the delay; one opening does", async () => {
  // The page-wide observer watches the root element; the fake reports records for it.
  const closing = await signInCard({ guard: true });
  closing.state.clock.now += 450;
  delete closing.state.doc._root.attrs.open;
  closing.state.doc._root.mutated("open");
  await closing.state.click(closing.save);
  assert.equal(closing.state.requests.filter((request) => request.action === "inline_approve").length, 1, "a closed dialog can't cover the card");
  const opening = await signInCard({ guard: true });
  opening.state.clock.now += 450;
  const dialog = new opening.state.Element("dialog");
  dialog.attrs.open = "";
  dialog.modal = true; // showModal(): the top layer
  opening.state.doc._root.mutated("open", dialog);
  await opening.state.click(opening.save);
  assert.equal(opening.state.requests.some((request) => request.action === "inline_approve"), false, "an opened modal dialog restarts the delay");
});

test("activation: only what opens into the top layer restarts the delay; an accordion, a menu or a show() dialog doesn't", async () => {
  // Pages toggle "open" on <details> accordions and their own widgets all the time; none of them
  // can be drawn above our card, which is in the top layer.
  const { state, save } = await signInCard({ guard: true });
  state.clock.now += 450;
  const details = new state.Element("details");
  details.attrs.open = "";
  state.doc._root.mutated("open", details);
  state.doc.fire("toggle", { target: details, newState: "open" });
  const widget = new state.Element("div");
  widget.attrs.open = "";
  state.doc._root.mutated("open", widget);
  const plain = new state.Element("dialog");
  plain.attrs.open = ""; // dialog.show(): not modal, not in the top layer
  state.doc._root.mutated("open", plain);
  state.doc.fire("toggle", { target: plain, newState: "open" });
  await state.click(save);
  assert.equal(state.requests.filter((request) => request.action === "inline_approve").length, 1, "the first click counts");
});

test("sign-in prompt: a page focus trap that pulls focus back is undone; the user's own click elsewhere is not", async () => {
  const { state, input } = await signInCard({ guard: true });
  await state.focus(input);
  assert.equal(state.doc.focused, input);
  // The page's script moves focus back to its own field (no click, no Tab from the user).
  state.username.focus();
  await state.runTimers();
  assert.equal(state.doc.focused, input, "the field got its focus back");
  // The user presses on the page: focus may leave.
  state.clock.now += 1000;
  state.doc.fire("pointerdown", { target: state.username, isTrusted: true });
  state.username.focus();
  await state.runTimers();
  assert.equal(state.doc.focused, state.username);
});

// --- "same_site_logins": an account found on another page of this site ----------------------

test("same site: the update card names the page the account is saved for, keeps history, and offers Save as new", async () => {
  const choice = { id: "www", title: "Example", username: "alice", related: true, site: "example.com" };
  const prompt = { ...savePrompt, kind: "update", host: "accounts.example.com", username: "alice", choices: [choice], canSaveNew: true, keepsHistory: true };
  const state = await page({ build: signedIn, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt }
    : message.action === "inline_approve" ? { status: "saved" } : { status: "none" } });
  const [card] = state.hosts();
  assert.match(textOf(card.closedRoot), /Update password for alice\?/);
  assert.match(textOf(card.closedRoot), /This account is saved for example\.com with a different password\./);
  assert.match(textOf(card.closedRoot), /Nuvori keeps the old password under Previous passwords on this PC\./);
  const decisions = state.inside(card).filter((node) => node.attrs["data-decision"]).map((node) => [node.attrs["data-decision"], node.textContent]);
  assert.deepEqual(decisions, [["update", "Update"], ["save", "Save as new"], ["dismiss", "Not now"]]);
  state.clock.now += 450;
  await state.click(state.find(card, (node) => node.attrs["data-decision"] === "save"));
  const approve = state.requests.find((request) => request.action === "inline_approve");
  assert.deepEqual({ decision: approve.decision, credentialId: approve.credentialId }, { decision: "save", credentialId: undefined });
  assert.match(textOf(card.closedRoot), /Saved ✓/);
});

test("same site: several accounts show each one's page; a card without the new fields is unchanged", async () => {
  const choices = [{ id: "own", title: "Accounts", username: "alice" }, { id: "www", title: "Example", username: "alice", related: true, site: "example.com" }];
  const state = await page({ build: signedIn, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, kind: "update", choices } } : { status: "none" } });
  const [card] = state.hosts();
  const rows = state.inside(card).filter((node) => node.attrs.role === "radio");
  assert.equal(textOf(rows[0]).includes("·"), false);
  assert.match(textOf(rows[1]), /alice · example\.com/);
  assert.equal(state.find(card, (node) => node.attrs["data-decision"] === "save"), undefined);
  assert.equal(/Previous passwords/.test(textOf(card.closedRoot)), false, "an older app may not keep history");
});

test("activation: the first visibility report after the list opens doesn't restart the delay; one after being covered does", async () => {
  const state = await page({ lateReports: true, reply: (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice@example.com", password: "synthetic-secret" } : { status: "none" } });
  await state.focus(state.password);
  const [dropdown] = state.hosts();
  const options = state.inside(dropdown).filter((node) => node.attrs.role === "option");
  state.clock.now += 300;
  await state.report(true); // the observer's first report arrives after its own delay
  state.clock.now += 150;   // 450 ms after the list appeared
  await state.click(options[0]);
  assert.equal(state.requests.filter((request) => request.action === "inline_fill").length, 1, "the first click counts");

  const covered = await page({ lateReports: true, reply: (message) => message.action === "inline_query" ? accounts : { status: "none" } });
  await covered.focus(covered.password);
  const [list] = covered.hosts();
  const first = covered.inside(list).find((node) => node.attrs.role === "option");
  await covered.report(true);
  covered.clock.now += 300;
  await covered.report(false); // something covered it
  await covered.report(true);  // and went away
  covered.clock.now += 150;
  await covered.click(first);
  assert.equal(covered.requests.some((request) => request.action === "inline_fill"), false, "uncovered just now: the delay starts again");
});

test("activation: a list that shifts a few pixels keeps its delay; one that moves further restarts it", async () => {
  const reply = (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice@example.com", password: "synthetic-secret" } : { status: "none" };
  const nudged = await page({ reply });
  await nudged.focus(nudged.password);
  const [list] = nudged.hosts();
  nudged.clock.now += 300;
  nudged.password.rect = { ...nudged.password.rect, top: 142, bottom: 172 }; // the page's layout settles by 2 px
  nudged.window.dispatchEvent({ type: "scroll" });
  assert.match(list.getAttribute("style"), /top:176px/, "it follows the field");
  nudged.clock.now += 150;
  await nudged.click(nudged.inside(list).find((node) => node.attrs.role === "option"));
  assert.equal(nudged.requests.filter((request) => request.action === "inline_fill").length, 1);

  const moved = await page({ reply });
  await moved.focus(moved.password);
  const [other] = moved.hosts();
  moved.clock.now += 300;
  moved.password.rect = { ...moved.password.rect, top: 200, bottom: 230 };
  moved.window.dispatchEvent({ type: "scroll" });
  moved.clock.now += 150;
  await moved.click(moved.inside(other).find((node) => node.attrs.role === "option"));
  assert.equal(moved.requests.some((request) => request.action === "inline_fill"), false, "moved under the pointer: wait again");
});

test("address fill: the country goes first, and the fields a page draws again for it still get their values", async () => {
  const profile = { name: "Test Person", address1: "1 Sample Road", city: "Springfield", postalCode: "12345", country: "United States" };
  let name; let country; let city; let zip;
  const state = await detailPage((Input) => [
    name = new Input("text", { autocomplete: "name" }),
    city = new Input("text", { autocomplete: "address-level2" }),
    zip = new Input("text", { autocomplete: "postal-code" }),
    country = new Input("text", { autocomplete: "country-name" }),
  ], { reply: (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "p1", title: "Home", subtitle: "Test Person", preview: profile }] }
    : message.action === "inline_fill_item" ? { status: "ok", profile: { ...profile } } : { status: "none" } });
  const order = [];
  for (const input of [name, city, zip, country]) input.addEventListener("input", () => order.push(input.attrs.autocomplete));
  // The page draws its city and postcode fields again when the country changes (empty, new boxes).
  let redrawn = null;
  country.addEventListener("change", () => {
    const fresh = [new state.Input("text", { autocomplete: "address-level2" }), new state.Input("text", { autocomplete: "postal-code" })];
    fresh.forEach((input, index) => { input.form = state.form; input.rect = { ...city.rect, top: 140 + index * 40, bottom: 170 + index * 40 }; });
    city.remove(); zip.remove();
    state.form.append(...fresh);
    redrawn = fresh;
  });
  await state.focus(name);
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  assert.equal(order[0], "country-name", "the country is set before anything else");
  assert.ok(redrawn, "the page redrew its fields");
  assert.deepEqual(redrawn.map((input) => input.value), ["Springfield", "12345"], "the new fields are filled");
  assert.equal(name.value, "Test Person");
  assert.equal(state.doc.focused, name, "the user stays in the field they chose from");
  assert.equal(state.form.submitted, 0);
});

test("address fill: a field that a slower redraw empties is filled once more; one the user typed into is left alone", async () => {
  const profile = { name: "Test Person", city: "Springfield", postalCode: "12345" };
  let name; let city; let zip;
  const state = await detailPage((Input) => [
    name = new Input("text", { autocomplete: "name" }),
    city = new Input("text", { autocomplete: "address-level2" }),
    zip = new Input("text", { autocomplete: "postal-code" }),
  ], { reply: (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "p1", title: "Home", subtitle: "Test Person", preview: profile }] }
    : message.action === "inline_fill_item" ? { status: "ok", profile: { ...profile } } : { status: "none" } });
  await state.focus(name);
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  assert.equal(city.value, "Springfield");
  // A moment later the page resets the city (its own state catching up), and the user edits the postcode.
  city._value = "";
  zip._value = "54321";
  await state.runTimers();
  assert.equal(city.value, "Springfield", "filled again");
  assert.equal(zip.value, "54321", "the user's own edit stays");
});

test("fill: a field that already holds the value gets no input or change event", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? accounts
    : message.action === "inline_fill" ? { status: "ok", username: "alice@example.com", password: "synthetic-secret" } : { status: "none" } });
  state.username._value = "alice@example.com";
  await state.focus(state.password);
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  assert.equal(state.password.value, "synthetic-secret");
  assert.equal(state.username.dispatched, undefined, "nothing tells the page the username changed");
  assert.deepEqual(state.password.dispatched, ["input", "change"]);
  assert.equal(state.form.submitted, 0);
});

test("fill: outside a form, a field in a dialog fills only that dialog, never the page behind it", async () => {
  const profile = { name: "Test Person", city: "Springfield" };
  let dialogName; let pageCity;
  const state = await page({
    build: (dom, { form }) => {
      form.replaceChildren();
      const dialog = new dom.Element("div");
      dialog.attrs.role = "dialog";
      dialogName = new dom.Input("text", { autocomplete: "name" });
      const dialogCity = new dom.Input("text", { autocomplete: "address-level2" });
      dialogCity.rect = { left: 100, top: 140, right: 400, bottom: 170, width: 300, height: 30 };
      dialog.append(dialogName, dialogCity);
      // The page's own search box behind the dialog, outside any form.
      pageCity = new dom.Input("text", { name: "city" });
      pageCity.rect = { left: 100, top: 400, right: 400, bottom: 430, width: 300, height: 30 };
      dom.doc.body.append(dialog, pageCity);
    },
    reply: (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "p1", title: "Home", subtitle: "Test Person", preview: profile }] }
      : message.action === "inline_fill_item" ? { status: "ok", profile: { ...profile } } : { status: "none" } });
  await state.focus(dialogName);
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  assert.equal(dialogName.value, "Test Person");
  assert.equal(pageCity.value, "", "the page behind the dialog is never filled");
  assert.equal(pageCity.dispatched, undefined);
});

test("address list: each value shows once for the focused field, however many saved addresses repeat it", async () => {
  let email;
  const items = [
    { id: "p1", title: "Home", subtitle: "", preview: { name: "Test Person", email: "test@example.com" } },
    { id: "p2", title: "Checkout copy", subtitle: "", preview: { name: "Test Person", email: "TEST@example.com", city: "Austin" } },
    { id: "p3", title: "Work", subtitle: "", preview: { name: "Test Person", email: "work@example.com" } },
  ];
  const state = await detailPage((Input) => [new Input("text", { autocomplete: "name" }), email = new Input("email", { autocomplete: "email" })],
    { reply: (message) => message.action === "inline_items" ? { status: "ok", items } : { status: "none" } });
  await state.focus(email);
  const titles = state.inside(state.hosts()[0]).filter((node) => node.className === "title" && node.parent?.className === "text").map(textOf);
  assert.deepEqual(titles, ["TEST@example.com", "work@example.com"], "one row per email, from the fuller address");
});

// ---------------------------------------------------------------------------
// Fill: what goes where (autofill v2)

const pickFirstRow = async (state, field) => {
  await state.focus(field);
  // A field that already has a value opens no list on focus (U-02): the Down key opens it.
  if (!state.hosts().length) state.doc.fire("keydown", { key: "ArrowDown", target: field });
  await settle();
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  await settle();
};
const itemReply = (kind, data) => (message) => message.action === "inline_items" ? { status: "ok", items: [{ id: "i1", title: "Home", subtitle: "Test Person" }] }
  : message.action === "inline_fill_item" ? { status: "ok", [kind]: { ...data } } : { status: "none" };
const PROFILE = { name: "Test Person", email: "test@example.com", phone: "+1 (512) 555-0100", address1: "1 Sample Road", city: "Springfield", postalCode: "78701-1234" };

test("fill: an address fills only empty fields, and replaces only the field the user chose it from", async () => {
  let name; let email; let city;
  const state = await detailPage((Input) => [
    name = new Input("text", { autocomplete: "name" }),
    email = new Input("email", { autocomplete: "email" }),
    city = new Input("text", { autocomplete: "address-level2" }),
  ], { reply: itemReply("profile", PROFILE) });
  name._value = "Te";
  email._value = "work@corp.example";
  await pickFirstRow(state, name);
  assert.equal(name.value, "Test Person", "the field the user chose from is replaced");
  assert.equal(email.value, "work@corp.example", "what the user typed elsewhere stays");
  assert.equal(email.dispatched, undefined);
  assert.equal(city.value, "Springfield");
});

test("fill: a recheck never refills a field the user cleared or is in, and never moves focus", async () => {
  let name; let street; let city; let zip;
  const state = await detailPage((Input) => [
    name = new Input("text", { autocomplete: "name" }),
    street = new Input("text", { autocomplete: "address-line1" }),
    city = new Input("text", { autocomplete: "address-level2" }),
    zip = new Input("text", { autocomplete: "postal-code" }),
  ], { reply: itemReply("profile", PROFILE) });
  await pickFirstRow(state, name);
  assert.equal(city.value, "Springfield");
  assert.equal(state.hosts().length, 0);
  // The page's own redraw empties the street; the user clears the city (a trusted input), then
  // moves into the postcode and clears it too.
  street._value = "";
  city._value = "";
  state.doc.fire("input", { target: city });
  state.doc.focused = zip;
  state.doc._active = zip;
  zip._value = "";
  const focusMoves = [];
  for (const node of [name, street, city]) node.addEventListener("focusin", () => focusMoves.push(node));
  await state.runTimers();
  assert.equal(street.value, "1 Sample Road", "emptied by the page: filled again");
  assert.equal(city.value, "", "cleared by the user: left empty");
  assert.equal(zip.value, "", "the user is in it: left alone");
  assert.equal(state.doc.focused, zip);
  assert.deepEqual(focusMoves, [], "the recheck moves focus nowhere");
});

test("fill: a card fill puts the user back in the field, fills a confirm-number box and leaves other boxes alone", async () => {
  let number; let confirm; let expiry; let loyalty;
  const state = await detailPage((Input) => [
    number = new Input("tel", { autocomplete: "cc-number" }),
    confirm = new Input("tel", { name: "card_number_confirm", "aria-label": "Confirm card number" }),
    expiry = new Input("text", { autocomplete: "cc-exp", placeholder: "MM/YY" }),
    loyalty = new Input("tel", { name: "cardnumber2" }),
  ], { reply: itemReply("card", { number: "4111111111111111", name: "", expiry: "07/29", hasCode: false }) });
  await pickFirstRow(state, number);
  assert.equal(number.value, "4111111111111111");
  assert.equal(confirm.value, "4111111111111111", "the confirm box gets the whole number");
  assert.equal(loyalty.value, "", "another full-size number box is left alone");
  assert.equal(expiry.value, "07/29");
  assert.equal(state.doc.focused, number, "focus is back where the user chose the card");
});

test("fill: a split card number goes into every box or none; a faded box stops it", async () => {
  const boxes = [];
  const build = (Input) => {
    boxes.length = 0;
    for (let index = 1; index <= 4; index++) {
      const box = new Input("tel", { name: `cardnumber${index}`, maxlength: "4" });
      box.maxLength = 4;
      boxes.push(box);
    }
    return [...boxes];
  };
  const reply = itemReply("card", { number: "4111111111111111", name: "", expiry: "", hasCode: false });
  const state = await detailPage(build, { reply });
  await pickFirstRow(state, boxes[0]);
  assert.deepEqual(boxes.map((box) => box.value), ["4111", "1111", "1111", "1111"]);

  const faded = await detailPage(build, { reply });
  boxes[2].computed.opacity = "0.4"; // Seen at 40 %: a card or address never goes there.
  await pickFirstRow(faded, boxes[0]);
  assert.deepEqual(boxes.map((box) => box.value), ["", "", "", ""], "no digit shifts into the wrong box");
});

test("fill: phone and postcode fit the field; a value it can't hold is never written", async () => {
  let name; let phone; let zip; let city;
  const state = await detailPage((Input) => [
    name = new Input("text", { autocomplete: "name" }),
    phone = new Input("tel", { autocomplete: "tel", maxlength: "10" }),
    zip = new Input("text", { autocomplete: "postal-code", maxlength: "5" }),
    city = new Input("text", { autocomplete: "address-level2", maxlength: "4" }),
  ], { reply: itemReply("profile", PROFILE) });
  phone.maxLength = 10;
  zip.maxLength = 5;
  city.maxLength = 4;
  await pickFirstRow(state, name);
  assert.equal(phone.value, "5125550100");
  assert.equal(zip.value, "78701");
  assert.equal(city.value, "", "Springfield doesn't fit 4 characters: never cut, left empty");
  assert.equal(city.dispatched, undefined);

  // A phone box of type=number gets digits only.
  let number;
  const numeric = await detailPage((Input) => [name = new Input("text", { autocomplete: "name" }), number = new Input("number", { autocomplete: "tel" })],
    { reply: itemReply("profile", PROFILE) });
  await pickFirstRow(numeric, name);
  assert.equal(number.value, "5125550100");

  // Split phone boxes 3-3-4 get the area code, the prefix and the line.
  const parts = [];
  const split = await detailPage((Input) => [
    name = new Input("text", { autocomplete: "name" }),
    ...[3, 3, 4].map((size, index) => { const box = new Input("tel", { name: `phone${index + 1}`, maxlength: String(size) }); box.maxLength = size; parts.push(box); return box; }),
  ], { reply: itemReply("profile", PROFILE) });
  await pickFirstRow(split, name);
  assert.deepEqual(parts.map((box) => box.value), ["512", "555", "0100"]);
});

test("fill: outside a form, header search, footer newsletter and a second address block are left alone", async () => {
  let name; let street; let city; let headerCity; let footerEmail; let finderZip; let zip;
  const state = await page({
    build: (dom, { form }) => {
      form.replaceChildren();
      const at = (input, top) => { input.rect = { left: 100, top, right: 400, bottom: top + 30, width: 300, height: 30 }; return input; };
      const header = new dom.Element("header");
      header.append(headerCity = at(new dom.Input("text", { name: "city", placeholder: "City" }), 20));
      const finder = new dom.Element("div");
      finder.append(at(new dom.Input("text", { name: "store_city" }), 60), finderZip = at(new dom.Input("text", { autocomplete: "postal-code" }), 100));
      const checkout = new dom.Element("div");
      const row = new dom.Element("div");
      row.append(name = at(new dom.Input("text", { autocomplete: "name" }), 200));
      checkout.append(row, street = at(new dom.Input("text", { autocomplete: "address-line1" }), 240),
        city = at(new dom.Input("text", { autocomplete: "address-level2" }), 280), zip = at(new dom.Input("text", { autocomplete: "postal-code" }), 320));
      const footer = new dom.Element("footer");
      footer.append(footerEmail = at(new dom.Input("email", { name: "email", placeholder: "Get 10% off" }), 600));
      dom.doc.body.append(header, finder, checkout, footer);
    },
    reply: itemReply("profile", PROFILE),
  });
  await pickFirstRow(state, name);
  assert.deepEqual([name.value, street.value, city.value, zip.value], ["Test Person", "1 Sample Road", "Springfield", "78701-1234"]);
  assert.equal(headerCity.value, "");
  assert.equal(footerEmail.value, "");
  assert.equal(finderZip.value, "", "a store finder's postcode elsewhere on the page");
});

test("fill: a password never goes into a form that posts to http:, nor into a box that shows text; the username does", async () => {
  const login = (build) => page({
    build,
    reply: (message) => message.action === "inline_query" ? accounts
      : message.action === "inline_fill" ? { status: "ok", username: "alice@example.com", password: "synthetic-secret" } : { status: "none" },
  });
  const clear = await login((_dom, { form }) => { form.attrs.action = "http://example.com/login"; });
  await pickFirstRow(clear, clear.username);
  assert.equal(clear.requests.find((request) => request.action === "inline_fill").want, "username", "the password is never asked for");
  assert.equal(clear.username.value, "alice@example.com");
  assert.equal(clear.password.value, "");
  assert.ok(clear.hosts().some((host) => /without encryption, so Nuvori filled only the username/.test(textOf(host.closedRoot))));

  const shown = await login((_dom, { password }) => { password.type = "text"; password.attrs.autocomplete = "current-password"; });
  await pickFirstRow(shown, shown.username);
  assert.equal(shown.username.value, "alice@example.com");
  assert.equal(shown.password.value, "");

  const https = await login((_dom, { form }) => { form.attrs.action = "https://example.com/login"; });
  await pickFirstRow(https, https.username);
  assert.equal(https.password.value, "synthetic-secret");
});

test("sign-up: when the confirm box can't be filled, neither box is", async () => {
  const state = await page({ reply: generated(), build: signUp() });
  // The confirm box sits under a sticky footer: off screen, and still off screen after scrolling.
  confirmOf(state).rect = { left: 100, top: 900, right: 400, bottom: 930, width: 300, height: 30 };
  await state.focus(state.password);
  state.clock.now += 450;
  await state.click(state.inside(state.hosts()[0]).find((node) => node.attrs.role === "option"));
  await settle();
  assert.equal(state.requests.some((request) => request.action === "generate_password"), false, "no password is made for half a form");
  assert.equal(state.password.value, "");
  assert.equal(confirmOf(state).value, "");
});

// ---------------------------------------------------------------------------
// Fill in a real DOM (jsdom): selects, fieldsets, sections, the popup's login fill. These tests
// run only where jsdom can be loaded (NUVORI_JSDOM=<path to jsdom>, or jsdom installed beside
// the repo); elsewhere they are skipped.

const jsdom = await (async () => {
  try {
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    return require(process.env.NUVORI_JSDOM || "jsdom");
  } catch {
    return null;
  }
})();
const openWindows = [];
const domTest = (name, body) => test(name, { skip: jsdom ? false : "jsdom is not available" }, async () => {
  try { await body(); } finally {
    // Let the page's own pending work (its replies from the extension) finish first.
    for (let turn = 0; turn < 5; turn++) await settle();
    for (const window of openWindows.splice(0)) window.close();
  }
});
const scriptSources = ["guard.js", "fields.js", "profiles.js", "appearance-palette.js", "signins.js", "suggestions.js"]
  .map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));

/**
 * A page in jsdom with the content scripts loaded. Layout is faked: each element gets a 200x20 box
 * (data-w and data-h change it), stacked; the hit test finds the control at that height, except a
 * control marked data-covered. `send(message)` delivers a message from the extension.
 */
function domPage(html, { url = "https://shop.example/checkout", setup } = {}) {
  const dom = new jsdom.JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const window = dom.window;
  openWindows.push(window);
  const doc = window.document;
  setup?.(window, doc);
  const order = new WeakMap();
  let next = 0;
  const boxOf = (node) => {
    if (!order.has(node)) order.set(node, next++);
    const top = 10 + order.get(node) * 30;
    const width = Number(node.getAttribute?.("data-w") || 200);
    const height = Number(node.getAttribute?.("data-h") || 20);
    return { left: 10, top, right: 10 + width, bottom: top + height, width, height, x: 10, y: top };
  };
  window.Element.prototype.getBoundingClientRect = function () { return boxOf(this); };
  window.Element.prototype.getClientRects = function () { return [boxOf(this)]; };
  window.Element.prototype.scrollIntoView = function () {};
  window.innerWidth = 1200;
  window.innerHeight = 5000;
  const controls = () => {
    const found = [];
    const walk = (root) => { for (const node of root.querySelectorAll("*")) { if (node.matches("input, select, textarea")) found.push(node); if (node.shadowRoot) walk(node.shadowRoot); } };
    walk(doc);
    return found;
  };
  const cover = doc.createElement("div");
  const hit = (_x, y) => controls().find((node) => { const box = boxOf(node); return y >= box.top && y <= box.bottom; }) || doc.body;
  window.Document.prototype.elementFromPoint = function (x, y) { const node = hit(x, y); return node.hasAttribute?.("data-covered") ? cover : node; };
  window.ShadowRoot.prototype.elementFromPoint = window.Document.prototype.elementFromPoint;
  const listeners = [];
  const sent = [];
  window.chrome = {
    runtime: { id: "nuvori", sendMessage: async (message) => { sent.push(message); return { status: "none" }; }, onMessage: { addListener: (listener) => listeners.push(listener) } },
    storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  };
  for (const source of scriptSources) window.eval(source);
  const send = (message) => {
    let reply;
    for (const listener of listeners) listener({ target: "nuvori-top", ...message }, { id: "nuvori" }, (answer) => { reply = answer; });
    return reply;
  };
  const byId = (id) => doc.getElementById(id);
  const values = () => Object.fromEntries(controls().map((node) => [node.id || node.name, node.value]));
  const events = [];
  for (const type of ["input", "change"]) doc.addEventListener(type, (event) => events.push(`${type}:${event.composedPath()[0]?.id}`), true);
  return { window, doc, send, sent, byId, values, events, fill: (kind, data) => send({ action: "popup_fill", kind, [kind]: data, id: "i1" }) };
}
const CARD = () => ({ number: "4111111111111111", name: "Test Person", expiry: "07/28", hasCode: false });
const ADDRESS = () => ({ name: "Test Person", email: "test@example.com", phone: "+1 (512) 555-0100", address1: "1 Sample Road", address2: "Floor 3", unit: "Apt 4",
  city: "Springfield", state: "TX", postalCode: "78701-1234", country: "United States" });

domTest("dom fill: in a form with shipping and billing parts, the part the user is in is filled and listed", () => {
  const runs = domPage(`<form><h3>Shipping</h3><label for=s1>Street address</label><input id=s1><label for=sc>City</label><input id=sc>
    <h3>Billing</h3><label for=b1>Street address</label><input id=b1><label for=bc>City</label><input id=bc></form>`);
  runs.byId("b1").focus();
  assert.equal(runs.sent.find((message) => message.action === "inline_items")?.kind, "profile", "the billing street offers addresses");
  assert.equal(runs.fill("profile", ADDRESS()).filled, 2);
  assert.deepEqual(runs.values(), { s1: "", sc: "", b1: "1 Sample Road", bc: "Springfield" });

  const tokens = domPage(`<form><input id=s1 autocomplete="shipping address-line1"><input id=sc autocomplete="shipping address-level2">
    <input id=em autocomplete=email><input id=b1 autocomplete="billing address-line1"><input id=bc autocomplete="billing address-level2"></form>`);
  tokens.byId("s1").focus();
  tokens.fill("profile", ADDRESS());
  assert.deepEqual(tokens.values(), { s1: "1 Sample Road", sc: "Springfield", em: "test@example.com", b1: "", bc: "" });
});

domTest("dom fill: a drop-down gets a matching option or keeps its choice; country and state match by name or code", () => {
  const card = domPage(`<form><label for=n>Card number</label><input id=n autocomplete=cc-number>
    <label for=exp>Expiration date</label><select id=exp><option value="">MM/YY</option><option value="07/2028">07/2028</option><option value="08/2029">08/2029</option></select></form>`);
  card.byId("exp").value = "08/2029";
  card.byId("n").focus();
  card.events.length = 0;
  card.fill("card", CARD());
  assert.equal(card.byId("exp").value, "08/2029", "the user's own choice stays");
  assert.deepEqual(card.events, ["input:n", "change:n"]);
  const empty = domPage(card.doc.body.innerHTML);
  empty.byId("n").focus();
  empty.fill("card", CARD());
  assert.equal(empty.byId("exp").value, "07/2028");

  const address = domPage(`<form><label for=a1>Street address</label><input id=a1>
    <label for=co>Country</label><select id=co><option value="">Choose</option><option value="CA">Canada</option><option value="US">United States of America</option></select>
    <label for=st>State</label><select id=st><option value="">Choose</option><option value="43">Texas</option><option value="44">Utah</option></select>
    <label for=pr>Province</label><select id=pr><option value="">Choose</option><option value="ON">Ontario</option></select></form>`);
  address.byId("a1").focus();
  address.fill("profile", ADDRESS());
  assert.deepEqual([address.byId("co").value, address.byId("st").value], ["US", "43"]);
  assert.equal(address.byId("pr").value, "", "no option fits: left as it is");
});

domTest("dom fill: fields a disabled fieldset turns off, tiny, faded or clipped fields are never filled", () => {
  const state = domPage(`<form><label for=fn>First name</label><input id=fn>
    <fieldset disabled><label for=em>Email</label><input id=em type=email></fieldset>
    <input id=tel type=tel data-w=5 data-h=5>
    <div style="opacity:0.6"><div style="opacity:0.6"><label for=a1>Street address</label><input id=a1></div></div>
    <div style="position:absolute; clip: rect(0px, 0px, 0px, 0px)"><label for=ci>City</label><input id=ci></div>
    <label for=z>ZIP code</label><input id=z></form>`);
  state.byId("fn").focus();
  state.fill("profile", ADDRESS());
  assert.deepEqual(state.values(), { fn: "Test", em: "", tel: "", a1: "", ci: "", z: "78701-1234" });
});

domTest("dom fill: month lists from 0, YY year boxes, cardholder given and family names", () => {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((name, index) => `<option value="${index}">${name}</option>`).join("");
  const state = domPage(`<form><input id=n autocomplete=cc-number><input id=g autocomplete=cc-given-name><input id=f autocomplete=cc-family-name>
    <select id=m autocomplete=cc-exp-month><option value="">Month</option>${months}</select><input id=y autocomplete=cc-exp-year placeholder=YY></form>`);
  state.byId("n").focus();
  state.fill("card", CARD());
  assert.deepEqual(state.values(), { n: "4111111111111111", g: "Test", f: "Person", m: "6", y: "28" });
});

domTest("dom fill: a lone address text area gets every address line; a form that already holds everything reports none changed", () => {
  const state = domPage(`<form><label for=nm>Full name</label><input id=nm><label for=ad>Address</label><textarea id=ad></textarea></form>`);
  state.byId("nm").focus();
  assert.equal(state.fill("profile", ADDRESS()).filled, 2);
  assert.equal(state.byId("ad").value, "1 Sample Road\nFloor 3\nApt 4");
  state.events.length = 0;
  const again = state.fill("profile", ADDRESS());
  assert.deepEqual([again.filled, again.found], [0, true], "the form is there, nothing changed");
  assert.deepEqual(state.events, []);
});

domTest("dom fill: a search form's city box is never filled with an address", () => {
  const state = domPage(`<form role=search action="/search"><label for=ci>City</label><input id=ci><label for=st>State</label><input id=st></form>`);
  state.byId("ci").focus();
  assert.equal(state.fill("profile", ADDRESS()).status, "none");
  assert.deepEqual(state.values(), { ci: "", st: "" });
});

domTest("dom fill: the popup's login fill picks the sign-in form's fields, never a header search box", () => {
  const login = { action: "popup_login", origin: "https://login.example", username: "test@example.com", password: "Dummy-pass-1" };
  const formless = domPage(`<header><input id=search type=text placeholder="Search products"></header>
    <main><div class=login><input id=user type=text name=username><input id=pw type=password></div></main>`, { url: "https://login.example/" });
  assert.deepEqual({ ...formless.send({ ...login }) }, { status: "ok", filled: 2 });
  assert.deepEqual(formless.values(), { search: "", user: "test@example.com", pw: "Dummy-pass-1" });
  assert.equal(formless.send({ ...login, origin: "https://other.example" }).wrongOrigin, true);

  const clear = domPage(`<form action="http://login.example/session"><input id=user name=username><input id=pw type=password></form>`, { url: "https://login.example/" });
  const reply = clear.send({ ...login });
  assert.deepEqual([reply.status, reply.withheld], ["ok", "http"]);
  assert.deepEqual(clear.values(), { user: "test@example.com", pw: "" });

  // A web component: its own listener on the host still hears the fill (composed events).
  const shadow = domPage(`<login-box id=box></login-box>`, { url: "https://login.example/", setup: (_window, doc) => {
    doc.getElementById("box").attachShadow({ mode: "open" }).innerHTML = `<form><input id=user name=username autocomplete=username><input id=pw type=password autocomplete=current-password></form>`;
  } });
  const heard = [];
  shadow.byId("box").addEventListener("input", (event) => heard.push(event.composedPath()[0].id));
  assert.equal(shadow.send({ ...login }).filled, 2);
  assert.deepEqual(heard, ["user", "pw"]);
});

// --- Autofill v2: the in-page list's opening rules, keyboard, placement, frames and the save card --

const oneLogin = { status: "ok", theme: "system", accounts: [{ id: "a", title: "Work", username: "jane@example.com" }] };
const fillReply = (message) => message.action === "inline_query" ? oneLogin
  : message.action === "inline_fill" ? { status: "ok", username: "jane@example.com", password: "synthetic-secret" } : { status: "none" };
const rowsOf = (state, host) => state.inside(host).filter((node) => node.attrs.role === "option");
const formless = (dom, { form, username, password }) => { username.form = null; password.form = null; form.remove(); dom.doc.body.append(username, password); };

test("activation: rows that replace 'Checking Nuvori…' under the pointer wait their own 400 ms (S-01)", async () => {
  let release;
  const state = await page({ reply: (message) => message.action === "inline_query" ? new Promise((resolve) => { release = () => resolve(oneLogin); })
    : message.action === "inline_fill" ? { status: "ok", username: "jane@example.com", password: "synthetic-secret" } : { status: "none" } });
  state.password.focus();
  await settle();
  await state.runTimers();
  const [list] = state.hosts();
  assert.match(textOf(list.closedRoot), /Checking Nuvori/);
  state.clock.now += 395;
  release();
  await settle();
  state.clock.now += 10;
  await state.click(rowsOf(state, list)[0]);
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), false, "a click 10 ms after the rows appeared is refused");
  state.clock.now += 400;
  await state.click(rowsOf(state, list)[0]);
  assert.equal(state.requests.some((request) => request.action === "inline_fill"), true);
});

test("focus: a focusin dispatched by page script opens nothing (S-05)", async () => {
  const state = await page({ reply: fillReply });
  state.doc.fire("focusin", { target: state.password, isTrusted: false });
  await settle();
  assert.equal(state.requests.some((request) => request.action === "inline_query"), false);
  assert.equal(state.hosts().length, 0);
});

test("focus: a filled field doesn't open the list by itself; a click on it while focused, or Down, does (U-02)", async () => {
  const state = await page({ reply: fillReply });
  await state.focus(state.username);
  const [list] = state.hosts();
  state.clock.now += 450;
  await state.click(rowsOf(state, list)[0]);
  assert.equal(state.username.value, "jane@example.com");
  const queries = () => state.requests.filter((request) => request.action === "inline_query").length;
  const before = queries();
  await state.focus(state.username); // Shift+Tab back to the filled field
  assert.equal(list.isConnected, false, "no list over a field that is already filled");
  assert.equal(queries(), before);
  // The click that gives the field focus doesn't count; a click on the focused field does.
  await state.focus(state.password);
  state.doc.fire("pointerdown", { target: state.username });
  await state.focus(state.username);
  await state.click(state.username);
  assert.equal(list.isConnected, false, "the focusing click opens nothing");
  state.doc.fire("pointerdown", { target: state.username });
  await state.click(state.username);
  assert.equal(list.isConnected, true, "a click on the focused, filled field opens the list");
  state.doc.fire("keydown", { key: "Escape", target: state.username });
  await settle();
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  assert.equal(list.isConnected, true, "Down opens it too");
});

test("keys: Enter in the field closes an open list and still captures a formless sign-in (U-03)", async () => {
  const state = await page({ build: formless, reply: fillReply });
  await state.focus(state.password);
  const [list] = state.hosts();
  assert.equal(list.isConnected, true);
  state.username._value = "jane@example.com";
  state.password._value = "typed-new-secret";
  state.doc.fire("keydown", { key: "Enter", target: state.password });
  await settle();
  assert.equal(list.isConnected, false, "the list closes");
  const capture = state.requests.find((request) => request.action === "capture_submitted_login");
  assert.equal(capture?.password, "typed-new-secret", "the sign-in is captured");
});

test("typing: a typed character closes the list and drops an answer still on its way (U-04)", async () => {
  const state = await page({ reply: fillReply });
  await state.focus(state.username);
  const [list] = state.hosts();
  state.username._value = "s";
  state.doc.fire("input", { target: state.username });
  await settle();
  assert.equal(list.isConnected, false);
  state.doc.fire("input", { target: state.username, isTrusted: false });
  await settle();
  // The page's own (untrusted) input events and Nuvori's own fill don't count as typing.
  state.username._value = "";
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  assert.equal(list.isConnected, true, "Down opens it again");
  state.doc.fire("input", { target: state.username, isTrusted: false });
  await settle();
  assert.equal(list.isConnected, true);
});

test("keyboard: Down reaches the Unlock button of a locked list, Tab its other buttons, and Enter presses it (U-05)", async () => {
  const state = await page({ reply: (message) => message.action === "inline_query" ? { status: "locked" } : message.action === "inline_unlock" ? { status: "locked" } : { status: "none" } });
  await state.focus(state.password);
  const [list] = state.hosts();
  assert.match(textOf(list.closedRoot), /Nuvori is locked/);
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  const button = (text) => state.find(list, (node) => node.tagName === "BUTTON" && textOf(node) === text);
  const unlock = button("Unlock Nuvori");
  const dontSuggest = button("Don't suggest on this site");
  assert.equal(state.doc.focused, unlock, "Down moves to the first button");
  await state.key(unlock, "Tab");
  assert.equal(state.doc.focused, dontSuggest, "Tab reaches Don't suggest on this site");
  await state.key(dontSuggest, "Tab", { shiftKey: true });
  assert.equal(state.doc.focused, unlock, "Shift+Tab goes back");
  let prevented = false;
  await state.key(unlock, "Enter", { preventDefault() { prevented = true; } });
  assert.equal(prevented, false, "Enter is left to the button, which the browser then clicks");
  state.clock.now += 450;
  await state.click(unlock, { detail: 0 });
  assert.equal(state.requests.some((request) => request.action === "inline_unlock"), true, "the keyboard press unlocks");
  // Tab past the last button closes the list; the browser's Tab goes on from the field.
  await state.focus(state.password);
  state.doc.fire("keydown", { key: "Escape", target: state.password });
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  const again = state.hosts()[0];
  const last = state.find(again, (node) => node.tagName === "BUTTON" && textOf(node) === "Don't suggest on this site");
  last.focus();
  prevented = false;
  await state.key(last, "Tab", { preventDefault() { prevented = true; } });
  assert.equal(again.isConnected, false, "Tab past the last button closes the list");
  assert.equal(state.doc.focused, state.password);
  assert.equal(prevented, false);
});

test("keyboard: Tab from a row goes to the list's buttons; Shift+Tab from the rows goes back to the field (U-05)", async () => {
  const state = await page({ reply: fillReply });
  await state.focus(state.password);
  const [list] = state.hosts();
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  const [row] = rowsOf(state, list);
  assert.equal(state.doc.focused, row);
  await state.key(row, "Tab");
  assert.equal(textOf(state.doc.focused), "Don't suggest on this site");
  await state.key(state.doc.focused, "Tab", { shiftKey: true });
  assert.equal(state.doc.focused, row);
  await state.key(row, "Tab", { shiftKey: true });
  assert.equal(state.doc.focused, state.password);
  assert.equal(list.isConnected, true, "Shift+Tab back to the field keeps the list open");
});

test("screen readers: a polite live region says what the list holds and its state; the panel is named by kind (U-06)", async () => {
  let locked = false;
  const state = await page({ reply: (message) => message.action === "inline_query" ? (locked ? { status: "locked" } : oneLogin) : { status: "none" } });
  await state.focus(state.password);
  const [list] = state.hosts();
  const live = state.find(list, (node) => node.attrs["aria-live"] === "polite");
  assert.equal(live.attrs.role, "status");
  assert.equal(textOf(live), "", "filled a moment later, so it is read out");
  await state.runTimers();
  assert.equal(textOf(live), "Nuvori: 1 saved login for example.com. Press Down arrow to choose.");
  assert.equal(state.find(list, (node) => node.className === "panel").attrs["aria-label"], "Nuvori saved logins");
  assert.equal(state.find(list, (node) => node.className === "nv").attrs.dir, "ltr", "English text stays left to right on RTL pages (U-13)");
  state.doc.fire("keydown", { key: "Escape", target: state.password });
  locked = true;
  state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  await state.runTimers();
  assert.match(textOf(live), /^Nuvori: Nuvori is locked\. .*Press Down arrow to reach its buttons\.$/);
});

test("site autocomplete: a combobox field gets no list on focus, Down opens it only while the site's list is closed (U-01)", async () => {
  const items = { status: "ok", items: [{ id: "p1", title: "Home", subtitle: "Jane Doe", preview: { name: "Jane Doe", address1: "1 Main St", city: "Springfield" } }] };
  let street;
  const state = await detailPage((Input) => [
    street = new Input("text", { autocomplete: "address-line1", role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false" }),
    new Input("text", { autocomplete: "address-level2" }),
    new Input("text", { autocomplete: "postal-code" }),
  ], { reply: (message) => message.action === "inline_items" ? items : { status: "none" } });
  const asked = () => state.requests.filter((request) => request.action === "inline_items").length;
  await state.focus(street);
  assert.equal(state.hosts().length, 0, "no list over the site's own address suggestions");
  assert.equal(asked(), 0);
  state.doc.fire("pointerdown", { target: street });
  await state.click(street);
  assert.equal(asked(), 0, "a click doesn't open it either");
  state.doc.fire("keydown", { key: "ArrowDown", target: street });
  await settle();
  const [list] = state.hosts();
  assert.equal(list?.isConnected, true, "Down opens Nuvori's list while the site's list is closed");
  street.setAttribute("aria-expanded", "true"); // the site opens its own suggestions
  await settle();
  assert.equal(list.isConnected, false, "Nuvori's list makes way for the site's");
  const down = state.doc.fire("keydown", { key: "ArrowDown", target: street });
  await settle();
  assert.equal(asked(), 1, "Down while the site's list is open is the site's");
  assert.equal(down.defaultPrevented, false);
  assert.equal(state.doc.focused, street);
});

test("site autocomplete: a plain field with a site list open under it keeps the arrow keys (U-01)", async () => {
  const state = await page({ reply: fillReply });
  await state.focus(state.password);
  const [list] = state.hosts();
  assert.equal(list.isConnected, true);
  // The site draws a listbox right under the field.
  const box = new state.Element("ul");
  box.attrs.role = "listbox";
  const option = new state.Element("li");
  option.attrs.role = "option";
  box.append(option);
  state.doc.body.append(box);
  state.doc.cover = option;
  const down = state.doc.fire("keydown", { key: "ArrowDown", target: state.password });
  await settle();
  assert.equal(list.isConnected, false);
  assert.equal(down.defaultPrevented, false);
  assert.equal(state.doc.focused, state.password);
});

test("placement: with room on neither side the list keeps off its field and scrolls inside (U-07)", async () => {
  const state = await page({ reply: fillReply, build: (_dom, { username, password }) => {
    username.rect = { left: 100, top: 110, right: 400, bottom: 140, width: 300, height: 30 };
    password.rect = { left: 100, top: 150, right: 400, bottom: 180, width: 300, height: 30 };
  } });
  state.window.innerHeight = 400;
  await state.focus(state.password);
  const [list] = state.hosts();
  const panel = state.find(list, (node) => node.className === "panel");
  panel.scrollHeight = 300; // taller than either side
  state.window.dispatchEvent({ type: "resize" });
  assert.match(list.getAttribute("style"), /top:184px !important/, "below the field, not over it");
  assert.equal(panel.style.maxHeight, "208px");
  panel.scrollHeight = 100;
  state.window.dispatchEvent({ type: "resize" });
  assert.equal(panel.style.maxHeight, "", "no cut when it fits");
});

test("scrolling: a field scrolled out of a scrolling box closes its list (U-08)", async () => {
  let scroller;
  const state = await page({ reply: fillReply, build: (dom, { form }) => {
    scroller = new dom.Element("div");
    scroller.computed.overflow = "hidden auto";
    scroller.rect = { left: 0, top: 0, right: 600, bottom: 300, width: 600, height: 300 };
    dom.doc.body.append(scroller);
    scroller.append(form);
  } });
  await state.focus(state.password);
  const [list] = state.hosts();
  state.window.dispatchEvent({ type: "scroll" });
  assert.equal(list.isConnected, true, "still inside the box");
  state.password.rect = { left: 100, top: 320, right: 400, bottom: 350, width: 300, height: 30 };
  state.window.dispatchEvent({ type: "scroll" });
  assert.equal(list.isConnected, false, "scrolled out of the box: the list would point at nothing");
});

test("frames: a field box a frame reports outside the frame element opens nothing (S-07)", async () => {
  const listeners = [];
  let frameElement;
  const state = await page({ reply: fillReply, before: (dom, { context }) => {
    frameElement = new dom.Element("iframe");
    frameElement.rect = { left: 50, top: 300, right: 350, bottom: 450, width: 300, height: 150 };
    frameElement.getClientRects = () => [frameElement.rect];
    frameElement.contentWindow = { frame: 3 };
    dom.doc.body.append(frameElement);
    context.chrome.runtime.id = "nuvori";
    context.chrome.runtime.onMessage = { addListener: (callback) => listeners.push(callback) };
  } });
  const show = async (nonce, rect) => {
    for (const listener of state.window.listeners.message) listener({ data: { nuvoriFrame: nonce, dx: 0, dy: 0 }, source: frameElement.contentWindow });
    return new Promise((resolve) => listeners[0]({ target: "nuvori-top", action: "frame_field", frameId: 3, nonce, detail: "login", rect }, { id: "nuvori" }, resolve));
  };
  const far = await show("a".repeat(32), { left: 10, top: 5000, width: 200, height: 30 });
  assert.equal(far.status, "none", "a frame can't float the list over the top page's own form");
  await settle();
  assert.equal(state.hosts().length, 0);
  const near = await show("b".repeat(32), { left: 10, top: 20, width: 200, height: 30 });
  assert.equal(near.status, "ok");
  await settle();
  const [list] = state.hosts();
  assert.match(list.getAttribute("style"), /top:354px !important;left:60px !important/);
});

test("capture: a formless click on an icon button without words is not a sign-in; a Sign in button is (P-02)", async () => {
  const state = await page({ build: formless, reply: () => ({ status: "none" }) });
  state.username._value = "jane@example.com";
  state.password._value = "half-typed";
  const press = async (button) => {
    state.doc.body.append(button);
    state.doc.fire("pointerdown", { target: button });
    state.doc.fire("click", { target: button, composedPath: () => [button, state.doc.body] });
    await settle();
  };
  const help = new state.Element("button");
  help.type = "button";
  await press(help);
  const icon = new state.Element("button");
  icon.type = "submit"; // a <button> with no type attribute: outside a form it sends nothing
  await press(icon);
  assert.equal(state.requests.some((request) => request.action === "capture_submitted_login"), false);
  const signIn = new state.Element("button");
  signIn.type = "button";
  signIn.textContent = "Sign in";
  await press(signIn);
  assert.equal(state.requests.some((request) => request.action === "capture_submitted_login"), true);
});

test("save card: Esc is Not now, so the prompt doesn't come back on the next page, and focus goes back (P-03)", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: savePrompt } : { status: "dismissed" } });
  await state.focus(state.username);
  const [card] = state.hosts().filter((host) => /Save login/.test(textOf(host.closedRoot)));
  const save = state.find(card, (node) => node.attrs["data-decision"] === "save");
  save.focus();
  await state.key(save, "Escape");
  const approve = state.requests.find((request) => request.action === "inline_approve");
  assert.deepEqual([approve?.id, approve?.decision], ["item-1", "dismiss"]);
  assert.equal(card.isConnected, false);
  assert.equal(state.doc.focused, state.username, "focus returns to the page field");
});

test("save card: an Update prompt waits for the sign-in form to go away, and never shows while it stays (P-01)", async () => {
  const update = { ...savePrompt, kind: "update" };
  const reply = (message) => message.action === "capture_submitted_login" ? { status: "review", prompt: update } : { status: "none" };
  // A wrong password: the form stays, with the site's error.
  const failed = await page({ reply });
  failed.username._value = "synthetic-user";
  failed.password._value = "typo-password";
  await failed.submit(true);
  for (let round = 0; round < 25; round++) await failed.runTimers();
  assert.equal(failed.hosts().some((host) => /Update password/.test(textOf(host.closedRoot))), false, "no offer to save the typo over the good password");
  // The sign-in went through: the form goes away and the card shows.
  const passed = await page({ reply });
  passed.username._value = "synthetic-user";
  passed.password._value = "changed-password";
  await passed.submit(true);
  assert.equal(passed.hosts().length, 0, "not at once");
  passed.form.remove();
  await passed.runTimers();
  assert.match(textOf(passed.hosts()[0].closedRoot), /Update password for synthetic-user\?/);
  // A Save card for a new account shows at once, as before.
  const saved = await page({ reply: (message) => message.action === "capture_submitted_login" ? { status: "review", prompt: savePrompt } : { status: "none" } });
  saved.username._value = "synthetic-user";
  saved.password._value = "synthetic-password";
  await saved.submit(true);
  assert.match(textOf(saved.hosts()[0].closedRoot), /Save login/);
});

test("save card: an Update prompt from the previous page doesn't show over a sign-in form shown again (P-01)", async () => {
  const state = await page({ reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, kind: "update" } } : { status: "none" } });
  assert.equal(state.hosts().length, 0);
  const after = await page({ build: signedIn, reply: (message) => message.action === "inline_pending" ? { status: "ok", prompt: { ...savePrompt, kind: "update" } } : { status: "none" } });
  assert.match(textOf(after.hosts()[0].closedRoot), /Update password/);
});

test("site autocomplete: a field naming a listbox in aria-controls waits for that list to close before Down opens Nuvori's (U-01)", async () => {
  let places;
  const state = await page({ reply: fillReply, before: (dom, { username }) => {
    dom.Document.prototype.getElementById = function (id) { return [...this._root.descendants()].find((node) => node.attrs?.id === id) || null; };
    places = new dom.Element("ul");
    Object.assign(places.attrs, { id: "PlacesList", role: "listbox" });
    dom.doc.body.append(places);
    username.attrs["aria-controls"] = "PlacesList";
  } });
  await state.focus(state.username);
  assert.equal(state.hosts().length, 0, "no list on focus");
  places.rect = { left: 100, top: 134, right: 400, bottom: 234, width: 300, height: 100 }; // the site's suggestions show
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  assert.equal(state.hosts().length, 0, "Down belongs to the site's open list");
  places.rect = undefined;
  state.doc.fire("keydown", { key: "ArrowDown", target: state.username });
  await settle();
  assert.equal(state.hosts().length, 1, "with the site's list closed, Down opens Nuvori's");
});

// --- Autofill v2 integration: cross-owner follow-ups ------------------------------------------

test("capture and the account step read field labels: a plain text box labelled Email is the account", async () => {
  const labelled = (dom, { username }) => { username.type = "text"; username.attrs = { name: "j_id0" }; username.labels = [{ textContent: "Email" }]; };
  const state = await page({ build: labelled });
  state.username._value = "jane@example.com";
  state.password._value = "synthetic-password";
  await state.submit(true);
  const capture = state.requests.find((request) => request.action === "capture_submitted_login");
  assert.equal(capture?.username, "jane@example.com");
  // An identifier-first page with only that box: the name is remembered for the next page.
  const step = await page({ build: labelled, before: (dom, { password }) => password.remove() });
  step.username._value = "jane@example.com";
  await step.submit(true);
  assert.deepEqual(step.requests.filter((request) => request.action === "remember_username").map((request) => request.username), ["jane@example.com"]);
});

test("a code split over boxes known only by their labels (Digit 1-6) gets one digit per box", async () => {
  const boxes = [];
  const state = await detailPage((Input) => {
    for (let index = 1; index <= 6; index++) {
      const box = new Input("text", { inputmode: "numeric", name: `c${index}` });
      box.labels = [{ textContent: `Digit ${index}` }];
      boxes.push(box);
    }
    return [...boxes];
  }, { reply: itemReply("code", { value: "123456", secondsLeft: 20 }) });
  await pickFirstRow(state, boxes[0]);
  assert.deepEqual(boxes.map((box) => box.value), ["1", "2", "3", "4", "5", "6"]);
});

test("codes: while Nuvori waits for the next code a notice shows, and it is gone before the code fills", async () => {
  const [NEXT, PLAIN] = [/Next code filled\. The last one was about to expire\./, /Code filled\. It changes in 30 s\./];
  for (const [waits, meanwhile, value, message] of [
    [true, undefined, "864209", NEXT],
    [false, undefined, "864209", PLAIN],
    [true, (state, box) => box.remove(), "", /The page changed, so Nuvori didn't fill the code/],
    [true, (state, box) => { box.computed.display = "none"; box.getClientRects = () => []; box.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }); }, "", /Couldn't fill the code/],
    [true, (state, box) => { box._value = "123"; state.doc.fire("input", { target: box, isTrusted: true }); }, "123", /You typed in the code field/],
  ]) {
    let box; let answer;
    const state = await detailPage((Input) => [box = new Input("text", { autocomplete: "one-time-code" })], { reply: (message) =>
      message.action === "inline_fill_item" ? new Promise((resolve) => { answer = resolve; }) : itemReply("code", {})(message) });
    const said = () => state.hosts().flatMap((host) => state.inside(host)).map((node) => node.textContent).join(" ");
    await pickFirstRow(state, box);
    assert.equal(box.value, "");
    const timer = state.timers.findLast((entry) => entry.delay === 400 && !entry.cancelled);
    assert.ok(timer, "the notice waits a moment");
    if (waits) { timer.callback(); assert.match(said(), /Getting the code/); }
    // Choosing again while it waits asks for nothing more.
    if (!meanwhile) {
      state.doc.fire("keydown", { key: "ArrowDown", target: box });
      await settle();
      state.clock.now += 450;
      const again = state.hosts().flatMap((host) => state.inside(host)).find((node) => node.attrs?.role === "option");
      assert.ok(again, "the list opened again");
      await state.click(again);
      await settle();
    }
    assert.equal(state.requests.filter((request) => request.action === "inline_fill_item").length, 1);
    state.clock.now += 700;
    meanwhile?.(state, box);
    answer({ status: "ok", code: { value: "864209", secondsLeft: 30, ...(waits ? { next: true } : {}) } });
    await settle();
    assert.equal(timer.cancelled, true);
    assert.equal(box.value, value);
    assert.match(said(), message);
    assert.doesNotMatch(said(), /864209|Getting the code/);
  }
});

test("frames: a sign-in frame whose form posts over http asks for the username only", async () => {
  const inFrame = await page({ before: (dom, { context, form }) => {
    form.attrs.action = "http://example.com/login";
    context.window.top = {};
    context.window.parent = { postMessage() {} };
    context.chrome.runtime.id = "nuvori";
    context.chrome.runtime.onMessage = { addListener() {} };
  } });
  await inFrame.focus(inFrame.username);
  const report = inFrame.requests.find((message) => message.action === "frame_field");
  assert.deepEqual([report.detail, report.want], ["login", "username"], "the background never releases a password the frame won't fill");
});

domTest("dom fill: a field in a role=search block, or a form that posts to a search page, stands alone", () => {
  const block = domPage(`<div role=search><label for=sc>City</label><input id=sc><label for=sz>ZIP code</label><input id=sz></div>`);
  block.byId("sc").focus();
  assert.equal(block.sent.some((message) => message.action === "inline_items"), false, "no address list on a search box");
  assert.equal(block.fill("profile", ADDRESS()).status, "none");
  assert.deepEqual(block.values(), { sc: "", sz: "" });
  // A site that marks its search city box: that box alone, never the rest of the search block.
  const marked = domPage(`<div role=search><input id=sc autocomplete=address-level2><input id=sz autocomplete=postal-code></div>`);
  marked.byId("sc").focus();
  marked.fill("profile", ADDRESS());
  assert.equal(marked.byId("sz").value, "");
  const posted = domPage(`<form action="/Search/results"><label for=ci>City</label><input id=ci><label for=z>ZIP code</label><input id=z></form>`);
  posted.byId("ci").focus();
  assert.equal(posted.fill("profile", ADDRESS()).status, "none");
  assert.deepEqual(posted.values(), { ci: "", z: "" });
});

domTest("dom fill: a month picker marked cc-exp gets the card's expiry", () => {
  const state = domPage(`<form><label for=n>Card number</label><input id=n autocomplete=cc-number><label for=e>Expires</label><input id=e type=month autocomplete=cc-exp>
    <label for=b>Birth month</label><input id=b type=month></form>`);
  state.byId("n").focus();
  state.fill("card", CARD());
  assert.deepEqual(state.values(), { n: "4111111111111111", e: "2028-07", b: "" });
});

domTest("dom fill: a Confirm email box gets the same email, only when the email box holds it", () => {
  const html = `<form><label for=nm>Full name</label><input id=nm><label for=em>Email</label><input id=em type=email>
    <label for=em2>Confirm email</label><input id=em2 type=email><label for=z>ZIP code</label><input id=z></form>`;
  const state = domPage(html);
  state.byId("nm").focus();
  state.fill("profile", ADDRESS());
  assert.deepEqual(state.values(), { nm: "Test Person", em: "test@example.com", em2: "test@example.com", z: "78701-1234" });
  const typed = domPage(html);
  typed.byId("em").value = "work@corp.example";
  typed.byId("nm").focus();
  typed.fill("profile", ADDRESS());
  assert.deepEqual([typed.byId("em").value, typed.byId("em2").value], ["work@corp.example", ""], "a different email typed by the user: the confirm box stays empty");
});
