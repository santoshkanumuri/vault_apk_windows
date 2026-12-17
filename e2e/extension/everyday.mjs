// Everyday forms (sign-ups, delivery and address look-ups), driven like a user: click the first
// details field, pick a saved profile from Nuvori's list, then report what filled, what stayed
// empty, whether the values survive the page redrawing, and whether each profile shows once.
// Never submits. Fake test profiles only.
//   HEADED=1 node everyday.mjs [site ...]
import fs from "node:fs";
import path from "node:path";
import * as d from "./lib/driver.mjs";
import { seedVault, register, unregister } from "./setup.mjs";

const only = process.argv.slice(2).map((a) => a.toLowerCase());

const HOME = { name: "Jordan Rivera", email: "jordan.rivera.test@example.com", phone: "(510) 555-0147", birthDate: "1990-07-04",
  address1: "2150 Shattuck Ave", address2: "", unit: "Apt 4B", city: "Berkeley", state: "CA", postalCode: "94704", country: "United States" };
const WORK = { name: "Jordan Rivera", email: "jrivera.work@example.com", phone: "(415) 555-0199",
  address1: "500 Howard St", address2: "", unit: "Suite 300", city: "San Francisco", state: "CA", postalCode: "94105", country: "United States" };

const clickText = (re) => async (page) => {
  await page.locator("a, button").filter({ hasText: re }).first().click({ timeout: 10000 });
  await d.sleep(5000);
};

const SITES = [
  { key: "usps", url: "https://tools.usps.com/zip-code-lookup.htm?byaddress" },
  { key: "dominos", url: "https://www.dominos.com/en/pages/order/", open: clickText(/^\s*Delivery\s*$/i) },
  // IKEA shows its own "verifying your session" screen for about 20 seconds, then reloads.
  { key: "ikea", url: "https://www.ikea.com/us/en/profile/signup/", settle: 35000 },
  { key: "target", url: "https://www.target.com/login?client_id=ecom-web-1.0.0&ui_namespace=ui-default&back_button_action=browser&keep_me_signed_in=true&kmsi_default=false&actions=create_session_create_account" },
  { key: "macys", url: "https://www.macys.com/account/createaccount" },
  { key: "lowes", url: "https://www.lowes.com/mylowes/createaccount" },
  { key: "walgreens", url: "https://www.walgreens.com/register/regpersonalinfo" },
  { key: "kohls", url: "https://www.kohls.com/myaccount/kohls_login.jsp" },
];

async function dismissBanners(page) {
  for (const re of [/^\s*(Accept( All)?( Cookies)?|Allow All|I Agree|Agree|Got it|OK)\s*$/i, /^\s*(Close|No thanks|Dismiss)\s*$/i]) {
    for (const loc of await page.locator("button, a[role=button]").filter({ hasText: re }).all()) {
      if (await loc.isVisible().catch(() => false)) { await loc.click({ timeout: 3000 }).catch(() => {}); await d.sleep(600); }
    }
  }
}

/** Every visible fillable field, tagged so it can be found again: label, attributes, value. */
async function fields(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll("input, select, textarea").forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (["hidden", "submit", "button", "checkbox", "radio", "image", "file"].includes(el.type) || r.width < 4 || r.height < 4 || s.visibility === "hidden" || s.display === "none" || el.disabled) return;
      if (!el.dataset.ev) el.dataset.ev = String(i);
      const label = ((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute("aria-label") || el.placeholder || el.name || el.id || "").trim().replace(/\s+/g, " ").slice(0, 45);
      const value = el.tagName === "SELECT" ? (el.selectedOptions[0]?.text || "") : el.value;
      out.push({ ev: el.dataset.ev, tag: el.tagName.toLowerCase(), type: el.type, ac: el.getAttribute("autocomplete") || "", label, value, invalid: el.getAttribute("aria-invalid") });
    });
    return out;
  });
}
const loc = (page, f) => page.locator(`[data-ev="${f.ev}"]`);
/** A real mouse click on the field's own spot, as a user does (a floating label on top passes it on). */
async function clickAt(page, l) {
  await l.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  const box = await l.boundingBox();
  if (!box) throw new Error("field has no box");
  await page.mouse.click(box.x + Math.min(40, box.width / 2), box.y + box.height / 2);
}
const isSecret = (f) => f.type === "password" || /password|captcha|search|promo|coupon/i.test(f.label);

async function check(page) {
  const before = await fields(page);
  const candidates = before.filter((f) => !isSecret(f) && f.tag !== "select").slice(0, 6);
  if (!candidates.length) throw new Error("no form fields visible");
  // Click fields in order, as a user would, until Nuvori offers addresses.
  let list = null, clicked = null;
  for (const f of candidates) {
    // No Escape here: it closes a site's own dialog (Domino's delivery address) along with ours.
    try { await clickAt(page, loc(page, f)); } catch { continue; }
    list = await d.waitForSurface(page, (s) => s.kind === "list" && s.options.length > 0, { timeout: 3500 });
    if (!list) { await page.keyboard.press("ArrowDown"); list = await d.waitForSurface(page, (s) => s.kind === "list" && s.options.length > 0, { timeout: 2500 }); }
    if (list) { clicked = f; break; }
  }
  const out = { fields: before.length, clicked: clicked?.label, list: list?.options.map((o) => o.text) || [], fail: [], notes: [] };
  if (!list) { out.fail.push(`no Nuvori list on: ${candidates.map((c) => c.label).join(" | ")}`); return out; }
  const texts = out.list;
  const repeats = texts.filter((t, i) => texts.indexOf(t) !== i);
  if (repeats.length) out.fail.push(`repeated options: ${repeats.join(" | ")}`);
  if (!texts.some((t) => /Shattuck|Home/i.test(t))) out.fail.push("Home profile not offered");
  if (texts.filter((t) => /Shattuck|Home/i.test(t)).length > 1) out.fail.push("Home profile offered more than once");

  await d.clickInSurface(page, list, /Shattuck|Home/);
  await d.sleep(1500);
  const filled = await fields(page);
  out.filled = filled.filter((f) => !isSecret(f)).map((f) => ({ label: f.label, ac: f.ac, value: f.value, was: before.find((b) => b.ev === f.ev)?.value ?? "(new)" }));
  await d.shot(page, `everyday-fill-${page.__key}`);

  // Stays put: type and delete one key in the last filled field, click away, wait.
  const changed = out.filled.filter((f) => f.value && f.value !== f.was);
  if (changed.length < 2) out.fail.push(`only ${changed.length} field(s) filled from one pick`);
  if (changed.length) {
    const last = filled.find((f) => f.label === changed[changed.length - 1].label);
    try {
      const l = loc(page, last);
      await clickAt(page, l);
      const before = await l.inputValue();
      await page.keyboard.press("End"); await page.keyboard.type("x");
      if ((await l.inputValue()).length > before.length) await page.keyboard.press("Backspace");
    } catch { /* covered field */ }
  }
  await page.keyboard.press("Escape").catch(() => {});
  await page.keyboard.press("Tab");
  await d.sleep(4000);
  const later = await fields(page);
  for (const f of changed) {
    const now = later.find((l) => l.label === f.label);
    if (!now) out.notes.push(`field "${f.label}" disappeared after redraw`);
    else if (now.value !== f.value) out.fail.push(`"${f.label}" changed after redraw: "${f.value}" -> "${now.value}"`);
    else if (now.invalid === "true") out.fail.push(`"${f.label}" filled but the site marks it invalid`);
  }
  await d.shot(page, `everyday-after-${page.__key}`);
  return out;
}

seedVault({});
d.patchState((s) => {
  s.vault = s.vault.filter((e) => e.type !== "AUTOFILL");
  s.vault.push({ id: "profile-home", type: "AUTOFILL", title: "Home", profile: HOME }, { id: "profile-work", type: "AUTOFILL", title: "Work", profile: WORK });
});
register();
const { context } = await d.launch({ profile: "everyday" });
const results = [];
try {
  for (const site of SITES.filter((s) => !only.length || only.includes(s.key))) {
    const page = await context.newPage();
    page.__key = site.key;
    try {
      const response = await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 60000 });
      await d.sleep(site.settle || 8000);
      await dismissBanners(page); // before opening: a site's own dialog may have a "Close" button
      if (site.open) await site.open(page);
      const r = { key: site.key, status: response?.status(), at: page.url(), title: await page.title(), ...(await check(page)) };
      r.key = site.key;
      results.push(r);
      console.log(`\n### ${site.key} ${r.fail.length ? "FAIL" : "PASS"} (HTTP ${r.status}, ${r.title})`);
      console.log(`   clicked "${r.clicked}"; list: ${r.list.join(" | ")}`);
      for (const f of r.filled || []) console.log(`   ${f.value && f.value !== f.was ? "FILLED" : "empty "} ${f.label} [${f.ac}] = "${f.value}"`);
      for (const n of r.notes) console.log(`   - ${n}`);
      for (const f of r.fail) console.log(`   ! ${f}`);
    } catch (error) {
      results.push({ key: site.key, fail: [error.message.split("\n")[0]] });
      console.log(`\n### ${site.key} ERROR ${error.message.split("\n")[0]}`);
      await d.shot(page, `everyday-error-${site.key}`);
    }
    await page.close().catch(() => {});
    await d.sleep(2500);
  }
} finally {
  await context.close();
  unregister();
}
fs.writeFileSync(path.join(d.STATE_DIR, "everyday-results.json"), JSON.stringify(results, null, 2));
