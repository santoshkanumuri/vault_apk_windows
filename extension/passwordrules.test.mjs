import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const rulesSource = readFileSync(new URL("./passwordrules.js", import.meta.url), "utf8");
const randomCalls = { count: 0 };
const context = vm.createContext({ crypto: { getRandomValues: (array) => { randomCalls.count++; return webcrypto.getRandomValues(array); } } });
vm.runInContext(rulesSource, context);
const R = context.NuvoriPasswordRules;

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGIT = "0123456789";
const plain = (value) => JSON.parse(JSON.stringify(value));
const sorted = (text) => [...text].sort().join("");
const has = (password, set) => [...password].some((c) => set.includes(c));
/** A repeatable source of "random" values for tests that compare two runs. */
const counter = (seed = 1) => (count) => Uint32Array.from({ length: count }, () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0));

// ---------------------------------------------------------------------------
// Reading passwordrules, with the examples from the WHATWG proposal and Apple's
// password-manager-resources (whose parser this follows).

test("passwordrules: the proposal's example reads as lengths, required sets and allowed characters", () => {
  const rules = R.parse(`minlength: 8; maxlength: 16; required: lower, upper; required: digit; allowed: [-().&@?'#,/"+]; max-consecutive: 2;`);
  assert.equal(rules.minLength, 8);
  assert.equal(rules.maxLength, 16);
  assert.equal(rules.maxConsecutive, 2);
  assert.equal(rules.malformed, 0);
  assert.deepEqual(plain(rules.required).map(sorted), [sorted(LOWER + UPPER), DIGIT], "a comma joins classes into one requirement");
  assert.equal(sorted(rules.allowed), sorted(LOWER + UPPER + DIGIT + `-().&@?'#,/"+`), "required characters are allowed too");
});

test("passwordrules: names are case-insensitive, spaces are optional, and repeated rules keep the strictest value", () => {
  const rules = R.parse("  MinLength : 12 ;minlength:10; MAXLENGTH: 40; maxlength: 30;max-consecutive:3;Max-Consecutive: 4 ;REQUIRED:DIGIT");
  assert.deepEqual({ min: rules.minLength, max: rules.maxLength, run: rules.maxConsecutive }, { min: 12, max: 30, run: 3 });
  assert.deepEqual(plain(rules.required), [DIGIT]);
  assert.equal(sorted(rules.allowed), DIGIT);
});

test("passwordrules: custom sets take '-' only first, ']]' as a closing ']', and ';' inside a set", () => {
  // Apple's own example for "special" spelled out as a custom set.
  const apple = R.parse(`minlength: 8; required: [-!"#$%&'()*+,./:;<=>?@[^_\`{|}~]]; required: digit;`);
  assert.equal(apple.malformed, 0);
  assert.equal(apple.minLength, 8);
  assert.equal(apple.required.length, 2);
  for (const c of [`-`, `"`, `;`, `[`, `]`, "`", `~`]) assert.ok(apple.required[0].includes(c), c);
  assert.equal(apple.required[0].includes(" "), false);
  assert.equal(R.parse("allowed: [a-c]").allowed, "ac", "a '-' after the first character is not a range");
  assert.equal(sorted(R.parse("required: [-_.]").required[0]), sorted("-_."));
  assert.deepEqual(plain(R.parse("required: [;]; minlength: 9")), { minLength: 9, maxLength: 0, maxConsecutive: 0, required: [";"], allowed: ";", malformed: 0 });
});

test("passwordrules: any-character classes, unknown rules and unreadable rules", () => {
  assert.equal(R.parse("required: lower; allowed: ascii-printable").allowed, "", "ascii-printable allows anything");
  assert.deepEqual(plain(R.parse("required: unicode").required), [], "and is met by any character");
  assert.equal(R.parse("minlength: 10").allowed, "", "with no class rules, anything is allowed");
  const unknown = R.parse("passwordrules-version: 2; minlength: 10");
  assert.deepEqual({ min: unknown.minLength, malformed: unknown.malformed }, { min: 10, malformed: 0 }, "unknown rule names are skipped");
  const broken = R.parse("minlength: ten; required: purple; maxlength: 0; required: lower,; nonsense; allowed: [abc; minlength: 9");
  assert.equal(broken.malformed, 6);
  assert.deepEqual(plain(broken.required), []);
  assert.equal(broken.minLength, 0, "an unclosed set runs to the end, as in Apple's parser");
  const long = R.parse(`minlength: 8; ${"x".repeat(1100)}`);
  assert.deepEqual({ min: long.minLength, malformed: long.malformed }, { min: 0, malformed: 1 }, "very long text is not read at all");
  assert.deepEqual(plain(R.parse("")), { minLength: 0, maxLength: 0, maxConsecutive: 0, required: [], allowed: "", malformed: 0 });
  assert.deepEqual(plain(R.parse(undefined)), plain(R.parse("")));
});

// ---------------------------------------------------------------------------
// Making passwords

test("generate: Nuvori's usual password is 20 characters of all four kinds, without look-alike characters", () => {
  const before = randomCalls.count;
  for (let index = 0; index < 50; index++) {
    const { password, note } = R.generate();
    assert.equal(note, "");
    assert.equal(password.length, R.DEFAULT_LENGTH);
    assert.ok(has(password, LOWER) && has(password, UPPER) && has(password, DIGIT) && has(password, R.SYMBOLS), password);
    assert.equal(/[lIO01 ]/.test(password), false, password);
    assert.ok([...password].every((c) => (LOWER + UPPER + DIGIT + R.SYMBOLS).includes(c)), password);
  }
  assert.ok(randomCalls.count > before, "randomness comes from crypto.getRandomValues");
  assert.equal(/Math\.random/.test(rulesSource), false);
});

test("generate: the field's maxlength and minlength set the length", () => {
  assert.equal(R.generate({ maxLength: 16 }).password.length, 16);
  assert.equal(R.generate({ minLength: 32 }).password.length, 32);
  const short = R.generate({ maxLength: 3 });
  assert.equal(short.password.length, 3);
  assert.ok(has(short.password, LOWER) && has(short.password, UPPER) && has(short.password, DIGIT));
  assert.equal(R.generate({ rules: "maxlength: 12", maxLength: 16 }).password.length, 12, "the stricter of the rules and the field");
  assert.equal(R.generate({ rules: "minlength: 24", maxLength: 30 }).password.length, 24);
});

test("generate: a site's passwordrules are followed", () => {
  for (let index = 0; index < 30; index++) {
    const tight = R.generate({ rules: "minlength: 8; maxlength: 16; required: lower; required: upper; required: digit; allowed: [-_.];" });
    assert.equal(tight.note, "");
    assert.equal(tight.password.length, 16);
    assert.ok(R.fits(tight.password, R.limitsOf(R.parse("required: lower; required: upper; required: digit; allowed: [-_.];"), {})), tight.password);
    assert.equal(tight.password.includes("."), false, "Nuvori's own symbols first");

    const tilde = R.generate({ rules: "required: [~]; required: digit; maxlength: 10" }).password;
    assert.ok(tilde.includes("~") && has(tilde, DIGIT) && tilde.length === 10, tilde);

    const alternating = R.generate({ rules: "allowed: [ab]; max-consecutive: 1" }).password;
    assert.match(alternating, /^[ab]{20}$/);
    assert.equal(/(.)\1/.test(alternating), false, alternating);

    const digits = R.generate({ rules: "required: digit; allowed: digit; maxlength: 6" }).password;
    assert.match(digits, /^[2-9]{6}$/, "a PIN-like field still avoids 0 and 1");
  }
});

test("generate: rules that can't be read or met fall back to Nuvori's password, with a note", () => {
  const conflict = R.generate({ rules: "minlength: 30; maxlength: 10" });
  assert.deepEqual({ length: conflict.password.length, note: conflict.note }, { length: 20, note: "rules" });
  const tooShort = R.generate({ rules: "required: lower; required: upper; required: digit; required: [-]; maxlength: 3" });
  assert.deepEqual({ length: tooShort.password.length, note: tooShort.note }, { length: 20, note: "rules" });
  const fieldWins = R.generate({ rules: "minlength: 24", maxLength: 16 });
  assert.deepEqual({ length: fieldWins.password.length, note: fieldWins.note }, { length: 16, note: "rules" }, "the field's own limit still holds");
  const space = R.generate({ rules: "required: [ ]" });
  assert.equal(space.note, "rules", "Nuvori never puts a space in a password");
  assert.equal(space.password.includes(" "), false);
  const partly = R.generate({ rules: "required: purple; maxlength: 14" });
  assert.deepEqual({ length: partly.password.length, note: partly.note }, { length: 14, note: "rules" }, "the readable rules are kept; the note says some weren't");
  const huge = R.generate({ minLength: 500 });
  assert.deepEqual({ length: huge.password.length, note: huge.note }, { length: 20, note: "rules" });
});

test("generate: every password fits the limits it was made for", () => {
  const rules = ["", "minlength: 8", "maxlength: 8; required: upper", "required: lower, upper; required: digit; max-consecutive: 2",
    "allowed: lower; minlength: 40", "required: special; allowed: lower", "required: [!]; required: [?]; required: [%]; maxlength: 5",
    "allowed: ascii-printable; minlength: 64", "required: lower; required: upper; required: digit; required: special; maxlength: 4"];
  const fields = [{}, { maxLength: 16 }, { maxLength: 12, minLength: 10 }, { minLength: 30 }];
  for (const text of rules) {
    for (const field of fields) {
      const { password, note } = R.generate({ rules: text, ...field });
      const limits = R.limitsOf(R.parse(text), field);
      if (!note) assert.ok(R.fits(password, limits), `${text} ${JSON.stringify(field)}: ${password}`);
      else assert.ok(R.fits(password, R.limitsOf(null, field)) || R.fits(password, R.limitsOf(null, {})), `${text}: ${password}`);
    }
  }
});

test("generate: the same random source gives the same password, and the draw is uniform", () => {
  assert.equal(R.generate({}, counter(7)).password, R.generate({}, counter(7)).password);
  assert.notEqual(R.generate({}, counter(7)).password, R.generate({}, counter(8)).password);
  // Values at the top of the 32-bit range would favour small results, so they are drawn again.
  const values = [0xffffffff, 5];
  assert.equal(R.randomBelow(3, () => [values.shift()]), 2);
  assert.throws(() => R.randomBelow(0), { name: "RangeError" });
});

test("fits: length, allowed characters, required sets and runs", () => {
  const limits = R.limitsOf(R.parse("minlength: 4; maxlength: 6; required: digit; allowed: lower; max-consecutive: 2"), {});
  assert.equal(R.fits("ab1c", limits), true);
  assert.equal(R.fits("ab1", limits), false, "too short");
  assert.equal(R.fits("abc1def", limits), false, "too long");
  assert.equal(R.fits("abcd", limits), false, "no digit");
  assert.equal(R.fits("aB1c", limits), false, "not allowed");
  assert.equal(R.fits("aaa1", limits), false, "run of three");
  assert.equal(R.fits("passé", R.limitsOf(null, {})), false, "printable ASCII only when the site names nothing");
});

// ---------------------------------------------------------------------------
// The background: make, seal, keep in Pending, then hand to the page.

function area(data) {
  return {
    get: async (keys) => {
      const list = keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => key in data).map((key) => [key, structuredClone(data[key])]));
    },
    set: async (value) => Object.assign(data, structuredClone(value)),
  };
}

async function worker({ features = [], tabUrl = () => "https://example.com/signup", host } = {}) {
  const local = {};
  const session = {};
  const requests = [];
  const badges = [];
  const clock = { now: 1_700_000_000_000 };
  let listener;
  let uuid = 0;
  let sealed = 0;
  class FakeDate extends Date { static now() { return clock.now; } }
  const reply = (request) => {
    if (request.action === "status") return { status: "ok", features };
    if (request.action === "seal_login") return { status: "sealed", sealedLogin: `sealed-${++sealed}` };
    if (request.action === "review_login") return { status: "needs_save" };
    if (request.action === "query_credentials") return { status: "ok", credentials: [{ id: "c1", username: "only@example.com", title: "Example", selectionToken: "t1" }] };
    return { status: "saved" };
  };
  const chrome = {
    storage: { local: area(local), session: area(session) },
    action: { setBadgeText: async (details) => { badges.push(details.text); }, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async () => {}, openPopup: async () => {} },
    scripting: { executeScript: async () => [] },
    tabs: {
      sendMessage: async () => ({ status: "ok" }), query: async () => [],
      get: async (id) => ({ id, url: tabUrl(id) }),
      onActivated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
    },
    alarms: { create: async () => {}, onAlarm: { addListener() {} } },
    runtime: {
      onMessage: { addListener: (callback) => { listener = callback; } },
      onStartup: { addListener() {} },
      sendNativeMessage: async (_host, request) => { requests.push(structuredClone(request)); return (host || reply)(request, reply); },
    },
  };
  const sandbox = vm.createContext({ chrome, URL, Date: FakeDate, setTimeout: () => 0, clearTimeout() {},
    crypto: { randomUUID: () => `id-${++uuid}`, getRandomValues: (array) => webcrypto.getRandomValues(array) } });
  vm.runInContext(rulesSource, sandbox);
  vm.runInContext(readFileSync(new URL("./background.js", import.meta.url), "utf8"), sandbox);
  for (let index = 0; index < 10; index++) await new Promise(setImmediate);
  const send = (message, sender = {}) => new Promise((resolve) => { if (!listener(message, sender, resolve)) resolve({ status: "rejected" }); });
  return { local, session, requests, badges, clock, send };
}

const tab = (url = "https://example.com/signup", id = 1, frameId = 0) => ({ tab: { id }, frameId, url });
const make = (state, extra = {}, sender = tab()) => state.send({ action: "generate_password", rules: { passwordrules: "", maxLength: 0, minLength: 0 }, username: "new@example.com", titleHint: "Example", ...extra }, sender);
const stored = (state) => state.local.pendingLogins || [];

test("background: a strong password is sealed and kept in Pending before the page gets it", async () => {
  const state = await worker();
  assert.equal((await state.send({ action: "generate_offer" }, tab())).status, "ok");
  const result = await make(state, { rules: { passwordrules: "maxlength: 16; required: [~];", maxLength: 0, minLength: 0 }, username: " new@example.com\u0007 " });
  assert.equal(result.status, "ok");
  assert.equal(result.password.length, 16);
  assert.ok(result.password.includes("~"));
  const seal = state.requests.find((request) => request.action === "seal_login");
  assert.deepEqual({ origin: seal.origin, username: seal.username, password: seal.password }, { origin: "https://example.com", username: "new@example.com", password: result.password });
  assert.deepEqual(plain(stored(state)), [{ id: stored(state)[0].id, origin: "https://example.com", sealed: "sealed-1", state: "generated", createdAt: state.clock.now, title: "Example" }]);
  for (const place of [state.local, state.session]) assert.equal(JSON.stringify(place).includes(result.password), false, "never stored in plain text");
  assert.equal(state.badges.at(-1), "", "no warning badge: nothing needs an answer yet");
  // The popup lists it; flushing never saves it by itself.
  const status = await state.send({ action: "pending_status" });
  assert.deepEqual({ pending: status.pending, review: status.review, state: status.items[0].state }, { pending: 1, review: 0, state: "generated" });
  await state.send({ action: "flush_pending" });
  assert.equal(state.requests.some((request) => request.action === "commit_login"), false);
  assert.equal(stored(state).length, 1);
  // Save in the popup: approve, then flush commits the sealed copy.
  assert.equal((await state.send({ action: "approve_pending", id: status.items[0].id })).status, "ok");
  await state.send({ action: "flush_pending" });
  assert.equal(state.requests.find((request) => request.action === "commit_login").sealedLogin, "sealed-1");
  assert.deepEqual(stored(state), []);
});

test("background: saving this site's login from the card drops its strong-password copy; Not now keeps it", async () => {
  const state = await worker({ tabUrl: (id) => (id === 2 ? "https://other.example/join" : "https://example.com/signup") });
  const made = await make(state);
  assert.equal((await make(state, {}, tab("https://other.example/join", 2))).status, "ok");
  const capture = (sender) => state.send({ action: "capture_submitted_login", username: "new@example.com", password: made.password }, sender);
  const first = await capture(tab());
  assert.equal(first.status, "review");
  assert.equal((await state.send({ action: "inline_approve", id: first.prompt.id, decision: "dismiss" }, tab())).status, "dismissed");
  assert.equal(stored(state).filter((item) => item.state === "generated").length, 2, "Not now: the copy stays in Pending");
  state.clock.now += 6000; // one capture per tab every 5 seconds
  const second = await capture(tab());
  assert.equal((await state.send({ action: "inline_approve", id: second.prompt.id, decision: "save" }, tab())).status, "saved");
  assert.deepEqual(stored(state).map((item) => item.origin), ["https://other.example"], "only this site's copy goes");
});

test("background: each site keeps its newest three copies, ten in all, and six tries a minute", async () => {
  const origins = { 1: "https://a.example", 2: "https://b.example", 3: "https://c.example", 4: "https://d.example" };
  const state = await worker({ tabUrl: (id) => `${origins[id]}/signup` });
  for (let index = 0; index < 4; index++) assert.equal((await make(state, {}, tab("https://a.example/signup", 1))).status, "ok");
  assert.deepEqual(stored(state).map((item) => item.sealed), ["sealed-2", "sealed-3", "sealed-4"], "the oldest made way");
  for (let index = 0; index < 2; index++) await make(state, {}, tab("https://a.example/signup", 1));
  const limited = await make(state, {}, tab("https://a.example/signup", 1));
  assert.deepEqual(plain(limited), { status: "error", message: "Wait a moment, then try again." });
  state.clock.now += 61 * 1000;
  for (const id of [2, 3]) for (let index = 0; index < 3; index++) await make(state, {}, tab(`${origins[id]}/signup`, id));
  assert.equal((await make(state, {}, tab("https://d.example/signup", 4))).status, "ok");
  const full = await make(state, {}, tab("https://d.example/signup", 4));
  assert.equal(full.status, "error");
  assert.match(full.message, /Too many logins are waiting to save/);
  assert.equal(full.password, undefined);
  assert.equal(stored(state).length, 10);
});

test("background: no account name, no host, a changed page or a refused seal fill nothing", async () => {
  const nameless = await worker();
  assert.deepEqual(plain(await make(nameless, { username: "" })), { status: "error", message: "Enter your username or email first, then try again." });
  assert.equal(nameless.requests.some((request) => request.action === "seal_login"), false);
  const passwordOnly = await worker({ features: ["password_only"] });
  assert.equal((await make(passwordOnly, { username: "" })).status, "ok");
  assert.equal(passwordOnly.requests.find((request) => request.action === "seal_login").username, "");
  // A change form names no account: the one login saved here is it.
  const change = await worker();
  assert.equal((await make(change, { username: "", kind: "change" })).status, "ok");
  assert.equal(change.requests.find((request) => request.action === "seal_login").username, "only@example.com");

  const missing = await worker({ host: (request, reply) => { if (request.action === "seal_login") throw new Error("Specified native messaging host not found."); return reply(request); } });
  assert.deepEqual(plain(await make(missing)), { status: "host_missing" });
  const refused = await worker({ host: (request, reply) => request.action === "seal_login" ? { status: "error" } : reply(request) });
  assert.equal((await make(refused)).message, "Nuvori couldn't keep a copy of a new password, so it filled nothing. Try again.");
  for (const state of [missing, refused]) assert.deepEqual(stored(state), []);

  let url = "https://example.com/signup";
  const moved = await worker({ tabUrl: () => url, host: (request, reply) => { if (request.action === "seal_login") url = "https://elsewhere.example/"; return reply(request); } });
  const result = await make(moved);
  assert.deepEqual(plain(result), { status: "error", message: "The page changed. Try again." });
  assert.deepEqual(stored(moved), [], "no page got it, so no copy is kept");
});

test("background: only the top page of an HTTPS site, and only while suggestions are on", async () => {
  const state = await worker();
  assert.notEqual((await make(state, {}, tab("https://example.com/signup", 1, 3))).status, "ok", "never a frame");
  assert.notEqual((await make(state, {}, tab("http://example.com/signup"))).status, "ok", "never plain HTTP");
  state.local.noSuggest = ["https://example.com"];
  assert.equal((await state.send({ action: "generate_offer" }, tab())).status, "disabled");
  assert.equal((await make(state)).status, "disabled");
  state.local.noSuggest = [];
  state.local.inlineSuggestions = false;
  assert.equal((await state.send({ action: "generate_offer" }, tab())).status, "disabled");
  assert.equal(state.requests.some((request) => request.action === "seal_login"), false);
});

test("the Firefox build loads passwordrules.js before the background", () => {
  const script = readFileSync(new URL("../scripts/package-extension.ps1", import.meta.url), "utf8");
  assert.match(script, /scripts = @\('signins\.js', 'passwordrules\.js', 'nativeport\.js', 'profiles\.js', 'background\.js'\)/);
  assert.match(readFileSync(new URL("./background.js", import.meta.url), "utf8"), /importScripts\("passwordrules\.js"\)/);
});
