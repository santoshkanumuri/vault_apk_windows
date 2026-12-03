// The welcome page, opened once when the extension is installed (background.js, runtime.onInstalled),
// and from the popup's "Setup help". It says whether this computer can use Nuvori at all, and on
// Windows whether Nuvori for Windows answers, with the next step for each case (connect.js).
// It checks again when the user comes back to the tab (after installing or opening Nuvori) and on
// Check again. It uses only the background's status ping and the unlock window; nothing secret.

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
}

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

render("checking");
void check();
