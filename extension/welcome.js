// The welcome page, opened once when the extension is installed (background.js, runtime.onInstalled),
// and from the popup's "Setup help". It says whether this computer can use Nuvori at all, and on
// Windows whether Nuvori for Windows answers, with the next step for each case (connect.js).
// It checks again when the user comes back to the tab (after installing or opening Nuvori) and on
// Check again. It uses only the background's status ping and the unlock window; nothing secret.
// Once connected and unlocked it reads "Ready in Zen" (ready.js): let Nuvori save passwords instead
// of the browser, pin Nuvori, and sign back in to the usual sites (names, https origins and logos from
// the background, never a username or a password).

const $ = (selector) => document.querySelector(selector);
const chip = $("#state-chip");
const chipText = $("#state-chip-text");
const title = $("#state-title");
const lead = $("#state-lead");
const steps = $("#state-steps");
const note = $("#state-note");
const getApp = $("#get-app");
const startApp = $("#start-app");
const checkAgain = $("#check-again");
const checkMessage = $("#check-message");

/** A check started less than this long ago isn't repeated when the tab is shown again. */
const RECHECK_GAP_MS = 1500;
const C = globalThis.NuvoriConnect;
const R = globalThis.NuvoriReady;
const BS = globalThis.NuvoriBrowserSettings;
const A = globalThis.NuvoriAvatar;
const ready = $("#ready");
const readySaving = $("#ready-saving");
const readySavingTitle = $("#ready-saving-title");
const readySavingNote = $("#ready-saving-note");
const readyPin = $("#ready-pin");
const readySitesRow = $("#ready-sites-row");
const readySites = $("#ready-sites");

let os = "";
let state = "checking";
let checking = null;
let lastCheck = 0;

function render(next) {
  state = next;
  const view = C.view(next);
  chip.dataset.state = view.chip;
  chipText.textContent = view.chipText;
  title.textContent = view.title;
  lead.textContent = view.lead;
  steps.replaceChildren(...view.steps.map((text) => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
  note.textContent = view.note;
  note.hidden = !view.note;
  getApp.hidden = !view.store;
  getApp.textContent = next === "missing" ? "Get it from the Microsoft Store" : "Open the Microsoft Store";
  startApp.hidden = !view.start;
  startApp.textContent = view.start || "Start Nuvori";
  checkAgain.hidden = !view.recheck;
  const isReady = next === "ready" && Boolean(R && BS && ready);
  if (ready) ready.hidden = !isReady;
  if (isReady) {
    // The pin step is a row of its own now.
    note.hidden = true;
    const words = R.heading(browserLabel);
    title.textContent = words.title;
    lead.textContent = words.lead;
    void showReady();
  }
}

// ---------------------------------------------------------------------------
// Ready in this browser

let browserLabel = "";
let named = null;
let sitesShown = false;

/** This browser's name, once: Firefox's forks name themselves; Chromium browsers by their brand. */
function nameBrowser() {
  named ||= (async () => {
    let firefox = "";
    try { firefox = (await globalThis.browser?.runtime?.getBrowserInfo?.())?.name || ""; } catch { firefox = ""; }
    const agent = globalThis.navigator || {};
    browserLabel = R.browserName({ firefox, brands: agent.userAgentData?.brands || [], brave: Boolean(agent.brave), userAgent: agent.userAgent || "" });
    return browserLabel;
  })();
  return named;
}

async function showSaving() {
  readySavingTitle.textContent = R.savingLabel(browserLabel);
  const state = (await BS.hasPrivacyPermission()) ? await BS.readPrivacy("passwordSavingEnabled") : null;
  readySaving.checked = BS.ours(state);
  readySaving.disabled = Boolean(state && BS.BLOCKED_TEXT[state.levelOfControl]);
  if (state && BS.BLOCKED_TEXT[state.levelOfControl]) savingNote(BS.BLOCKED_TEXT[state.levelOfControl]);
}

function savingNote(text) {
  readySavingNote.textContent = text;
  readySavingNote.hidden = !text;
}

async function showPin() {
  let onToolbar = false;
  try { onToolbar = (await chrome.action?.getUserSettings?.())?.isOnToolbar === true; } catch { onToolbar = false; }
  readyPin.textContent = R.pinLine(BS.browserKind(), onToolbar);
}

/** A site's avatar: its logo from the app, else the tinted letter the apps draw. */
function siteAvatar(site) {
  const tile = document.createElement("span");
  tile.setAttribute("aria-hidden", "true");
  const letter = () => {
    tile.className = `avatar tint-${A ? A.tintIndex(site.name) : 0}`;
    tile.textContent = A ? A.monogram(site.name) : "";
  };
  const logo = A ? A.iconText(site.icon) : "";
  if (!logo) { letter(); return tile; }
  tile.className = "avatar avatar-site";
  const image = document.createElement("img");
  image.alt = "";
  image.addEventListener("error", letter, { once: true });
  image.src = `data:image/png;base64,${logo}`;
  tile.append(image);
  return tile;
}

/** The usual sites, asked once while unlocked; a locked or failed answer leaves the row hidden for a later check. */
async function showSites() {
  if (sitesShown) return;
  let answer;
  try { answer = await chrome.runtime.sendMessage({ action: "usual_sites" }); } catch { answer = null; }
  const sites = R.sites(answer);
  if (answer?.status === "ok") sitesShown = true;
  readySites.replaceChildren(...sites.map((site) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.className = "welcome-site";
    link.href = `${site.origin}/`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const text = document.createElement("span");
    text.className = "welcome-site-text";
    const name = document.createElement("span");
    name.className = "welcome-site-name";
    name.textContent = site.name;
    const host = document.createElement("span");
    host.className = "welcome-site-host";
    host.textContent = site.host;
    text.append(name, host);
    link.append(siteAvatar(site), text);
    item.append(link);
    return item;
  }));
  readySitesRow.hidden = sites.length === 0;
}

let showing = null;
function showReady() {
  showing ||= (async () => {
    await nameBrowser();
    if (state !== "ready") return;
    const words = R.heading(browserLabel);
    title.textContent = words.title;
    lead.textContent = words.lead;
    await Promise.all([showSaving(), showPin(), showSites()].map((step) => step.catch(() => undefined)));
  })().finally(() => { showing = null; });
  return showing;
}

readySaving?.addEventListener("change", async () => {
  const enable = Boolean(readySaving.checked);
  savingNote("");
  // Asked for from the click itself, as in the popup: no install-time warning.
  let result;
  if (enable && !(await BS.requestPrivacyPermission())) result = "denied";
  else {
    result = await BS.applyBrowserSettings("saving", enable);
    if (!enable) await BS.applyBrowserSettings("autofill", false);
  }
  savingNote(R.savingMessage(result, enable));
  await showSaving();
});

async function platform() {
  try { return (await chrome.runtime.getPlatformInfo?.())?.os || ""; } catch { return ""; }
}

/** Ask the background for the status (the popup's Test connection ping); one check at a time. */
function check() {
  if (checking) return checking;
  lastCheck = Date.now();
  checking = (async () => {
    if (!os) os = await platform();
    // Off Windows there's nothing to look for: say so without starting a host.
    if (os && os !== "win") { render("other_os"); return state; }
    if (state !== "checking") checkAgain.disabled = true;
    let result;
    try { result = await chrome.runtime.sendMessage({ action: "connection_status" }); } catch { result = { status: "error" }; }
    render(C.connectState({ os, status: result?.status || "error", hostError: result?.hostError || "" }));
    return state;
  })().finally(() => {
    checking = null;
    checkAgain.disabled = false;
  });
  return checking;
}

checkAgain.addEventListener("click", async () => {
  checkMessage.textContent = "";
  const before = state;
  await check();
  checkMessage.textContent = state === before && !["ready", "locked"].includes(state) ? "Still not connected. Follow the steps above, then check again." : "";
});

startApp.addEventListener("click", async () => {
  startApp.disabled = true;
  checkMessage.textContent = "";
  let result;
  try { result = await chrome.runtime.sendMessage({ action: "unlock_app" }); } catch { result = { status: "error" }; }
  startApp.disabled = false;
  const words = {
    ok: "Nuvori is unlocked.",
    locked: "Enter your master password in the Nuvori window.",
    starting: "Nuvori is starting. Enter your master password in its window.",
    unsupported: "This version of Nuvori for Windows can't be started from here. Open it from the Start menu, and update it.",
  };
  checkMessage.textContent = words[result?.status] || "Couldn't open Nuvori. Start it from the Windows Start menu.";
  await check();
});

// Coming back to the tab (after installing, opening or unlocking Nuvori) checks again.
const recheckWhenShown = () => {
  if (document.visibilityState === "visible" && state !== "other_os" && Date.now() - lastCheck >= RECHECK_GAP_MS) void check();
};
document.addEventListener("visibilitychange", recheckWhenShown);
window.addEventListener("focus", recheckWhenShown);

if (R && BS) void nameBrowser();
render("checking");
void check();
