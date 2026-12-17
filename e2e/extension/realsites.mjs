// Real travel sites, driven like a user: click the sign-in field, pick a login from Nuvori's list,
// check the fill, check it survives the page redrawing, and check each saved login shows once.
// Never submits a form. The vault is the fake host's test vault, with fake accounts.
//   node realsites.mjs probe          list each page's fields and what Nuvori offers
//   node realsites.mjs [site ...]     run the fill checks
// The sites block headless browsers: run with HEADED=1.
import fs from "node:fs";
import path from "node:path";
import * as d from "./lib/driver.mjs";
import { probe, printRows } from "./lib/probe.mjs";
import { seedVault, register, unregister } from "./setup.mjs";

const args = process.argv.slice(2);
const PROBE = args[0] === "probe";
const only = args.filter((a) => a !== "probe").map((a) => a.toLowerCase());

const TRAVEL = [
  { id: "login-avis", type: "PASSWORD", title: "Avis", username: "avis.tester@example.com", password: "avis-test-pass-1", url: "https://www.avis.com" },
  { id: "login-hertz", type: "PASSWORD", title: "Hertz", username: "hertz.tester@example.com", password: "hertz-test-pass-2", url: "https://www.hertz.com" },
  { id: "login-enterprise", type: "PASSWORD", title: "Enterprise", username: "ent.tester", password: "ent-test-pass-3", url: "https://www.enterprise.com" },
  { id: "login-united-email", type: "PASSWORD", title: "United", username: "united.tester@example.com", password: "united-test-pass-4", url: "https://www.united.com" },
  { id: "login-united-mp", type: "PASSWORD", title: "United MileagePlus", username: "AB123456", password: "united-test-pass-5", url: "https://www.united.com" },
  { id: "login-marriott-1", type: "PASSWORD", title: "Marriott", username: "marriott.tester@example.com", password: "marriott-test-pass-6", url: "https://www.marriott.com" },
  { id: "login-marriott-2", type: "PASSWORD", title: "Marriott (member no.)", username: "123456789", password: "marriott-test-pass-7", url: "https://www.marriott.com" },
];

const clickText = (re) => async (page) => {
  const target = page.locator("a, button").filter({ hasText: re }).first();
  await target.click({ timeout: 10000 });
  await d.sleep(4000);
};

const SITES = [
  { key: "avis", url: "https://www.avis.com/en/loyalty-profile/avis-preferred/login", user: "#username", pass: null,
    pick: "avis.tester@example.com", expect: { user: "avis.tester@example.com" }, saved: 1 },
  { key: "hertz", url: "https://www.hertz.com/us/en", open: clickText(/^\s*Login\s*$/), user: "#email", pass: "#password",
    pick: "hertz.tester@example.com", expect: { user: "hertz.tester@example.com", pass: "hertz-test-pass-2" }, saved: 1 },
  { key: "enterprise", url: "https://www.enterprise.com/en/account.html", user: "#username", pass: "#password",
    pick: "ent.tester", expect: { user: "ent.tester", pass: "ent-test-pass-3" }, saved: 1 },
  { key: "united", url: "https://www.united.com/en/us", open: clickText(/^\s*Sign in\s*$/), user: "#MPIDEmailField", pass: null,
    pick: "AB123456", expect: { user: "AB123456", pass: "united-test-pass-5" }, saved: 2 },
  { key: "marriott", url: "https://www.marriott.com/signIn.mi", user: "input[name='input-text-Email or Member Number']", pass: "input[type=password]",
    pick: "123456789", expect: { user: "123456789", pass: "marriott-test-pass-7" }, saved: 2 },
];

// First visible text/email field and first visible password field, when a site gives no fixed selector.
async function findFields(page, site) {
  const visible = async (sel) => {
    for (const loc of await page.locator(sel).all()) if (await loc.isVisible().catch(() => false)) return loc;
    return null;
  };
  const user = site.user ? page.locator(site.user).first()
    : await visible("input[type=email], input[type=text]:not([readonly]), input:not([type])");
  const pass = site.pass ? page.locator(site.pass).first() : await visible("input[type=password]");
  return { user, pass: pass && (await pass.isVisible().catch(() => false)) ? pass : null };
}

async function openList(page, field) {
  await clickAt(page, field);
  let list = await d.listSurface(page, { timeout: 5000 });
  if (!list) { await page.keyboard.press("ArrowDown"); list = await d.listSurface(page, { timeout: 4000 }); }
  return list;
}
const val = (loc) => loc ? loc.inputValue({ timeout: 4000 }).catch(() => "<missing>") : Promise.resolve(null);
const invalid = (loc) => loc ? loc.getAttribute("aria-invalid").catch(() => null) : Promise.resolve(null);

/** Each saved login once: no repeated option, and the count matches what the site has saved. */
function onceEach(list, saved) {
  const texts = list.options.map((o) => o.text);
  const repeats = texts.filter((t, i) => texts.indexOf(t) !== i);
  return { texts, ok: !repeats.length && texts.length === saved, repeats };
}

/** Type one key in a field and delete it: a React form re-renders, and drops a fill it never registered. */
async function nudge(page, loc) {
  await clickAt(page, loc);
  const before = await loc.inputValue();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  // A field at its maxlength ignores the "x": deleting then would remove a real character.
  if ((await loc.inputValue()).length > before.length) await page.keyboard.press("Backspace");
  await d.sleep(800);
}

/** A real mouse click on the field's own spot, as a user does (a floating label on top passes it on). */
async function clickAt(page, loc) {
  await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  const box = await loc.boundingBox();
  if (!box) return loc.click({ timeout: 5000 });
  await page.mouse.click(box.x + Math.min(40, box.width / 2), box.y + box.height / 2);
}

/** Close cookie and consent banners the way a user would, so they don't cover the form. */
async function dismissBanners(page) {
  for (const re of [/^\s*(Accept( All)?( Cookies)?|Allow All|I Agree|Agree|Got it|OK)\s*$/i, /^\s*Close\s*$/i]) {
    for (const loc of await page.locator("button, a[role=button]").filter({ hasText: re }).all()) {
      if (await loc.isVisible().catch(() => false)) { await loc.click({ timeout: 3000 }).catch(() => {}); await d.sleep(800); }
    }
  }
}

async function check(page, site) {
  await dismissBanners(page);
  const notes = [];
  const fail = [];
  const { user, pass } = await findFields(page, site);
  if (!user) throw new Error("no sign-in field found");

  // 1. Nuvori's list on the username field
  const list = await openList(page, user);
  if (!list) throw new Error("no Nuvori list on the username field");
  const once = onceEach(list, site.saved);
  notes.push(`list: ${once.texts.join(" | ")}`);
  if (!once.ok) fail.push(`list shows ${once.texts.length} options for ${site.saved} saved${once.repeats.length ? `, repeated: ${once.repeats.join(", ")}` : ""}`);

  // 2. Pick with a real click
  await d.clickInSurface(page, list, site.pick);
  await d.sleep(1200);
  const after = { user: await val(user), pass: await val(pass) };
  if (after.user !== site.expect.user) fail.push(`username after fill: "${after.user}"`);
  if (site.expect.pass && pass && after.pass !== site.expect.pass) fail.push(`password after fill: "${after.pass ? "•".repeat(after.pass.length) : after.pass}"`);
  if (site.expect.pass && !pass) notes.push("password field not on this step (identifier first)");
  await d.shot(page, `fill-${site.key}`);

  // 3. Stays put: the page re-renders from its own state, then focus leaves and time passes.
  if (pass) await nudge(page, pass);
  await nudge(page, user);
  await page.keyboard.press("Tab"); // leave the field without closing a sign-in panel
  await d.sleep(4000);
  const later = { user: await val(user), pass: await val(pass) };
  if (later.user !== after.user) fail.push(`username changed after redraw: "${after.user}" -> "${later.user}"`);
  if (pass && later.pass !== after.pass) fail.push(`password changed after redraw (${after.pass?.length} -> ${later.pass?.length} chars)`);
  const flags = { user: await invalid(user), pass: await invalid(pass) };
  if (flags.user === "true" || flags.pass === "true") fail.push(`site marks a filled field invalid: ${JSON.stringify(flags)}`);
  notes.push(`after redraw + 4 s: username ${later.user === site.expect.user ? "kept" : "LOST"}${pass ? `, password ${later.pass === site.expect.pass ? "kept" : "LOST"}` : ""}`);

  // 4. The list again, on the password field: still one entry per saved login.
  if (pass) {
    await page.keyboard.press("Escape").catch(() => {});
    const again = await openList(page, pass);
    if (!again) notes.push("no list on the password field");
    else {
      const o2 = onceEach(again, site.saved);
      if (!o2.ok) fail.push(`password-field list: ${o2.texts.join(" | ")}`);
      else notes.push(`password-field list once each (${o2.texts.length})`);
    }
    await page.keyboard.press("Escape").catch(() => {});
  }
  await d.shot(page, `after-${site.key}`);
  return { notes, fail };
}

seedVault();
d.patchState((s) => { s.vault.push(...TRAVEL); });
register();
const { context, worker } = await d.launch({ profile: "realsites" });
const results = [];
try {
  for (const site of SITES.filter((s) => !only.length || only.includes(s.key))) {
    const page = await context.newPage();
    try {
      const response = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 60000 });
      await d.sleep(7000);
      if (site.open) await site.open(page);
      console.log(`\n### ${site.key}: HTTP ${response?.status()} -> ${page.url()}`);
      if (PROBE) { printRows(site.key, await probe(page)); await d.shot(page, `probe-${site.key}`); }
      else {
        const { notes, fail } = await check(page, site);
        results.push({ site: site.key, ok: !fail.length, notes, fail });
        console.log(`${fail.length ? "FAIL" : "PASS"} ${site.key}`);
        for (const n of notes) console.log(`   - ${n}`);
        for (const f of fail) console.log(`   ! ${f}`);
      }
    } catch (error) {
      results.push({ site: site.key, ok: false, notes: [], fail: [error.message.split("\n")[0]] });
      console.log(`ERROR ${site.key}: ${error.message.split("\n")[0]}`);
      await d.shot(page, `error-${site.key}`);
    }
    await page.close().catch(() => {});
    await d.sleep(3000);
  }
  const diag = await d.diagnostics(worker).catch(() => []);
  if (diag.length) console.log("\nextension diagnostics:", JSON.stringify(diag.slice(-10)));
} finally {
  await context.close();
  unregister();
}
if (!PROBE) fs.writeFileSync(path.join(d.STATE_DIR, "realsites-results.json"), JSON.stringify(results, null, 2));
