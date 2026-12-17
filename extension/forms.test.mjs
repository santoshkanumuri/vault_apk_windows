// Regression corpus: field detection on real-shaped forms (extension/fixtures/forms).
//
// Each fixtures/forms/<name>.html has a sidecar <name>.expected.json that gives, for a CSS
// selector, the role a field must get (USERNAME, PASSWORD, NEW_PASSWORD, code, card.<part>, an
// address part) or null for a field Nuvori must leave alone. The pages hold field structure only
// (no scripts, no styles but the ones that hide a field) and dummy values.
//
// The test loads each page into jsdom with fields.js and profiles.js, plus the content script's
// own labelOf / captionBefore / controlsFor / dialogOf / deepInputs / scopeInputs, copied out of
// suggestions.js at run time so it follows that file. For every field it does what the content
// script does on focus and works out what any fill of the same form would type into it. jsdom has
// no layout: visibility is read from styles and the hit test is skipped.
//
// jsdom is not a dependency of this repo. The test runs when it can be loaded: set NUVORI_JSDOM to
// its folder (for example /path/to/node_modules/jsdom), or install it where Node finds it. Without
// it the test is skipped. NUVORI_FORMS_VERBOSE=1 prints every field.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const HERE = new URL("./", import.meta.url);
const FORMS = new URL("./fixtures/forms/", import.meta.url);

function loadJsdom() {
  const require = createRequire(import.meta.url);
  for (const spec of [process.env.NUVORI_JSDOM, "jsdom"].filter(Boolean)) {
    try { return require(spec).JSDOM; } catch { /* try the next */ }
  }
  return null;
}
const JSDOM = loadJsdom();
const SKIP = JSDOM ? false : "jsdom not found (set NUVORI_JSDOM to its folder to run the form corpus)";

// The corpus must stay at least this good, and these fields must be read exactly as their sidecar says.
const MIN_PASS_RATE = 0.88;

// Every field of these pages must pass (sign-ins, identifier steps, codes, cards, addresses, honeypots).
const WHOLE_PAGES = [
  "amazon-cvf-email-code", "amazon-otp", "amazon-signin-email", "amazon-signin-password", "amazon-us-address", "apple-signin",
  "bank-customer-number-pin", "bofa-login", "booking-com-search", "canada-address", "car-rental-search", "card-label-only",
  "change-password-new-confirm", "contact-form", "facebook-login", "formless-signin-and-register", "giftcard-beside-card",
  "github-2fa", "github-change-password", "github-login", "github-signup", "google-signin-identifier", "google-signin-password",
  "honeypot-login", "india-address", "linkedin-login", "login-dialog-over-search", "mailchimp-newsletter-footer",
  "microsoft-login-identifier", "microsoft-login-password", "microsoft-otc", "netflix-login", "order-tracking", "otp-six-boxes",
  "otp-sms-plain", "paypal-signin-split", "phone-country-select", "places-autocomplete-address", "rails-address-form",
  "rails-devise-signup", "reddit-login-shadow", "shadow-login-split-roots", "shopify-dawn-header-footer", "spa-div-login",
  "split-card-4x4", "store-locator-search", "uk-address-postcode-lookup", "wellsfargo-login", "wikipedia-login",
  "woocommerce-classic-checkout", "wordpress-login", "wordpress-resetpass", "workspace-login",
];
// Single fields of pages that still have known misses elsewhere.
const MUST_PASS = [
  ["germany-address", "#vorname"], ["germany-address", "#nachname"], ["germany-address", "#strasse"], ["germany-address", "#plz"],
  ["germany-address", "#ort"], ["germany-address", "#land"], ["germany-address", "#adresszusatz"],
  ["brazil-address", "#cep"], ["brazil-address", "#cidade"], ["brazil-address", "#endereco"], ["brazil-address", "#complemento"],
  ["magento-luma-checkout", "#X1STR2"], ["magento-luma-checkout", "#P0STC0"],
  ["signup-dob-then-card-plain", "select[name=year]"], ["signup-dob-then-card-plain", "select[name=month]"],
  ["signup-dob-then-card-plain", "#ccnum"], ["signup-dob-then-card-plain", "#cvc"],
  // A date of birth gets the saved birth date, never the card expiry.
  ["signup-dob-then-card-plain", "select[name=birth_year]"], ["signup-dob-then-card-plain", "select[name=birth_month]"],
];
// Fields that must get nothing (beyond, at most, a quiet login offer when a login is saved).
const MUST_SKIP = [
  ["amazon-us-address", "#address-ui-widgets-addr-details-gate-code"], ["uk-address-postcode-lookup", "#addressFinder"],
  ["google-signin-identifier", "input[name=hiddenPassword]"], ["google-signin-identifier", "#ca"],
  ["giftcard-beside-card", "#gc"], ["giftcard-beside-card", "#gcpin"],
];

// ---------------------------------------------------------------------------
// Copy functions out of suggestions.js by name (brace matching that skips strings, regexes, comments).

function extractBlock(source, startIndex) {
  let depth = 0;
  for (let i = source.indexOf("{", startIndex); i < source.length; i++) {
    const c = source[i];
    if (c === "/" && source[i + 1] === "/") { i = source.indexOf("\n", i); continue; }
    if (c === "/" && source[i + 1] === "*") { i = source.indexOf("*/", i) + 1; continue; }
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === "\\") i++;
      continue;
    }
    if (c === "/") {
      // A regex literal: the previous significant character is an operator or a keyword.
      let j = i - 1;
      while (j >= 0 && /\s/.test(source[j])) j--;
      if (j < 0 || "(,=:[!&|?{};".includes(source[j]) || /(return|typeof)$/.test(source.slice(Math.max(0, j - 6), j + 1))) {
        let inClass = false;
        for (i++; i < source.length; i++) {
          if (source[i] === "\\") { i++; continue; }
          if (source[i] === "[") inClass = true;
          else if (source[i] === "]") inClass = false;
          else if (source[i] === "/" && !inClass) break;
        }
        continue;
      }
    }
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) return source.slice(startIndex, i + 1);
  }
  throw new Error("unbalanced block");
}

function copiedFromSuggestions(source) {
  const fn = (name) => {
    const at = source.indexOf(`function ${name}(`);
    if (at < 0) throw new Error(`suggestions.js has no function ${name}`);
    return extractBlock(source, at);
  };
  const constant = (name) => {
    const match = new RegExp(`const ${name} = [^;]+;`).exec(source);
    if (!match) throw new Error(`suggestions.js has no const ${name}`);
    return match[0];
  };
  const arrow = (name) => {
    const at = source.indexOf(`const ${name} = (`);
    if (at < 0) throw new Error(`suggestions.js has no const ${name}`);
    return `${extractBlock(source, at)};`;
  };
  const domAt = source.indexOf("const DOM = (() => {");
  if (domAt < 0) throw new Error("suggestions.js has no DOM capture");
  return [`${extractBlock(source, domAt)})();`, constant("MAX_DEEP_NODES"), constant("DIALOG_SELECTOR"),
    // controlsFor's scope: page chrome, search forms, one address block, one form section.
    constant("CHROME_SELECTOR"), constant("SEARCH_SELECTOR"), constant("ADDRESS_PARTS"), arrow("ancestorMatching"),
    constant("chromeOf"), constant("inSearch"), constant("DETAILS"),
    ...["deepInputs", "scopeInputs", "labelOf", "captionBefore", "controlsFor", "dialogOf", "blockOf", "sectionOf", "scopeParts"].map(fn)].join("\n");
}

// ---------------------------------------------------------------------------
// A window with the extension's code in it.

const read = (name) => readFileSync(new URL(name, HERE), "utf8");

function attachShadowRoots(scope) {
  // jsdom does not attach declarative shadow roots.
  for (const template of [...scope.querySelectorAll("template[shadowrootmode]")]) {
    const host = template.parentElement;
    if (!host || host.shadowRoot) continue;
    const root = host.attachShadow({ mode: template.getAttribute("shadowrootmode") === "closed" ? "closed" : "open" });
    root.append(template.content.cloneNode(true));
    template.remove();
    attachShadowRoots(root);
    if (root.mode === "closed") host.__closedRoot = root;
  }
}

function instrument(window, sources, inFrame) {
  for (const proto of [window.Document.prototype, window.ShadowRoot.prototype]) if (typeof proto.elementFromPoint !== "function") proto.elementFromPoint = () => null;
  window.eval(sources.fields);
  window.eval(sources.profiles);
  window.__nuvoriHarness = { usable: (input) => usable(input) };
  const env = window.eval(`(() => {
    const doc = document;
    const F = window.NuvoriFields;
    const usable = window.__nuvoriHarness.usable;
    ${sources.copied}
    const rootOf = (node) => DOM.getRootNode.call(node);
    const queryIn = (scope, selector) => [...(scope === doc ? DOM.querySelectorAll.call(doc, selector)
      : scope instanceof DocumentFragment ? DOM.fragmentQuerySelectorAll.call(scope, selector)
      : DOM.elementQuerySelectorAll.call(scope, selector))];
    const controlsIn = (scope) => queryIn(scope, "input, select, textarea");
    const isInput = (node) => node instanceof HTMLInputElement;
    const signInApi = { matches: (node, selector) => { try { return DOM.matches.call(node, selector); } catch { return false; } } };
    return { labelOf, controlsFor, scopeInputs, controlsIn, isInput };
  })()`);
  const F = window.NuvoriFields;

  // usable(): no layout in jsdom, so read styles up the tree (shadow hosts included).
  const styleHidden = (node) => {
    const style = window.getComputedStyle(node);
    if (style.display === "none" || node.hasAttribute?.("hidden")) return true;
    const opacity = Number.parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity < 0.1) return true;
    const inline = node.getAttribute?.("style") || "";
    if (/(^|;)\s*(left|top)\s*:\s*-\d{3,}px/.test(inline)) return true;
    return /clip\s*:\s*rect\(0/.test(inline) && /(height|width)\s*:\s*[01]px/.test(inline);
  };
  const parentAcross = (node) => node.parentElement || (node.parentNode instanceof window.ShadowRoot ? node.parentNode.host : null);
  const usable = (input) => {
    if (!input || input.disabled || String(input.type).toLowerCase() === "hidden") return false;
    if (window.getComputedStyle(input).visibility === "hidden") return false;
    for (let node = input, depth = 0; node && depth < 40; node = parentAcross(node), depth++) {
      if (styleHidden(node)) return false;
      if (node.tagName === "DETAILS") break;
    }
    return true;
  };
  const fillable = (input) => Boolean(input?.isConnected && usable(input) && !input.readOnly);
  const CLASSIFY = { live: usable, groupOf: (input) => input.form || null, labelOf: env.labelOf };
  const DETAILS = { labelOf: env.labelOf, live: usable };
  return { F, env, usable, fillable, CLASSIFY, DETAILS, inFrame };
}

// ---------------------------------------------------------------------------
// What the content script would do with each field.

const CARD_KEYS = ["number", "name", "exp", "expMonth", "expYear", "cvv"];

function focusOffers(ctx, field) {
  const { F, env, usable, CLASSIFY, DETAILS, inFrame } = ctx;
  if (!env.isInput(field) || !usable(field)) return { offers: [], detail: null };
  const inputs = env.scopeInputs(field);
  const controls = env.controlsFor(field);
  const details = () => F.detailFields(controls, DETAILS);
  const cardPart = () => { const { card } = details(); return card.number.includes(field) ? "card.number" : `card.${CARD_KEYS.find((key) => key !== "number" && card[key] === field) || "?"}`; };
  const profilePart = () => { const { profile } = details(); return Object.keys(profile).find((key) => profile[key] === field) || "profile.?"; };
  const kind = F.suggestionKind(field, inputs, CLASSIFY);
  if (kind === "password") return { offers: ["PASSWORD"], detail: "login" };
  if (kind === "username") return { offers: ["USERNAME"], detail: "login" };
  if (kind === "username-step") {
    const offers = ["USERNAME~"];
    // Top page: with no saved login, a contact or checkout email falls back to addresses.
    if (!inFrame && F.detailKind(field, controls, DETAILS) === "profile") offers.push(profilePart());
    return { offers, detail: "login-step" };
  }
  if (!inFrame && F.newPasswordFields(field, inputs, CLASSIFY)) return { offers: ["NEW_PASSWORD"], detail: "generate" };
  const detail = F.detailKind(field, controls, DETAILS);
  if (inFrame && !["card", "profile", "code"].includes(detail)) return { offers: [], detail: null };
  if (detail === "card") return { offers: [cardPart()], detail };
  if (detail === "profile") return { offers: [profilePart()], detail };
  if (detail === "code" || detail === "code-weak") return { offers: ["code"], detail };
  return { offers: [], detail: null };
}

/** For each field of a document: the roles a fill started from some field puts into it. */
function fillMap(ctx, fields, focus) {
  const { F, env, fillable, CLASSIFY, DETAILS, inFrame } = ctx;
  const map = new Map();
  const add = (input, role, quiet = false) => {
    if (!input || !fillable(input)) return;
    if (!map.has(input)) map.set(input, new Map());
    if (!map.get(input).has(role)) map.get(input).set(role, quiet);
  };
  for (const field of fields) {
    const { detail, offers } = focus.get(field) || {};
    if (!detail) continue;
    if (detail === "login" || detail === "login-step") {
      const pair = F.pairFields(field, env.scopeInputs(field), CLASSIFY);
      add(pair.username, "USERNAME", detail === "login-step");
      add(pair.password, "PASSWORD", detail === "login-step");
      if (detail === "login-step" && !inFrame && offers.length > 1) {
        for (const [role, input] of Object.entries(F.detailFields(env.controlsFor(field), DETAILS).profile)) add(input, role);
      }
    } else if (detail === "generate") {
      for (const input of F.newPasswordFields(field, env.scopeInputs(field), CLASSIFY)?.fresh || []) add(input, "NEW_PASSWORD");
    } else if (detail === "card") {
      const { card } = F.detailFields(env.controlsFor(field), DETAILS);
      // A "Confirm card number" box gets the whole number too.
      for (const input of [...card.number, ...(card.confirm || [])]) add(input, "card.number");
      // In a frame the card arrives without its code, so the security code is never filled there.
      for (const key of CARD_KEYS) if (key !== "number" && !(inFrame && key === "cvv")) add(card[key], `card.${key}`);
    } else if (detail === "profile") {
      const { profile, emailConfirm } = F.detailFields(env.controlsFor(field), DETAILS);
      for (const [role, input] of Object.entries(profile)) add(input, role);
      // A "Confirm email" box gets the same email.
      for (const input of emailConfirm || []) add(input, "email");
    } else if (detail === "code" || detail === "code-weak") {
      const boxes = F.codeBoxes(field, env.controlsFor(field), ctx.usable, DETAILS.labelOf);
      for (const box of boxes.length ? boxes : [field]) add(box, "code");
    }
  }
  return map;
}

/** PASS, SOFT (only a quiet login offer or fill, when a login is saved) or FAIL, with a note. */
function verdictOf(expected, offers, fills, isInputEl, inFrame) {
  const real = offers.filter((role) => role !== "USERNAME~");
  const quietFill = [...fills.entries()].filter(([, quiet]) => quiet).map(([role]) => role);
  const quiet = offers.includes("USERNAME~") || quietFill.length > 0;
  const fillRoles = [...fills.keys()].filter((role) => !quietFill.includes(role) || role === expected);
  if (inFrame && expected === "card.cvv" && real.includes("card.cvv")) return ["PASS", "a frame never fills the code"];
  if (expected === null) {
    if (!real.length && !fillRoles.length) return quiet ? ["SOFT", "quiet login offer"] : ["PASS", ""];
    return ["FAIL", real.length ? `offers ${real.join("+")} on a must-skip field` : `fills ${fillRoles.join("+")} into a must-skip field`];
  }
  const want = expected === "USERNAME" ? ["USERNAME", "USERNAME~"] : [expected];
  const wrongFill = fillRoles.filter((role) => !want.includes(role));
  if (wrongFill.length) return ["FAIL", `gets ${wrongFill.join("+")} in a fill`];
  if (offers.some((role) => want.includes(role))) return quietFill.some((role) => !want.includes(role)) ? ["SOFT", `quiet ${quietFill.join("+")} fill`] : ["PASS", ""];
  if (fillRoles.length) return ["PASS", isInputEl ? "filled only" : ""];
  return ["FAIL", real.length ? `offers ${real.join("+")}` : "missed"];
}

function walkFields(window) {
  const out = [];
  const walk = (scope) => {
    for (const node of scope.querySelectorAll("*")) {
      if (["INPUT", "SELECT", "TEXTAREA"].includes(node.tagName)) out.push(node);
      const shadow = node.shadowRoot || node.__closedRoot;
      if (shadow) walk(shadow);
    }
  };
  walk(window.document);
  return out;
}
function findIn(window, selector) {
  const hits = [];
  const walk = (scope) => {
    hits.push(...scope.querySelectorAll(selector));
    for (const node of scope.querySelectorAll("*")) { const shadow = node.shadowRoot || node.__closedRoot; if (shadow) walk(shadow); }
  };
  walk(window.document);
  return hits;
}

function runDocument(html, url, sources, inFrame) {
  const { window } = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
  attachShadowRoots(window.document);
  const ctx = instrument(window, sources, inFrame);
  const fields = walkFields(window);
  const focus = new Map(fields.map((field) => [field, focusOffers(ctx, field)]));
  return { window, ctx, fields, focus, fills: fillMap(ctx, fields, focus) };
}

/** Rows { fixture, field, expected, verdict, note } for one page. */
function runFixture(name, sources) {
  const html = readFileSync(new URL(`${name}.html`, FORMS), "utf8");
  const spec = JSON.parse(readFileSync(new URL(`${name}.expected.json`, FORMS), "utf8"));
  const url = spec.url || `https://${name.split("-")[0]}.example/`;
  // <template data-frame="x" data-origin="https://..."> runs as its own document, as a payment iframe does.
  const pre = new JSDOM(html);
  const frames = [...pre.window.document.querySelectorAll("template[data-frame]")].map((template) => ({
    id: template.getAttribute("data-frame"), origin: template.getAttribute("data-origin") || "https://frame.example",
    html: `<!doctype html><html><body>${template.innerHTML}</body></html>`,
  }));
  for (const template of pre.window.document.querySelectorAll("template[data-frame]")) template.remove();
  const docs = [{ id: null, origin: null, ...runDocument(pre.serialize(), url, sources, false) }];
  for (const frame of frames) docs.push({ id: frame.id, origin: frame.origin, ...runDocument(frame.html, `${frame.origin}/`, sources, true) });

  // A card filled in a frame is also sent to every other frame of that origin (background.js), with no focused field.
  for (const source of docs.filter((doc) => doc.id && [...doc.focus.values()].some((f) => f.detail === "card"))) {
    for (const other of docs.filter((doc) => doc.id && doc.id !== source.id && doc.origin === source.origin)) {
      const { F, env, fillable, DETAILS } = other.ctx;
      const { card } = F.detailFields(env.controlsIn(other.window.document), DETAILS);
      const put = (input, role) => {
        if (!input || !fillable(input)) return;
        if (!other.fills.has(input)) other.fills.set(input, new Map());
        if (!other.fills.get(input).has(role)) other.fills.get(input).set(role, false);
      };
      for (const input of [...card.number, ...(card.confirm || [])]) put(input, "card.number");
      for (const key of ["name", "exp", "expMonth", "expYear"]) put(card[key], `card.${key}`);
    }
  }

  const rows = [];
  for (const [key, expected] of Object.entries(spec.fields)) {
    const match = /^frame:([^ ]+) (.+)$/.exec(key);
    const run = docs.find((doc) => doc.id === (match ? match[1] : null));
    const hits = run ? findIn(run.window, match ? match[2] : key) : [];
    if (hits.length !== 1) { rows.push({ fixture: name, field: key, expected, verdict: "ERROR", note: `selector matched ${hits.length}` }); continue; }
    const el = hits[0];
    const { offers } = run.focus.get(el) || { offers: [] };
    const [verdict, note] = verdictOf(expected, offers, run.fills.get(el) || new Map(), run.ctx.env.isInput(el), Boolean(match));
    rows.push({ fixture: name, field: key, expected, verdict, note, label: run.ctx.env.labelOf(el), offers: offers.join("|") });
  }
  return rows;
}

function runCorpus() {
  const sources = { fields: read("fields.js"), profiles: read("profiles.js"), copied: copiedFromSuggestions(read("suggestions.js")) };
  const names = readdirSync(FORMS).filter((file) => file.endsWith(".html")).map((file) => file.slice(0, -5))
    .filter((name) => existsSync(new URL(`${name}.expected.json`, FORMS))).sort();
  return { names, rows: names.flatMap((name) => runFixture(name, sources)) };
}

const corpus = SKIP ? null : runCorpus();
const describe = (row) => `${row.fixture} ${row.field}: expected ${row.expected}, ${row.verdict} ${row.note || ""} (offers ${row.offers || "-"}, label "${row.label || ""}")`;

test("form corpus: every page loads and every selector names one field", { skip: SKIP }, (t) => {
  const { names, rows } = corpus;
  assert.ok(names.length >= 70, `only ${names.length} pages`);
  assert.deepEqual(rows.filter((row) => row.verdict === "ERROR").map(describe), []);
  const scored = rows.filter((row) => row.verdict !== "ERROR");
  const failed = scored.filter((row) => row.verdict === "FAIL");
  t.diagnostic(`${names.length} pages, ${scored.length} fields: ${scored.length - failed.length} pass (${(100 * (scored.length - failed.length) / scored.length).toFixed(1)}%), ${failed.length} fail`);
  if (process.env.NUVORI_FORMS_VERBOSE) for (const row of rows) t.diagnostic(describe(row));
});

test(`form corpus: at least ${MIN_PASS_RATE * 100}% of fields are read right`, { skip: SKIP }, () => {
  const scored = corpus.rows.filter((row) => row.verdict !== "ERROR");
  const failed = scored.filter((row) => row.verdict === "FAIL");
  const rate = (scored.length - failed.length) / scored.length;
  assert.ok(rate >= MIN_PASS_RATE, `pass rate ${(100 * rate).toFixed(1)}%; failing:\n${failed.map(describe).join("\n")}`);
});

test("form corpus: sign-ins, codes, cards and addresses on the key pages are read exactly", { skip: SKIP }, () => {
  const byPage = new Set(WHOLE_PAGES);
  for (const name of WHOLE_PAGES) assert.ok(corpus.names.includes(name), `no page ${name}`);
  const failing = corpus.rows.filter((row) => byPage.has(row.fixture) && row.verdict === "FAIL").map(describe);
  assert.deepEqual(failing, []);
});

test("form corpus: must-pass fields get their part, must-skip fields get nothing", { skip: SKIP }, () => {
  const find = ([fixture, field]) => corpus.rows.find((row) => row.fixture === fixture && row.field === field);
  for (const key of [...MUST_PASS, ...MUST_SKIP]) assert.ok(find(key), `no field ${key.join(" ")}`);
  for (const key of MUST_SKIP) assert.equal(find(key).expected, null, `${key.join(" ")} is listed as must-skip`);
  const failing = [...MUST_PASS, ...MUST_SKIP].map(find).filter((row) => row.verdict === "FAIL").map(describe);
  assert.deepEqual(failing, []);
});
