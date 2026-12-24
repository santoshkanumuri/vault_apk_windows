// Nuvori content script: inline account suggestions and save/update prompts.
// Runs in HTTPS pages and their frames (also frames a page builds without an address, which
// share its origin), in the extension's isolated world. In a frame it only reports a focused
// login, card, address or code field, fills what the top page chose, and reports a submitted
// login; the top page draws the list and the save card.
// All UI lives in closed shadow roots; every action needs a trusted user gesture
// on that UI after it has been visible and unobscured for ACTIVATION_DELAY_MS.
(() => {
  // self.origin: an about:blank or srcdoc frame has the origin of the page that made it.
  const ownOrigin = typeof globalThis.origin === "string" ? globalThis.origin : `${location.protocol}//${location.host}`;
  if (!ownOrigin.startsWith("https://")) return;
  const IN_FRAME = window !== window.top;
  if (typeof NuvoriFields === "undefined" || globalThis.__nuvoriInline) return;
  globalThis.__nuvoriInline = true;

  // Real DOM methods and getters, captured before the page can clobber them by name
  // (<img name="elementFromPoint">, <form name="body">, <input name="querySelectorAll"> in a form).
  // Always called with .call(); nothing below reads a method or getter off `document` or a form.
  const DOM = (() => {
    try {
      const getter = (proto, name) => {
        const read = Object.getOwnPropertyDescriptor(proto, name)?.get;
        if (typeof read !== "function") throw new Error(name);
        return read;
      };
      const method = (proto, name) => {
        const fn = proto[name];
        if (typeof fn !== "function") throw new Error(name);
        return fn;
      };
      return {
        documentElement: getter(Document.prototype, "documentElement"),
        body: getter(Document.prototype, "body"),
        activeElement: getter(Document.prototype, "activeElement"),
        visibilityState: getter(Document.prototype, "visibilityState"),
        elementFromPoint: method(Document.prototype, "elementFromPoint"),
        querySelector: method(Document.prototype, "querySelector"),
        querySelectorAll: method(Document.prototype, "querySelectorAll"),
        createElement: method(Document.prototype, "createElement"),
        createElementNS: method(Document.prototype, "createElementNS"),
        shadowElementFromPoint: method(ShadowRoot.prototype, "elementFromPoint"),
        shadowActiveElement: getter(ShadowRoot.prototype, "activeElement"),
        fragmentQuerySelectorAll: method(DocumentFragment.prototype, "querySelectorAll"),
        elementQuerySelectorAll: method(Element.prototype, "querySelectorAll"),
        getAttribute: method(Element.prototype, "getAttribute"),
        tagName: getter(Element.prototype, "tagName"),
        shadowRoot: getter(Element.prototype, "shadowRoot"),
        parentElement: getter(Node.prototype, "parentElement"),
        previousElementSibling: getter(Element.prototype, "previousElementSibling"),
        matches: method(Element.prototype, "matches"),
        getRootNode: method(Node.prototype, "getRootNode"),
        addEventListener: method(EventTarget.prototype, "addEventListener"),
      };
    } catch {
      return null; // Never fall back to values a page could have replaced.
    }
  })();
  if (!DOM) return;
  const doc = document;
  const docRoot = () => DOM.documentElement.call(doc) || DOM.body.call(doc);
  const listen = (target, type, callback, options) => DOM.addEventListener.call(target, type, callback, options);
  const rootOf = (node) => DOM.getRootNode.call(node);
  const elementAt = (root, x, y) => (root === doc ? DOM.elementFromPoint.call(doc, x, y) : DOM.shadowElementFromPoint.call(root, x, y));
  const queryIn = (scope, selector) => [...(scope === doc ? DOM.querySelectorAll.call(doc, selector)
    : scope instanceof DocumentFragment ? DOM.fragmentQuerySelectorAll.call(scope, selector)
    : DOM.elementQuerySelectorAll.call(scope, selector))];
  const inputsIn = (scope) => queryIn(scope, "input");
  // Inputs, drop-downs and text areas: card expiry and country fields are often <select>.
  const controlsIn = (scope) => queryIn(scope, "input, select, textarea");
  const tagOf = (node) => (node instanceof Element ? DOM.tagName.call(node) : "");

  const F = NuvoriFields;
  // Without IntersectionObserver v2 (Firefox), the page can't prove the list is really visible
  // before a click. The list then offers only what belongs to this site (its logins and matching
  // codes); cards, addresses, every code and every login fill from the toolbar popup instead.
  // (An engine with no IntersectionObserver at all stays fail-closed: nothing activates.)
  const LIMITED_PAGE_UI = typeof IntersectionObserverEntry === "function" && !("isVisible" in IntersectionObserverEntry.prototype);
  // On every browser the background refuses cross-site lists to pages (every login, every code), so
  // the in-page list never offers them.
  const CROSS_SITE_LISTS = false;
  const ACTIVATION_DELAY_MS = 400;
  // A surface that moves this little (in CSS pixels) keeps its activation delay running.
  const MOVE_TOLERANCE_PX = 4;
  const BLUR_CLOSE_MS = 150;
  const LOADING_DELAY_MS = 250;
  const FEEDBACK_MS = 2500;
  const NEXT_CODE_FILLED = "Next code filled. The last one was about to expire.";
  const CODE_WAIT_NOTICE_MS = 400; // An ordinary code arrives sooner, so its fill shows no notice first.
  const SVG_NS = "http://www.w3.org/2000/svg";
  const now = () => performance.now();
  const send = async (message) => {
    try { return await chrome.runtime.sendMessage(message); }
    catch { return { status: "offline" }; } // Extension reloaded or service worker unavailable.
  };

  // ---------------------------------------------------------------------------
  // Sign-in methods (signins.js). Read through the captured DOM functions only; never an input's value.

  const SIGNINS = typeof NuvoriSignIns === "object" && NuvoriSignIns ? NuvoriSignIns : null;
  const HTML_ELEMENT = typeof HTMLElement === "function" ? HTMLElement : null;
  const innerTextOf = HTML_ELEMENT ? Object.getOwnPropertyDescriptor(HTML_ELEMENT.prototype, "innerText")?.get : undefined;
  const signInApi = {
    query: (selector) => { try { return queryIn(doc, selector); } catch { return []; } },
    within: (node, selector) => { try { return queryIn(node, selector); } catch { return []; } },
    attr: (node, name) => (node instanceof Element ? DOM.getAttribute.call(node, name) || "" : ""),
    text: (node) => { try { return HTML_ELEMENT && node instanceof HTML_ELEMENT && innerTextOf ? String(innerTextOf.call(node) || "") : String(node?.textContent || ""); } catch { return ""; } },
    parent: (node) => (node instanceof Element ? DOM.parentElement.call(node) : null),
    isElement: (node) => node instanceof Element,
    matches: (node, selector) => { try { return DOM.matches.call(node, selector); } catch { return false; } },
    body: () => DOM.body.call(doc),
    /** Calls `callback` (at most every 700 ms, for 5 minutes) while the page changes: sign-in steps are single-page apps. */
    observe: (callback) => {
      if (typeof MutationObserver !== "function") return;
      const until = now() + 5 * 60 * 1000;
      let timer = 0;
      const observer = new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = 0;
          if (now() > until) { observer.disconnect(); return; }
          callback();
        }, 700);
      });
      try { observer.observe(docRoot(), { childList: true, subtree: true, characterData: true }); } catch { /* no page to watch */ }
    },
  };

  // A sign-in popup that closes by itself answers this page by postMessage. The page then usually
  // navigates; if it only stores its new session, a new key name shows it. Names only, never a value,
  // and the names never leave this page: the background only learns "changed" or not.
  const cookieOf = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")?.get;
  const NOISE_KEYS = /^[lsc]:(_ga|_gid|_gat|_gcl|_fbp|_fbc|_hj|_uet|_clck|_clsk|_dd_s|amp_|ajs_|mp_|g_state|__cf|optimizely|intercom|OptanonConsent|AWSALB|ab\.|_pk_|_ym)/i;
  function storageKeyNames() {
    const names = new Set();
    for (const area of ["localStorage", "sessionStorage"]) {
      try {
        const storage = globalThis[area];
        for (let index = 0; index < Math.min(storage.length, 500); index++) names.add(`${area[0]}:${storage.key(index)}`);
      } catch { /* storage blocked */ }
    }
    try {
      for (const part of String(cookieOf?.call(doc) || "").split(";")) {
        const name = part.split("=")[0].trim();
        if (name) names.add(`c:${name}`);
      }
    } catch { /* cookies blocked */ }
    return names;
  }
  let storageMark = null;
  const storageChanged = () => storageMark !== null && [...storageKeyNames()].some((name) => !storageMark.has(name) && !NOISE_KEYS.test(name));
  // Marks are built with the captured createElement, never a method the page could replace.
  const markDoc = { createElement: (tag) => DOM.createElement.call(doc, tag), createElementNS: (ns, tag) => DOM.createElementNS.call(doc, ns, tag) };
  const signInMark = (provider, size, options) => SIGNINS.markNode(markDoc, provider, size, options);
  try {
    if (SIGNINS && !(typeof chrome?.extension?.inIncognitoContext === "boolean" && chrome.extension.inIncognitoContext)) {
      SIGNINS.watchPage({ send, listen, doc, api: signInApi, hostname: location.hostname, pathname: location.pathname, inFrame: IN_FRAME });
    }
  } catch { /* reminders are optional */ }

  // ---------------------------------------------------------------------------
  // Small DOM helpers (no innerHTML: everything is text or static SVG geometry)

  const ICONS = {
    key: [["circle", { cx: "7.5", cy: "15.5", r: "5.5" }], ["path", { d: "m21 2-9.6 9.6" }], ["path", { d: "m15.5 7.5 3 3L22 7l-3-3" }]],
    lock: [["rect", { width: "18", height: "11", x: "3", y: "11", rx: "2" }], ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }]],
    alert: [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 8v4" }], ["path", { d: "M12 16h.01" }]],
    info: [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 16v-4" }], ["path", { d: "M12 8h.01" }]],
    check: [["path", { d: "M20 6 9 17l-5-5" }]],
    clock: [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 6v6l4 2" }]],
    loader: [["path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }]],
    card: [["rect", { width: "20", height: "14", x: "2", y: "5", rx: "2" }], ["path", { d: "M2 10h20" }]],
    user: [["circle", { cx: "12", cy: "8", r: "4" }], ["path", { d: "M4 21a8 8 0 0 1 16 0" }]],
    list: [["path", { d: "M8 6h13" }], ["path", { d: "M8 12h13" }], ["path", { d: "M8 18h13" }], ["path", { d: "M3 6h.01" }], ["path", { d: "M3 12h.01" }], ["path", { d: "M3 18h.01" }]],
    // Lucide "fingerprint": the passkey mark of the Windows app's Passwords list and Android's lists.
    fingerprint: [["path", { d: "M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" }], ["path", { d: "M14 13.12c0 2.38 0 6.38-1 8.88" }], ["path", { d: "M17.29 21.02c.12-.6.43-2.3.5-3.02" }], ["path", { d: "M2 12a10 10 0 0 1 18-6" }], ["path", { d: "M2 16h.01" }], ["path", { d: "M21.8 16c.2-2 .131-5.354 0-6" }], ["path", { d: "M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" }], ["path", { d: "M8.65 22c.21-.66.45-1.32.57-2" }], ["path", { d: "M9 6.8a6 6 0 0 1 9 5.2v2" }]],
    // Lucide "star", filled: a login the user starred, as in the Windows app's lists.
    star: [["path", { d: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" }]],
    flame: [["path", { d: "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" }]],
    wand: [["path", { d: "m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72" }], ["path", { d: "m14 7 3 3" }], ["path", { d: "M5 6v4" }], ["path", { d: "M19 14v4" }], ["path", { d: "M10 2v2" }], ["path", { d: "M7 8H3" }], ["path", { d: "M21 16h-4" }], ["path", { d: "M11 3H9" }]],
  };
  // What each list holds: icon, heading and the empty-list text.
  const KINDS = {
    login: { icon: "key", label: "Logins" },
    card: { icon: "card", label: "Cards", empty: "No saved cards. Pay with a new card and Nuvori will offer to save it." },
    profile: { icon: "user", label: "Addresses", empty: "No saved addresses yet." },
    code: { icon: "clock", label: "Authenticator codes", empty: "No code matches this site." },
    generate: { icon: "wand", label: "New password" },
  };
  const TONE_ICON = { success: "check", info: "info", progress: "loader", warning: "lock", error: "alert", neutral: "info" };

  // Events inside Nuvori's surfaces. The page must not see keys typed into a card's field (its
  // shortcuts would act on them) or clicks on its buttons (a focus trap swallows them), so each
  // surface owns these event types: guard.js hands them over from the page's window before any page
  // listener runs, else a capture listener on the shadow root does. Either way they then stop, and
  // the surface runs these handlers itself, from the element the event is for up to its frame.
  const OWNED_TYPES = ["keydown", "keyup", "keypress", "beforeinput", "input", "textInput", "compositionstart", "compositionupdate", "compositionend",
    "paste", "copy", "cut", "focusin", "focusout", "focus", "blur", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick",
    "auxclick", "contextmenu", "touchstart", "touchend"];
  const OWNED = new Set(OWNED_TYPES);
  const HANDLERS = new WeakMap(); // element -> { type: [callback] }
  /** Adds a handler on an element of a surface (owned types run through the surface; others natively). */
  function on(node, type, callback) {
    if (!OWNED.has(type)) { node.addEventListener(type, callback); return; }
    let byType = HANDLERS.get(node);
    if (!byType) HANDLERS.set(node, (byType = {}));
    (byType[type] ||= []).push(callback);
  }
  // While a surface runs its handlers: the event and the element inside the surface it is for.
  let ownedEvent = null;

  function el(tag, props = {}, ...children) {
    const node = DOM.createElement.call(doc, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) on(node, key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children) if (child) node.append(child);
    return node;
  }

  function icon(name, extra = "") {
    const svg = DOM.createElementNS.call(doc, SVG_NS, "svg");
    for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: extra })) svg.setAttribute(key, value);
    for (const [tag, attrs] of ICONS[name] || []) {
      const shape = DOM.createElementNS.call(doc, SVG_NS, tag);
      for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
      svg.append(shape);
    }
    return svg;
  }

  // ---------------------------------------------------------------------------
  // Styles (tokens shared with the Windows app and the Android app)

  const LIGHT = "--bg:#FFFFFF;--surface2:#E7EDE4;--hover:#DDE5DA;--text:#181D17;--muted:#424940;--hairline:#D3DBD0;--primary:#2E7034;--on-primary:#FFFFFF;--pc:#B9F3B9;--opc:#08210A;--s-c:#D7F5DB;--s-t:#0B3D16;--s-a:#1E7A33;--i-c:#DCEBFF;--i-t:#0F2F4F;--i-a:#225F99;--w-c:#FFF0CC;--w-t:#4A3000;--w-a:#8A5300;--e-c:#FFDAD6;--e-t:#410002;--e-a:#B3261E;--shadow:0 8px 24px rgba(10,20,10,.16);--t0b:#D7F5DB;--t0f:#0B3D16;--t1b:#DCEBFF;--t1f:#0F2F4F;--t2b:#FFF0CC;--t2f:#4A3000;--t3b:#ECE3FF;--t3f:#2C1A55;--t4b:#FFE1EC;--t4f:#4F1530;--t5b:#D3F3EC;--t5f:#0D3A32;color-scheme:light;";
  const DARK = "--bg:#0C100C;--surface2:#192019;--hover:#202A20;--text:#F0F4ED;--muted:#BEC9BB;--hairline:#2A332A;--primary:#78D47B;--on-primary:#09210B;--pc:#173B1B;--opc:#B9F3B9;--s-c:#12321A;--s-t:#C8F5CF;--s-a:#7DDB86;--i-c:#152D43;--i-t:#DAEDFF;--i-a:#9DCEFF;--w-c:#3A2A00;--w-t:#FFE3A3;--w-a:#FFC94D;--e-c:#410E0B;--e-t:#FFDAD6;--e-a:#FFB4AB;--shadow:0 8px 24px rgba(0,0,0,.45);--t0b:#173B1B;--t0f:#B9F3B9;--t1b:#152D43;--t1f:#BFE0FF;--t2b:#3A2A00;--t2f:#FFDF99;--t3b:#2E2440;--t3f:#DCCBFF;--t4b:#3B1E2C;--t4f:#FFC4DD;--t5b:#13332F;--t5f:#A8EEE0;color-scheme:dark;";
  const STYLE = `
:host{all:initial}
*{box-sizing:border-box}
.nv{${LIGHT}font:400 13px/1.4 "Segoe UI Variable","Segoe UI",system-ui,sans-serif;color:var(--text);text-align:start;letter-spacing:normal;text-transform:none;-webkit-font-smoothing:antialiased}
.nv[data-theme="dark"]{${DARK}}
@media (prefers-color-scheme:dark){.nv[data-theme="system"]{${DARK}}}
.panel{background:var(--bg);border:1px solid var(--hairline);border-radius:12px;box-shadow:var(--shadow);overflow:hidden auto;max-height:calc(100vh - 32px);animation:nv-in 140ms ease-out}
@keyframes nv-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.head{display:flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-bottom:1px solid var(--hairline);color:var(--muted);font-size:12px}
.brand{color:var(--text);font-weight:600}
.kind{padding:1px 8px;border-radius:999px;background:var(--surface2);color:var(--muted);font-size:11px;font-weight:600}
.kind:empty{display:none}
.foot .link+.link{margin-inline-start:auto}
.input::placeholder{color:var(--muted);opacity:1}
.name-row .reveal{padding:0 4px;margin:-2px 0}
.host{margin-inline-start:auto;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mark,.avatar{display:inline-grid;place-items:center;flex:none;background:var(--pc);color:var(--opc)}
.mark{width:20px;height:20px;border-radius:6px}.mark svg{width:12px;height:12px}
.avatar{width:32px;height:32px;border-radius:8px}.avatar svg{width:16px;height:16px}
.avatar{font-weight:600;font-size:14px;line-height:1}
.avatar.tint-0{background:var(--t0b);color:var(--t0f)}.avatar.tint-1{background:var(--t1b);color:var(--t1f)}.avatar.tint-2{background:var(--t2b);color:var(--t2f)}
.avatar.tint-3{background:var(--t3b);color:var(--t3f)}.avatar.tint-4{background:var(--t4b);color:var(--t4f)}.avatar.tint-5{background:var(--t5b);color:var(--t5f)}
.avatar.site{background:var(--surface2);box-shadow:inset 0 0 0 1px var(--hairline)}.avatar canvas{display:block;width:22px;height:22px}
.card-swatch{position:relative;flex:none;width:44px;height:28px;border-radius:6px;box-shadow:0 1px 2px rgb(0 0 0 / .25)}
.card-swatch.edge{box-shadow:inset 0 0 0 1px rgb(127 127 127 / .45)}
.card-swatch .chip{position:absolute;left:5px;top:5px;width:9px;height:7px;border-radius:2px;background:linear-gradient(135deg,#f1e2ae,#c8a85e)}
.card-swatch .digits{position:absolute;right:5px;bottom:3px;font:600 9px/1 ui-monospace,Consolas,monospace;letter-spacing:.04em}
.list{list-style:none;margin:0;padding:4px 0;max-height:240px;overflow-y:auto}
.option{display:flex;align-items:center;gap:12px;min-height:52px;padding:8px 12px;cursor:pointer;outline:none}
.option:hover,.option[aria-selected="true"]{background:var(--hover)}
.option:focus-visible{box-shadow:inset 0 0 0 2px var(--primary)}
.text{display:grid;gap:2px;min-width:0}
.tag{margin-inline-start:auto;flex:none}.tag+.tag{margin-inline-start:-6px}
.passkey-mark{display:inline-flex;flex:none;color:var(--primary)}.passkey-mark svg{width:13px;height:13px}
.title-line{display:flex;align-items:center;gap:6px;min-width:0}.title-line .title{min-width:0}
.favorite-mark{display:inline-flex;flex:none;color:var(--w-a)}.favorite-mark svg{width:13px;height:13px;fill:currentColor}
.most-used{display:inline-flex;flex:none;color:#EA580C}.most-used svg{width:13px;height:13px;fill:currentColor}
.title,.sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.title{font-size:13px;font-weight:600}.sub{font-size:12px;color:var(--muted)}
.state{display:flex;gap:10px;align-items:flex-start;margin:8px;padding:10px 12px;border-radius:8px;background:var(--c);color:var(--t);font-size:13px;line-height:1.4}
.state svg{width:16px;height:16px;flex:none;margin-top:1px;color:var(--a)}
.state .btn{margin-top:8px}
[data-tone="success"]{--c:var(--s-c);--t:var(--s-t);--a:var(--s-a)}
[data-tone="info"],[data-tone="progress"]{--c:var(--i-c);--t:var(--i-t);--a:var(--i-a)}
[data-tone="warning"]{--c:var(--w-c);--t:var(--w-t);--a:var(--w-a)}
[data-tone="error"]{--c:var(--e-c);--t:var(--e-t);--a:var(--e-a)}
[data-tone="neutral"]{--c:var(--surface2);--t:var(--text);--a:var(--muted)}
.sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
.spin{animation:nv-spin 900ms linear infinite}@keyframes nv-spin{to{transform:rotate(360deg)}}
.foot{display:flex;align-items:center;border-top:1px solid var(--hairline);padding:4px}
.link,.btn{all:unset;box-sizing:border-box;font:inherit;cursor:pointer}
[hidden]{display:none !important}
.link{font-size:12px;color:var(--muted);padding:6px 8px;border-radius:8px}
.link:hover{background:var(--hover);color:var(--text)}
.link:focus-visible,.btn:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.card{padding:12px 16px 16px}
.card h2{margin:0;font-size:15px;font-weight:600;line-height:1.35;overflow-wrap:anywhere}
.desc{margin:4px 0 0;color:var(--muted);font-size:13px}
.fields{margin:12px 0 0;padding:0;border:1px solid var(--hairline);border-radius:8px}
.fields div{display:flex;justify-content:space-between;gap:12px;padding:8px 12px}
.fields div+div{border-top:1px solid var(--hairline)}
.fields dt{color:var(--muted);font-size:12px}.fields dd{margin:0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card .state{margin:12px 0 0}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px}
.name{display:grid;gap:4px;margin-top:12px;color:var(--muted);font-size:12px}
.name-row{display:flex;justify-content:space-between;gap:8px}
.name-host{color:var(--text);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.input{all:unset;box-sizing:border-box;width:100%;min-height:32px;padding:6px 10px;border:1px solid var(--hairline);border-radius:8px;background:var(--surface2);color:var(--text);font:inherit;font-size:13px;cursor:text}
.input:focus-visible{outline:2px solid var(--primary);outline-offset:1px}
.choices{margin-top:12px;border:1px solid var(--hairline);border-radius:8px;overflow:hidden}
.choice{display:flex;align-items:center;gap:10px;padding:8px 12px;cursor:pointer;outline:none}
.choice+.choice{border-top:1px solid var(--hairline)}
.choice:hover{background:var(--hover)}
.choice:focus-visible{box-shadow:inset 0 0 0 2px var(--primary)}
.dot{width:14px;height:14px;flex:none;border:2px solid var(--muted);border-radius:999px}
.choice[aria-checked="true"] .dot{border-color:var(--primary);background:var(--primary);box-shadow:inset 0 0 0 2px var(--bg)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:6px 14px;border:1px solid var(--hairline);border-radius:8px;color:var(--text);font-size:13px;font-weight:600}
.btn:hover{background:var(--hover)}
.btn.primary{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.btn.primary:hover{filter:brightness(1.06)}
.btn.quiet{border-color:transparent;color:var(--muted);margin-inline-start:auto}
.btn[aria-disabled="true"]{opacity:.55;cursor:default}
.search-box{padding:8px 8px 0}
.input.search{min-height:34px}
.empty{padding:12px;color:var(--muted);font-size:12px;list-style:none}
.confirm .title{font-weight:600;margin-bottom:2px}
.confirm .actions{margin-top:10px}
.reminders{display:grid;gap:4px;padding:6px 8px;border-bottom:1px solid var(--hairline)}
.reminder{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-height:34px;padding:6px 8px;border-radius:8px;background:var(--surface2);color:var(--text);font-size:12px;line-height:1.3;cursor:pointer}
.reminder:hover{background:var(--hover)}
.reminder .signin-badge{box-shadow:0 0 0 2px var(--surface2) !important}
.reminder:hover .signin-badge{box-shadow:0 0 0 2px var(--hover) !important}
.reminder:focus-visible{outline:2px solid var(--primary);outline-offset:1px}
.reminder-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.reminder-label,.reminder-account{color:var(--muted)}
.reminder-text strong{font-weight:600}
.reminder-card{padding:8px 8px 4px}
.reminder-card .reminders{padding:0;border:0}
.reminder-card .foot{border:0;padding:2px 0 0}
.signin-title{display:flex;align-items:flex-start;gap:10px}
.signin-title .signin-mark{margin-top:1px}
@media (prefers-reduced-motion:reduce){.panel,.spin{animation:none}}
@media (forced-colors:active){.panel{border-color:CanvasText}.btn{border-color:ButtonText}.option[aria-selected="true"]{outline:2px solid Highlight}}
`;

  // ---------------------------------------------------------------------------
  // A protected surface: a host the page cannot restyle, in a closed shadow root.

  const HOST_BASE = "all:initial !important;position:fixed !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;pointer-events:auto !important;transform:none !important;filter:none !important;clip-path:none !important;mask:none !important;mix-blend-mode:normal !important;margin:0 !important;padding:0 !important;border:0 !important;background:transparent !important;overflow:visible !important;inset:auto !important;height:auto !important;max-width:none !important;max-height:none !important;min-width:0 !important;min-height:0 !important;";

  const SURFACES = [];

  // Accent and background chosen in the desktop app (cached by the background script).
  // Only validated ids from chrome.storage.local pick entries of the bundled palette.
  const PALETTE = typeof NuvoriAppearancePalette === "object" ? NuvoriAppearancePalette : null;
  let appearance = null;
  const painters = new Set();
  const isDark = (theme) => theme === "dark" || (theme !== "light" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);
  function paintAppearance(frame, theme) {
    if (!PALETTE) return;
    const accent = PALETTE.accents[appearance?.accent] || PALETTE.accents[PALETTE.defaults.accent];
    const surface = PALETTE.surfaces[appearance?.surface] || PALETTE.surfaces[PALETTE.defaults.surface];
    const mode = isDark(theme) ? "dark" : "light";
    const a = accent[mode];
    const b = surface[mode];
    // The in-page panel uses the container color as its background, like before.
    const vars = { "--primary": a.primary, "--on-primary": a.onPrimary, "--pc": a.primaryContainer, "--opc": a.onPrimaryContainer,
      "--bg": b.container, "--surface2": b.containerHighest, "--hover": b.hover, "--text": b.text, "--muted": b.muted, "--hairline": b.hairline };
    for (const [name, value] of Object.entries(vars)) frame.style.setProperty(name, value);
  }
  try {
    chrome.storage?.local?.get("appearance").then((saved) => { appearance = saved?.appearance ?? null; for (const paint of painters) paint(); }).catch(() => {});
    chrome.storage?.onChanged?.addListener((changes, area) => {
      if (area !== "local" || !changes.appearance) return;
      appearance = changes.appearance.newValue ?? null;
      for (const paint of painters) paint();
    });
  } catch { /* The default colors stay. */ }

  /** The top-most open modal dialog of the page, or null. */
  function modalDialog() {
    const open = queryIn(doc, "dialog[open]");
    for (let index = open.length - 1; index >= 0; index--) {
      try { if (DOM.matches.call(open[index], ":modal")) return open[index]; } catch { /* :modal unsupported */ }
    }
    return null;
  }

  function createSurface(label) {
    const host = DOM.createElement.call(doc, "div");
    const root = host.attachShadow({ mode: "closed" });
    const style = DOM.createElement.call(doc, "style");
    style.textContent = STYLE;
    // English UI: left to right even on a right-to-left page (the host's all:initial keeps `direction`).
    const frame = el("div", { class: "nv", "data-theme": "system", role: "presentation", dir: "ltr" });
    // One polite live region per surface, there from the start: a region added together with its
    // text is often not read out. say() fills it a moment after the surface changes.
    const live = el("div", { class: "sr", role: "status", "aria-live": "polite" });
    let sayTimer = 0;
    root.append(style, frame, live);
    let placement = "";
    let shownAt = Infinity;
    let focusEnteredAt = Infinity;
    let focusInside = false;
    // Activation needs a fresh IntersectionObserver v2 report that the host is fully visible.
    let unobscured = false;
    // The last IntersectionObserver report since show() or invalidate(): null before the first.
    let lastReport = null;
    // Where the delay last started for a move, so a shift of a pixel or two doesn't restart it.
    let anchor = null;
    let shown = false;
    const wanted = () => HOST_BASE + placement;
    const repair = () => {
      let tampered = false;
      if (host.getAttribute("style") !== wanted()) { host.setAttribute("style", wanted()); tampered = true; }
      for (const name of host.getAttributeNames()) {
        if (name !== "style" && name !== "popover") { host.removeAttribute(name); tampered = true; }
      }
      return tampered;
    };
    // Any attempt to restyle the host restarts the activation delay.
    const guard = new MutationObserver(() => { if (repair()) shownAt = now(); });
    let io = null;
    if (!LIMITED_PAGE_UI) try {
      io = new IntersectionObserver((entries) => {
        if (!shown) return;
        const visible = entries[entries.length - 1].isVisible === true;
        // Becoming visible after a report that said covered restarts the delay. The first report
        // after show() only confirms what show() started: restarting there added the report's own
        // 100 ms or more to every list, and a quick first click was refused.
        if (visible && lastReport === false) shownAt = now();
        lastReport = visible;
        unobscured = visible;
      }, { trackVisibility: true, delay: 100, threshold: [1] });
    } catch { io = null; }
    // The element inside this surface an owned event is for. A listener on the root sees the real
    // target; guard.js, on the page's window, sees only the host: then the point under the pointer,
    // or the focused element for keys (and for a click made with the keyboard, detail 0).
    const innerTarget = (event) => {
      const first = event.composedPath?.()[0] ?? event.target;
      if (first instanceof Element && first !== host && frame.contains(first)) return first;
      const keyboardClick = event.type === "click" && event.detail === 0;
      if (!keyboardClick && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        const hit = DOM.shadowElementFromPoint.call(root, event.clientX, event.clientY);
        if (hit instanceof Element && frame.contains(hit)) return hit;
      }
      const active = DOM.shadowActiveElement.call(root);
      return active instanceof Element && frame.contains(active) ? active : frame;
    };
    // A text field here keeps the focus the user gave it: a page's focus trap that moves focus back
    // (by script, with no click or Tab from the user) gets it returned, a few times at most.
    let focusedField = null;
    let refocusTimes = [];
    const keepFocus = (event) => {
      const field = focusedField;
      const related = event.relatedTarget;
      if (!field || !shown || !host.isConnected || !related || ["IFRAME", "FRAME"].includes(tagOf(related))) return;
      const time = now();
      if (time - lastOutsidePointer < 600 || time - lastTabKey < 600) return; // the user moved on
      refocusTimes = refocusTimes.filter((at) => time - at < 2000);
      if (refocusTimes.length >= 3) return;
      refocusTimes.push(time);
      setTimeout(() => { if (shown && field.isConnected) field.focus({ preventScroll: true }); }, 0);
    };
    const own = (event) => {
      const type = event.type;
      if (type === "focusin" || type === "focus") {
        // Keyboard use starts its own delay when focus first enters this surface.
        if (!focusInside) { focusInside = true; focusEnteredAt = now(); }
        const field = innerTarget(event);
        focusedField = tagOf(field) === "INPUT" ? field : null;
        return;
      }
      if (type === "focusout" || type === "blur") {
        const related = event.relatedTarget;
        if (!related || !(related === host || (related instanceof Node && frame.contains(related)))) {
          focusInside = false;
          keepFocus(event);
        }
        return;
      }
      if (type === "keydown" && event.key === "Tab") lastTabKey = now();
      const target = innerTarget(event);
      const previous = ownedEvent;
      ownedEvent = { event, target };
      try {
        for (let node = target; node; node = node === frame ? null : DOM.parentElement.call(node)) {
          for (const callback of HANDLERS.get(node)?.[type] || []) callback(event);
          if (event.cancelBubble) break;
        }
      } finally {
        ownedEvent = previous;
      }
    };
    globalThis.__nuvoriGuard?.own(host, own);
    for (const type of OWNED_TYPES) {
      root.addEventListener(type, (event) => {
        own(event);
        event.stopPropagation?.();
      }, true);
    }

    const paint = () => paintAppearance(frame, frame.getAttribute("data-theme"));
    const surface = {
      host, frame, label,
      get shown() { return shown && host.isConnected; },
      setTheme(theme) { frame.setAttribute("data-theme", ["light", "dark"].includes(theme) ? theme : "system"); paint(); },
      /**
       * Moving under the pointer restarts the delay. `box` ({ top, left }) is where the surface now
       * is: a move of MOVE_TOLERANCE_PX or less from where the delay last started (layout settling,
       * a field nudged by a page's animation) doesn't restart it, so it can't keep refusing clicks.
       */
      place(css, box) {
        if (css === placement) return;
        placement = css;
        host.setAttribute("style", wanted());
        const near = box && anchor && Math.abs(box.top - anchor.top) <= MOVE_TOLERANCE_PX && Math.abs(box.left - anchor.left) <= MOVE_TOLERANCE_PX;
        if (near) return;
        anchor = box ? { top: box.top, left: box.left } : null;
        shownAt = now();
      },
      resetActivation() { shownAt = now(); },
      /** Tells screen readers what the surface now shows ("2 saved logins for example.com…"). */
      say(text) {
        clearTimeout(sayTimer);
        live.textContent = "";
        sayTimer = setTimeout(() => { if (shown) live.textContent = String(text || ""); }, 150);
      },
      /** Something else may now cover us (a popover, dialog or fullscreen change): wait for a fresh report. */
      invalidate() {
        if (!shown) return;
        shownAt = now();
        if (!LIMITED_PAGE_UI) { unobscured = false; lastReport = null; if (io) { io.unobserve(host); io.observe(host); } return; }
        // Something else may have entered the top layer above us: move back on top.
        try { host.hidePopover(); host.showPopover(); } catch { /* still z-index on top */ }
      },
      show() {
        // A modal <dialog> makes everything outside it inert, so a list or card drawn there could
        // be seen but never clicked. Inside the open modal dialog it stays usable (still in the top layer).
        const container = modalDialog() || docRoot();
        if (host.isConnected && DOM.parentElement.call(host) !== container) {
          try { host.hidePopover(); } catch { /* not open */ }
          host.remove();
          shown = false;
        }
        if (!host.isConnected) container.append(host);
        repair();
        painters.add(paint);
        paint();
        if (!shown) {
          shown = true;
          shownAt = now();
          focusEnteredAt = Infinity;
          focusInside = false;
          // No v2 report to wait for: the delay, the trusted event and the hit test still apply,
          // and any other overlay re-raises this surface (invalidate) and restarts the delay.
          unobscured = LIMITED_PAGE_UI;
          lastReport = null;
          anchor = null;
          io?.observe(host);
          guard.observe(host, { attributes: true });
          // The top layer keeps page stacking contexts, transforms and filters from covering us.
          try { host.setAttribute("popover", "manual"); host.showPopover(); } catch { /* still z-index on top */ }
        }
      },
      hide() {
        if (!shown) return;
        clearTimeout(sayTimer);
        live.textContent = "";
        painters.delete(paint);
        shown = false;
        shownAt = Infinity;
        unobscured = false;
        io?.unobserve(host);
        guard.disconnect();
        try { host.hidePopover(); } catch { /* not open */ }
        host.remove();
      },
      /**
       * A trusted event, after the delay, while the IntersectionObserver says we are fully visible
       * and a hit test finds our host. Keyboard activations (keydown, or click with detail 0) also
       * wait out the delay after focus first entered this surface.
       */
      canActivate(event, node) {
        if (!event?.isTrusted || !shown || !host.isConnected || !unobscured) return false;
        const time = now();
        if (time - shownAt < ACTIVATION_DELAY_MS) return false;
        const keyboard = event.type === "keydown" || (event.type === "click" && event.detail === 0);
        if (keyboard && !(time - focusEnteredAt >= ACTIVATION_DELAY_MS)) return false;
        if (DOM.visibilityState.call(doc) !== "visible") return false;
        let x = event.clientX;
        let y = event.clientY;
        if (keyboard) {
          const box = (node || host).getBoundingClientRect();
          x = box.left + box.width / 2;
          y = box.top + box.height / 2;
        }
        if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
        return DOM.elementFromPoint.call(doc, x, y) === host;
      },
      contains(node) { return node === host; },
    };
    SURFACES.push(surface);
    return surface;
  }

  // Another popover, dialog or fullscreen element may now sit above us: until the
  // IntersectionObserver confirms we are visible again (and the delay passes), nothing activates.
  const ours = (node) => SURFACES.some((surface) => surface.host === node);
  // The last trusted pointer press on the page itself, and the last Tab key in a surface (keepFocus).
  let lastOutsidePointer = -Infinity;
  let lastTabKey = -Infinity;
  listen(doc, "pointerdown", (event) => { if (event.isTrusted && !ours(event.composedPath?.()[0] ?? event.target)) lastOutsidePointer = now(); }, true);
  const invalidateAll = () => { for (const surface of SURFACES) surface.invalidate(); };
  /**
   * Whether an element that is opening can be drawn above our surfaces. Only the top layer can
   * (a modal dialog, an open popover, fullscreen): our surfaces sit there themselves. A <details>
   * that opens, a dialog opened with show(), or any other element with an "open" attribute stays
   * in the page's own layers below us. Those used to restart the delay too, so on pages whose
   * accordions, menus or widgets toggle "open" a click on our list was refused again and again.
   * `opening` is a popover's or dialog's beforetoggle: it isn't in the top layer yet, so it counts.
   */
  function mayCover(node, opening) {
    if (!(node instanceof Element)) return true;
    const tag = tagOf(node);
    if (tag === "DETAILS") return false;
    if (tag === "DIALOG") return opening || signInApi.matches(node, ":modal") || signInApi.matches(node, ":popover-open");
    // A popover: it opens into the top layer.
    return DOM.getAttribute.call(node, "popover") !== null;
  }
  // Only something that opens can cover us. A popover or dialog that closes (often the page's own
  // menu closing because the user pressed on our card) never restarts the delay: before, the first
  // click on Save after such a close was refused, and Save took two or three clicks.
  for (const type of ["beforetoggle", "toggle", "fullscreenchange"]) {
    listen(doc, type, (event) => {
      if (ours(event.target) || event.newState === "closed") return;
      if (type === "fullscreenchange" || mayCover(event.target, type === "beforetoggle")) invalidateAll();
    }, true);
  }
  const opens = (record) => !(record.target instanceof Element) || record.attributeName !== "open" || DOM.getAttribute.call(record.target, "open") !== null;
  new MutationObserver((records) => {
    if (records.some((record) => !ours(record.target) && opens(record) && mayCover(record.target, false))) invalidateAll();
  }).observe(docRoot(), { attributes: true, attributeFilter: ["open", "popover"], subtree: true });

  // ---------------------------------------------------------------------------
  // Field helpers

  // Inside a surface handler, the element the owned event is for (guard.js sees only the host).
  const eventTarget = (event) => (ownedEvent?.event === event ? ownedEvent.target : event.composedPath()[0] || event.target);
  const isInput = (node) => node instanceof HTMLInputElement;
  const viewport = () => ({ width: window.innerWidth || 0, height: window.innerHeight || 0 });

  function usable(input) {
    if (!input || input.disabled || String(input.type).toLowerCase() === "hidden") return false;
    if (!input.getClientRects().length) return false;
    const style = getComputedStyle(input);
    return style.visibility !== "hidden" && style.display !== "none" && !hiddenTrap(input);
  }

  /**
   * A field a person can't see although it has a box: a honeypot or a parked template. Near-zero
   * opacity on it or an ancestor, placed entirely above or left of the page, or clipped by an
   * ancestor that has collapsed to nothing. Such fields must not decide which form is the login.
   */
  function hiddenTrap(input) {
    const rect = input.getBoundingClientRect();
    if (rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0) return true;
    for (let node = input, depth = 0; node && depth < 24; node = DOM.parentElement.call(node), depth++) {
      const style = getComputedStyle(node);
      const opacity = Number.parseFloat(style.opacity);
      if (Number.isFinite(opacity) && opacity < 0.1) return true;
      // A clipping ancestor that collapsed below the field's own size (never <html> or <body>,
      // which often measure 0 high when every child is positioned).
      if (node !== input && style.overflow !== "visible" && node !== docRoot() && node !== DOM.body.call(doc)) {
        const box = node.getBoundingClientRect();
        if ((box.width < 2 && rect.width > box.width + 1) || (box.height < 2 && rect.height > box.height + 1)) return true;
      }
    }
    return false;
  }
  /** Live for capture: has a box and is not a hidden trap. */
  const seenField = (input) => input.getClientRects().length > 0 && !hiddenTrap(input);

  const onScreen = (rect, view) => {
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return F.boxIsUsable(rect, view) && x >= 0 && x <= view.width && y >= 0 && y <= view.height;
  };

  /**
   * Visible, on screen and hit-testable. Off-screen fields are scrolled into view first when `scroll` is set.
   * `strict` (cards and addresses, which a page could collect through a box the user doesn't see):
   * also no box under 8 px, no compound opacity under 0.5 and no ancestor clipped to nothing.
   */
  function fillable(input, { scroll = false, strict = false } = {}) {
    if (!input?.isConnected || !usable(input) || input.readOnly || disabledInFieldset(input)) return false;
    // Reject fields hidden by transparency on the field or its ancestors.
    let shown = 1;
    for (let node = input, depth = 0; node && depth < 32; node = DOM.parentElement.call(node), depth++) {
      const style = getComputedStyle(node);
      const opacity = Number.parseFloat(style.opacity);
      if (Number.isFinite(opacity) && opacity < 0.1) return false;
      if (!strict) continue;
      if (Number.isFinite(opacity)) shown *= opacity;
      if (shown < 0.5 || clippedAway(style)) return false;
    }
    const view = viewport();
    let rect = input.getBoundingClientRect();
    if (strict && (rect.width < 8 || rect.height < 8)) return false;
    if (!onScreen(rect, view)) {
      if (!scroll) return false;
      input.scrollIntoView({ block: "nearest", inline: "nearest" });
      rect = input.getBoundingClientRect();
      if (!onScreen(rect, view)) return false;
    }
    const hit = elementAt(rootOf(input), rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === input || (hit instanceof HTMLLabelElement && hit.control === input);
  }

  /** A control that a disabled <fieldset> turns off (its own `disabled` stays false). */
  const disabledInFieldset = (input) => { try { return DOM.matches.call(input, ":disabled"); } catch { return false; } };

  /** CSS that clips an element to nothing: clip: rect(0 0 0 0), clip-path: inset(50%) and the like. */
  function clippedAway(style) {
    const clip = String(style.clip || "");
    const box = /rect\(\s*(-?[\d.]+)px[\s,]+(-?[\d.]+)px[\s,]+(-?[\d.]+)px[\s,]+(-?[\d.]+)px/.exec(clip);
    if (box && (Number(box[2]) - Number(box[4]) <= 2 || Number(box[3]) - Number(box[1]) <= 2)) return true;
    const path = String(style.clipPath || "").toLowerCase();
    if (/inset\(/.test(path) && (path.match(/(\d+(?:\.\d+)?)%/g) || []).some((part) => Number.parseFloat(part) >= 50)) return true;
    return /(circle|ellipse)\(\s*0(px|%)?[\s)]/.test(path);
  }

  const MAX_DEEP_NODES = 20000;
  /**
   * Inputs of the document and of every open shadow root inside it, in tree order. Web-component
   * forms often put the username and the password in different shadow roots.
   */
  function deepInputs() {
    const out = [];
    let budget = MAX_DEEP_NODES;
    const walk = (scope, depth) => {
      for (const node of queryIn(scope, "*")) {
        if (--budget < 0) return;
        if (isInput(node)) out.push(node);
        const shadow = depth < 8 ? DOM.shadowRoot.call(node) : null;
        if (shadow) walk(shadow, depth + 1);
      }
    };
    walk(doc, 0);
    return out;
  }

  // Every input of the page, across shadow roots: the classifier picks the credential form
  // itself, and with several such forms only the focused one counts.
  function scopeInputs(field) {
    const list = deepInputs();
    return list.includes(field) ? list : [...list, field];
  }
  const CLASSIFY = { live: (input) => usable(input), groupOf: (input) => input.form || null, labelOf };

  /** Label text for a field, for card, address and code detection. Never a value. */
  function labelOf(input) {
    try {
      const parts = [];
      for (const label of input.labels || []) parts.push(String(label.textContent || ""));
      if (!parts.length) {
        const root = rootOf(input);
        for (const id of String(DOM.getAttribute.call(input, "aria-labelledby") || "").split(/\s+/).filter(Boolean).slice(0, 4)) {
          const node = typeof root.getElementById === "function" ? root.getElementById(id) : null;
          if (node) parts.push(String(node.textContent || ""));
        }
      }
      if (!parts.length) parts.push(captionBefore(input));
      return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
    } catch { return ""; }
  }

  /**
   * Short text written just before a field that has no <label>, as in "<div>First Name</div>
   * <div><input></div>" or a table row: the field's (or its wrapper's) previous sibling, when that
   * sibling holds no form controls. Wrappers count only while the field is their one control.
   */
  function captionBefore(input) {
    let node = input;
    for (let depth = 0; node && depth < 3; depth++) {
      const before = DOM.previousElementSibling.call(node);
      if (before) {
        // Another control (a month drop-down before the year, say) is never a caption.
        if (DOM.matches.call(before, "input, select, textarea, button") || queryIn(before, "input, select, textarea, button").length) return "";
        const text = String(before.textContent || "").replace(/\s+/g, " ").trim();
        return text.length && text.length <= 60 ? text : "";
      }
      const parent = DOM.parentElement.call(node);
      if (!parent || queryIn(parent, "input, select, textarea").length > 1) return "";
      node = parent;
    }
    return "";
  }
  const DETAILS = { labelOf, live: (input) => usable(input) };

  /** Help text a field points to (aria-describedby), such as a date format under it. Never a value. */
  function hintOf(input) {
    try {
      const root = rootOf(input);
      return String(DOM.getAttribute.call(input, "aria-describedby") || "").split(/\s+/).filter(Boolean).slice(0, 4)
        .map((id) => (typeof root.getElementById === "function" ? root.getElementById(id) : null))
        .map((node) => String(node?.textContent || "")).join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
    } catch { return ""; }
  }
  // The page's language when it names a region ("en-GB"), else the browser's ("en-US" for lang="en").
  const pageLang = String(doc.documentElement?.lang || "");
  const BIRTH_FORMAT = { labelOf, hintOf, locale: /-[a-z]{2}\b/i.test(pageLang) ? pageLang : String(navigator.language || pageLang) };

  /** A stored birth date for a person to read: "Jul 4, 1990" in the page's language. */
  function birthDateLabel(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!match) return "";
    try {
      return new Intl.DateTimeFormat(BIRTH_FORMAT.locale || undefined, { dateStyle: "medium", timeZone: "UTC" })
        .format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
    } catch { return iso; }
  }

  /**
   * The controls a card, address or code fill may touch for `field`: its form's, or the formless
   * controls around it, cut down to the part of the form the field is in (shipping or billing).
   * A search box (role=search, a form that posts to a search page) stands alone.
   */
  function controlsFor(field) {
    if (inSearch(field)) return [field];
    const form = field.form;
    let list;
    if (form instanceof HTMLFormElement) list = controlsIn(form);
    else {
      // Outside a form, a field in a dialog ("Sign in", "Add an address") belongs with that dialog
      // only: the page behind it (a booking search, a newsletter box) is never filled along with it.
      // Page chrome (header, footer, nav, a search box) the field isn't in is left out, and so is
      // the rest of the page beyond the field's own block.
      const own = chromeOf(field);
      list = controlsIn(dialogOf(field) || rootOf(field)).filter((control) => !control.form && chromeOf(control) === own && !inSearch(control));
      list = blockOf(field, list);
    }
    return sectionOf(field, list.includes(field) ? list : [...list, field]);
  }
  const CHROME_SELECTOR = "header, footer, nav, aside, search, [role=banner], [role=contentinfo], [role=navigation], [role=search], [role=complementary]";
  const SEARCH_SELECTOR = "search, [role=search], form[action*=search i]";
  const ancestorMatching = (node, selector) => {
    for (let current = DOM.parentElement.call(node); current; current = DOM.parentElement.call(current)) {
      if (signInApi.matches(current, selector)) return current;
    }
    return null;
  };
  const chromeOf = (node) => ancestorMatching(node, CHROME_SELECTOR);
  const inSearch = (node) => Boolean(ancestorMatching(node, SEARCH_SELECTOR));

  // Address parts that a page has once per address: two of them mean two addresses.
  const ADDRESS_PARTS = ["address1", "city", "postalCode", "state", "country"];

  /** Each control's address part, for scoping a fill (card fields have none). */
  function scopeParts(controls) {
    const { cardInputs } = F.detailFields(controls, DETAILS);
    const parts = new Map();
    for (const control of controls) {
      const role = !cardInputs.has(control) && usable(control) ? F.profileRoleOf(control, labelOf) : null;
      if (role) parts.set(control, role);
    }
    return parts;
  }

  /**
   * Outside a form: the controls of the largest block around the field that holds one address
   * (no address part twice), so a store finder or a second address elsewhere on the page is left
   * out. The smallest block with more than the field when even that holds two.
   */
  function blockOf(field, list) {
    const parts = scopeParts(list);
    const holdsTwice = (controls) => {
      const seen = new Set();
      return controls.some((control) => {
        const role = parts.get(control);
        if (!ADDRESS_PARTS.includes(role)) return false;
        if (seen.has(role)) return true;
        seen.add(role);
        return false;
      });
    };
    const within = (node, control) => {
      for (let current = control; current; current = DOM.parentElement.call(current)) if (current === node) return true;
      return false;
    };
    let best = null;
    for (let node = DOM.parentElement.call(field); ; node = DOM.parentElement.call(node)) {
      const inside = node ? list.filter((control) => within(node, control)) : list;
      if (inside.length > (best?.length || 1)) {
        if (holdsTwice(inside)) return best || inside;
        best = inside;
      }
      if (!node) return best || list;
    }
  }

  /**
   * The part of `controls` that holds the field: the controls with the field's autocomplete
   * section (shipping, billing, section-*) plus those with none, else the run of controls up to
   * where an address part repeats. A run without an address of its own (a confirm-email box, a
   * second phone) belongs with the run next to it.
   */
  function sectionOf(field, controls) {
    const own = F.sectionToken(field);
    if (own) return controls.filter((control) => control === field || [own, ""].includes(F.sectionToken(control)));
    const parts = scopeParts(controls);
    const runs = [[]];
    let seen = new Set();
    let last = null;
    for (const control of controls) {
      const role = parts.get(control);
      // A part right after the same part (split phone boxes, a confirm box) is not a second address.
      if (role && seen.has(role) && role !== last) { runs.push([]); seen = new Set(); }
      if (role) { seen.add(role); last = role; }
      runs[runs.length - 1].push(control);
    }
    if (runs.length === 1) return controls;
    const addressed = (run) => run.some((control) => ADDRESS_PARTS.includes(parts.get(control)));
    const merged = [];
    let carry = [];
    for (const run of runs) {
      if (addressed(run)) { merged.push([...carry, ...run]); carry = []; } else carry.push(...run);
    }
    if (carry.length) { if (merged.length) merged[merged.length - 1].push(...carry); else merged.push(carry); }
    return merged.find((run) => run.includes(field)) || controls;
  }
  const DIALOG_SELECTOR = "dialog, [role=dialog], [role=alertdialog], [aria-modal=true]";
  function dialogOf(field) {
    for (let node = DOM.parentElement.call(field); node; node = DOM.parentElement.call(node)) {
      if (signInApi.matches(node, DIALOG_SELECTOR)) return node;
    }
    return null;
  }

  /**
   * The sign-in form's username and password fields that a login may go into: visible and
   * hit-testable. A username box in page chrome (a header search, a footer newsletter) that the
   * password isn't in is never one. The password is held back (`withheld`) when the form would
   * send it over plain http ("http"), or when its field shows text and was never a password
   * field ("text"); the username still fills.
   */
  function fillTargets(field) {
    const pair = F.pairFields(field, scopeInputs(field), CLASSIFY);
    let username = pair.username && fillable(pair.username, { scroll: true }) ? pair.username : null;
    let password = pair.password && fillable(pair.password, { scroll: true }) ? pair.password : null;
    if (username && password && !username.form && chromeOf(username) && chromeOf(username) !== chromeOf(password)) username = null;
    const withheld = password ? passwordWithheld(password) : "";
    if (withheld) password = null;
    return { username, password, withheld };
  }

  /** Why a password must not go into this field: "http" (the form posts in the clear), "text" (shown as text), or "". */
  function passwordWithheld(input) {
    if (String(input.type).toLowerCase() !== "password" && !wasPassword.has(input)) return "text";
    const form = input.form instanceof HTMLFormElement ? input.form : null;
    if (!form) return "";
    const actions = [DOM.getAttribute.call(form, "action")];
    for (const button of queryIn(form, "button, input")) {
      const kind = String(DOM.getAttribute.call(button, "type") || (tagOf(button) === "BUTTON" ? "submit" : "")).toLowerCase();
      if (["submit", "image"].includes(kind)) actions.push(DOM.getAttribute.call(button, "formaction"));
    }
    // An http: address, or a relative one under an http: <base>.
    const base = String(doc.baseURI || "");
    return actions.some((action) => typeof action === "string" && action.trim() &&
      (/^\s*http:/i.test(action) || (!/^\s*[a-z][a-z\d+.-]*:/i.test(action) && /^http:/i.test(base)))) ? "http" : "";
  }
  const WITHHELD_REASON = {
    http: "This form would send your password without encryption",
    text: "This password box shows what is typed",
  };

  const setterOf = (type) => {
    try { return typeof type === "function" ? Object.getOwnPropertyDescriptor(type.prototype, "value")?.set : undefined; } catch { return undefined; }
  };
  const valueSetter = setterOf(globalThis.HTMLInputElement);
  const selectSetter = setterOf(globalThis.HTMLSelectElement);
  const areaSetter = setterOf(globalThis.HTMLTextAreaElement);

  // Works with React/Vue-controlled inputs: use the native setter, then announce the change.
  // fillCount counts fields whose value changed.
  let fillCount = 0;
  /**
   * Puts `value` in a field as typing would, with the input and change events a page listens for.
   * A field that already holds the value gets no events: a page that sends its form or reloads on
   * "change" (a drop-down that posts back, a search box) must not do so for a value it already has.
   * A value the field can't hold (no such option, longer than its maxlength, not a number for
   * type=number) is never written, and a field that reads back something else gets its old value
   * back with no events. `focus: false` leaves focus where it is (a recheck in the background).
   * Returns whether the value changed.
   */
  function setValue(input, value, { focus = true } = {}) {
    const text = String(value);
    const before = String(input.value ?? "");
    if (before === text) return false;
    if (input.disabled || disabledInFieldset(input)) return false;
    if (isSelect(input) ? ![...input.options].some((option) => option.value === text)
      : (input.maxLength > 0 && text.length > input.maxLength) ||
        (String(input.type).toLowerCase() === "number" && !/^-?\d+(\.\d+)?$/.test(text))) return false;
    if (focus) input.focus?.({ preventScroll: true });
    const setter = isSelect(input) ? selectSetter
      : typeof HTMLTextAreaElement === "function" && input instanceof HTMLTextAreaElement ? areaSetter : valueSetter;
    const write = (next) => { if (setter) setter.call(input, next); else input.value = next; };
    write(text);
    if (String(input.value ?? "") !== text) {
      write(before);
      return false;
    }
    fillCount++;
    const typed = typeof InputEvent === "function" && !isSelect(input)
      ? new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: text })
      : new Event("input", { bubbles: true, composed: true });
    input.dispatchEvent(typed);
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return true;
  }

  /** Puts `value` in a field; true when the field holds it afterwards (changed now, or already). */
  const put = (input, value, options) => setValue(input, value, options) || String(input?.value ?? "") === String(value);

  function deepActive() {
    let active = DOM.activeElement.call(doc);
    for (let depth = 0; active instanceof Element && depth < 32; depth++) {
      const shadow = DOM.shadowRoot.call(active);
      const inner = shadow ? DOM.shadowActiveElement.call(shadow) : null;
      if (!inner) break;
      active = inner;
    }
    return active;
  }

  // ---------------------------------------------------------------------------
  // Inline suggestions dropdown

  let theme = "system";
  let suggestionsOff = false;
  let filling = false;
  let focusedField = null;
  let dismissedField = null;

  const dropdown = {
    surface: null, panel: null, body: null, hostLabel: null, kindLabel: null, showAll: null, searchAll: null, field: null, open: false,
    kind: "login", accounts: [], options: [], active: -1, requestId: 0, loadingTimer: 0, blurTimer: 0, frame: 0,
    frameTarget: null, search: null, every: false, signIns: [],
  };

  function ensureDropdown() {
    if (dropdown.surface) return;
    const surface = createSurface("Nuvori suggestions");
    dropdown.hostLabel = el("span", { class: "host" });
    dropdown.kindLabel = el("span", { class: "kind" });
    dropdown.body = el("div");
    // Codes: the list first shows codes that match this site; this lists every code.
    const showAll = el("button", { class: "link", type: "button", text: "Show all codes", hidden: true, onclick: (event) => {
      if (!surface.canActivate(event, showAll)) return;
      void openItems(dropdown.field, "code", { all: true, force: true });
    } });
    dropdown.showAll = showAll;
    // Logins: every saved login, to fill one saved for another site (or for none) here.
    const searchAll = el("button", { class: "link", type: "button", text: "Search all logins", hidden: true, onclick: (event) => {
      if (!surface.canActivate(event, searchAll)) return;
      void openSearch();
    } });
    dropdown.searchAll = searchAll;
    const dontSuggest = el("button", { class: "link", type: "button", text: "Don't suggest on this site", onclick: (event) => {
      if (!surface.canActivate(event, dontSuggest)) return;
      suggestionsOff = true;
      closeDropdown();
      void send({ action: "inline_dont_suggest" });
    } });
    dropdown.panel = el("div", { class: "panel", role: "dialog", "aria-label": "Nuvori saved logins" },
      el("div", { class: "head" }, el("span", { class: "mark" }, icon("key")), el("span", { class: "brand", text: "Nuvori" }), dropdown.kindLabel, dropdown.hostLabel),
      dropdown.body,
      el("div", { class: "foot" }, dontSuggest, searchAll, showAll));
    // Keep focus in the page field while the pointer is used on the list.
    on(dropdown.panel, "mousedown", (event) => event.preventDefault());
    on(dropdown.panel, "keydown", onListKey);
    surface.frame.append(dropdown.panel);
    dropdown.surface = surface;
  }

  /**
   * Puts new content in the open list. New rows or buttons under the pointer need their own
   * 400 ms, as a newly shown list does: "Checking Nuvori…" turning into accounts, or a frame
   * asking for its list again, must not make a click aimed at the old content choose a login.
   */
  function setBody(...nodes) {
    dropdown.body.replaceChildren(...nodes);
    if (dropdown.surface?.shown) dropdown.surface.resetActivation();
  }

  function renderState(tone, text, action) {
    const box = el("div", { class: "state", "data-tone": tone, role: "status" }, icon(tone === "warning" ? "lock" : TONE_ICON[tone], tone === "progress" ? "spin" : ""));
    const copy = el("div", {}, el("div", { text }));
    if (action) copy.append(action);
    box.append(copy);
    dropdown.stateText = { text, action: Boolean(action) };
    dropdown.options = [];
    dropdown.accounts = [];
    dropdown.active = -1;
    setBody(box);
  }

  // Login avatars (avatar.js): the tinted letter the apps draw for the same login, or the site's own
  // logo when the app sent one with this page's list. The logo is drawn on a canvas in this closed
  // shadow root: the page can't read it, and its CSP can't block it.
  const Avatars = typeof NuvoriAvatar === "object" ? NuvoriAvatar : null;
  const logoBitmaps = new Map();

  function logoBitmap(text) {
    if (!Avatars || typeof createImageBitmap !== "function" || typeof Blob !== "function") return null;
    let found = logoBitmaps.get(text);
    if (!found) {
      const bytes = Avatars.iconBytes(text);
      found = bytes ? createImageBitmap(new Blob([bytes], { type: "image/png" })).catch(() => null) : Promise.resolve(null);
      logoBitmaps.set(text, found);
      while (logoBitmaps.size > 4) logoBitmaps.delete(logoBitmaps.keys().next().value);
    }
    return found;
  }

  /** A login's avatar: its letter at once, replaced by [logo] (the app's base64 PNG) once decoded. */
  function loginAvatar(account, logo) {
    if (!Avatars) return el("span", { class: "avatar" }, icon("key"));
    const name = Avatars.nameOf(account);
    const tile = el("span", { class: `avatar tint-${Avatars.tintIndex(name)}`, "aria-hidden": "true", text: Avatars.monogram(name) });
    const pending = logo ? logoBitmap(logo) : null;
    if (pending) {
      void pending.then((bitmap) => {
        if (!bitmap?.width || !bitmap.height) return;
        const size = Math.round(22 * Math.min(Math.max(Number(window.devicePixelRatio) || 1, 1), 3));
        const canvas = el("canvas", { width: size, height: size });
        const context = canvas.getContext("2d");
        if (!context) return;
        context.imageSmoothingQuality = "high";
        const scale = Math.min(size / bitmap.width, size / bitmap.height);
        const width = bitmap.width * scale;
        const height = bitmap.height * scale;
        context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
        tile.className = "avatar site";
        tile.replaceChildren(canvas);
      }, () => {});
    }
    return tile;
  }

  function renderAccounts(accounts, logo) {
    const list = el("ul", { class: "list", role: "listbox", "aria-label": "Saved logins for this site" });
    dropdown.every = false;
    dropdown.search = null;
    dropdown.accounts = accounts;
    dropdown.options = accounts.map((account, index) => {
      const option = el("li", { class: "option", role: "option", tabindex: "-1", "aria-selected": "false", id: `nuvori-option-${index}` },
        loginAvatar(account, logo),
        el("span", { class: "text" },
          titleLine(account.title || account.username || "Saved login", account.passkey === true, account.mostUsed === true, account.favorite === true),
          el("span", { class: "sub", text: account.username || "No username" })));
      // The account name used on the previous page of this sign-in.
      if (account.recent) option.append(el("span", { class: "kind tag", text: "Continue" }));
      // Saved for another page of this site, such as login.example.com on www.example.com.
      else if (account.related) option.append(el("span", { class: "kind tag", text: "Same site" }));
      on(option, "click", (event) => {
        if (!dropdown.surface.canActivate(event, option)) return;
        void choose(account);
      });
      option.addEventListener("mousemove", () => highlight(index, false));
      list.append(option);
      return option;
    });
    dropdown.active = -1;
    setBody(list);
  }

  /**
   * A login's title with its marks after it, in the Windows app's order:
   * - a filled star named "Favorite", for a login the user starred.
   * - "passkey_mark": a fingerprint named "Passkey saved". Nuvori also has a passkey for this account,
   *   and the browser's own passkey prompt uses it.
   * - "Most used": a flame named "Most used", for one of the logins the user's devices use most.
   * The title alone when none applies. The list comes ordered star, flame, passkey from the app.
   */
  function titleLine(text, passkey, mostUsed, favorite = false) {
    const title = el("span", { class: "title", text });
    if (!passkey && !mostUsed && !favorite) return title;
    const star = favorite && el("span", { class: "favorite-mark", role: "img", "aria-label": "Favorite", title: "You starred this login" }, icon("star"));
    const passkeyMark = passkey && el("span", { class: "passkey-mark", role: "img", "aria-label": "Passkey saved",
      title: "A passkey for this account is saved in Nuvori. Sign in with it from the site's passkey option." }, icon("fingerprint"));
    const flame = mostUsed && el("span", { class: "most-used", role: "img", "aria-label": "Most used", title: "One of the logins you use most" }, icon("flame"));
    return el("span", { class: "title-line" }, title, star, passkeyMark, flame);
  }

  /** The card as it looks in Nuvori: its own color, a chip, and its last four digits from the label. */
  function cardSwatch(item) {
    const rgb = item.color % 0x1000000;
    const channel = (shift) => { const c = Math.floor(rgb / shift) % 256 / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const light = 0.2126 * channel(0x10000) + 0.7152 * channel(0x100) + 0.0722 * channel(1);
    const ink = (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000" : "#fff";
    const last4 = /(\d{4})(?!.*\d)/.exec(item.subtitle || "")?.[1] || "";
    const swatch = el("span", { class: "card-swatch", "aria-hidden": "true" }, el("span", { class: "chip" }), el("span", { class: "digits", text: last4 }));
    // Set through the style object, which page Content-Security-Policy rules do not block.
    swatch.style.background = "#" + rgb.toString(16).padStart(6, "0");
    swatch.style.color = ink;
    if (light > 0.9 || light < 0.03) swatch.className += " edge";
    return swatch;
  }

  /** What each address part fills, exactly as fillProfileInto fills it. */
  function profileValues(profile) {
    const words = String(profile.name || "").trim().split(/\s+/).filter(Boolean);
    return {
      ...profile,
      given: words.length > 1 ? words.slice(0, -1).join(" ") : words[0] || "",
      family: words.length > 1 ? words[words.length - 1] : "",
    };
  }

  /**
   * An address row shows the value the focused field receives ("alice@example.com"), and below it
   * the address's name and two more of its values ("Home · Alice Smith · 12 Main St"). Without the
   * values (an older desktop app) or for a part the address lacks, it shows the name and label.
   */
  function profileRow(item) {
    const fallback = { title: item.title || item.subtitle || KINDS.profile.label, sub: item.subtitle || "" };
    const preview = item.preview;
    if (!preview || typeof preview !== "object") return fallback;
    const main = !dropdown.role ? ""
      : F.BIRTH_ROLES.has(dropdown.role) ? birthDateLabel(preview.birthDate)
      : String(profileValues(preview)[dropdown.role] || "").trim();
    if (!main) return fallback;
    const others = ["name", "email", "phone", "address1", "city", "postalCode"]
      .map((key) => String(preview[key] || "").trim()).filter((value) => value && value !== main);
    return { title: main, sub: [item.title, ...others.slice(0, 2)].filter(Boolean).join(" · ") };
  }

  function renderItems(kind, all) {
    // Addresses: one row for each different value of the field's part (profiles.js), not one per
    // saved address that happens to repeat it.
    const items = kind === "profile" && typeof NuvoriProfiles !== "undefined" ? NuvoriProfiles.uniqueForPart(all, dropdown.role) : all;
    const list = el("ul", { class: "list", role: "listbox", "aria-label": `Saved ${KINDS[kind].label.toLowerCase()}` });
    dropdown.accounts = items;
    dropdown.options = items.map((item, index) => {
      const row = kind === "profile" ? profileRow(item) : { title: item.title || item.subtitle || KINDS[kind].label, sub: item.subtitle || "" };
      const option = el("li", { class: "option", role: "option", tabindex: "-1", "aria-selected": "false", id: `nuvori-option-${index}` },
        kind === "card" && Number.isSafeInteger(item.color) ? cardSwatch(item) : el("span", { class: "avatar" }, icon(KINDS[kind].icon)),
        el("span", { class: "text" },
          el("span", { class: "title", text: row.title }),
          el("span", { class: "sub", text: row.sub })));
      on(option, "click", (event) => {
        if (!dropdown.surface.canActivate(event, option)) return;
        void chooseItem(item);
      });
      option.addEventListener("mousemove", () => highlight(index, false));
      list.append(option);
      return option;
    });
    dropdown.active = -1;
    setBody(list);
  }

  function renderResponse(response) {
    const status = response?.status;
    const kind = dropdown.kind;
    if (kind !== "login" && status === "ok" && response.items?.length) return renderItems(kind, response.items);
    if (kind !== "login" && status === "ok") return renderState("info", KINDS[kind].empty);
    if (status === "ok" && response.accounts?.length) return renderAccounts(response.accounts, typeof response.icon === "string" ? response.icon : null);
    if (status === "ok") {
      if (!CROSS_SITE_LISTS) return renderState("info", "No login saved for this site yet. Sign in and Nuvori will offer to save it.");
      return renderState("info", "No login saved for this site yet. Sign in and Nuvori will offer to save it, or search all your logins.", searchButton());
    }
    if (status === "locked") return renderState("warning", "Nuvori is locked. Unlock it to fill this site.", unlockButton("Unlock Nuvori"));
    if (status === "missing") return renderState("neutral", response.message || "This login is no longer available for this site.");
    if (status === "offline") return renderState("error", "Nuvori for Windows isn't running.", unlockButton("Start Nuvori"));
    if (status === "host_missing") {
      const help = el("button", { class: "btn", type: "button", text: "Setup help", onclick: async (event) => {
        if (!dropdown.surface.canActivate(event, help)) return;
        const result = await send({ action: "open_popup" });
        if (result?.status !== "ok") renderState("error", "Click the Nuvori icon in the browser toolbar for setup help.");
      } });
      return renderState("error", "Can't reach Nuvori for Windows. Open the app, or open the extension for setup help.", help);
    }
    return renderState("error", response?.message || "Nuvori couldn't finish that. Try again.");
  }

  function searchButton() {
    const button = el("button", { class: "btn", type: "button", text: "Search all logins", onclick: (event) => {
      if (!dropdown.surface.canActivate(event, button)) return;
      void openSearch();
    } });
    return button;
  }

  /** "app.example.com" and "example.com" name the same saved site for the confirm step. */
  const sameHost = (site, host) => {
    const a = String(site || "").toLowerCase().replace(/^www\./, "");
    const b = String(host || "").toLowerCase().replace(/^www\./, "");
    return Boolean(a) && (a === b || b.endsWith(`.${a}`) || a.endsWith(`.${b}`));
  };
  const MAX_SEARCH_ROWS = 50;

  /** Every saved login, with a search box: the user may fill any of them on this page. */
  async function openSearch() {
    if (!CROSS_SITE_LISTS) return;
    const field = dropdown.field;
    if (!field?.isConnected) return;
    const frame = dropdown.frameTarget;
    dropdown.kind = "login";
    dropdown.showAll.setAttribute("hidden", "");
    dropdown.searchAll.setAttribute("hidden", "");
    const request = ++dropdown.requestId;
    renderState("progress", "Loading your logins…");
    const response = await send({ action: "inline_all_logins", ...(frame ? { frameId: frame.frameId } : {}) });
    if (request !== dropdown.requestId || dropdown.field !== field || !dropdown.open) return;
    if (response?.status === "unsupported") { renderState("info", "Update Nuvori for Windows to search all your logins here."); return; }
    if (response?.status !== "ok") { renderResponse(response); return; }
    if (!response.accounts?.length) { renderState("info", "No logins are saved in Nuvori yet."); return; }
    renderSearch(response.accounts, typeof response.host === "string" ? response.host : location.host);
  }

  function renderSearch(accounts, host) {
    const input = el("input", { class: "input search", type: "search", placeholder: "Search by name, account or site",
      "aria-label": "Search all logins", autocomplete: "off", spellcheck: "false" });
    const list = el("ul", { class: "list", role: "listbox", "aria-label": "All saved logins" });
    const box = el("div", { class: "search-box" }, input);
    const draw = () => {
      const words = String(input.value || "").toLowerCase().split(/\s+/).filter(Boolean);
      const found = accounts.filter((account) => {
        const text = `${account.title || ""} ${account.username || ""} ${account.site || ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }).slice(0, MAX_SEARCH_ROWS);
      dropdown.accounts = found;
      dropdown.options = found.map((account, index) => {
        const option = el("li", { class: "option", role: "option", tabindex: "-1", "aria-selected": "false", id: `nuvori-option-${index}` },
          loginAvatar(account, null),
          el("span", { class: "text" },
            titleLine(account.title || account.username || "Saved login", account.passkey === true, false),
            el("span", { class: "sub", text: [account.username, account.site].filter(Boolean).join(" · ") || "No username" })));
        on(option, "click", (event) => {
          if (!dropdown.surface.canActivate(event, option)) return;
          pickFromSearch(account, host);
        });
        option.addEventListener("mousemove", () => highlight(index, false));
        return option;
      });
      dropdown.active = -1;
      if (found.length) list.replaceChildren(...dropdown.options);
      else list.replaceChildren(el("li", { class: "empty", text: "No login matches." }));
      if (dropdown.surface?.shown) dropdown.surface.resetActivation();
    };
    on(input, "input", draw);
    draw();
    dropdown.every = true;
    dropdown.search = input;
    setBody(box, list);
    position();
    input.focus({ preventScroll: true });
  }

  /** A login saved for another site (or for none) fills only after the user confirms this page. */
  function pickFromSearch(account, host) {
    if (sameHost(account.site, host)) { void choose(account, { all: true }); return; }
    const where = account.site ? `Nuvori saved this login for ${account.site}.` : "This login has no website saved.";
    const fill = el("button", { class: "btn primary", type: "button", text: "Fill here", onclick: (event) => {
      if (!dropdown.surface.canActivate(event, fill)) return;
      void choose(account, { all: true });
    } });
    const back = el("button", { class: "btn quiet", type: "button", text: "Back", onclick: (event) => {
      if (!dropdown.surface.canActivate(event, back)) return;
      void openSearch();
    } });
    const box = el("div", { class: "state confirm", "data-tone": "warning", role: "alertdialog", "aria-label": "Fill a login saved for another site" },
      icon("info"), el("div", {},
        el("div", { class: "title", text: account.title || account.username || "Saved login" }),
        el("div", { text: `${where} Fill it on ${host}?` }),
        el("div", { class: "actions" }, fill, back)));
    dropdown.options = [];
    dropdown.accounts = [];
    dropdown.active = -1;
    dropdown.search = null;
    setBody(box);
    position();
    fill.focus({ preventScroll: true });
  }

  /** Asks Nuvori to show its own unlock window. The password is typed there, never in the page. */
  function unlockButton(label) {
    const button = el("button", { class: "btn", type: "button", text: label, onclick: async (event) => {
      if (!dropdown.surface.canActivate(event, button)) return;
      const result = await send({ action: "inline_unlock" });
      if (["ok", "locked", "starting"].includes(result?.status)) {
        renderState("info", "Enter your master password in the Nuvori window, then click this field again.");
      } else {
        renderState("error", "Couldn't open Nuvori. Start it from the Windows Start menu, or open the extension for setup help.");
      }
    } });
    return button;
  }

  /**
   * The list's keyboard stops, in order: the rows as one stop (the highlighted row, else the
   * first), then every visible button (Unlock Nuvori, Setup help, Don't suggest on this site).
   */
  function panelStops() {
    const stops = [];
    const walk = (node) => {
      for (const child of [...(node.children || [])]) {
        if (child.getAttribute("hidden") !== null) continue;
        if (child.getAttribute("role") === "listbox") {
          const row = dropdown.options[Math.max(dropdown.active, 0)];
          if (row) stops.push(row);
        } else if (["BUTTON", "INPUT"].includes(child.tagName)) stops.push(child);
        else walk(child);
      }
    };
    if (dropdown.panel) walk(dropdown.panel);
    return stops;
  }

  function focusStop(stop) {
    const row = dropdown.options.indexOf(stop);
    if (row >= 0) { highlight(row, true); return; }
    highlight(-1, false);
    stop.focus({ preventScroll: true });
  }

  function highlight(index, focus) {
    dropdown.options.forEach((option, position) => option.setAttribute("aria-selected", String(position === index)));
    dropdown.active = index;
    if (focus) dropdown.options[index]?.focus({ preventScroll: false });
  }

  /** The field's box in this page when the field is inside a frame: the frame's box plus the field's. */
  function frameFieldRect(target) {
    const box = target.element.getBoundingClientRect();
    const left = box.left + (target.element.clientLeft || 0) + target.rect.left;
    const top = box.top + (target.element.clientTop || 0) + target.rect.top;
    return { left, top, width: target.rect.width, height: target.rect.height, right: left + target.rect.width, bottom: top + target.rect.height };
  }

  const LIST_GAP = 4;
  const LIST_MARGIN = 8;
  const LIST_MIN_HEIGHT = 120;
  /**
   * Where the list goes (F.placeDropdown), never over its own field: when neither side has room
   * for the whole list, it takes the roomier side with a `maxHeight` that fits there (the rows
   * scroll). On a right-to-left field it lines up with the field's right edge.
   */
  function placeList(rect, height, view, rtl = false) {
    const place = F.placeDropdown(rect, { height }, view, { gap: LIST_GAP, margin: LIST_MARGIN });
    const left = rtl ? Math.round(Math.min(Math.max(rect.right - place.width, LIST_MARGIN), Math.max(LIST_MARGIN, view.width - place.width - LIST_MARGIN))) : place.left;
    const covers = place.top < rect.bottom && place.top + height > rect.top;
    if (!covers) return { ...place, left, maxHeight: 0 };
    const below = view.height - rect.bottom - LIST_GAP - LIST_MARGIN;
    const above = rect.top - LIST_GAP - LIST_MARGIN;
    const placement = below >= above ? "below" : "above";
    const maxHeight = Math.max(LIST_MIN_HEIGHT, Math.floor(placement === "below" ? below : above));
    const shown = Math.min(height, maxHeight);
    let top = placement === "below" ? rect.bottom + LIST_GAP : rect.top - LIST_GAP - shown;
    top = Math.min(Math.max(top, LIST_MARGIN), Math.max(LIST_MARGIN, view.height - shown - LIST_MARGIN));
    return { ...place, left, top: Math.round(top), placement, maxHeight };
  }

  function position() {
    const field = dropdown.field;
    if (!dropdown.open || !field) return;
    const view = viewport();
    const rect = dropdown.frameTarget ? frameFieldRect(dropdown.frameTarget) : field.getBoundingClientRect();
    if (!field.isConnected || !F.boxIsUsable(rect, view) || rect.bottom < 0 || rect.top > view.height) { closeDropdown(); return; }
    // The list's whole height, also while a max-height cuts it (scrollHeight), plus its border.
    const panel = dropdown.panel;
    const height = (panel.scrollHeight ? panel.scrollHeight + 2 : panel.getBoundingClientRect?.().height) || 160;
    const rtl = !dropdown.frameTarget && getComputedStyle(field).direction === "rtl";
    const place = placeList(rect, height, view, rtl);
    panel.style.maxHeight = place.maxHeight ? `${place.maxHeight}px` : "";
    dropdown.surface.place(`top:${place.top}px !important;left:${place.left}px !important;width:${place.width}px !important;`, place);
  }

  /** The element's parent, or the host of the shadow root it is the top of. */
  const parentOrHost = (node) => DOM.parentElement.call(node) || (rootOf(node) instanceof ShadowRoot ? rootOf(node).host : null);
  /**
   * A field scrolled out of a scrolling box (a dialog's body, a side panel) can still be inside
   * the window, but hidden: its list would point at nothing, over other content. Checked on scroll.
   */
  function closeIfScrolledAway() {
    if (!dropdown.open || !dropdown.field?.isConnected) return;
    const node = dropdown.frameTarget ? dropdown.frameTarget.element : dropdown.field;
    const rect = dropdown.frameTarget ? frameFieldRect(dropdown.frameTarget) : node.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    for (let child = node, parent = parentOrHost(node), depth = 0; parent && depth < 32; child = parent, parent = parentOrHost(parent), depth++) {
      // A fixed box (a sign-in dialog) is not clipped by the boxes it sits in.
      if (getComputedStyle(child).position === "fixed") return;
      if (parent === docRoot() || parent === DOM.body.call(doc)) continue;
      const overflow = String(getComputedStyle(parent).overflow || "visible");
      if (overflow.split(/\s+/).every((value) => value === "visible")) continue;
      const box = parent.getBoundingClientRect();
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) { closeDropdown(); return; }
    }
  }

  function track() {
    if (!dropdown.open) return;
    position();
    if (typeof requestAnimationFrame === "function") dropdown.frame = requestAnimationFrame(track);
  }

  function showDropdown(field, render) {
    ensureDropdown();
    dropdown.field = field;
    dropdown.surface.setTheme(theme);
    dropdown.hostLabel.textContent = dropdown.frameTarget?.host || location.host;
    dropdown.kindLabel.textContent = dropdown.kind === "login" ? "" : KINDS[dropdown.kind].label;
    if (dropdown.kind === "code" && !dropdown.allCodes && CROSS_SITE_LISTS) dropdown.showAll.removeAttribute("hidden");
    else dropdown.showAll.setAttribute("hidden", "");
    if (dropdown.kind === "login" && CROSS_SITE_LISTS) dropdown.searchAll.removeAttribute("hidden");
    else dropdown.searchAll.setAttribute("hidden", "");
    dropdown.panel.setAttribute("aria-label", `Nuvori ${(dropdown.kind === "login" ? "saved logins" : KINDS[dropdown.kind].label).toLowerCase()}`);
    render();
    dropdown.surface.show();
    dropdown.surface.say(listSummary());
    if (!dropdown.open) {
      dropdown.open = true;
      if (!dropdown.frameTarget) watchSiteList(field);
      track();
    } else position();
  }

  const ROW_NAMES = { login: ["saved login", "saved logins"], card: ["saved card", "saved cards"], profile: ["saved address", "saved addresses"],
    code: ["authenticator code", "authenticator codes"], generate: ["strong password offer", "strong password offers"] };
  /** What a screen reader says when the list opens or changes. */
  function listSummary() {
    const host = dropdown.frameTarget?.host || location.host;
    const count = dropdown.options.length;
    if (dropdown.kind === "generate" && count) return "Nuvori: use a strong password? Press Down arrow to choose.";
    if (count) {
      const [one, many] = ROW_NAMES[dropdown.kind] || ROW_NAMES.login;
      return `Nuvori: ${count} ${count === 1 ? one : many} for ${host}. Press Down arrow to choose.`;
    }
    const state = dropdown.stateText || { text: "", action: false };
    const text = String(state.text || "").trim();
    const sentence = !text ? "Nuvori." : /[.?!…]$/.test(text) ? `Nuvori: ${text}` : `Nuvori: ${text}.`;
    return state.action || panelStops().length > 1 ? `${sentence} Press Down arrow to reach its buttons.` : sentence;
  }

  function closeDropdown({ refocus = false } = {}) {
    clearTimeout(dropdown.loadingTimer);
    clearTimeout(dropdown.blurTimer);
    dropdown.requestId++;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(dropdown.frame);
    const wasOpen = dropdown.open;
    dropdown.open = false;
    siteWatch?.disconnect();
    siteWatch = null;
    dropdown.options = [];
    dropdown.active = -1;
    dropdown.search = null;
    dropdown.every = false;
    dropdown.surface?.hide();
    if (refocus && wasOpen && dropdown.field?.isConnected) dropdown.field.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------
  // The site's own suggestions come first. An address autocomplete (Google Places, Loqate), a
  // search box's list or a <datalist> belongs to the site: Nuvori's list never opens over it by
  // itself, and never takes the arrow keys while the site's list is open.

  const attrOf = (node, name) => String(DOM.getAttribute.call(node, name) ?? "").trim().toLowerCase();
  const POPUP_ROLES = ["listbox", "menu", "grid", "tree", "option", "menuitem"];
  /** The field, and an ARIA 1.1 combobox wrapper around it (two levels up at most). */
  function comboNodes(field) {
    const nodes = [field];
    for (let node = DOM.parentElement.call(field), depth = 0; node && depth < 2; node = DOM.parentElement.call(node), depth++) {
      if (attrOf(node, "role") === "combobox") nodes.push(node);
    }
    return nodes;
  }
  /** The site's list elements that `node` names in aria-controls or aria-owns. */
  function popupsOf(node) {
    const root = rootOf(node);
    const ids = `${DOM.getAttribute.call(node, "aria-controls") ?? ""} ${DOM.getAttribute.call(node, "aria-owns") ?? ""}`.split(/\s+/).filter(Boolean).slice(0, 4);
    const found = [];
    for (const id of ids) {
      let target = null;
      try {
        target = root === doc ? Document.prototype.getElementById.call(doc, id)
          : DocumentFragment.prototype.getElementById?.call(root, id) ?? null;
      } catch { target = null; }
      if (target instanceof Element && POPUP_ROLES.includes(attrOf(target, "role"))) found.push(target);
    }
    return found;
  }
  /** Whether the site offers its own suggestions on this field. */
  function siteHasPopup(field) {
    if (DOM.getAttribute.call(field, "list") !== null) return true;
    return comboNodes(field).some((node) => attrOf(node, "role") === "combobox" ||
      ["list", "both"].includes(attrOf(node, "aria-autocomplete")) ||
      ["listbox", "true", "menu", "grid", "tree"].includes(attrOf(node, "aria-haspopup")) ||
      popupsOf(node).length > 0);
  }
  /**
   * Whether the site's own list is open for this field: it says so (aria-expanded), a list it
   * controls is showing, or a list sits right under the field. A <datalist> is drawn by the
   * browser, out of sight of the page, so it always counts as open.
   */
  function siteListOpen(field) {
    if (DOM.getAttribute.call(field, "list") !== null) return true;
    const nodes = comboNodes(field);
    if (nodes.some((node) => attrOf(node, "aria-expanded") === "true")) return true;
    if (nodes.some((node) => popupsOf(node).some((list) => (list.getBoundingClientRect().height || 0) >= 4))) return true;
    const rect = field.getBoundingClientRect();
    if (!(rect.width > 0)) return false;
    const hit = elementAt(rootOf(field), rect.left + Math.min(rect.width / 2, 40), rect.bottom + 6);
    if (!(hit instanceof Element) || ours(hit) || hit === field) return false;
    // Up to the first element that also holds the field: a sign-in form inside a site's menu is not a list.
    for (let node = hit, depth = 0; node && depth < 8; node = DOM.parentElement.call(node), depth++) {
      if (Node.prototype.contains.call(node, field)) break;
      if (POPUP_ROLES.includes(attrOf(node, "role"))) return true;
    }
    return false;
  }
  /**
   * The list opens by itself when a field gains focus only while the field is empty and the site
   * has no suggestions of its own there. A filled field (typed, filled by Nuvori, or tabbed
   * through after a fill) opens it on a click while it has focus, or on the Down key.
   */
  const opensOnFocus = (field) => String(field.value ?? "") === "" && !siteHasPopup(field) && !siteListOpen(field);
  /** A page field (not a frame) whose site list is open now: Nuvori's list stays closed. */
  const siteFirst = (field) => !dropdown.frameTarget && isInput(field) && siteListOpen(field);

  // While Nuvori's list is open, the site opening its own list for the field closes Nuvori's.
  let siteWatch = null;
  function watchSiteList(field) {
    siteWatch?.disconnect();
    siteWatch = null;
    if (!isInput(field) || typeof MutationObserver !== "function") return;
    siteWatch = new MutationObserver(() => { if (dropdown.open && dropdown.field === field && siteListOpen(field)) closeDropdown(); });
    for (const node of comboNodes(field)) siteWatch.observe(node, { attributes: true, attributeFilter: ["aria-expanded"] });
  }

  async function openFor(field, { force = false } = {}) {
    if (suggestionsOff || filling || !field?.isConnected) return;
    dropdown.frameTarget = null;
    const inputs = scopeInputs(field);
    const kind = F.suggestionKind(field, inputs, CLASSIFY);
    if (!kind) {
      // A new-password field of a sign-up or change-password form: offer a strong password.
      if (usable(field) && F.newPasswordFields(field, inputs, CLASSIFY)) { await openGenerate(field, { force }); return; }
      const detail = usable(field) ? F.detailKind(field, controlsFor(field), DETAILS) : null;
      if (detail) await openItems(field, detail, { force });
      return;
    }
    if (!usable(field)) return;
    dropdown.kind = "login";
    // An identifier-first page could just be a newsletter box: stay quiet unless there is a login to offer.
    const quiet = kind === "username-step";
    dropdown.field = field;
    const request = ++dropdown.requestId;
    clearTimeout(dropdown.loadingTimer);
    dropdown.loadingTimer = setTimeout(() => {
      if (!quiet && request === dropdown.requestId && focusedField === field && !siteFirst(field)) showDropdown(field, () => renderState("progress", "Checking Nuvori…"));
    }, LOADING_DELAY_MS);
    const response = await send({ action: "inline_query" });
    clearTimeout(dropdown.loadingTimer);
    if (request !== dropdown.requestId || dropdown.field !== field) return;
    if (!force && focusedField !== field) return;
    if (["light", "dark", "system"].includes(response?.theme)) theme = response.theme;
    if (response?.status === "disabled") { suggestionsOff = true; closeDropdown(); return; }
    if (siteFirst(field)) { closeDropdown(); return; }
    // Nothing to offer is not worth a popup. An identifier-first page stays quiet in every state;
    // a sign-in form stays quiet when no login is saved, until the user asks (click or the Down key).
    const hasAccounts = response?.status === "ok" && response.accounts?.length > 0;
    // "Last time: Continue with GitHub": the site's remembered sign-in methods ride along.
    dropdown.signIns = response?.status === "ok" && Array.isArray(response.signIns) ? response.signIns.slice(0, 3) : [];
    const hasReminders = dropdown.signIns.length > 0;
    // A contact or checkout form's email box looks like an identifier-first sign-in too. With no
    // login to offer there, offer the saved addresses instead.
    if (!hasAccounts && !hasReminders && quiet && usable(field) && F.detailKind(field, controlsFor(field), DETAILS) === "profile") {
      await openItems(field, "profile", { force });
      return;
    }
    if (!hasAccounts && !hasReminders && (quiet || (!force && response?.status === "ok"))) { closeDropdown(); return; }
    showDropdown(field, () => { if (hasAccounts || !hasReminders) renderResponse(response); else renderState("neutral", "No login saved for this site."); addReminders(); });
  }

  /**
   * A login field inside a frame: the list (logins saved for the frame's own site) shows next to
   * that frame. An identifier-first step stays quiet without a saved login; any other sign-in
   * frame does too, until the user clicks the field again.
   */
  async function openFrameLogins(element, target, { quiet = false, force = false } = {}) {
    if (suggestionsOff) return;
    dropdown.frameTarget = target;
    dropdown.kind = "login";
    dropdown.field = element;
    const request = ++dropdown.requestId;
    clearTimeout(dropdown.loadingTimer);
    const response = await send({ action: "inline_query", frameId: target.frameId });
    if (request !== dropdown.requestId || dropdown.field !== element) return;
    if (["light", "dark", "system"].includes(response?.theme)) theme = response.theme;
    if (response?.status === "disabled") { closeDropdown(); return; }
    const hasAccounts = response?.status === "ok" && response.accounts?.length > 0;
    dropdown.signIns = [];
    if (!hasAccounts && (quiet || (!force && response?.status === "ok"))) { closeDropdown(); return; }
    dropdown.frameTarget = target;
    showDropdown(element, () => renderResponse(response));
  }

  /**
   * Cards, addresses and codes. "profile" and "code-weak" (a code box without authenticator
   * wording) stay quiet unless there is something to offer; cards and codes also show
   * locked or offline states so the user can unlock from here.
   */
  async function openItems(field, detail, { all = false, force = false, frame = undefined, role = undefined } = {}) {
    const kind = detail === "code-weak" ? "code" : detail;
    const quiet = detail === "code-weak" || detail === "profile";
    if (frame !== undefined) dropdown.frameTarget = frame;
    dropdown.field = field;
    dropdown.role = kind !== "profile" ? undefined : dropdown.frameTarget ? role : profileRoleOf(field);
    const request = ++dropdown.requestId;
    clearTimeout(dropdown.loadingTimer);
    const response = await send({ action: "inline_items", kind, all, ...(dropdown.frameTarget ? { frameId: dropdown.frameTarget.frameId } : {}) });
    if (request !== dropdown.requestId || dropdown.field !== field) return;
    if (!force && focusedField !== field) return;
    if (["light", "dark", "system"].includes(response?.theme)) theme = response.theme;
    if (response?.status === "disabled" || response?.status === "unsupported") { closeDropdown(); return; }
    if (siteFirst(field)) { closeDropdown(); return; }
    const hasItems = response?.status === "ok" && response.items?.length > 0;
    if (!hasItems && (quiet || (kind === "card" && response?.status === "ok"))) { closeDropdown(); return; }
    dropdown.kind = kind;
    dropdown.allCodes = all;
    if (kind === "code" && response?.status === "ok" && !hasItems && !all) {
      if (!CROSS_SITE_LISTS) { closeDropdown(); return; }
      showDropdown(field, () => renderState("info", "No code matches this site. Choose Show all codes to pick one."));
      return;
    }
    showDropdown(field, () => renderResponse(response));
  }

  /**
   * Sends the request for a code to fill. Nuvori waits up to 1.5 seconds for the next code when the current one is
   * about to expire, so a notice shows after a moment. On this page it is gone again before the field is checked and
   * filled. A second choice meanwhile does nothing (codePending).
   */
  let codePending = false;
  async function sendForCode(message) {
    codePending = true;
    let shown = null;
    const timer = setTimeout(() => {
      shown = notice("progress", "Getting the code. This can take a moment.", undefined, { sticky: true });
    }, CODE_WAIT_NOTICE_MS);
    try { return await send(message); }
    finally {
      codePending = false;
      clearTimeout(timer);
      if (shown && !card.prompt && shown.parentElement === card.body) hideCard(); // Never a newer notice.
    }
  }

  /** Fill the picked card, address or code. Only visible, hit-testable fields of this form are filled. */
  async function chooseItem(item) {
    const field = dropdown.field;
    const kind = dropdown.kind;
    if (!field?.isConnected || !item) return;
    const frame = dropdown.frameTarget;
    closeDropdown(); // Remove our UI before checking what is visible on the page.
    if (kind === "code" && codePending) return;
    if (frame) {
      const ask = { action: "inline_fill_frame", kind, id: item.id, frameId: frame.frameId };
      const result = await (kind === "code" ? sendForCode(ask) : send(ask));
      if (result?.status !== "ok") { showDropdown(field, () => renderResponse(result)); return; }
      notice("success", result.next === true ? NEXT_CODE_FILLED : result.codeLeft ? "Card filled. Enter the security code yourself." : "Filled.");
      return;
    }
    const ask = { action: "inline_fill_item", kind, id: item.id };
    const started = now();
    const response = await (kind === "code" ? sendForCode(ask) : send(ask));
    if (response?.status !== "ok") {
      showDropdown(field, () => renderResponse(response));
      return;
    }
    // Nuvori may have waited for the next code: the page can have moved on, or the user typed the code meanwhile.
    const typed = kind === "code" && typedSince(field, started) && !blank(field);
    if (kind === "code" && (typed || !field.isConnected)) {
      if (response.code) response.code.value = "";
      notice("neutral", typed ? "You typed in the code field, so Nuvori left it as it is." : "The page changed, so Nuvori didn't fill the code.");
      return;
    }
    filling = true;
    let codeField = null;
    try {
      if (kind === "card" && response.card) codeField = fillCard(field, response.card);
      else if (kind === "profile" && response.profile) fillProfile(field, response.profile);
      else if (kind === "code" && response.code) fillCode(field, response.code);
      dismissedField = focusedField;
    } finally {
      for (const key of Object.keys(response)) response[key] = undefined;
      filling = false;
    }
    if (codeField) void fillCardCode(item.id, codeField);
  }

  const isSelect = (control) => typeof HTMLSelectElement === "function" && control instanceof HTMLSelectElement;
  // The field the user chose a card or address from: the one field that fill may change although
  // it already holds something (the user asked for it there). Every other field must be empty.
  let fillOrigin = null;
  /** No text, or a drop-down still on its default or placeholder choice. */
  function blank(control) {
    if (!isSelect(control)) return String(control.value ?? "") === "";
    const options = [...control.options];
    const chosen = options[control.selectedIndex];
    return !chosen || String(control.value ?? "") === "" || chosen.defaultSelected ||
      (control.selectedIndex === 0 && !options.some((option) => option.defaultSelected));
  }
  // Codes: visible, on screen and hit-testable.
  const codeControl = (control) => control && fillable(control, { scroll: true }) ? control : null;
  // Cards and addresses: also not tiny, faded or clipped away.
  const fillableControl = (control) => control && fillable(control, { scroll: true, strict: true }) ? control : null;
  // ...and empty, unless it is the field the user chose from.
  const emptyControl = (control) => control && (control === fillOrigin || blank(control)) ? fillableControl(control) : null;

  // When the user last typed in a field (trusted input): a recheck after a fill never touches it.
  const typedAt = new WeakMap();
  listen(doc, "input", (event) => {
    if (event.isTrusted && !filling) { const target = eventTarget(event); if (target) typedAt.set(target, now()); }
  }, true);
  const typedSince = (control, since) => (typedAt.get(control) ?? -Infinity) >= since;

  /** Choose a drop-down option by any of `choices`, or type the first choice into a text field. Returns whether it changed. */
  function setChoice(control, choices, options) {
    if (!control) return false;
    if (isSelect(control)) {
      const value = F.optionValue(control, choices);
      return value !== null ? setValue(control, value, options) : false;
    }
    return choices[0] ? setValue(control, choices[0], options) : false;
  }

  /** Fills number, name and expiry. Returns the security-code field when the card has a saved code. */
  function fillCard(field, card) {
    fillOrigin = field;
    try {
      return fillCardInto(controlsFor(field), card);
    } finally {
      fillOrigin = null;
      // Leave the user in the field they chose from, as an address fill does.
      if (field.isConnected && deepActive() !== field) field.focus?.({ preventScroll: true });
    }
  }

  function fillCardInto(controls, card) {
    const { card: parts } = F.detailFields(controls, DETAILS);
    fillCardNumber(parts.number, parts.confirm, String(card.number || ""));
    if (card.name) fillCardName(parts.name, controls, String(card.name));
    const [month, year] = String(card.expiry || "").split("/");
    if (month && year) {
      const exp = emptyControl(parts.exp);
      if (exp && isSelect(exp)) setChoice(exp, [`${month}/${year}`, `${month}/20${year}`, `${month}${year}`, `${month}20${year}`, `${month} / ${year}`, `${month} / 20${year}`, `${month}-${year}`, `${month}-20${year}`]);
      else if (exp) { const text = F.expiryText(exp, card.expiry); if (text) setValue(exp, text); }
      const monthField = emptyControl(parts.expMonth);
      if (monthField && isSelect(monthField)) { const value = F.monthOption(monthField, month); if (value !== null) setValue(monthField, value); }
      else if (monthField) setValue(monthField, month);
      const yearField = emptyControl(parts.expYear);
      if (yearField && isSelect(yearField)) setChoice(yearField, F.yearChoices(year));
      else if (yearField) { const text = F.yearText(yearField, year, labelOf); if (text) setValue(yearField, text); }
    }
    card.number = "";
    return card.hasCode ? emptyControl(parts.cvv) : null;
  }

  /**
   * The number goes into one box, or across short boxes (each with a maxlength of 6 or less) when
   * the form splits it, and then into every box it needs or none, so digits never shift into the
   * wrong box. A box that asks for the number again ("Confirm card number") gets the whole number;
   * any other second number box (loyalty, ID card) is not the card's and is left alone.
   */
  function fillCardNumber(boxes, confirms, number) {
    if (!boxes.length || !number) return;
    if (boxes.length >= 2 && boxes.length <= 8 && boxes.every((box) => box.maxLength >= 1 && box.maxLength <= 6)) {
      const used = [];
      let room = 0;
      for (const box of boxes) { if (room >= number.length) break; used.push(box); room += box.maxLength; }
      const targets = used.map(emptyControl);
      if (room < number.length || !targets.every(Boolean)) return;
      let rest = number;
      for (const box of targets) { setValue(box, rest.slice(0, box.maxLength)); rest = rest.slice(box.maxLength); }
      return;
    }
    const target = emptyControl(boxes[0]);
    if (!target) return;
    setValue(target, number);
    for (const box of confirms || []) {
      const again = emptyControl(box);
      if (again) setValue(again, number);
    }
  }

  /** The cardholder's name, split into given and family name for boxes marked cc-given-name and cc-family-name. */
  function fillCardName(field, controls, name) {
    if (!field) return;
    const part = F.cardNamePart(field);
    const split = profileValues({ name });
    const target = emptyControl(field);
    if (target) setValue(target, part ? split[part] : name);
    if (!part) return;
    const other = controls.find((control) => control !== field && usable(control) && ["given", "family"].includes(F.cardNamePart(control)) && F.cardNamePart(control) !== part);
    const otherTarget = emptyControl(other);
    if (otherTarget && split[F.cardNamePart(other)]) setValue(otherTarget, split[F.cardNamePart(other)]);
  }

  /** The address part the field holds ("email", "postalCode"…), as filling sees it, or undefined. */
  function profileRoleOf(field) {
    const { profile: parts } = F.detailFields(controlsFor(field), DETAILS);
    return Object.keys(parts).find((role) => parts[role] === field);
  }

  function fillProfile(field, profile) {
    const form = field.form instanceof HTMLFormElement ? field.form : null;
    // The form's fields as they are now: a page may have drawn them again since the fill began.
    const again = () => field.isConnected ? controlsFor(field) : form?.isConnected ? controlsIn(form) : [];
    fillOrigin = field;
    try { fillProfileInto(controlsFor(field), profile, again); } finally { fillOrigin = null; }
    // Leave the user in the field they chose from, not in the last field filled (which may open
    // that field's own suggestions, or send the form when the user presses Enter next).
    if (field.isConnected) field.focus?.({ preventScroll: true });
  }

  // The country and the region come first: many address forms draw their fields again for the
  // chosen country (other names, another order), which cleared what had been filled before them.
  const PROFILE_FIRST = ["country", "state"];
  // After the fill, look again this long after (ms) for parts that a page's redraw emptied.
  const PROFILE_RECHECK_MS = [150, 600];
  // Countries and states compared as a person reads them ("US", "USA", "United States").
  const PROFILE_KEY = typeof NuvoriProfiles === "object" && typeof NuvoriProfiles?.keyOf === "function" ? NuvoriProfiles.keyOf : null;

  /**
   * One address part into its field, fitted to it: a drop-down's matching option (none: left as
   * it is), a phone or postcode cut into split boxes or shaped to the field's type and maxlength
   * (doesn't fit: left empty), all address lines in a lone street text area.
   */
  function fillProfilePart(parts, role, values, controls = [], options = {}) {
    if (F.BIRTH_ROLES.has(role)) {
      // Each part of a birth date in the form its field asks for ("07/04/1990", "Jul", "1990").
      const target = values.birthDate && emptyControl(parts[role]);
      return target ? setChoice(target, F.birthChoices(role, values.birthDate, target, BIRTH_FORMAT), options) : false;
    }
    const value = String(values[role] || "");
    const target = value && emptyControl(parts[role]);
    if (!target) return false;
    if (isSelect(target)) {
      const choice = F.matchOption(target, role, value, PROFILE_KEY);
      return choice !== null ? setValue(target, choice, options) : false;
    }
    if (role === "address1" && tagOf(target) === "TEXTAREA" && !parts.address2 && !parts.unit) {
      return setValue(target, [values.address1, values.address2, values.unit].map((line) => String(line || "").trim()).filter(Boolean).join("\n"), options);
    }
    if ((role === "phone" || role === "postalCode") && target.maxLength > 0) {
      const digits = role === "phone" ? F.nationalDigits(value) : /^[\d\s-]+$/.test(value) ? value.replace(/\D/g, "") : "";
      const boxes = digits && digits.length > target.maxLength ? F.splitBoxes(target, controls.filter((control) => usable(control)), digits.length, role, labelOf) : [];
      if (boxes.length) {
        const pieces = F.splitDigits(digits, boxes.map((box) => box.maxLength));
        const targets = boxes.map((box) => box === target ? target : emptyControl(box));
        if (!pieces || !targets.every(Boolean)) return false;
        let changed = false;
        targets.forEach((box, index) => { changed = setValue(box, pieces[index], options) || changed; });
        return changed;
      }
    }
    const fitted = F.fitValue(target, role, value);
    return fitted !== null && fitted !== "" ? setValue(target, fitted, options) : false;
  }

  /**
   * A "Confirm email" box gets the email too, but only when the email box now holds the very same
   * address (filled now, or already there), so the two never disagree.
   */
  function fillEmailConfirm(controls, parts, values) {
    const email = String(values.email || "");
    if (!email || !parts.email || String(parts.email.value ?? "") !== email) return;
    for (const box of F.detailFields(controls, DETAILS).emailConfirm) {
      const target = emptyControl(box);
      if (target) { const fitted = F.fitValue(target, "email", email); if (fitted) setValue(target, fitted); }
    }
  }

  /**
   * Fills an address into `controls`. With `again` (the form's controls as they are now), a
   * country or region change that redraws the form is followed: the other parts go into the new
   * fields, and a part that a redraw empties within a moment is filled once more. A part the user
   * is in, or has typed into since, is never touched again, and a recheck never moves focus.
   */
  function fillProfileInto(controls, profile, again) {
    const values = profileValues(profile);
    const started = now();
    let scope = controls;
    let parts = F.detailFields(scope, DETAILS).profile;
    let redrawn = false;
    for (const role of PROFILE_FIRST) redrawn = fillProfilePart(parts, role, values, scope) || redrawn;
    if (redrawn && again) { scope = again(); parts = F.detailFields(scope, DETAILS).profile; }
    for (const role of Object.keys(parts)) if (!PROFILE_FIRST.includes(role)) fillProfilePart(parts, role, values, scope);
    if (redrawn && again) for (const role of PROFILE_FIRST) fillProfilePart(parts, role, values, scope);
    fillEmailConfirm(scope, parts, values);
    if (!again) return;
    for (const delay of PROFILE_RECHECK_MS) {
      setTimeout(() => {
        const user = deepActive();
        filling = true;
        try {
          const current = again();
          const found = F.detailFields(current, DETAILS).profile;
          // Only a part left empty (a select back on its default choice) is filled again.
          for (const role of [...PROFILE_FIRST, ...Object.keys(found).filter((key) => !PROFILE_FIRST.includes(key))]) {
            const control = found[role];
            if (!control || control === user || !blank(control) || typedSince(control, started)) continue;
            fillProfilePart(found, role, values, current, { focus: false });
          }
          if (user?.isConnected && user !== deepActive()) user.focus?.({ preventScroll: true });
        } finally {
          filling = false;
        }
      }, delay);
    }
  }

  function fillCode(field, code) {
    const boxes = F.codeBoxes(field, controlsFor(field), (control) => usable(control), labelOf).map(codeControl);
    let filled;
    if (boxes.length && boxes.every(Boolean) && boxes.length === code.value.length) {
      filled = boxes.map((box, index) => put(box, code.value[index])).every(Boolean);
    } else {
      const target = codeControl(field);
      filled = Boolean(target) && put(target, code.value);
    }
    if (!filled) {
      notice("neutral", "Couldn't fill the code. Choose it again, or copy it from Nuvori.");
      return;
    }
    const left = Number(code.secondsLeft) || 0;
    notice("success", code.next === true ? NEXT_CODE_FILLED : left > 0 ? `Code filled. It changes in ${left} s.` : "Code filled.");
  }

  /** The security code waits for approval in a Nuvori window (Windows Hello or master password). */
  async function fillCardCode(id, codeField) {
    notice("progress", "Approve the security code in the Nuvori window.", undefined, { sticky: true });
    const result = await send({ action: "inline_card_code", id });
    if (result?.status === "ok" && typeof result.code === "string") {
      hideCard(); // Remove our notice before checking what is visible on the page.
      // A code the user typed meanwhile stays; the user stays in the field they are in.
      const typed = Boolean(codeField?.isConnected && !blank(codeField));
      const target = typed ? null : emptyControl(codeField);
      const user = deepActive();
      filling = true;
      try {
        if (target) setValue(target, result.code);
        if (user?.isConnected && user !== deepActive()) user.focus?.({ preventScroll: true });
      } finally { result.code = ""; filling = false; }
      notice(target ? "success" : "neutral", target ? "Security code filled."
        : typed ? "The security code field isn't empty, so Nuvori left it as it is." : "Couldn't find the security code field. Enter it yourself.");
    } else if (result?.status === "denied") {
      notice("neutral", "Security code not filled.");
    } else if (result?.status === "locked") {
      notice("warning", "Nuvori is locked. Unlock it, then choose the card again.");
    } else {
      notice("neutral", "Approval timed out. Choose the card again to fill the security code.");
    }
  }

  async function choose(account, { all = false } = {}) {
    const field = dropdown.field;
    if (!field?.isConnected || !account) return;
    const frame = dropdown.frameTarget;
    closeDropdown(); // Remove our UI before checking what is visible on the page.
    if (frame) {
      // The login goes straight to the frame; this page never sees it.
      const result = await send({ action: "inline_fill_frame", kind: "login", id: account.id, frameId: frame.frameId, all });
      if (result?.status !== "ok") { dropdown.frameTarget = frame; showDropdown(field, () => renderResponse(result)); }
      return;
    }
    const before = fillTargets(field);
    if (!before.username && !before.password) {
      showDropdown(field, () => renderState("error", before.withheld ? `${WITHHELD_REASON[before.withheld]}, so Nuvori didn't fill it.` : "No visible sign-in field to fill."));
      return;
    }
    const want = before.password ? "both" : "username";
    const response = await send(all ? { action: "inline_fill_any", id: account.id, want } : { action: "inline_fill", credentialId: account.id, want });
    if (response?.status !== "ok") {
      showDropdown(field, () => renderResponse(response));
      return;
    }
    let password = typeof response.password === "string" ? response.password : "";
    response.password = undefined;
    filling = true;
    try {
      const after = fillTargets(field);
      if (after.username && typeof response.username === "string" && response.username) setValue(after.username, response.username);
      if (after.password && password) setValue(after.password, password);
      (after.password || after.username)?.focus?.({ preventScroll: true });
      dismissedField = focusedField;
      if (after.withheld && after.username) notice("info", `${WITHHELD_REASON[after.withheld]}, so Nuvori filled only the username.`);
    } finally {
      password = "";
      filling = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Strong passwords on sign-up and change-password forms (never on a sign-in form). The
  // background makes the password, fitted to the fields' passwordrules, maxlength and minlength,
  // and keeps a sealed copy in Pending before this page gets it. It fills the form's new-password
  // fields (new and confirm); after submit the save card saves the login as usual.

  const GENERATE_TEXT = {
    option: "Use a strong password",
    detail: "Nuvori keeps a copy until you save it",
    filled: "Strong password filled. Nuvori keeps a copy in Pending until you save the login.",
    note: "Strong password filled. Nuvori couldn't follow all of this site's password rules, so check that the site accepts it.",
    noField: "No visible password field to fill.",
    lost: "The password field went away, so nothing was filled. The new password waits in Pending.",
    partial: "One of the new password fields is covered or hidden, so nothing was filled. The new password waits in Pending.",
  };

  /**
   * The form's new-password fields that are visible and hit-testable (scrolled into view), or null.
   * `complete` is false when one of them (the confirm box, say) can't be filled: then none is.
   */
  function generateTargets(field) {
    const found = F.newPasswordFields(field, scopeInputs(field), CLASSIFY);
    if (!found) return null;
    const fresh = found.fresh.filter((input) => fillable(input, { scroll: true }));
    return { ...found, fresh, complete: fresh.length === found.fresh.length };
  }

  async function openGenerate(field, { force = false } = {}) {
    // A field that already holds a password (typed, or filled by Nuvori) offers it again only on a click or the Down key.
    if (!force && field.value) return;
    dropdown.frameTarget = null;
    dropdown.field = field;
    const request = ++dropdown.requestId;
    clearTimeout(dropdown.loadingTimer);
    const response = await send({ action: "generate_offer" });
    if (request !== dropdown.requestId || dropdown.field !== field) return;
    if (!force && focusedField !== field) return;
    if (["light", "dark", "system"].includes(response?.theme)) theme = response.theme;
    if (response?.status === "disabled") { suggestionsOff = true; closeDropdown(); return; }
    if (response?.status !== "ok" || siteFirst(field)) { closeDropdown(); return; }
    dropdown.kind = "generate";
    showDropdown(field, renderGenerate);
  }

  function renderGenerate() {
    const option = el("li", { class: "option", role: "option", tabindex: "-1", "aria-selected": "false", id: "nuvori-option-0" },
      el("span", { class: "avatar" }, icon("wand")),
      el("span", { class: "text" },
        el("span", { class: "title", text: GENERATE_TEXT.option }),
        el("span", { class: "sub", text: GENERATE_TEXT.detail })));
    on(option, "click", (event) => {
      if (!dropdown.surface.canActivate(event, option)) return;
      void useGenerated();
    });
    option.addEventListener("mousemove", () => highlight(0, false));
    dropdown.every = false;
    dropdown.search = null;
    dropdown.accounts = [];
    dropdown.options = [option];
    dropdown.active = -1;
    setBody(el("ul", { class: "list", role: "listbox", "aria-label": KINDS.generate.label }, option));
  }

  async function useGenerated() {
    const field = dropdown.field;
    if (!field?.isConnected) return;
    closeDropdown(); // Remove our UI before checking what is visible on the page.
    const before = generateTargets(field);
    if (!before?.fresh.length || !before.complete) {
      dropdown.kind = "generate";
      showDropdown(field, () => renderState("error", GENERATE_TEXT.noField));
      return;
    }
    const name = typeof before.username?.value === "string" ? before.username.value.trim() : "";
    const response = await send({ action: "generate_password", kind: before.kind, rules: before.rules, username: name.length <= 1024 ? name : "", titleHint: siteName() });
    if (["light", "dark", "system"].includes(response?.theme)) theme = response.theme;
    if (response?.status !== "ok" || typeof response.password !== "string" || !response.password) {
      if (response?.status === "disabled") { suggestionsOff = true; return; }
      dropdown.kind = "generate";
      showDropdown(field, () => renderResponse(response?.status === "ok" ? { status: "error" } : response));
      return;
    }
    let password = response.password;
    response.password = undefined;
    let filled = 0;
    let partial = false;
    filling = true;
    try {
      // Only the new-password fields of the same form, still visible after the wait: all of them or none.
      const targets = generateTargets(field);
      partial = Boolean(targets?.fresh.length && !targets.complete);
      for (const input of partial ? [] : targets?.fresh || []) if (put(input, password)) filled++;
      if (field.isConnected) field.focus?.({ preventScroll: true });
      dismissedField = focusedField;
    } finally {
      password = "";
      filling = false;
    }
    notice(filled && !response.note ? "success" : "info", !filled ? (partial ? GENERATE_TEXT.partial : GENERATE_TEXT.lost) : response.note ? GENERATE_TEXT.note : GENERATE_TEXT.filled);
    // Longer than other notices: it says where the copy is, or what to check.
    if (!card.prompt) { clearTimeout(card.hideTimer); card.hideTimer = setTimeout(hideCard, 6000); }
  }

  function onListKey(event) {
    if (!event.isTrusted) return;
    // Enter or Space on a button presses it (a click with detail 0, checked by canActivate).
    if (["BUTTON", "INPUT"].includes(tagOf(eventTarget(event))) && ["Enter", " "].includes(event.key) && eventTarget(event) !== dropdown.search) return;
    const count = dropdown.options.length;
    const field = dropdown.field;
    // Typing in the search box: only the list keys leave it.
    if (dropdown.search && eventTarget(event) === dropdown.search && !["ArrowDown", "Enter", "Escape", "Tab"].includes(event.key)) return;
    if (dropdown.search && eventTarget(event) === dropdown.search && event.key === "Enter") {
      if (count) highlight(0, true);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        if (count) highlight(Math.min(dropdown.active + 1, count - 1), true);
        break;
      case "ArrowUp":
        if (dropdown.active <= 0) { highlight(-1, false); (dropdown.search || field)?.focus({ preventScroll: true }); }
        else highlight(dropdown.active - 1, true);
        break;
      case "Home": if (count) highlight(0, true); break;
      case "End": if (count) highlight(count - 1, true); break;
      case "Enter":
        if (dropdown.active >= 0 && dropdown.surface.canActivate(event, dropdown.options[dropdown.active])) {
          if (dropdown.every) pickFromSearch(dropdown.accounts[dropdown.active], dropdown.frameTarget?.host || location.host);
          else if (dropdown.kind === "generate") void useGenerated();
          else if (dropdown.kind === "login") void choose(dropdown.accounts[dropdown.active]);
          else void chooseItem(dropdown.accounts[dropdown.active]);
        }
        break;
      case "Tab": {
        // Tab and Shift+Tab move between the rows and the buttons. Shift+Tab from the first
        // goes back to the field; Tab past the last closes the list and lets the browser move
        // on from the field, as Tab from the field itself does.
        const stops = panelStops();
        const target = eventTarget(event);
        const index = stops.findIndex((stop) => stop === target || Node.prototype.contains.call(stop, target));
        const next = index + (event.shiftKey ? -1 : 1);
        if (index >= 0 && next >= 0 && next < stops.length) { focusStop(stops[next]); break; }
        if (index >= 0 && event.shiftKey) { highlight(-1, false); field?.focus({ preventScroll: true }); break; }
        dismissedField = field;
        closeDropdown({ refocus: true });
        if (index >= 0) return; // The browser's Tab goes on from the field.
        break;
      }
      case "Escape":
        dismissedField = field;
        closeDropdown({ refocus: true });
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  // ---------------------------------------------------------------------------
  // Sign-in reminders: the provider's mark with a sign-in badge, then the account (the provider's
  // name when the account is not known). No "Last time:" words: the mark says which provider, the
  // badge says "you signed in with it". Smaller than a login row, in the list's top and in a small
  // card when the page shows a matching sign-in button. A click points at that button on the page
  // (scrolls to it, outlines it, focuses it); it never clicks it.

  function reminderRows(methods, surface, onPoint) {
    return el("div", { class: "reminders", role: "group", "aria-label": "Sign-in methods you used on this site" }, ...methods.map((method) => {
      const name = SIGNINS?.nameOf(method.provider) || method.provider;
      const shown = () => [el("strong", { text: method.account || name })];
      const label = el("span", { class: "reminder-text" }, ...shown());
      const row = el("button", { class: "reminder", type: "button", title: `Signed in with ${name}${method.account ? ` as ${method.account}` : ""}. Show its button on this page.`,
        "aria-label": `Last time you signed in with ${name}${method.account ? ` as ${method.account}` : ""}. Show its button on this page.` },
        signInMark(method.provider, 20, { badge: true }), label);
      on(row, "click", (event) => {
        if (!surface.canActivate(event, row)) return;
        if (!pointTo(method.provider)) {
          label.replaceChildren(el("span", { class: "reminder-label", text: `No ${name} button on this page` }));
          setTimeout(() => label.replaceChildren(...shown()), FEEDBACK_MS);
          return;
        }
        onPoint?.();
      });
      return row;
    }));
  }

  /** Adds the reminders above a login list (not for frames, search or other kinds). */
  function addReminders() {
    if (!SIGNINS || dropdown.kind !== "login" || dropdown.every || dropdown.frameTarget || !dropdown.signIns?.length) return;
    // The list now shows the same reminder: the small card would only repeat it.
    if (card.reminder && !card.prompt) hideCard();
    dropdown.body.prepend(reminderRows(dropdown.signIns, dropdown.surface, () => closeDropdown()));
  }

  /** Scrolls to the page's sign-in button for `provider`, outlines it for a moment and focuses it. */
  function pointTo(provider) {
    const target = SIGNINS?.findButtons(provider, signInApi)[0];
    if (!target) return false;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    try { target.scrollIntoView({ block: "center", inline: "nearest", behavior: still ? "auto" : "smooth" }); } catch { /* old engines */ }
    const accent = PALETTE?.accents[appearance?.accent] || PALETTE?.accents[PALETTE?.defaults?.accent];
    const color = accent?.[isDark(theme) ? "dark" : "light"]?.primary || "#2E7034";
    const host = DOM.createElement.call(doc, "div");
    const root = host.attachShadow({ mode: "closed" });
    const box = DOM.createElement.call(doc, "div");
    root.append(box);
    host.setAttribute("style", "all:initial !important;position:fixed !important;inset:0 auto auto 0 !important;width:0 !important;height:0 !important;z-index:2147483647 !important;pointer-events:none !important;display:block !important;overflow:visible !important;");
    docRoot().append(host);
    try { host.setAttribute("popover", "manual"); host.showPopover(); } catch { /* z-index still on top */ }
    const until = now() + 2600;
    const draw = () => {
      const rect = target.getBoundingClientRect();
      box.setAttribute("style", `position:fixed;pointer-events:none;box-sizing:border-box;left:${rect.left - 5}px;top:${rect.top - 5}px;width:${rect.width + 10}px;height:${rect.height + 10}px;border:3px solid ${color};border-radius:12px;box-shadow:0 0 0 4px ${color}40;opacity:${now() > until - 400 ? 0 : 1};transition:opacity 300ms`);
      if (now() < until && target.isConnected) requestAnimationFrame(draw);
      else { try { host.hidePopover(); } catch { /* not open */ } host.remove(); }
    };
    draw();
    try { target.focus({ preventScroll: true }); } catch { /* not focusable */ }
    return true;
  }

  /** On a page of a remembered site with a matching sign-in button: a small card, once per page. */
  let reminderShown = false;
  async function offerReminder(attempt = 0) {
    if (!SIGNINS || IN_FRAME || reminderShown || SIGNINS.providerOfPage(location.hostname, location.pathname)) return;
    const result = await send({ action: "signin_reminders" });
    if (result?.status !== "ok" || !Array.isArray(result.methods) || !result.methods.length) return;
    const shown = result.methods.filter((method) => SIGNINS.findButtons(method.provider, signInApi).length > 0);
    if (!shown.length) {
      if (attempt < 2) setTimeout(() => void offerReminder(attempt + 1), 2500);
      return;
    }
    if (card.prompt || dropdown.open || reminderShown) return;
    reminderShown = true;
    if (["light", "dark", "system"].includes(result.theme)) theme = result.theme;
    ensureCard();
    card.reminder = true;
    card.busy = false;
    card.surface.setTheme(theme);
    const close = el("button", { class: "link", type: "button", text: "Dismiss", onclick: (event) => { if (card.surface.canActivate(event, close)) hideCard(); } });
    card.body.replaceChildren(el("div", { class: "reminder-card" }, reminderRows(shown, card.surface, () => hideCard()), el("div", { class: "foot" }, close)));
    card.surface.show();
    clearTimeout(card.hideTimer);
    card.hideTimer = setTimeout(() => { if (!card.prompt) hideCard(); }, 20000);
  }

  // ---------------------------------------------------------------------------
  // Save / update card

  const card = { surface: null, prompt: null, busy: false, hideTimer: 0, body: null, nameInput: null, usernameInput: null, passwordInput: null, accountInput: null, choice: null, updateButton: null, returnFocus: null };

  function ensureCard() {
    if (card.surface) return;
    const surface = createSurface("Nuvori save prompt");
    card.body = el("div", { class: "card" });
    const panel = el("div", { class: "panel", role: "dialog", "aria-label": "Nuvori" },
      el("div", { class: "head" }, el("span", { class: "mark" }, icon("key")), el("span", { class: "brand", text: "Nuvori" }), el("span", { class: "host", text: location.host })),
      card.body);
    on(panel, "keydown", (event) => {
      if (!event.isTrusted || event.key !== "Escape") return;
      event.stopPropagation();
      // Esc on a save or update prompt is "Not now": the prompt doesn't come back on the next page.
      const prompt = card.prompt;
      const back = card.returnFocus;
      if (prompt && !card.busy) void send({ action: "inline_approve", id: prompt.id, decision: "dismiss" });
      hideCard();
      // Focus goes back where it was before the user moved into the card, not to the page's <body>.
      if (back?.isConnected) back.focus?.({ preventScroll: true });
    });
    surface.frame.append(panel);
    surface.place("top:16px !important;right:16px !important;width:min(352px, calc(100vw - 32px)) !important;");
    card.surface = surface;
  }

  function cardButton(text, decision, kind = "") {
    const button = el("button", { class: `btn ${kind}`.trim(), type: "button", text, "data-decision": decision, onclick: (event) => {
      if (card.busy || !card.surface.canActivate(event, button)) return;
      if (decision === "open") { void send({ action: "open_popup" }); return; }
      void decide(decision);
    } });
    return button;
  }

  function nameField(prompt) {
    // Shown only when the host supports "login_title". The page can't read the field's value
    // (closed shadow root), but keystrokes typed here still pass through the page's capture-phase
    // key listeners. That is acceptable for a name, which is not a secret.
    // The prefill (og:site_name or host) is only a hint; the real host is always shown beside it.
    const input = el("input", { class: "input", type: "text", maxlength: "200", autocomplete: "off", spellcheck: "false", "aria-label": `Name for ${prompt.host}` });
    input.value = prompt.title || prompt.host;
    on(input, "keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (!card.busy && card.surface.canActivate(event, input)) void decide("save");
    });
    card.nameInput = input;
    return el("label", { class: "name" },
      el("span", { class: "name-row" }, el("span", { text: "Name" }), el("span", { class: "name-host", text: prompt.host })),
      input);
  }

  function choiceList(prompt) {
    const rows = prompt.choices.map((choice) => {
      const row = el("div", { class: "choice", role: "radio", tabindex: "0", "aria-checked": "false", "data-choice": choice.id },
        el("span", { class: "dot" }),
        el("span", { class: "text" },
          el("span", { class: "title", text: choice.title || prompt.host }),
          // "same_site_logins": an account saved for another page of this site names that page.
          el("span", { class: "sub", text: [choice.username || "No username", choice.related === true && choice.site ? choice.site : ""].filter(Boolean).join(" · ") })));
      const pick = (event) => {
        if (card.busy || !card.surface.canActivate(event, row)) return;
        card.choice = choice.id;
        for (const other of rows) other.setAttribute("aria-checked", String(other === row));
        card.updateButton?.setAttribute("aria-disabled", "false");
        card.surface.resetActivation(); // Update needs its own deliberate click.
      };
      on(row, "click", pick);
      on(row, "keydown", (event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        pick(event);
      });
      return row;
    });
    return el("div", { class: "choices", role: "radiogroup", "aria-label": "Saved accounts" }, ...rows);
  }

  /** Enter in a card field saves, like the Save button. */
  function saveOnEnter(input) {
    on(input, "keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (!card.busy && card.surface.canActivate(event, input)) void decide("save");
    });
  }

  /** "login_edit": the captured username, editable before saving. Like the name, not a secret. */
  function usernameField(prompt) {
    const input = el("input", { class: "input", type: "text", maxlength: "1024", autocomplete: "off", spellcheck: "false", "aria-label": "Username", placeholder: "No username" });
    input.value = prompt.username || "";
    saveOnEnter(input);
    card.usernameInput = input;
    // A full-width field under its label, like "Name": a long email address stays readable.
    return el("label", { class: "name" }, el("span", { class: "name-row" }, el("span", { text: "Username" })), input);
  }

  /**
   * An optional new password. Empty keeps the password the user typed on the page: the extension
   * holds that one only sealed, so the card can't show it. Text typed here replaces it, and the
   * background has Nuvori seal it before saving. guard.js keeps the keys typed here from the page's
   * listeners, as for the card's other fields; the field is cleared after Save and when the card closes.
   */
  function passwordField() {
    const input = el("input", { class: "input", type: "password", maxlength: "4096", autocomplete: "new-password", spellcheck: "false",
      "aria-label": "New password (optional)", placeholder: "Keep the password you typed", "data-1p-ignore": "true", "data-lpignore": "true" });
    saveOnEnter(input);
    const reveal = el("button", { class: "link reveal", type: "button", text: "Show", "aria-pressed": "false", onclick: (event) => {
      if (!card.surface.canActivate(event, reveal)) return;
      const shown = input.type === "password";
      input.type = shown ? "text" : "password";
      reveal.textContent = shown ? "Hide" : "Show";
      reveal.setAttribute("aria-pressed", String(shown));
      card.surface.resetActivation(); // Save still needs its own click.
    } });
    card.passwordInput = input;
    return el("div", { class: "name" }, el("span", { class: "name-row" }, el("span", { text: "Password" }), reveal), input);
  }

  function renderCard(note) {
    const prompt = card.prompt;
    const nodes = [];
    card.nameInput = null;
    card.usernameInput = null;
    if (card.passwordInput) card.passwordInput.value = "";
    card.passwordInput = null;
    card.accountInput = null;
    card.choice = null;
    card.updateButton = null;
    if (prompt.kind === "save_card" || prompt.kind === "save_profile") {
      const isCard = prompt.kind === "save_card";
      // "profile_merge": new values for a saved address: Update it, or Save as new.
      const updating = !isCard && typeof prompt.updateTitle === "string";
      nodes.push(el("h2", { text: isCard ? "Save this card to Nuvori?" : updating ? `Update ${prompt.updateTitle}?` : "Save this address to Nuvori?" }));
      if (prompt.canTitle && !updating) nodes.push(nameField(prompt));
      const rows = (Array.isArray(prompt.summary) ? prompt.summary : []).slice(0, 5);
      if (rows.length) nodes.push(el("dl", { class: "fields" }, ...rows.map(([label, value]) => el("div", {}, el("dt", { text: String(label) }), el("dd", { text: String(value) })))));
      if (isCard) nodes.push(el("p", { class: "desc", text: "The security code is never saved from a page." }));
      if (prompt.locked) nodes.push(stateBox("warning", "Nuvori is locked. Save opens its unlock window."));
      nodes.push(el("div", { class: "actions" }, ...(updating ? [cardButton("Update", "update", "primary"), cardButton("Save as new", "save")]
        : [cardButton("Save", "save", "primary")]), cardButton("Not now", "dismiss"), cardButton("Never for this site", "never", "quiet")));
    } else if (prompt.kind === "save") {
      nodes.push(el("h2", { text: `Save login for ${prompt.host}?` }));
      if (prompt.canTitle) nodes.push(nameField(prompt));
      if (prompt.canEditUsername) nodes.push(usernameField(prompt));
      const fixed = [];
      if (!prompt.canEditUsername) fixed.push(el("div", {}, el("dt", { text: "Username" }), el("dd", { text: prompt.username || "No username" })));
      if (!prompt.canEditPassword) fixed.push(el("div", {}, el("dt", { text: "Password" }), el("dd", { text: "••••••••" })));
      if (fixed.length) nodes.push(el("dl", { class: "fields" }, ...fixed));
      if (prompt.canEditPassword) nodes.push(passwordField());
      if (prompt.locked) nodes.push(stateBox("warning", "Nuvori is locked. Saving finishes after you unlock it on Windows."));
      nodes.push(el("div", { class: "actions" }, cardButton("Save", "save", "primary"), cardButton("Not now", "dismiss"), cardButton("Never for this site", "never", "quiet")));
    } else if (prompt.kind === "signin") {
      // "sign_in_methods": the provider and the account the provider's page showed, editable. Not a secret.
      const name = prompt.providerName || prompt.provider;
      nodes.push(el("div", { class: "signin-title" }, SIGNINS ? signInMark(prompt.provider, 24, { badge: true }) : null,
        el("h2", { text: `Remember that you use ${name} on ${prompt.host}?` })));
      nodes.push(el("p", { class: "desc", text: "Nuvori reminds you which sign-in button and account you used next time." }));
      // A normal full-width field under its label, like "Name" in the save prompt: the text starts at the left.
      const input = el("input", { class: "input", type: "text", maxlength: "256", autocomplete: "off", spellcheck: "false", "aria-label": `Account you used with ${name}`, placeholder: "Not known" });
      input.value = prompt.account || "";
      on(input, "keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (!card.busy && card.surface.canActivate(event, input)) void decide("save");
      });
      card.accountInput = input;
      nodes.push(el("label", { class: "name" }, el("span", { class: "name-row" }, el("span", { text: "Account" })), input));
      if (prompt.locked) nodes.push(stateBox("warning", "Nuvori is locked. Save opens its unlock window."));
      nodes.push(el("div", { class: "actions" }, cardButton("Save", "save", "primary"), cardButton("Not now", "dismiss"), cardButton("Never for this site", "never", "quiet")));
    } else if (prompt.kind === "update") {
      const choices = Array.isArray(prompt.choices) ? prompt.choices : [];
      const many = choices.length > 1;
      const who = prompt.username || "No username";
      const elsewhere = !many && choices[0]?.related === true && choices[0].site ? choices[0].site : "";
      nodes.push(el("h2", { text: many ? `Update a password on ${prompt.host}?` : `Update password for ${who}?` }),
        el("p", { class: "desc", text: many ? "Choose which saved account to update."
          : elsewhere ? `This account is saved for ${elsewhere} with a different password.`
          : `A different password is saved for this account on ${prompt.host}.` }));
      if (many) nodes.push(choiceList(prompt));
      if (prompt.keepsHistory === true) nodes.push(el("p", { class: "desc", text: "Nuvori keeps the old password under Previous passwords on this PC." }));
      const update = cardButton("Update", "update", "primary");
      if (many) update.setAttribute("aria-disabled", "true");
      card.updateButton = update;
      // Only accounts saved for other pages of this site matched, so this may be another account.
      nodes.push(el("div", { class: "actions" }, update, prompt.canSaveNew === true ? cardButton("Save as new", "save") : null, cardButton("Not now", "dismiss")));
    } else {
      nodes.push(el("h2", { text: `A different password is saved for ${prompt.host}` }),
        el("p", { class: "desc", text: "Open Nuvori to choose which account to update." }));
      nodes.push(el("div", { class: "actions" }, cardButton("Review in Nuvori", "open", "primary"), cardButton("Not now", "dismiss")));
    }
    if (note) nodes.splice(1, 0, stateBox("info", note));
    card.body.replaceChildren(...nodes);
  }

  function stateBox(tone, text) {
    return el("div", { class: "state", "data-tone": tone, role: "status" }, icon(TONE_ICON[tone], tone === "progress" ? "spin" : ""), el("div", { text }));
  }

  function showCard(prompt, nextTheme) {
    if (!prompt || typeof prompt.id !== "string") return;
    if (["light", "dark", "system"].includes(nextTheme)) theme = nextTheme;
    ensureCard();
    clearTimeout(card.hideTimer);
    card.reminder = false;
    card.prompt = prompt;
    card.busy = false;
    card.surface.setTheme(theme);
    renderCard();
    card.surface.show();
    card.surface.resetActivation();
    card.surface.say(`Nuvori: ${String(card.body.querySelectorAll?.("h2")?.[0]?.textContent || card.body.textContent || "").trim()}`);
  }

  function hideCard() {
    card.reminder = false;
    clearTimeout(card.hideTimer);
    card.prompt = null;
    if (card.passwordInput) card.passwordInput.value = ""; // A typed password never lingers in the page.
    card.passwordInput = null;
    card.surface?.hide();
  }

  /** A brief card that carries no decision, e.g. "Already saved". `sticky` keeps it until replaced. Returns what it shows. */
  function notice(tone, text, nextTheme, { sticky = false } = {}) {
    if (["light", "dark", "system"].includes(nextTheme)) theme = nextTheme;
    if (card.prompt) return null; // Never replace an open save or update prompt.
    ensureCard();
    card.busy = false;
    card.surface.setTheme(theme);
    const box = stateBox(tone, text);
    card.body.replaceChildren(box);
    card.surface.show();
    card.surface.say(`Nuvori: ${text}`);
    clearTimeout(card.hideTimer);
    if (!sticky) card.hideTimer = setTimeout(hideCard, FEEDBACK_MS);
    return box;
  }

  function feedback(tone, text, delay = FEEDBACK_MS) {
    card.body.replaceChildren(stateBox(tone, text));
    clearTimeout(card.hideTimer);
    card.hideTimer = setTimeout(hideCard, delay);
  }

  async function decide(decision) {
    const prompt = card.prompt;
    if (!prompt) return;
    const message = { action: "inline_approve", id: prompt.id, decision };
    if (decision === "save" && prompt.canTitle && card.nameInput) message.title = String(card.nameInput.value || "").slice(0, 256);
    if (decision === "save" && prompt.canEditUsername && card.usernameInput) message.username = String(card.usernameInput.value || "").slice(0, 1024);
    if (decision === "save" && prompt.canEditPassword && card.passwordInput?.value) message.password = String(card.passwordInput.value).slice(0, 4096);
    if (decision === "save" && prompt.kind === "signin" && card.accountInput) message.account = String(card.accountInput.value || "").slice(0, 256);
    if (decision === "update" && prompt.choices?.length > 1) {
      if (!card.choice) return; // Pick an account first.
      message.credentialId = card.choice;
    }
    card.busy = true;
    for (const button of card.body.querySelectorAll?.("button") || []) button.setAttribute("aria-disabled", "true");
    const result = await send(message);
    if (message.password && card.passwordInput) card.passwordInput.value = "";
    card.busy = false;
    if (card.prompt !== prompt) return;
    switch (result?.status) {
      case "saved": return feedback("success", "Saved ✓");
      case "updated": return feedback("success", "Updated ✓");
      case "queued": return feedback("warning", "Saved for later. Unlock Nuvori on Windows to finish.", 5000);
      case "dismissed": return hideCard();
      case "never": return feedback("neutral", `Nuvori won't offer to save logins on ${prompt.host}.`);
      case "remembered": return feedback("success", "Remembered ✓ Nuvori reminds you next time.");
      case "never_signin": return feedback("neutral", `Nuvori won't ask about sign-ins on ${prompt.host}.`);
      case "review":
        if (result.prompt) {
          card.prompt = result.prompt;
          renderCard(result.message);
          card.surface.resetActivation(); // New buttons must not take a double-click.
          return;
        }
        return feedback("error", result.message || "Open Nuvori to review this login.", 5000);
      case "queued_update": return feedback("warning", "Saved for later. Unlock Nuvori on Windows, then finish the update in the extension.", 5000);
      case "locked_details":
        renderCard(result.message);
        card.surface.resetActivation();
        return;
      case "choose":
        renderCard(result.message);
        card.surface.resetActivation();
        return;
      case "offline": return feedback("error", "Can't reach Nuvori. Open the extension to finish.", 5000);
      default: return feedback("error", result?.message || "Something went wrong. Open Nuvori to review.", 5000);
    }
  }

  // ---------------------------------------------------------------------------
  // Capturing a submitted login (trusted submits only; never stores a password here)

  let lastCapture = "";
  let capturing = false;
  // Pages can submit forms from script with isTrusted === true (form.requestSubmit()), so a
  // capture also needs live user activation, and each activation allows one capture at most.
  let activation = 0;
  let consumedActivation = -1;
  for (const type of ["keydown", "mousedown", "pointerdown", "pointerup", "touchend"]) {
    listen(doc, type, (event) => { if (event.isTrusted) activation++; }, true);
  }
  function takeActivation() {
    if (navigator.userActivation?.isActive !== true || activation === consumedActivation) return false;
    consumedActivation = activation;
    return true;
  }

  let lastDetails = "";

  /** A card or address the user just submitted ("save_details"). Never a security code. */
  async function captureDetails(controls) {
    const options = { labelOf, live: seenField };
    const cardFields = F.pickCardCapture(controls, options);
    const profile = cardFields ? null : F.pickProfileCapture(controls, options);
    if (!cardFields && !profile) return;
    const key = cardFields ? `card:${cardFields.number}` : `profile:${JSON.stringify(profile)}`;
    if (key === lastDetails || !takeActivation()) return;
    lastDetails = key;
    capturing = true;
    try {
      const result = await send(cardFields ? { action: "capture_details", kind: "card", card: { ...cardFields } } : { action: "capture_details", kind: "profile", profile });
      if (cardFields) cardFields.number = "";
      if (result?.status === "review" && result.prompt) showCard(result.prompt, result.theme);
      else if (result?.status === "already_saved") notice("success", "Already saved in Nuvori.", result.theme);
      else if (result?.status === "error" || result?.status === "offline") lastDetails = "";
    } finally {
      capturing = false;
    }
  }

  // Inputs the page showed as password fields. A "show password" button turns one into a text
  // field; it is still the password when the form is sent. Only references, never values.
  const wasPassword = new WeakSet();
  const secret = (input) => wasPassword.has(input);
  function notePasswords(node) {
    if (!node) return;
    for (const input of inputsIn(rootOf(node))) if (String(input.type).toLowerCase() === "password") wasPassword.add(input);
  }
  const hasSecret = (inputs) => inputs.some((input) => (F.isPasswordField(input) || secret(input)) && input.value);
  // Before a "show password" click (or the key that presses it) changes the field's type.
  for (const type of ["pointerdown", "focusin"]) {
    listen(doc, type, (event) => { if (event.isTrusted) notePasswords(eventTarget(event)); }, true);
  }

  /**
   * What a click on `button` means for a capture (F.buttonIntent): "submit", "toggle" or null.
   * `formless`: outside a <form> a submit button sends nothing, so only its words count (a bare
   * icon button, such as help, copy or show, is not a sign-in).
   */
  function intentOf(button, { formless = false } = {}) {
    const tag = formless ? "" : tagOf(button);
    return F.buttonIntent({ tag, type: tag === "BUTTON" || tag === "INPUT" ? String(button.type || "") : "",
      text: String(button.textContent || button.value || "").slice(0, 120),
      label: DOM.getAttribute.call(button, "aria-label") || DOM.getAttribute.call(button, "title") || "",
      pressed: DOM.getAttribute.call(button, "aria-pressed") });
  }

  /** The button (or role="button" element) a click landed on, or null. */
  function clickedButton(event) {
    return event.composedPath().find((node) => node instanceof Element && (tagOf(node) === "BUTTON" ||
      DOM.getAttribute.call(node, "role") === "button" ||
      (tagOf(node) === "INPUT" && ["submit", "button", "image"].includes(String(node.type).toLowerCase())))) || null;
  }

  const formOf = (node) => node.form || node.closest?.("form") || null;

  /**
   * A click inside a <form> that does not send it: a sign-in button of type="button", or a submit
   * button whose click the page cancels. Both then sign in from script. A real submit fires
   * "submit" (captured there); a repeat of the same login is skipped by the capture key.
   */
  function captureFormClick(event, button, form) {
    if (intentOf(button) !== "submit") return;
    const type = String(button.type || "").toLowerCase();
    const sends = (tagOf(button) === "BUTTON" && (type === "submit" || type === "")) ||
      (tagOf(button) === "INPUT" && (type === "submit" || type === "image"));
    if (!sends) {
      rememberStep(inputsIn(form));
      if (hasSecret(inputsIn(form))) void capture(inputsIn(form));
      return;
    }
    // After the page's own handlers: a cancelled click never reaches "submit".
    setTimeout(() => { if (event.defaultPrevented && hasSecret(inputsIn(form))) void capture(inputsIn(form)); }, 0);
  }

  /**
   * Enter in a field of a <form>. The browser sends the form only when it has a submit button or
   * one text field, and pages often cancel that and sign in from script. After the key's own work,
   * capture the login unless the form is still invalid. When "submit" fired, it captured already.
   */
  function captureFormEnter(target) {
    const form = target.form;
    if (!form) return;
    // An account-first step: remember the name for the next page, as a submit would.
    if (!hasSecret(inputsIn(form))) { rememberStep(inputsIn(form)); return; }
    setTimeout(() => {
      try { if (DOM.matches.call(form, ":invalid")) return; } catch { /* old engines */ }
      void capture(inputsIn(form));
    }, 0);
  }

  async function capture(inputs, controls) {
    if (capturing) return;
    notePasswords(inputs[0]);
    const login = F.pickCaptureFields(inputs, seenField, { allowPasswordOnly: true, secret, labelOf });
    if (!login) {
      if (controls) await captureDetails(controls);
      return;
    }
    const key = `${login.username}\u0000${login.password}`;
    if (key === lastCapture || !takeActivation()) return;
    lastCapture = key;
    capturing = true;
    // The sign-in form's password boxes, filled in when it was sent.
    const sent = inputs.filter((input) => (F.isPasswordField(input) || secret(input)) && input.value);
    try {
      const result = await send({ action: "capture_submitted_login", username: login.username, password: login.password, kind: login.kind, titleHint: siteName() });
      login.password = "";
      if (result?.status === "review" && result.prompt?.kind === "update" && login.kind === "login") showUpdateAfterSignIn(result.prompt, result.theme, sent);
      else if (result?.status === "review" && result.prompt) showCard(result.prompt, result.theme);
      // The same kind of brief card a dismissed prompt leaves, so "already saved" is not silent.
      else if (result?.status === "already_saved") notice("success", "Already saved in Nuvori.", result.theme);
      else if (result?.status === "error" || result?.status === "offline") lastCapture = "";
    } finally {
      capturing = false;
    }
  }

  /**
   * Update replaces a saved password, so its card waits until the sign-in went through: the
   * submitted password box has gone or been hidden (the page moved on). A sign-in form still
   * showing after a few seconds usually means a wrong password, and Update would save the typo
   * over the good one. Then no card shows here; the background keeps the prompt for the next page.
   */
  const UPDATE_CHECK_MS = 300;
  const UPDATE_WAIT_MS = 5000;
  function showUpdateAfterSignIn(prompt, nextTheme, sent, waited = 0) {
    if (card.prompt) return;
    const gone = !sent.length || sent.every((input) => !input.isConnected || !seenField(input));
    if (gone) { showCard(prompt, nextTheme); return; }
    if (waited >= UPDATE_WAIT_MS) return;
    setTimeout(() => showUpdateAfterSignIn(prompt, nextTheme, sent, waited + UPDATE_CHECK_MS), UPDATE_CHECK_MS);
  }

  /** A sign-in form (not sign-up or change password) with a visible password box on this page. */
  function signInFormShown() {
    return deepInputs().some((input) => {
      if (!F.isPasswordField(input) || !usable(input)) return false;
      const form = F.classifyForm(scopeInputs(input), { ...CLASSIFY, focused: input });
      return form?.kind === "login" && form.password === input;
    });
  }

  let lastStep = "";

  /**
   * An identifier-first page: tell the background which account name was entered, so the next
   * page lists that login and its code first, and a password page without an account field can
   * still be saved under the right name. Needs a real user gesture, like a capture.
   */
  function rememberStep(inputs) {
    const name = F.pickUsernameStep(inputs, seenField, { secret, labelOf });
    if (!name || name === lastStep || navigator.userActivation?.isActive !== true) return;
    lastStep = name;
    void send({ action: "remember_username", username: name });
  }

  /** A short default name for a new login: the site's declared name, or its host. */
  function siteName() {
    const meta = DOM.querySelector.call(doc, 'meta[property="og:site_name"], meta[name="application-name"]');
    const declared = String((meta && DOM.getAttribute.call(meta, "content")) || "").trim();
    return declared && declared.length <= 60 ? declared : location.host.replace(/^www\./, "");
  }

  function formlessInputs(node) {
    return inputsIn(rootOf(node)).filter((input) => !input.form);
  }

  // ---------------------------------------------------------------------------
  // Frames
  //
  // Which frame element holds a frame: the frame posts a one-time code to its parent window, and
  // the browser stamps the message with the window that sent it (event.source), which the parent
  // matches to one of its frame elements. A frame inside a frame passes the code on to its own
  // parent with the inner frame's offset. Page scripts can see the code, but they cannot make a
  // message come from another window, and the code only places the list on screen.

  const NONCE = /^[0-9a-f]{32}$/;
  const newNonce = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  /** The frame element of this document whose window sent `source`, or null. */
  const childFrame = (source) => source ? queryIn(doc, "iframe, frame").find((frame) => {
    try { return frame.contentWindow === source; } catch { return false; }
  }) || null : null;
  const announce = (nonce, dx = 0, dy = 0) => {
    try { window.parent.postMessage({ nuvoriFrame: nonce, dx, dy }, "*"); } catch { /* detached */ }
  };
  // nonce -> { element, dx, dy, at }: frames of this page that announced themselves (top page only).
  const announced = new Map();
  window.addEventListener?.("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.nuvoriFrame !== "string" || !NONCE.test(data.nuvoriFrame)) return;
    const element = childFrame(event.source);
    if (!element) return;
    const dx = Number.isFinite(data.dx) ? data.dx : 0;
    const dy = Number.isFinite(data.dy) ? data.dy : 0;
    if (IN_FRAME) {
      // Pass it up, with where that frame sits in this one.
      const box = element.getBoundingClientRect();
      announce(data.nuvoriFrame, dx + box.left + (element.clientLeft || 0), dy + box.top + (element.clientTop || 0));
      return;
    }
    announced.set(data.nuvoriFrame, { element, dx, dy, at: now() });
    while (announced.size > 32) announced.delete(announced.keys().next().value);
  });

  if (IN_FRAME) {
    let frameField = null;
    /** Tell the top page about a focused field here; it shows the list next to this frame. */
    const report = (target, { force = false } = {}) => {
      const rect = target.getBoundingClientRect();
      const nonce = newNonce();
      announce(nonce);
      const box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      const inputs = scopeInputs(target);
      const login = F.suggestionKind(target, inputs, CLASSIFY);
      if (login) {
        frameField = target;
        const pair = F.pairFields(target, inputs, CLASSIFY);
        // A password this frame would hold back (http: form, a text box; see fillTargets) is never
        // asked for. passwordWithheld alone: fillTargets' visibility check may scroll the page.
        const want = pair.password && !passwordWithheld(pair.password) ? "both" : "username";
        void send({ action: "frame_field", detail: "login", quiet: login === "username-step" && !force, force,
          want, rect: box, nonce });
        return true;
      }
      const detail = F.detailKind(target, controlsFor(target), DETAILS);
      if (!["card", "profile", "code"].includes(detail)) return false;
      frameField = target;
      void send({ action: "frame_field", detail, rect: box, nonce, ...(detail === "profile" ? { role: profileRoleOf(target) } : {}) });
      return true;
    };
    listen(doc, "focusin", (event) => {
      // Page script can dispatch a focusin of its own; only real focus changes (trusted) count.
      if (!event.isTrusted) return;
      const target = eventTarget(event);
      if (filling) return;
      // As on the top page: a filled field, or one with the site's own suggestions, doesn't open
      // the list by itself (a click on it while focused, or the Down key, still does).
      if (isInput(target) && usable(target) && opensOnFocus(target) && report(target)) return;
      // Focus moved on to something we offer nothing for: the top page closes this frame's list.
      if (frameField) { frameField = null; void send({ action: "frame_blur" }); }
    }, true);
    // A field focused before this script started (autofocus, common in sign-in frames) never sent
    // focusin, so the first click or Down key on it counts as focusing it.
    const adopt = (target, force = false) => {
      if (frameField || target !== deepActive() || !usable(target)) return false;
      return report(target, { force });
    };
    // Whether the last trusted press landed on the field that already had focus (see the top page).
    let pressedFocused = null;
    listen(doc, "pointerdown", (event) => {
      if (!event.isTrusted) return;
      const target = eventTarget(event);
      pressedFocused = isInput(target) && target === deepActive() ? target : null;
    }, true);
    // Clicking the focused field again, or the Down key, asks for the list again (also with no saved login).
    listen(doc, "click", (event) => {
      const target = eventTarget(event);
      const pressed = pressedFocused;
      pressedFocused = null;
      if (!event.isTrusted || filling || !isInput(target) || siteHasPopup(target)) return;
      if (target === frameField && usable(target)) report(target, { force: true });
      else if (pressed === target) adopt(target);
    }, true);
    listen(doc, "keydown", (event) => {
      const target = eventTarget(event);
      if (!event.isTrusted || !isInput(target)) return;
      if (event.key === "ArrowDown" && !event.altKey && siteListOpen(target)) {
        // The key moves through the site's own list: Nuvori's list for this frame closes.
        if (target === frameField) void send({ action: "frame_blur" });
        return;
      }
      if (target !== frameField) {
        if (event.key === "ArrowDown" && !event.altKey) adopt(target, true);
        return;
      }
      if (event.key === "ArrowDown" && !event.altKey && usable(target)) report(target, { force: true });
      else if (event.key === "Escape" || event.key === "Tab") void send({ action: "frame_blur" });
    }, true);
    // Typing in the field closes its list on the top page; the Down key asks for it again.
    listen(doc, "input", (event) => {
      if (!event.isTrusted || filling || !frameField || eventTarget(event) !== frameField) return;
      frameField = null;
      void send({ action: "frame_blur" });
    }, true);
    // Only the extension's background sends this; a page cannot message a content script.
    chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
      if (message?.target !== "nuvori-frame" || !["fill_item", "fill_login", "popup_login"].includes(message.action) || sender?.id !== chrome.runtime.id) return false;
      if (message.action === "popup_login") { sendResponse(popupLogin(message)); return false; }
      const field = frameField?.isConnected ? frameField : null;
      const before = fillCount;
      let filled = 0;
      filling = true;
      try {
        if (message.action === "fill_login") {
          // Only the focused sign-in form: its visible, hit-testable username and password fields.
          const targets = field ? fillTargets(field) : { username: null, password: null };
          if (targets.username && typeof message.username === "string" && message.username && put(targets.username, message.username)) filled++;
          if (targets.password && typeof message.password === "string" && message.password && put(targets.password, message.password)) filled++;
          (targets.password || targets.username)?.focus?.({ preventScroll: true });
        } else {
          const controls = field ? controlsFor(field) : controlsIn(doc);
          fillOrigin = field;
          try {
            if (message.kind === "card" && message.card) fillCardInto(controls, { ...message.card, hasCode: false });
            else if (message.kind === "profile" && message.profile) fillProfileInto(controls, message.profile, field ? () => (field.isConnected ? controlsFor(field) : []) : undefined);
            else if (message.kind === "code" && message.code && field) fillCode(field, message.code);
          } finally { fillOrigin = null; }
          if (field?.isConnected && message.kind !== "code") field.focus?.({ preventScroll: true });
          filled = fillCount - before;
        }
      } finally {
        filling = false;
        for (const key of Object.keys(message)) message[key] = undefined;
      }
      sendResponse({ status: "ok", filled });
      return false;
    });
    // A login submitted here is saved for this frame's site; the save card shows on the top page.
    listen(doc, "submit", (event) => {
      if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
      rememberStep(inputsIn(event.target));
      void capture(inputsIn(event.target));
    }, true);
    listen(doc, "click", (event) => {
      if (!event.isTrusted) return;
      const button = clickedButton(event);
      if (!button) return;
      const form = formOf(button);
      if (form) { captureFormClick(event, button, form); return; }
      const intent = intentOf(button, { formless: true });
      if (intent === "toggle") return;
      const inputs = formlessInputs(button);
      rememberStep(inputs);
      if (intent === "submit" && hasSecret(inputs)) void capture(inputs);
    }, true);
    listen(doc, "keydown", (event) => {
      if (!event.isTrusted || event.key !== "Enter") return;
      const target = eventTarget(event);
      if (!isInput(target)) return;
      if (target.form) { captureFormEnter(target); return; }
      if ((F.isPasswordField(target) || secret(target)) && target.value) void capture(formlessInputs(target));
      else rememberStep(formlessInputs(target));
    }, true);
    return;
  }

  // The top page shows the list for a field a frame reported, next to that frame, and the save
  // card for a login submitted in a frame. Only the extension's background sends these.
  chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
    if (message?.target !== "nuvori-top" || sender?.id !== chrome.runtime.id) return false;
    if (message.action === "show_prompt") {
      if (message.prompt && !card.prompt) showCard(message.prompt, message.theme);
      sendResponse({ status: "ok" });
      return false;
    }
    if (message.action === "signin_point") {
      sendResponse({ status: typeof message.provider === "string" && pointTo(message.provider) ? "ok" : "missing" });
      return false;
    }
    if (message.action === "signin_watch") {
      storageMark = storageKeyNames();
      sendResponse({ status: "ok" });
      return false;
    }
    if (message.action === "signin_changed") {
      sendResponse({ status: "ok", changed: storageChanged() });
      return false;
    }
    if (message.action === "show_notice") {
      notice("success", "Already saved in Nuvori.", message.theme);
      sendResponse({ status: "ok" });
      return false;
    }
    if (message.action === "popup_forms") {
      const { card: cardParts, profile } = F.detailFields(controlsIn(doc).filter(usable), DETAILS);
      sendResponse({ card: cardParts.number.length > 0, profile: Object.keys(profile).length >= 2 });
      return false;
    }
    if (message.action === "popup_fill") {
      sendResponse(popupFill(message));
      return false;
    }
    if (message.action === "popup_login") {
      sendResponse(popupLogin(message));
      return false;
    }
    if (message.action === "frame_blur") {
      if (dropdown.open && dropdown.frameTarget?.frameId === message.frameId && !dropdown.search) closeDropdown();
      sendResponse({ status: "ok" });
      return false;
    }
    if (message.action !== "frame_field") return false;
    void showForFrame(message).then(sendResponse, () => sendResponse({ status: "none" }));
    return true;
  });

  /**
   * A card or address chosen in the toolbar popup: fill the form the user is working in (the
   * focused field's form, else the page's one form of that kind). Returns how many fields filled.
   */
  function popupFill(message) {
    const kind = message.kind;
    const data = kind === "card" ? message.card : kind === "profile" ? message.profile : null;
    if (!data || typeof data !== "object") return { status: "error" };
    const wanted = (field) => field?.isConnected && usable(field) && F.detailKind(field, controlsFor(field), DETAILS) === kind;
    let field = [focusedField, deepActive()].find(wanted) || null;
    if (!field) {
      const { card: cardParts, profile } = F.detailFields(controlsIn(doc).filter(usable), DETAILS);
      const candidates = kind === "card" ? cardParts.number : Object.values(profile);
      field = candidates.find(wanted) || null;
    }
    if (!field) return { status: "none", filled: 0 };
    const before = fillCount;
    let codeField = null;
    filling = true;
    try {
      if (kind === "card") codeField = fillCard(field, { ...data });
      else fillProfile(field, { ...data });
    } finally {
      filling = false;
      for (const key of Object.keys(data)) data[key] = undefined;
    }
    const filled = fillCount - before;
    if (codeField && filled) void fillCardCode(message.id, codeField);
    // `found`: the form was there, and `filled` 0 means every field already held something.
    return { status: "ok", filled, found: true, codeAsked: Boolean(codeField && filled) };
  }

  /**
   * A login chosen in the toolbar popup, filled the way the in-page list fills one: the focused
   * sign-in form, else the page's one visible password field's form, through fillTargets and
   * setValue. Only for the origin the popup checked.
   */
  function popupLogin(message) {
    const username = typeof message.username === "string" ? message.username : "";
    let password = typeof message.password === "string" ? message.password : "";
    message.password = undefined;
    try {
      if (message.origin !== ownOrigin) return { status: "error", wrongOrigin: true };
      const login = (input) => input?.isConnected && isInput(input) && usable(input) && Boolean(F.suggestionKind(input, scopeInputs(input), CLASSIFY));
      let field = [focusedField, deepActive()].find(login) || null;
      if (!field) {
        const passwords = deepInputs().filter((input) => String(input.type).toLowerCase() === "password" && fillable(input));
        if (passwords.length > 1) return { status: "none", multiplePasswordFields: true };
        field = passwords[0] || null;
      }
      if (!field) return { status: "none" };
      const targets = fillTargets(field);
      let filled = 0;
      filling = true;
      try {
        if (targets.username && username && put(targets.username, username)) filled++;
        if (targets.password && password && put(targets.password, password)) filled++;
        (targets.password || targets.username)?.focus?.({ preventScroll: true });
        dismissedField = deepActive();
      } finally {
        filling = false;
      }
      return filled ? { status: "ok", filled, ...(targets.withheld ? { withheld: targets.withheld } : {}) }
        : { status: "none", ...(targets.withheld ? { withheld: targets.withheld } : {}) };
    } finally {
      password = "";
    }
  }

  /** The frame's announcement may arrive just after the background's message: wait for it briefly. */
  async function announcedFrame(nonce) {
    for (let waited = 0; waited <= 1000; waited += 50) {
      const entry = typeof nonce === "string" ? announced.get(nonce) : undefined;
      if (entry) { announced.delete(nonce); return entry; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }

  /**
   * The field's box as the frame reported it, in the frame element's content box: kept inside
   * that box, so a frame can't place Nuvori's list somewhere else on this page (over the page's own
   * sign-in form). Null when the field's middle is outside the frame (or the box is not a box).
   */
  function frameRect(element, reported, offset) {
    const numbers = reported && ["left", "top", "width", "height"].every((key) => Number.isFinite(reported[key]));
    if (!numbers || reported.width < 0 || reported.height < 0) return null;
    const left = reported.left + offset.dx;
    const top = reported.top + offset.dy;
    const box = element.getBoundingClientRect();
    const width = element.clientWidth || box.width || 0;
    const height = element.clientHeight || box.height || 0;
    const x = left + reported.width / 2;
    const y = top + reported.height / 2;
    if (!(x >= 0 && x <= width && y >= 0 && y <= height)) return null;
    const clampedLeft = Math.max(0, left);
    const clampedTop = Math.max(0, top);
    return { left: clampedLeft, top: clampedTop, width: Math.min(left + reported.width, width) - clampedLeft, height: Math.min(top + reported.height, height) - clampedTop };
  }

  async function showForFrame(message) {
    const found = await announcedFrame(message.nonce);
    const element = found?.element;
    if (!element?.isConnected) return { status: "not_found" };
    if (!usable(element) || suggestionsOff) return { status: "none" };
    const rect = frameRect(element, message.rect, found);
    if (!rect) return { status: "none" };
    const target = { frameId: message.frameId, element, rect, host: typeof message.host === "string" ? message.host.slice(0, 253) : "" };
    if (message.detail === "login") {
      // Already showing this frame's list: keep it (and a search the user started).
      if (dropdown.open && dropdown.frameTarget?.frameId === message.frameId && dropdown.kind === "login" && !message.force) {
        dropdown.frameTarget = target;
      } else void openFrameLogins(element, target, { quiet: message.quiet === true, force: message.force === true });
    } else {
      dropdown.kind = message.detail;
      void openItems(element, message.detail, { force: true, frame: target, role: typeof message.role === "string" ? message.role : undefined });
    }
    return { status: "ok" };
  }

  // ---------------------------------------------------------------------------
  // Page listeners

  listen(doc, "focusin", (event) => {
    // Page script can dispatch a focusin of its own to choose where the list opens and when it
    // redraws; only real focus changes (trusted, also from a script's focus()) count.
    if (!event.isTrusted) return;
    const target = eventTarget(event);
    if (dropdown.surface?.contains(target) || card.surface?.contains(target)) return;
    // Where Esc on the save card sends focus back to.
    card.returnFocus = target instanceof Element && target !== DOM.body.call(doc) ? target : null;
    focusedField = isInput(target) ? target : null;
    clearTimeout(dropdown.blurTimer);
    if (!focusedField || filling) return;
    if (dropdown.open && dropdown.field === focusedField) return;
    if (dismissedField === focusedField) return;
    dismissedField = null;
    if (dropdown.open) closeDropdown();
    if (!opensOnFocus(focusedField)) return;
    void openFor(focusedField);
  }, true);

  listen(doc, "focusout", (event) => {
    const target = eventTarget(event);
    if (target !== focusedField) return;
    focusedField = null;
    clearTimeout(dropdown.blurTimer);
    dropdown.blurTimer = setTimeout(() => {
      const active = deepActive();
      if (active && (active === dropdown.field || dropdown.surface?.contains(active))) return;
      dismissedField = null;
      closeDropdown();
    }, BLUR_CLOSE_MS);
  }, true);

  // The field the last trusted press landed on, if it already had focus then: the click that
  // gives a filled field focus doesn't open the list, a click on the focused field does.
  let pressedFocused = null;
  listen(doc, "pointerdown", (event) => {
    const path = event.composedPath();
    if (event.isTrusted) pressedFocused = isInput(path[0]) && path[0] === focusedField ? path[0] : null;
    if (!dropdown.open) return;
    if (path.includes(dropdown.surface.host) || path[0] === dropdown.field) return;
    closeDropdown();
  }, true);

  listen(doc, "click", (event) => {
    if (!event.isTrusted) return;
    const target = eventTarget(event);
    const pressed = pressedFocused;
    pressedFocused = null;
    // Clicking a focused field reopens the list after Esc or a fill, and opens it on a field that
    // already had a value. A field with the site's own suggestions opens it only with the Down key.
    if (isInput(target) && target === focusedField && !dropdown.open && !siteHasPopup(target) &&
      (dismissedField === target || (pressed === target && String(target.value ?? "") !== ""))) {
      dismissedField = null;
      void openFor(target, { force: true });
      return;
    }
    // Sign-in buttons outside a <form> (single-page apps) never fire "submit", nor do script
    // buttons inside one.
    const button = clickedButton(event);
    if (!button) return;
    const form = formOf(button);
    if (form) { captureFormClick(event, button, form); return; }
    const intent = intentOf(button, { formless: true });
    if (intent === "toggle") return;
    const inputs = formlessInputs(button);
    rememberStep(inputs);
    // Only a button that says it signs in: an icon (help, copy, show) is not a submit here.
    if (hasSecret(inputs)) { if (intent === "submit") void capture(inputs); }
    // Single-page checkouts: a Pay / Save / Continue button outside a form.
    else if (/pay|place\s*order|save|continue|submit|confirm|proceed|checkout|next|add/i.test(String(button.textContent || button.value || "").slice(0, 80))) {
      void captureDetails(controlsIn(rootOf(button)).filter((control) => !control.form));
    }
  }, true);

  listen(doc, "keydown", (event) => {
    if (!event.isTrusted) return;
    const target = eventTarget(event);
    if (dropdown.open && target === dropdown.field) {
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && siteFirst(target)) {
        // The site's own list is open under the field: the arrow keys are for it.
        closeDropdown();
        return;
      }
      if (event.key === "ArrowDown") {
        // Into the rows, or with no rows (locked, offline) onto the first button.
        const first = dropdown.options.length ? null : panelStops()[0];
        if (dropdown.options.length || first) {
          event.preventDefault(); event.stopPropagation();
          if (first) first.focus({ preventScroll: true });
          else highlight(0, true);
        }
      } else if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        dismissedField = target;
        closeDropdown();
      } else if (event.key === "Tab") {
        closeDropdown();
      } else if (event.key === "Enter") {
        // The user is sending the form: close the list and let the page have Enter, so a
        // formless sign-in is still captured below.
        closeDropdown();
      }
      if (event.key !== "Enter") return;
    }
    if (event.key === "ArrowDown" && isInput(target) && target === focusedField && !dropdown.open && !event.altKey) {
      if (siteListOpen(target)) return; // The key moves through the site's own list.
      dismissedField = null;
      void openFor(target, { force: true });
      return;
    }
    if (event.key === "Enter" && isInput(target) && target.form) captureFormEnter(target);
    else if (event.key === "Enter" && isInput(target)) {
      if ((F.isPasswordField(target) || secret(target)) && target.value) void capture(formlessInputs(target));
      else rememberStep(formlessInputs(target));
    }
  }, true);

  // Typing in the field closes the list (and drops an answer still on its way): its rows would
  // cover the next field while the user types another account. The Down key opens it again.
  listen(doc, "input", (event) => {
    if (!event.isTrusted || filling) return;
    if (eventTarget(event) === dropdown.field && !dropdown.frameTarget) closeDropdown();
  }, true);

  listen(doc, "submit", (event) => {
    if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
    rememberStep(inputsIn(event.target));
    void capture(inputsIn(event.target), controlsIn(event.target));
  }, true);

  window.addEventListener?.("resize", () => position(), { passive: true });
  window.addEventListener?.("scroll", () => { position(); closeIfScrolledAway(); }, { passive: true, capture: true });

  // A page that opens with a login field already focused still gets suggestions.
  const initial = deepActive();
  if (isInput(initial)) { focusedField = initial; if (opensOnFocus(initial)) void openFor(initial); }

  // Pages usually navigate after a sign-in; the background keeps the prompt for this tab and site.
  setTimeout(() => void offerReminder().catch(() => {}), 1200);

  void send({ action: "inline_pending" }).then((result) => {
    // An Update prompt from the previous page, and this page shows a sign-in form again: most
    // likely the password was wrong ("Incorrect password"), so don't offer to save it over the good one.
    if (result?.status === "ok" && result.prompt?.kind === "update" && signInFormShown()) return;
    if (result?.status === "ok" && result.prompt && !card.prompt) showCard(result.prompt, result.theme);
    // The login just submitted on the previous page is already in Nuvori.
    else if (result?.status === "notice" && typeof result.text === "string") notice("success", result.text.slice(0, 120), result.theme);
  });
})();
