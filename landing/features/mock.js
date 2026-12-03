/* Nuvori website, features section: the engine behind the interactive app mocks.
   Plain JavaScript, no dependencies, nothing loaded from other servers, nothing stored. Every mock is
   complete static markup without it: this file only adds behaviour, driven by data- attributes.
   Guide: README.md, "Features section". Hooks: window.NuvoriMock. */
(function () {
  "use strict";

  const doc = typeof document !== "undefined" ? document : null;
  const EASE = "cubic-bezier(.2,0,0,1)";        // Android NuvoriMotion
  const SCREEN_MS = 210, FADE_MS = 120, POP_MS = 150, TOAST_MS = 3200;
  const reduceQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const motion = () => !(reduceQuery && reduceQuery.matches) && typeof Element !== "undefined" && typeof Element.prototype.animate === "function";

  /* ---------- Sample data. Fictional people and sites (.example), published test card numbers and test secrets. ---------- */
  const SHA1_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";                     // RFC 6238 test key, SHA-1
  const SHA256_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA"; // RFC 6238 test key, SHA-256
  const SHA512_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";
  const sample = deepFreeze({
    person: { name: "Ada Park", email: "ada.park@northwind.example", phone: "+1 555 0100" },
    people: ["Theo Lindqvist", "Mina Sato", "Rafael Ortiz"],
    devices: [
      { name: "Ada's phone", kind: "Android" },
      { name: "Ada's PC", kind: "Windows" },
      { name: "Living room tablet", kind: "Android" },
    ],
    logins: [
      { title: "Northwind Mail", site: "mail.northwind.example", user: "ada.park@northwind.example", password: "Lantern-Orbit-Maple-42", tint: 0, favorite: true },
      { title: "Lakeside Library", site: "library.lakeside.example", user: "ada.park", password: "Quiet-Shelf-Rain-17", tint: 5 },
      { title: "Juniper Cloud", site: "juniper.example", user: "ada.park@northwind.example", password: "Copper-Fern-Dune-08", tint: 0 },
      { title: "Larkspur Games", site: "larkspur.example", user: "adapark", password: "Pixel-Harbor-Moss-63", tint: 3, app: "com.example.larkspur" },
      { title: "Tidewater Energy", site: "tidewater.example", user: "ada.park@northwind.example", password: "Amber-River-Stone-29", tint: 1 },
      { title: "Pinecrest Bank", site: "pinecrest.example", user: "ada.park", password: "Birch-Signal-Cove-51", tint: 1 },
      { title: "Harbor Books", site: "harborbooks.example", user: "ada.park@northwind.example", password: "Velvet-Comet-Pier-34", tint: 0 },
    ],
    codes: [
      { title: "Northwind Mail", account: "ada.park@northwind.example", secret: SHA1_KEY, algo: "SHA-1", digits: 6, period: 30 },
      { title: "Juniper Cloud", account: "ada.park@northwind.example", secret: "JBSWY3DPEHPK3PXP", algo: "SHA-1", digits: 6, period: 30 },
      { title: "Pinecrest Bank", account: "ada.park", secret: SHA256_KEY, algo: "SHA-256", digits: 6, period: 30 },
      { title: "Larkspur Games", account: "adapark", secret: SHA512_KEY, algo: "SHA-512", digits: 8, period: 30 },
    ],
    cards: [
      { title: "Everyday", network: "Visa", net: "visa", kind: "Credit", number: "4242 4242 4242 4242", holder: "Ada Park", expiry: "08/29", code: "314", color: "#315B8C", ink: "#FFFFFF" },
      { title: "Travel", network: "Mastercard", net: "mastercard", kind: "Credit", number: "5555 5555 5555 4444", holder: "Ada Park", expiry: "11/28", code: "271", color: "#124D1C", ink: "#FFFFFF" },
      { title: "Groceries", network: "American Express", net: "amex", kind: "Credit", number: "3782 822463 10005", holder: "Ada Park", expiry: "05/30", code: "1928", color: "#F5EBDD", ink: "#000000" },
      { title: "Bills", network: "Discover", net: "discover", kind: "Debit", number: "6011 1111 1111 1117", holder: "Ada Park", expiry: "03/27", code: "642", color: "#722F99", ink: "#FFFFFF" },
      { title: "Old travel card", network: "Visa", net: "visa", kind: "Credit", number: "4000 0566 5566 5556", holder: "Ada Park", expiry: "10/26", code: "508", color: "#808080", ink: "#000000", expired: true },
    ],
    address: { title: "Home", name: "Ada Park", email: "ada.park@northwind.example", phone: "+1 555 0100", line1: "12 Willow Lane", line2: "Flat 4", city: "Lakeside", region: "Northshire", postcode: "99999", tint: 5 },
    notes: [
      { title: "Wi-Fi at home", body: "Network: Willow-Lane-5G. Password: Moss-Lantern-Tide-73", tint: 4 },
      { title: "Travel checklist", body: "Passport, chargers, the blue umbrella.", tint: 2 },
    ],
    question: { title: "Name of your first school?", answer: "Lakeside Primary", site: "pinecrest.example", tint: 2 },
    passkeys: [
      { title: "Northwind Mail", site: "mail.northwind.example", user: "ada.park@northwind.example" },
      { title: "Juniper Cloud", site: "juniper.example", user: "ada.park@northwind.example" },
    ],
  });
  function deepFreeze(value) {
    if (value && typeof value === "object") { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
    return value;
  }

  /* ---------- Site initials: the same letter and tint as the apps (Android avatarTintIndex, Windows hashIndex) ---------- */
  function tint(title) {
    let h = 0;
    for (const ch of String(title || "").toLowerCase()) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
    return Math.abs(h) % 6;
  }
  function monogram(title) {
    const words = String(title || "").replace(/^[a-z]+:\/\//i, "").split(/[\s._@-]+/).filter(Boolean);
    return words.length ? words[0].charAt(0).toUpperCase() : "?";
  }

  /* ---------- Authenticator codes (RFC 6238) with WebCrypto. Needs a secure context (https or localhost). ---------- */
  const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  function base32(text) {
    const out = [];
    let bits = 0, value = 0;
    for (const ch of String(text).toUpperCase().replace(/[\s=-]/g, "")) {
      const index = B32.indexOf(ch);
      if (index < 0) throw new Error("Not base32");
      value = (value << 5) | index; bits += 5;
      if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255); value &= (1 << bits) - 1; }
    }
    return new Uint8Array(out);
  }
  function algoName(name) {
    const n = String(name || "SHA-1").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return n === "SHA256" ? "SHA-256" : n === "SHA512" ? "SHA-512" : "SHA-1";
  }
  const subtle = typeof crypto !== "undefined" && crypto.subtle ? crypto.subtle : null;
  const keyCache = new Map(), codeCache = new Map();
  async function hotp(secret, counter, digits, algo) {
    const id = algo + ":" + secret;
    let key = keyCache.get(id);
    if (!key) { key = subtle.importKey("raw", base32(secret), { name: "HMAC", hash: algo }, false, ["sign"]); keyCache.set(id, key); }
    const msg = new DataView(new ArrayBuffer(8));
    msg.setUint32(0, Math.floor(counter / 4294967296)); msg.setUint32(4, counter >>> 0);
    const mac = new Uint8Array(await subtle.sign("HMAC", await key, msg.buffer));
    const at = mac[mac.length - 1] & 15;
    const bin = ((mac[at] & 127) << 24) | (mac[at + 1] << 16) | (mac[at + 2] << 8) | mac[at + 3];
    return String(bin % 10 ** digits).padStart(digits, "0");
  }
  /** The code for a moment (seconds since 1970). Resolves to null without WebCrypto. */
  async function totp(secret, opts) {
    const o = opts || {};
    if (!subtle) return null;
    const period = o.period || 30, digits = o.digits || 6, algo = algoName(o.algo);
    const time = o.time === undefined ? Date.now() / 1000 : o.time;
    const counter = Math.floor(time / period) + (o.offset || 0);
    const id = [secret, algo, digits, counter].join("|");
    if (!codeCache.has(id)) {
      if (codeCache.size > 200) codeCache.clear();
      codeCache.set(id, hotp(secret, counter, digits, algo));
    }
    return codeCache.get(id);
  }
  /** 123 456, 1234 5678 (Android formatTotp). */
  function groupCode(code) {
    const c = String(code || "");
    if (c.length === 6 || c.length === 7) return c.slice(0, 3) + " " + c.slice(3);
    if (c.length === 8) return c.slice(0, 4) + " " + c.slice(4);
    return c;
  }

  /* ---------- Password generator: the Android generator's rules (PasswordGenerator.kt) ---------- */
  const SETS = { lowercase: "abcdefghijkmnopqrstuvwxyz", uppercase: "ABCDEFGHJKLMNPQRSTUVWXYZ", digits: "23456789", symbols: "!@#$%^&*-_=+?" };
  const ALL_SETS = { lowercase: "abcdefghijklmnopqrstuvwxyz", uppercase: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", digits: "0123456789", symbols: "!@#$%^&*-_=+?" };
  // A short list for the mock. The app uses the EFF large word list (7,776 words), and its strength line counts that list.
  const WORDS = ("acorn amber anchor apple arrow aspen badge basil beacon birch bison blossom bramble breeze brook cabin canyon cedar "
    + "clover comet coral cotton crane daisy delta dune ember fable fern fiddle flint forest garnet glacier harbor hazel heron "
    + "island ivory juniper kettle lantern lark lemon lilac linen maple marble meadow mint moss nectar oak olive orbit otter "
    + "pebble pepper pine pier plum quartz quill raven reef river saffron sage shell signal slate spruce stone sunset thistle "
    + "tide timber tulip velvet violet walnut willow wren").split(" ");
  function randomInt(bound) {
    const limit = Math.floor(4294967296 / bound) * bound, buf = new Uint32Array(1);
    do crypto.getRandomValues(buf); while (buf[0] >= limit);
    return buf[0] % bound;
  }
  function generate(opts) {
    const o = Object.assign({ mode: "password", length: 20, uppercase: true, lowercase: true, digits: true, symbols: true, avoidSimilar: true, words: 5, separator: "-", capitalize: true, includeNumber: true }, opts || {});
    if (o.mode === "passphrase") {
      const words = clamp(+o.words || 5, 3, 10);
      const list = Array.from({ length: words }, () => {
        const w = WORDS[randomInt(WORDS.length)];
        return o.capitalize ? w.charAt(0).toUpperCase() + w.slice(1) : w;
      });
      if (o.includeNumber) { const i = randomInt(words); list[i] += randomInt(10); }
      const bits = Math.floor(words * Math.log2(7776) + (o.includeNumber ? Math.log2(10) + Math.log2(words) : 0));
      return { value: list.join([" ", "-", ".", "_"].includes(o.separator) ? o.separator : "-"), bits, strength: strength(bits) };
    }
    const length = clamp(+o.length || 20, 8, 64);
    const names = ["lowercase", "uppercase", "digits", "symbols"].filter((n) => o[n] !== false && o[n] !== "false");
    if (!names.length) names.push("lowercase");
    const sets = names.map((n) => (o.avoidSimilar ? SETS : ALL_SETS)[n]);
    const all = sets.join("");
    const chars = sets.map((s) => s[randomInt(s.length)]);
    while (chars.length < length) chars.push(all[randomInt(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    const bits = Math.floor(length * Math.log2(all.length));
    return { value: chars.join(""), bits, strength: strength(bits) };
  }
  function strength(bits) { return bits < 50 ? "Weak" : bits < 65 ? "Fair" : bits < 80 ? "Strong" : "Very strong"; }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, Math.round(n))); }

  /* ---------- The engine ---------- */
  const ACTION = "[data-go],[data-back],[data-tab],[data-open],[data-close],[data-toggle],[data-set],[data-unset],[data-reveal],[data-copy],[data-copy-code],[data-toast],[data-fill],[data-filter],[data-generate],[data-reset]";
  const MODAL = ".mk-sheet,.mk-dialog,.mk-appwin,[data-modal]";
  const LIGHT = ".mk-menu,.mk-drop,.mk-popup,[data-popover]";
  const FOCUSABLE = "button:not([disabled]),[href],input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])";
  const TONE_ICON = { ok: "success", info: "info", warn: "warning", err: "error", neutral: "info" };
  // When a code changes colour and shows the next one, in seconds left (Android, Windows, Wear OS).
  const TIMING = { phone: { soon: 5, urgent: 2, next: 5 }, window: { soon: 0, urgent: 5, next: 5 }, watch: { soon: 10, urgent: 5, next: 10 } };
  const mocks = new Map();
  let observer = null, timer = 0;

  function setup(root) {
    let inst = mocks.get(root);
    const first = !inst;
    if (first) {
      inst = { root, snapshot: root.innerHTML, visible: false, started: false };
      mocks.set(root, inst);
      bind(inst);
    }
    Object.assign(inst, { state: parseState(root.getAttribute("data-state")), labels: {}, views: new Map(), open: [], totps: [], toastTimer: 0 });
    if (!root.hasAttribute("aria-label") && root.dataset.app) root.setAttribute("aria-label", "Interactive example of " + root.dataset.app + ", not the real app");
    if (root.tagName === "FIGURE" && !root.hasAttribute("role")) root.setAttribute("role", "group");

    // One current screen in each stack: the first one not hidden.
    const groups = new Map();
    root.querySelectorAll("[data-screen]").forEach((s) => { const list = groups.get(s.parentElement) || []; list.push(s); groups.set(s.parentElement, list); });
    groups.forEach((list, parent) => {
      const current = list.find((s) => !s.hidden) || list[0];
      list.forEach((s) => { s.hidden = s !== current; });
      view(inst, parent).current = current;
    });
    // Tab panels: one shown per group.
    const panels = new Map();
    root.querySelectorAll("[data-panel]").forEach((p) => { const list = panels.get(p.parentElement) || []; list.push(p); panels.set(p.parentElement, list); });
    panels.forEach((list) => { const shown = list.find((p) => !p.hidden) || list[0]; list.forEach((p) => { p.hidden = p !== shown; }); });

    // State from the markup: switches, choices and bound inputs.
    root.querySelectorAll("[data-toggle]").forEach((t) => { const k = t.dataset.toggle; if (k && !(k in inst.state)) inst.state[k] = isOn(t); });
    root.querySelectorAll("[data-set]").forEach((t) => {
      const pairs = parsePairs(t.dataset.set);
      if (pairs.length === 1 && isChoice(t) && isOn(t) && !(pairs[0][0] in inst.state)) {
        inst.state[pairs[0][0]] = pairs[0][1];
        if (t.dataset.setText) inst.labels[pairs[0][0]] = t.dataset.setText;
      }
    });
    root.querySelectorAll("[data-bind]").forEach((i) => { const k = i.dataset.bind; if (!(k in inst.state)) inst.state[k] = inputValue(i); });

    root.querySelectorAll('[role="tablist"],[role="radiogroup"]').forEach(rove);
    root.querySelectorAll(".mk-ring").forEach(buildRing);
    root.querySelectorAll(".mk-wear-edge").forEach(buildEdge);

    const host = root.querySelector(".mk-app");
    if (host) {
      inst.toasts = el("div", "mk-toasts");
      inst.toasts.setAttribute("role", "status");
      inst.toasts.setAttribute("aria-live", "polite");
      host.append(inst.toasts);
    }

    // Overlays start closed, unless the markup shows one open on purpose.
    root.querySelectorAll("[data-overlay]").forEach((o) => {
      if (o.matches(MODAL)) { if (!o.hasAttribute("role")) o.setAttribute("role", "dialog"); o.setAttribute("aria-modal", "true"); }
    });
    root.querySelectorAll("[data-open]").forEach((op) => {
      const o = overlay(inst, op.dataset.open);
      if (o && o.matches(LIGHT) && (!isTextInput(op) || op.getAttribute("role") === "combobox")) op.setAttribute("aria-expanded", "false");
      else if (o && o.matches(MODAL) && !op.hasAttribute("aria-haspopup")) op.setAttribute("aria-haspopup", "dialog");
    });
    root.querySelectorAll("[data-overlay]").forEach((o) => {
      if (o.hidden) return;
      o.hidden = true;
      openOverlay(inst, o, null, false);
    });

    sync(inst);
    root.querySelectorAll("[data-search]").forEach((i) => { if (i.value) search(inst, i); });
    inst.totps = [...root.querySelectorAll("[data-totp]")].map(totpRecord);
    if (first && observer) observer.observe(root);
    else if (first) start(inst);
    if (inst.started) { updateCodes(inst); schedule(); }
  }

  function bind(inst) {
    const root = inst.root;
    root.addEventListener("click", (e) => {
      const t = e.target.closest(ACTION);
      if (!t || !root.contains(t)) return;
      if (t.disabled || t.getAttribute("aria-disabled") === "true") return;
      if (isTextInput(t)) { if (t.dataset.open) openOverlay(inst, overlay(inst, t.dataset.open), t, false); return; }
      if (t.tagName === "A" || t.type === "submit") e.preventDefault();
      run(inst, t);
    });
    root.addEventListener("submit", (e) => {
      e.preventDefault();
      const s = e.submitter || e.target.querySelector("[type=submit]");
      if (s && s.matches(ACTION)) run(inst, s);
    });
    root.addEventListener("input", (e) => {
      const t = e.target;
      if (t.matches("[data-search]")) search(inst, t);
      if (t.matches("[data-bind]")) setState(inst, t.dataset.bind, inputValue(t));
    });
    root.addEventListener("change", (e) => { if (e.target.matches("[data-bind]")) setState(inst, e.target.dataset.bind, inputValue(e.target)); });
    root.addEventListener("focusin", (e) => {
      const t = e.target;
      if (inst.quiet) return;
      if (isTextInput(t) && t.dataset.open) openOverlay(inst, overlay(inst, t.dataset.open), t, false);
    });
    root.addEventListener("focusout", (e) => {
      const to = e.relatedTarget;
      if (!to) return;
      inst.open.filter((r) => r.light).forEach((r) => {
        if (!r.overlay.contains(to) && !(r.opener && r.opener.contains(to))) closeOverlay(inst, r.overlay, false);
      });
    });
    root.addEventListener("keydown", (e) => keys(inst, e));
  }

  function run(inst, t) {
    const d = t.dataset;
    if ("reset" in d) { reset(inst); return; }
    let toasted = false;
    if (d.fill) fill(inst, d.fill);
    if ("generate" in d) runGenerator(inst, t);
    if ("toggle" in d) toasted = toggle(inst, t);
    if (d.set) setPairs(inst, d.set, d.setText);
    if (d.unset) d.unset.split(/[\s;,]+/).filter(Boolean).forEach((k) => setState(inst, k, false));
    if ("reveal" in d) reveal(inst, t);
    if ("filter" in d) filter(inst, t);
    if ("copy" in d) toasted = copy(inst, t) || toasted;
    if ("copyCode" in d) toasted = copyCode(inst, t) || toasted;
    if (d.toast && !toasted) toast(inst, d.toast, d.toastTone);

    const moves = d.go || d.tab || "back" in d;
    if ("close" in d) closeOverlay(inst, d.close ? overlay(inst, d.close) : t.closest("[data-overlay]"), !moves && !d.open);
    if (d.open) {
      const o = overlay(inst, d.open);
      if (o && !o.hidden && o.matches(LIGHT)) closeOverlay(inst, o, true);
      else openOverlay(inst, o, t, true);
    }
    if (moves) {
      const target = d.go || d.tab ? find(inst, d.go || d.tab) : null;
      inst.open.slice().reverse().forEach((r) => { if (r.overlay.contains(t) && !(target && r.overlay.contains(target))) closeOverlay(inst, r.overlay, false); });
      if (d.go) go(inst, t, d.go);
      else if (d.tab) tab(inst, t, d.tab);
      else back(inst, t);
    }
  }

  /* Screens */
  function view(inst, parent) {
    let v = inst.views.get(parent);
    if (!v) { v = { current: null, stack: [], anims: [] }; inst.views.set(parent, v); }
    return v;
  }
  function find(inst, name) {
    return [...inst.root.querySelectorAll("[data-screen],[data-panel]")].find((s) => (s.dataset.screen || s.dataset.panel) === name) || null;
  }
  function overlay(inst, name) {
    return [...inst.root.querySelectorAll("[data-overlay]")].find((o) => o.dataset.overlay === name) || null;
  }
  function show(inst, to, mode) {
    const parent = to.parentElement, v = view(inst, parent), from = v.current;
    if (from === to) return;
    v.anims.forEach((a) => a.cancel()); v.anims = [];
    v.current = to;
    [...parent.children].forEach((s) => {
      if (!s.hasAttribute("data-screen")) return;
      s.hidden = s !== to && s !== from;
      s.style.zIndex = "";
      if (s.mkFading) { s.inert = false; s.mkFading = false; }
    });
    if (!from) return;
    if (!motion()) { from.hidden = true; return; }
    const dx = mode === "push" ? 28 : mode === "pop" ? -28 : 0;
    from.inert = true; from.mkFading = true; from.style.zIndex = "1"; to.style.zIndex = "2";
    const incoming = to.animate(dx ? [{ opacity: 0, transform: "translateX(" + dx + "px)" }, { opacity: 1, transform: "none" }] : [{ opacity: 0 }, { opacity: 1 }],
      { duration: SCREEN_MS, easing: EASE, delay: dx ? 0 : 60, fill: "backwards" });
    const outgoing = from.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: EASE, fill: "forwards" });
    v.anims = [incoming, outgoing];
    outgoing.onfinish = () => {
      if (v.current !== from) { from.hidden = true; from.inert = false; from.mkFading = false; from.style.zIndex = ""; }
      outgoing.cancel();
    };
    incoming.onfinish = () => { to.style.zIndex = ""; };
  }
  function go(inst, opener, name) {
    const to = find(inst, name);
    if (!to || !to.hasAttribute("data-screen")) return;
    const v = view(inst, to.parentElement);
    if (v.current === to) return;
    v.stack.push({ screen: v.current, opener });
    show(inst, to, "push");
    focusScreen(to);
    emit(inst, "mk:screen", { screen: name });
  }
  function back(inst, t) {
    const here = t.closest("[data-screen]");
    const parent = here ? here.parentElement : (inst.root.querySelector("[data-screen]") || {}).parentElement;
    if (!parent) return;
    const v = view(inst, parent), prev = v.stack.pop();
    const to = prev ? prev.screen : find(inst, t.dataset.back);
    if (!to) return;
    show(inst, to, "pop");
    if (prev && prev.opener && to.contains(prev.opener)) focusInside(prev.opener);
    else focusScreen(to);
    emit(inst, "mk:screen", { screen: to.dataset.screen });
  }
  function tab(inst, t, name) {
    const to = find(inst, name);
    if (!to) return;
    if (to.hasAttribute("data-panel")) {
      [...to.parentElement.children].forEach((p) => { if (p.hasAttribute("data-panel")) p.hidden = p !== to; });
    } else {
      view(inst, to.parentElement).stack = [];
      show(inst, to, "fade");
    }
    inst.root.querySelectorAll("[data-tab]").forEach((other) => {
      const target = find(inst, other.dataset.tab);
      if (!target || target.parentElement !== to.parentElement) return;
      const on = other.dataset.tab === name;
      if (other.getAttribute("role") === "tab") { other.setAttribute("aria-selected", String(on)); other.tabIndex = on ? 0 : -1; }
      else if (other.closest("nav,[role=navigation],.mk-bottomnav,.mk-side")) { if (on) other.setAttribute("aria-current", "page"); else other.removeAttribute("aria-current"); }
    });
    const holder = t.closest("[data-screen],[data-panel]");
    if (holder && holder !== to && holder.parentElement === to.parentElement) focusScreen(to);
    emit(inst, "mk:screen", { screen: name });
  }
  function focusScreen(screen) {
    let t = screen.querySelector("[data-focus]") || screen.querySelector("h1,h2,h3,h4");
    if (!t || !visible(t)) t = screen;
    if (!t.matches(FOCUSABLE)) t.setAttribute("tabindex", "-1");
    focusInside(t);
  }
  /** Focus without scrolling the page; scroll only the mock's own list if needed. */
  function focusInside(t) {
    t.focus({ preventScroll: true });
    const box = t.closest(".mk-body,.mk-site,.mk-wear-list,.mk-side__items,.mk-popup,.mk-prompt");
    if (!box || box === t) return;
    const r = t.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.top < b.top) box.scrollTop -= b.top - r.top + 8;
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 8;
  }

  /* Sheets, dialogs, menus, the popup, in-page lists and prompts */
  function openOverlay(inst, o, opener, moveFocus) {
    if (!o || !o.hidden) return;
    if (opener && opener.dataset.openWhen !== undefined && !test(inst.state, opener.dataset.openWhen)) return;
    const rec = { overlay: o, opener, light: o.matches(LIGHT), modal: o.matches(MODAL), inerted: [], scrim: null, fallback: null };
    if (rec.modal) {
      // A window or dialog takes over: menus and lists close, as they do in the apps and the browser.
      const host = inst.open.find((r) => r.light && opener && r.overlay.contains(opener));
      if (host) rec.fallback = host.opener;
      inst.open.filter((r) => r.light).forEach((r) => closeOverlay(inst, r.overlay, false));
    }
    o.hidden = false;
    if (rec.modal) {
      rec.scrim = el("div", "mk-scrim");
      rec.scrim.setAttribute("aria-hidden", "true");
      if (!o.hasAttribute("data-static")) rec.scrim.addEventListener("click", () => closeOverlay(inst, o, true));
      o.before(rec.scrim);
      for (let node = o; node.parentElement && node.parentElement !== inst.root; node = node.parentElement) {
        for (const sib of node.parentElement.children) {
          if (sib !== node && sib !== rec.scrim && !sib.inert && !sib.classList.contains("mk-toasts")) { sib.inert = true; rec.inerted.push(sib); }
        }
      }
    }
    if (opener && opener.hasAttribute("aria-expanded")) opener.setAttribute("aria-expanded", "true");
    inst.open.push(rec);
    if (motion()) {
      const frames = o.matches(".mk-sheet") ? [{ opacity: 0, transform: "translateY(24px)" }, { opacity: 1, transform: "none" }]
        : rec.modal ? [{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }]
        : [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }];
      o.animate(frames, { duration: rec.modal ? SCREEN_MS : POP_MS, easing: EASE });
      if (rec.scrim) rec.scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SCREEN_MS, easing: EASE });
    }
    if (moveFocus) {
      let t = o.querySelector("[data-autofocus]");
      if (!t && rec.light) t = first(o);
      if (!t) t = o.querySelector("h1,h2,h3,h4");
      if (!t) t = first(o) || o;
      if (!t.matches(FOCUSABLE)) t.setAttribute("tabindex", "-1");
      focusInside(t);
    }
    emit(inst, "mk:open", { overlay: o.dataset.overlay });
  }
  function closeOverlay(inst, o, restoreFocus) {
    if (!o) return;
    const rec = inst.open.find((r) => r.overlay === o);
    if (!rec) { o.hidden = true; return; }
    // The overlay, and anything opened inside it or from it.
    const closing = inst.open.filter((r) => r === rec || o.contains(r.overlay) || (r.opener && o.contains(r.opener))).reverse();
    inst.open = inst.open.filter((r) => !closing.includes(r));
    closing.forEach((r) => {
      r.overlay.hidden = true;
      if (r.scrim) r.scrim.remove();
      r.inerted.forEach((n) => { n.inert = false; });
      if (r.opener && r.opener.hasAttribute("aria-expanded")) r.opener.setAttribute("aria-expanded", "false");
    });
    if (restoreFocus) {
      const back = [rec.opener, rec.fallback].find((n) => n && visible(n));
      if (back) { inst.quiet = true; focusInside(back); inst.quiet = false; }
    }
    emit(inst, "mk:close", { overlay: o.dataset.overlay });
  }
  function first(box) { return [...box.querySelectorAll(FOCUSABLE)].find(visible) || null; }

  /* Keyboard */
  function keys(inst, e) {
    const t = e.target;
    if (e.key === "Escape" && inst.open.length) {
      e.preventDefault();
      closeOverlay(inst, inst.open[inst.open.length - 1].overlay, true);
      return;
    }
    const role = t.getAttribute && t.getAttribute("role");
    const group = role === "tab" ? t.closest('[role="tablist"]') : role === "radio" ? t.closest('[role="radiogroup"]') : null;
    if (group && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
      const items = [...group.querySelectorAll('[role="tab"],[role="radio"]')].filter((i) => !i.disabled);
      const i = items.indexOf(t);
      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      e.preventDefault();
      items[next].focus();
      items[next].click();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rec = inst.open.slice().reverse().find((r) => r.light && (r.overlay.contains(t) || r.opener === t));
    if (!rec) return;
    const items = [...rec.overlay.querySelectorAll(FOCUSABLE)].filter(visible);
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(t);
    items[i < 0 ? (e.key === "ArrowDown" ? 0 : items.length - 1) : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  }
  function rove(group) {
    const items = [...group.querySelectorAll('[role="tab"],[role="radio"]')];
    const on = items.find((i) => i.getAttribute("aria-selected") === "true" || i.getAttribute("aria-checked") === "true") || items[0];
    items.forEach((i) => { i.tabIndex = i === on ? 0 : -1; });
  }

  /* State: switches, choices, and what they show or hide */
  function parseState(text) {
    const state = {};
    parsePairs(text).forEach(([k, v]) => { state[k] = v; });
    return state;
  }
  function parsePairs(text) {
    return String(text || "").split(";").map((p) => p.trim()).filter(Boolean).map((p) => {
      const at = p.indexOf("=");
      if (at < 0) return [p, true];
      const v = p.slice(at + 1).trim();
      return [p.slice(0, at).trim(), v === "true" ? true : v === "false" ? false : v];
    });
  }
  function setPairs(inst, text, label) {
    parsePairs(text).forEach(([k, v], i) => {
      if (i === 0 && label) inst.labels[k] = label;
      setState(inst, k, v, true);
    });
    sync(inst);
  }
  function setState(inst, key, value, quiet) {
    if (inst.state[key] === value) { if (!quiet) sync(inst); return; }
    inst.state[key] = value;
    if (!quiet) sync(inst);
    emit(inst, "mk:state", { key, value });
    if (key.startsWith("gen.")) inst.root.querySelectorAll("[data-generate][data-auto]").forEach((g) => runGenerator(inst, g));
  }
  function test(state, expr) {
    const e = String(expr).trim();
    if (e.startsWith("!")) return !truthy(state[e.slice(1).trim()]);
    const ne = e.indexOf("!="), eq = e.indexOf("=");
    if (ne > 0) return String(state[e.slice(0, ne).trim()]) !== e.slice(ne + 2).trim();
    if (eq > 0) return String(state[e.slice(0, eq).trim()]) === e.slice(eq + 1).trim();
    return truthy(state[e]);
  }
  function truthy(v) { return v !== undefined && v !== null && v !== false && v !== "" && v !== "0"; }
  function sync(inst) {
    const s = inst.state, root = inst.root;
    root.querySelectorAll("[data-when],[data-unless]").forEach((n) => {
      let shown = n.dataset.when === undefined || test(s, n.dataset.when);
      if (n.dataset.unless !== undefined) shown = shown && !test(s, n.dataset.unless);
      n.hidden = !shown;
    });
    root.querySelectorAll("[data-text]").forEach((n) => {
      const k = n.dataset.text;
      if (!(k in s)) return;
      const text = k in inst.labels ? inst.labels[k] : String(s[k]);
      if (n.textContent !== text) n.textContent = text;
    });
    root.querySelectorAll("[data-toggle]").forEach((t) => { const k = t.dataset.toggle; if (k && k in s) applyOn(t, truthy(s[k])); });
    root.querySelectorAll("[data-set]").forEach((t) => {
      const pairs = parsePairs(t.dataset.set);
      if (pairs.length === 1 && isChoice(t)) applyOn(t, String(s[pairs[0][0]]) === String(pairs[0][1]));
    });
    root.querySelectorAll('[role="radiogroup"]').forEach(rove);
    root.querySelectorAll("[data-theme-from]").forEach((n) => {
      const v = s[n.dataset.themeFrom];
      n.classList.toggle("mk-dark", v === "dark");
      n.classList.toggle("mk-light", v === "light");
    });
    root.querySelectorAll("[data-bind]").forEach((i) => {
      const v = s[i.dataset.bind];
      if (v === undefined) return;
      if (i.type === "checkbox") i.checked = truthy(v);
      else if (i.value !== String(v)) i.value = String(v);
    });
  }
  function isChoice(t) {
    return ["radio", "menuitemradio", "tab", "switch", "checkbox"].includes(t.getAttribute("role")) || t.hasAttribute("aria-pressed") || t.hasAttribute("aria-checked") || t.hasAttribute("aria-selected");
  }
  function isOn(t) {
    const role = t.getAttribute("role");
    if (role === "switch" || role === "checkbox" || role === "radio" || role === "menuitemradio" || t.hasAttribute("aria-checked")) return t.getAttribute("aria-checked") === "true";
    if (t.hasAttribute("aria-pressed")) return t.getAttribute("aria-pressed") === "true";
    if (role === "tab" || t.hasAttribute("aria-selected")) return t.getAttribute("aria-selected") === "true";
    return t.classList.contains("is-on");
  }
  function applyOn(t, on) {
    const role = t.getAttribute("role");
    if (role === "switch" || role === "checkbox" || role === "radio" || role === "menuitemradio" || t.hasAttribute("aria-checked")) t.setAttribute("aria-checked", String(on));
    else if (t.hasAttribute("aria-pressed")) t.setAttribute("aria-pressed", String(on));
    else if (role === "tab" || t.hasAttribute("aria-selected")) t.setAttribute("aria-selected", String(on));
    t.classList.toggle("is-on", on);
    swapLabel(t, on);
  }
  /** data-label-on: the label while on. data-icon-on: the icon while on (an mi- name). */
  function swapLabel(t, on) {
    const d = t.dataset;
    if (d.labelOn !== undefined) {
      const target = t.hasAttribute("aria-label") ? null : t.querySelector("[data-label-text]") || (t.children.length ? null : t);
      if (d.labelOff === undefined) d.labelOff = target ? target.textContent : t.getAttribute("aria-label") || "";
      const text = on ? d.labelOn : d.labelOff;
      if (target) target.textContent = text; else t.setAttribute("aria-label", text);
    }
    if (d.iconOn !== undefined) {
      const icon = t.querySelector(".mi");
      if (!icon) return;
      if (d.iconOff === undefined) d.iconOff = ([...icon.classList].find((c) => c.startsWith("mi-")) || "").slice(3);
      icon.classList.remove("mi-" + d.iconOn, "mi-" + d.iconOff);
      icon.classList.add("mi-" + (on ? d.iconOn : d.iconOff));
    }
  }
  function toggle(inst, t) {
    const on = !isOn(t);
    applyOn(t, on);
    if (t.dataset.toggle) setState(inst, t.dataset.toggle, on);
    const message = on ? t.dataset.toastOn : t.dataset.toastOff;
    if (message) { toast(inst, message, t.dataset.toastTone); return true; }
    return false;
  }
  function inputValue(i) {
    if (i.type === "checkbox") return i.checked;
    if (i.type === "range" || i.type === "number") return i.value === "" ? "" : Number(i.value);
    return i.value;
  }

  /* Fields: reveal, copy, fill, generate */
  function near(t, selector, stop) {
    for (let node = t; node && node !== stop; node = node.parentElement) {
      const hit = node.matches(selector) ? node : node.querySelector(selector);
      if (hit) return hit;
    }
    return null;
  }
  const SCOPE = ".mk-field,.mk-code,.mk-row,[data-scope]";
  function within(inst, t, selector) {
    const box = t.closest(SCOPE);
    return box && inst.root.contains(box) ? box.querySelector(selector) : near(t, selector, inst.root);
  }
  function reveal(inst, t) {
    const secret = within(inst, t, "[data-secret]");
    if (!secret) return;
    const shown = !secret.classList.contains("is-shown");
    if (secret.dataset.mask === undefined) secret.dataset.mask = secret.textContent;
    secret.textContent = shown ? secret.dataset.secret : secret.dataset.mask;
    secret.classList.toggle("is-shown", shown);
    applyOn(t, shown);
  }
  function copy(inst, t) {
    let text = t.dataset.copy;
    if (!text) {
      const secret = within(inst, t, "[data-secret]");
      const value = secret ? null : within(inst, t, ".mk-field__value,[data-code-value]");
      text = secret ? secret.dataset.secret : value ? value.textContent.trim() : "";
    }
    if (!text) return false;
    writeClipboard(text);
    flash(t);
    if (t.dataset.copyToast === "") return false;
    const label = within(inst, t, ".mk-field__label");
    toast(inst, t.dataset.copyToast || (label ? label.textContent.trim().split(" · ")[0] + " copied" : "Copied"), t.dataset.toastTone);
    emit(inst, "mk:copy", { text });
    return true;
  }
  function copyCode(inst, t) {
    const box = t.closest("[data-totp]") || near(t, "[data-totp]", inst.root);
    const shown = box && (box.querySelector("[data-code-value]") || box.querySelector(".mk-code__value"));
    const code = box && (box.dataset.current || (shown ? shown.textContent.replace(/\s/g, "") : ""));
    if (!code) return false;
    writeClipboard(code);
    flash(t);
    if (t.dataset.copyToast === "") return false;
    toast(inst, t.dataset.copyToast || "Code copied", t.dataset.toastTone);
    emit(inst, "mk:copy", { text: code });
    return true;
  }
  /** A copy button shows a tick for a moment, as on Windows. */
  function flash(t) {
    const icon = t.querySelector(".mi-copy");
    if (!icon) return;
    icon.classList.replace("mi-copy", "mi-check");
    t.classList.add("is-done");
    setTimeout(() => { icon.classList.replace("mi-check", "mi-copy"); t.classList.remove("is-done"); }, 1400);
  }
  function writeClipboard(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).catch(() => {}); return; }
    } catch (_) { /* fall through */ }
    try {
      const area = el("textarea", "mk-vh");
      area.value = text; area.setAttribute("readonly", ""); area.setAttribute("aria-hidden", "true");
      doc.body.append(area); area.select(); doc.execCommand("copy"); area.remove();
    } catch (_) { /* the toast still shows what the app would say */ }
  }
  function fill(inst, spec) {
    parsePairs(spec).forEach(([k, v]) => {
      inst.root.querySelectorAll("[data-field]").forEach((f) => { if (f.dataset.field === k) setField(f, v === true ? "" : String(v)); });
    });
  }
  function setField(f, value) {
    if (f.matches("input,textarea,select")) {
      f.value = value;
      f.classList.toggle("is-filled", value !== "");
      f.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (f.hasAttribute("data-secret")) {
      f.dataset.secret = value;
      if (f.classList.contains("is-shown")) f.textContent = value;
    } else f.textContent = value;
  }
  function runGenerator(inst, t) {
    const s = inst.state, opts = {};
    Object.keys(s).forEach((k) => { if (k.startsWith("gen.")) opts[k.slice(4)] = s[k]; });
    if (t.dataset.length && !("length" in opts)) opts.length = +t.dataset.length;
    const result = generate(opts);
    const name = t.dataset.generate || "generated";
    inst.root.querySelectorAll("[data-field]").forEach((f) => { if (f.dataset.field === name) setField(f, result.value); });
    inst.state["gen.bits"] = result.bits;
    inst.state["gen.strength"] = result.strength;
    sync(inst);
    return result;
  }

  /* Filter chips and search */
  function filter(inst, t) {
    const kind = t.dataset.filter;
    const group = t.closest(".mk-chips,.mk-segmented,.mk-tabs,[role=group],[role=radiogroup]") || t.parentElement;
    group.querySelectorAll("[data-filter]").forEach((c) => applyOn(c, c === t));
    const scope = t.closest("[data-screen],[data-panel],[data-overlay]") || inst.root;
    scope.querySelectorAll("[data-kind]").forEach((item) => {
      item.mkOutFilter = !(kind === "" || kind === "all" || item.dataset.kind.split(/\s+/).includes(kind));
    });
    applyVisibility(scope);
  }
  function search(inst, input) {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const scope = input.closest("[data-screen],[data-panel],[data-overlay]") || inst.root;
    scope.querySelectorAll("[data-item]").forEach((item) => {
      const text = (item.dataset.item || item.textContent).toLowerCase();
      item.mkOutSearch = words.length > 0 && !words.every((w) => text.includes(w));
    });
    applyVisibility(scope);
  }
  function applyVisibility(scope) {
    const items = [...scope.querySelectorAll("[data-item],[data-kind]")];
    items.forEach((i) => { i.hidden = Boolean(i.mkOutFilter || i.mkOutSearch); });
    scope.querySelectorAll("[data-item-group]").forEach((g) => { g.hidden = ![...g.querySelectorAll("[data-item],[data-kind]")].some((i) => !i.hidden); });
    const none = items.length > 0 && items.every((i) => i.hidden);
    scope.querySelectorAll("[data-none]").forEach((n) => { n.hidden = !none; });
  }

  /* Toasts and snackbars */
  function toast(inst, text, tone) {
    if (!inst.toasts) return;
    const t = TONE_ICON[tone] ? tone : "ok";
    clearTimeout(inst.toastTimer);
    const box = el("div", "mk-toast mk-tone-" + t);
    const icon = el("span", "mi mi-" + TONE_ICON[t]);
    icon.setAttribute("aria-hidden", "true");
    const words = el("span", "");
    words.textContent = text;
    box.append(icon, words);
    if (motion()) box.classList.add("is-in");
    inst.toasts.replaceChildren(box);
    inst.toastTimer = setTimeout(() => inst.toasts.replaceChildren(), TOAST_MS);
  }

  /* Authenticator codes, rings and bars */
  function totpRecord(node) {
    const frame = node.closest(".mk-watch") ? "watch" : node.closest(".mk-phone") ? "phone" : "window";
    const d = node.dataset, base = TIMING[frame];
    return {
      node, secret: d.totp, digits: +d.digits || 6, period: +d.period || 30, algo: algoName(d.algo),
      soon: d.soon !== undefined ? +d.soon : base.soon, urgent: d.urgent !== undefined ? +d.urgent : base.urgent, next: d.next !== undefined ? +d.next : base.next,
    };
  }
  function buildRing(ring) {
    if (ring.querySelector("svg")) return;
    const ns = "http://www.w3.org/2000/svg", r = 12.75, c = 2 * Math.PI * r;
    const svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 28 28"); svg.setAttribute("aria-hidden", "true");
    const track = doc.createElementNS(ns, "circle"), arc = doc.createElementNS(ns, "circle");
    [track, arc].forEach((n) => { n.setAttribute("cx", "14"); n.setAttribute("cy", "14"); n.setAttribute("r", String(r)); });
    track.setAttribute("class", "mk-ring__track"); arc.setAttribute("class", "mk-ring__arc");
    arc.setAttribute("stroke-dasharray", c.toFixed(2)); arc.setAttribute("stroke-dashoffset", "0");
    svg.append(track, arc);
    const text = el("span", "mk-ring__text");
    text.textContent = ring.textContent.trim();
    text.setAttribute("aria-hidden", "true");
    ring.setAttribute("role", "img");
    ring.setAttribute("aria-label", text.textContent + " seconds left");
    ring.replaceChildren(svg, text);
    ring.classList.add("has-arc");
  }
  function buildEdge(edge) {
    if (edge.querySelector("svg")) return;
    const ns = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(ns, "svg"), circle = doc.createElementNS(ns, "circle");
    svg.setAttribute("viewBox", "0 0 100 100"); svg.setAttribute("aria-hidden", "true");
    circle.setAttribute("cx", "50"); circle.setAttribute("cy", "50"); circle.setAttribute("r", "48.5");
    circle.setAttribute("pathLength", "100"); circle.setAttribute("stroke-dasharray", "100"); circle.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(circle);
    edge.replaceChildren(svg);
  }
  async function updateCodes(inst) {
    if (!subtle) return;
    const now = Date.now() / 1000;
    await Promise.all(inst.totps.map(async (rec) => {
      if (!rec.node.isConnected) return;
      const elapsed = now % rec.period, left = Math.max(1, Math.ceil(rec.period - elapsed)), fraction = (rec.period - elapsed) / rec.period;
      let code, next;
      try {
        [code, next] = await Promise.all([totp(rec.secret, rec), left <= rec.next ? totp(rec.secret, Object.assign({}, rec, { offset: 1 })) : null]);
      } catch (_) { return; }
      const n = rec.node;
      n.dataset.current = code;
      n.classList.toggle("is-soon", left <= rec.soon && left > rec.urgent);
      n.classList.toggle("is-urgent", left <= rec.urgent);
      const value = n.querySelector("[data-code-value]") || n.querySelector(".mk-code__value");
      if (value && value.hasAttribute("data-secret")) {
        // A masked code (Android's linked code): kept for Show, shown only while revealed.
        value.dataset.secret = groupCode(code);
        if (value.classList.contains("is-shown")) setText(value, groupCode(code));
      } else if (value && (value.hasAttribute("data-code-value") || !value.children.length)) setText(value, groupCode(code));
      n.querySelectorAll("[data-code-next]").forEach((x) => setText(x, next ? (x.dataset.codeNext || "Next {code}").replace("{code}", groupCode(next)) : ""));
      n.querySelectorAll("[data-code-seconds]").forEach((x) => setText(x, (x.dataset.codeSeconds || "{s}").replace("{s}", left)));
      n.querySelectorAll(".mk-ring").forEach((ring) => {
        const arc = ring.querySelector(".mk-ring__arc"), text = ring.querySelector(".mk-ring__text");
        if (arc) arc.setAttribute("stroke-dashoffset", (2 * Math.PI * 12.75 * (1 - fraction)).toFixed(2));
        if (text) setText(text, String(left));
        ring.setAttribute("aria-label", left + (left === 1 ? " second left" : " seconds left"));
      });
      n.querySelectorAll(".mk-wear-edge circle").forEach((c) => c.setAttribute("stroke-dashoffset", (100 * (1 - fraction)).toFixed(2)));
      n.querySelectorAll(".mk-wbar").forEach((b) => b.style.setProperty("--p", fraction.toFixed(3)));
    }));
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function schedule() {
    clearTimeout(timer);
    const live = [...mocks.values()].some((m) => m.started && m.visible && m.totps.length);
    if (!live || !subtle) return;
    timer = setTimeout(async () => {
      await Promise.all([...mocks.values()].filter((m) => m.started && m.visible).map(updateCodes));
      schedule();
    }, 1000 - (Date.now() % 1000) + 10);
  }
  function start(inst) {
    inst.visible = true;
    if (!inst.started) { inst.started = true; inst.root.classList.add("is-live"); emit(inst, "mk:start", {}); }
    updateCodes(inst);
    schedule();
  }

  function reset(inst) {
    clearTimeout(inst.toastTimer);
    inst.views.forEach((v) => v.anims.forEach((a) => a.cancel()));
    inst.root.innerHTML = inst.snapshot;
    setup(inst.root);
    const again = inst.root.querySelector("[data-reset]");
    if (again) again.focus({ preventScroll: true });
    emit(inst, "mk:reset", {});
  }

  function emit(inst, type, detail) { inst.root.dispatchEvent(new CustomEvent(type, { bubbles: true, detail })); }
  function el(tag, className) { const n = doc.createElement(tag); if (className) n.className = className; return n; }
  function visible(n) { return Boolean(n && n.isConnected && n.getClientRects().length); }
  function isTextInput(n) { return n.matches("input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=range]),textarea"); }
  function instOf(node) { const root = node && node.closest ? node.closest("[data-mk]") : null; return root ? mocks.get(root) : null; }

  /** Sets up mocks that aren't running yet (for markup a page script adds later). A running mock is left alone. */
  function init(scope) {
    (scope || doc).querySelectorAll("[data-mk]").forEach((root) => { if (!mocks.has(root)) setup(root); });
  }
  if (doc) {
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
        const inst = mocks.get(entry.target);
        if (!inst) return;
        if (entry.isIntersecting) start(inst);
        else { inst.visible = false; schedule(); }
      }), { rootMargin: "120px 0px" });
    }
    doc.addEventListener("pointerdown", (e) => {
      mocks.forEach((inst) => inst.open.filter((r) => r.light).forEach((r) => {
        if (!r.overlay.contains(e.target) && !(r.opener && r.opener.contains(e.target))) closeOverlay(inst, r.overlay, false);
      }));
    });
    doc.addEventListener("visibilitychange", () => { if (!doc.hidden) { mocks.forEach((m) => { if (m.visible) updateCodes(m); }); schedule(); } });
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", () => init());
    else init();
  }

  window.NuvoriMock = Object.freeze({
    sample, tint, monogram, totp, groupCode, generate, base32, init,
    go(node, name) { const inst = instOf(node); if (inst) go(inst, null, name); },
    back(node) {
      const inst = instOf(node);
      if (!inst) return;
      const v = [...inst.views.values()].find((x) => x.stack.length);
      if (v && v.current) back(inst, v.current);
    },
    open(node, name) { const inst = instOf(node); if (inst) openOverlay(inst, overlay(inst, name), null, true); },
    close(node, name) { const inst = instOf(node); if (inst) closeOverlay(inst, overlay(inst, name), true); },
    toast(node, text, tone) { const inst = instOf(node); if (inst) toast(inst, text, tone); },
    set(node, key, value) { const inst = instOf(node); if (inst) setState(inst, key, value === undefined ? true : value); },
    get(node, key) { const inst = instOf(node); return inst ? inst.state[key] : undefined; },
    reset(node) { const inst = instOf(node); if (inst) reset(inst); },
  });
})();
