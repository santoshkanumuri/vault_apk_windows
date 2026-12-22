const HOST_NAME = "com.nuvori.desktop";

const $ = (selector) => document.querySelector(selector);
const site = $("#site");
const message = $("#message");
const findButton = $("#find");
const choices = $("#choices");
const captureButton = $("#capture");
const saveButton = $("#save");
const cancelSaveButton = $("#cancel-save");
const saveReview = $("#save-review");
const saveSummary = $("#save-summary");
const pendingList = $("#pending");
const pendingEmpty = $("#pending-empty");
const connection = $("#connection");
const connectionText = $("#connection-text");
const setupPanel = $("#setup");
const setupTitle = $("#setup-title");
const setupLead = $("#setup-lead");
const setupStore = $("#setup-store");
const reviewPassword = $("#review-password");
const showPassword = $("#show-password");
const emptyAccounts = $("#accounts-empty");
const retryPendingButton = $("#retry-pending");
const inlineToggle = $("#inline-toggle");
const startupUnlockToggle = $("#startup-unlock-toggle");
const codesSection = $("#codes-section");
const codesList = $("#codes");
const itemSections = { card: [$("#cards-section"), $("#cards")], profile: [$("#profiles-section"), $("#profiles")] };
// Settings switches stored in chrome.storage.local (all on by default).
const SWITCHES = { "#fill-cards-toggle": "fillCards", "#fill-profiles-toggle": "fillProfiles", "#fill-codes-toggle": "fillCodes", "#save-details-toggle": "saveDetails" };
const unlockButton = $("#unlock-app");
const saveNameRow = $("#save-name-row");
const saveName = $("#save-name");
const searchSection = $("#search-section");
const searchInput = $("#login-search");
const searchStatus = $("#search-status");
const searchResults = $("#search-results");
const searchConfirm = $("#search-confirm");
const searchConfirmText = $("#search-confirm-text");
const searchConfirmFill = $("#search-confirm-fill");
const searchConfirmCancel = $("#search-confirm-cancel");

const ICON = {
  key: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>',
  user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
  card: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 10h20"/></svg>',
  // Lucide "fingerprint": the passkey mark of the Windows app's Passwords list and Android's lists.
  fingerprint: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/></svg>',
  // Lucide "star", filled: a login the user starred, as in the Windows app's lists.
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>',
  flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>',
};

let tabId;
let origin;
let capturedLogin;
let busy = false;
// Looking up this site's accounts. Only the Find button waits for it: the rest of the popup stays
// usable, so a click while the list loads (or while a locked vault is retried) is never swallowed.
let finding = false;
let retryTimer;
let retryDelay = 2000;
let pendingLoaded = false;
// Additive host capabilities, from the background's cached "status" response.
let features = [];
const supports = (feature) => features.includes(feature);

async function loadFeatures() {
  try {
    const result = await chrome.runtime.sendMessage({ action: "host_features" });
    features = Array.isArray(result?.features) ? result.features : [];
  } catch { features = []; }
  showSearch();
  showSameSite();
  return features;
}

/** A login name for "login_title" hosts: no control characters, at most 256 characters. */
function cleanTitle(value) {
  // Control characters become spaces; format characters (zero-width, bidi overrides such as U+202E) are removed.
  return String(value || "").replace(/\p{Cc}/gu, " ").replace(/\p{Cf}/gu, "").slice(0, 256).trim();
}

// ---------------------------------------------------------------------------
// Connection state

const CONNECTION_TEXT = { ready: "Connected · Unlocked", locked: "Locked", offline: "Not connected", checking: "Checking…", unsupported: "Not checked" };

// "offline" causes: "host" (the browser found no host for this extension), "app" (the host answered
// that Nuvori isn't running) or "offline" (the host didn't answer). `hostError` is "forbidden" when
// the host doesn't accept this extension (an older Nuvori). `platformOs` comes from getPlatformInfo.
const CAUSE_STATUS = { host: "host_missing", app: "desktop_unavailable", offline: "offline" };
let platformOs = "";
let setupStatus = "";
let setupHostError = "";
let lastSeen = "";

function setConnection(state, text = CONNECTION_TEXT[state], cause, hostError = "") {
  connection.dataset.state = state;
  if (connectionText) connectionText.textContent = text;
  // Nuvori can show its unlock window, or start in the background, unless the host itself is missing.
  if (unlockButton) unlockButton.hidden = !(state === "locked" || (state === "offline" && cause !== "host"));
  setupStatus = state === "offline" ? CAUSE_STATUS[cause] || "offline" : "";
  setupHostError = hostError;
  renderSetup();
  // The popup talks to the host itself: tell the background, so the toolbar icon shows the same.
  const seen = state === "ready" ? "ok" : state === "locked" ? "locked" : setupStatus;
  if (seen && seen !== lastSeen) {
    lastSeen = seen;
    chrome.runtime.sendMessage({ action: "connection_seen", status: seen })?.catch?.(() => {});
  }
}

/** The setup notice: what to do while Nuvori for Windows can't be reached (the words are in connect.js). */
function renderSetup() {
  if (!setupPanel) return;
  setupPanel.hidden = !setupStatus;
  const C = globalThis.NuvoriConnect;
  if (!setupStatus || !C) return;
  const state = C.connectState({ os: platformOs, status: setupStatus, hostError: setupHostError });
  const view = C.view(state);
  if (setupTitle) setupTitle.textContent = C.shortTitle(state);
  if (setupLead) setupLead.textContent = view.short || view.lead;
  if (setupStore) setupStore.hidden = !view.store;
}

function logEvent(action, status, eventOrigin) {
  // Action, status and site only. Never usernames or passwords.
  chrome.runtime.sendMessage({ action: "log_event", event: { action, status, origin: eventOrigin } })?.catch?.(() => {});
}

function makeRequest(action, requestOrigin, details = {}) {
  return {
    version: 2,
    requestId: crypto.randomUUID(),
    action,
    origin: requestOrigin,
    ...details,
  };
}

// The popup's own host connection: open while the popup is, so its first load and each click after
// it reuse one running host instead of starting a new one per request (nativeport.js).
let hostClient = null;

function hostSend(request) {
  if (typeof NuvoriNativePort === "undefined") return chrome.runtime.sendNativeMessage(HOST_NAME, request);
  hostClient ||= NuvoriNativePort.create(chrome.runtime, HOST_NAME, { idleMs: 60 * 1000 });
  return hostClient.send(request);
}

async function callHost(request) {
  try {
    const response = await hostSend(request);
    logEvent(request.action, response?.status || "empty", request.origin);
    if (response?.status === "locked") setConnection("locked");
    else if (response?.status === "desktop_unavailable") setConnection("offline", CONNECTION_TEXT.offline, "app");
    else if (["ok", "selection_expired", "saved", "already_saved", "needs_save", "account_exists", "copy_failed"].includes(response?.status)) setConnection("ready");
    return response;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // Chrome: "...not found" or "...forbidden" (a host that doesn't list this extension); Firefox: "No such native application".
    const missing = /not found|not registered|specified native messaging host|forbidden|no such native application|does not have permission/i.test(detail);
    setConnection("offline", CONNECTION_TEXT.offline, missing ? "host" : "offline", /forbidden|does not have permission/i.test(detail) ? "forbidden" : "");
    logEvent(request.action, missing ? "host_missing" : "offline", request.origin);
    throw new Error(missing
      ? "Nuvori for Windows isn't connected to this browser. See the steps above."
      : "Open Nuvori on Windows and unlock your vault. Retrying the connection...");
  }
}

/** Ask the background to ping the host; it also refreshes the feature list. */
async function checkConnection() {
  setConnection("checking");
  let result;
  try { result = await chrome.runtime.sendMessage({ action: "connection_status" }); } catch { result = { status: "offline" }; }
  if (Array.isArray(result?.features)) { features = result.features; showSearch(); }
  if (result?.status === "ok") { setConnection("ready"); return "ready"; }
  if (result?.status === "locked") { setConnection("locked"); return "locked"; }
  const cause = result?.status === "host_missing" ? "host" : result?.status === "desktop_unavailable" ? "app" : "offline";
  setConnection("offline", CONNECTION_TEXT.offline, cause, result?.hostError === "forbidden" ? "forbidden" : "");
  return "offline";
}

// ---------------------------------------------------------------------------
// General UI

function showMessage(text) {
  message.textContent = text;
}

function setBusy(value) {
  busy = value;
  findButton.disabled = value || finding;
  captureButton.disabled = value || !origin;
  saveButton.disabled = value;
  cancelSaveButton.disabled = value;
  showPassword.disabled = value;
  retryPendingButton.disabled = value;
  for (const button of choices.querySelectorAll("button")) button.disabled = value;
  if (searchResults) for (const button of searchResults.querySelectorAll("button")) button.disabled = value;
  if (searchConfirmFill) searchConfirmFill.disabled = value;
  for (const button of $("#same-site")?.querySelectorAll("button") || []) button.disabled = value;
}

function selectView(name) {
  for (const tab of document.querySelectorAll("[data-view]")) {
    const selected = tab.dataset.view === name;
    tab.setAttribute("aria-selected", String(selected));
    const view = document.querySelector(`#view-${tab.dataset.view}`);
    if (view) view.hidden = !selected;
  }
  if (name !== "site") clearCapture();
  if (name === "settings") void loadDiagnostics();
}

for (const tab of document.querySelectorAll("[data-view]")) tab.addEventListener("click", () => selectView(tab.dataset.view));

/** One of the static ICON drawings as an SVG element (parsed, never assigned as HTML). */
function svgIcon(name) {
  if (typeof DOMParser !== "function" || !ICON[name]) return null;
  const markup = ICON[name].replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
  const parsed = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  return parsed?.nodeName === "svg" ? document.importNode(parsed, true) : null;
}

function iconNode(name, className = "") {
  const span = document.createElement("span");
  if (className) span.className = className;
  const icon = svgIcon(name);
  if (icon) span.append(icon);
  return span;
}

function iconButton(name, label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-btn";
  button.setAttribute("aria-label", label);
  button.title = label;
  const icon = svgIcon(name);
  if (icon) button.append(icon);
  button.addEventListener("click", onClick);
  return button;
}

function textButton(text, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

async function currentHttpsTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) throw new Error("Open a secure website first.");
  const parsed = new URL(tab.url);
  if (parsed.protocol !== "https:") throw new Error("Nuvori fills passwords only on HTTPS sites.");
  return { tabId: tab.id, origin: parsed.origin };
}

async function sameTabStillOpen() {
  const current = await currentHttpsTab();
  if (current.tabId !== tabId || current.origin !== origin) {
    throw new Error("The active tab changed. Reopen Nuvori and choose an account again.");
  }
}

// ---------------------------------------------------------------------------
// Manual "Review this page's login" flow

function clearCapture() {
  capturedLogin = undefined;
  saveReview.hidden = true;
  reviewPassword.value = "";
  reviewPassword.type = "password";
  showPassword.textContent = "Show";
  showPassword.setAttribute("aria-label", "Show password");
  showPassword.setAttribute("aria-pressed", "false");
}

showPassword.addEventListener("click", () => {
  const visible = reviewPassword.type === "password";
  reviewPassword.type = visible ? "text" : "password";
  showPassword.textContent = visible ? "Hide" : "Show";
  showPassword.setAttribute("aria-label", visible ? "Hide password" : "Show password");
  showPassword.setAttribute("aria-pressed", String(visible));
});

function readLoginForm(expectedOrigin, allowPasswordOnly = false) {
  if (location.origin !== expectedOrigin) return null;
  for (let current = window; current !== current.top; current = current.parent) {
    const frame = current.frameElement;
    if (!frame) return null;
    const rect = frame.getBoundingClientRect();
    const style = frame.ownerDocument.defaultView.getComputedStyle(frame);
    if (!rect.width || !rect.height || style.visibility === "hidden" ||
        frame.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== frame) return null;
  }
  const inputs = (root) => {
    const found = [...root.querySelectorAll("input")];
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) found.push(...inputs(element.shadowRoot));
    return found;
  };
  const visible = (input) => {
    const rect = input.getBoundingClientRect();
    const style = getComputedStyle(input);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden" &&
      input.getRootNode().elementFromPoint?.(rect.x + rect.width / 2, rect.y + rect.height / 2) === input;
  };
  const passwords = inputs(document).filter((input) => input.type === "password" && visible(input) && !input.disabled);
  if (passwords.length < 1 || passwords.length > 2 || !passwords[0].value ||
      passwords.some((input) => input.value !== passwords[0].value)) return null;
  const form = passwords[0].form;
  const fields = form ? inputs(form) : inputs(passwords[0].getRootNode());
  const username = fields.find((input) => visible(input) && !input.disabled && !input.readOnly &&
    (input.autocomplete === "username" || input.type === "email") && input.value.trim()) ||
    fields.find((input) => visible(input) && !input.disabled && !input.readOnly &&
      ["text", "email"].includes(input.type) && input.value.trim());
  if (passwords[0].value.length > 4096) return null;
  if (!username) {
    // Password-only sign-in (host "password_only"): one password field, and never a numeric PIN.
    const mode = String(passwords[0].getAttribute?.("inputmode") || "").toLowerCase();
    if (!allowPasswordOnly || passwords.length !== 1 || mode === "numeric" || mode === "decimal") return null;
    return { username: "", password: passwords[0].value };
  }
  if (username.value.trim().length > 1024) return null;
  return { username: username.value.trim(), password: passwords[0].value };
}

captureButton.addEventListener("click", async () => {
  clearCapture();
  setBusy(true);
  try {
    const current = await currentHttpsTab();
    const frames = await chrome.scripting.executeScript({
      target: { tabId: current.tabId, allFrames: true },
      func: readLoginForm, args: [current.origin, supports("password_only")],
    });
    const matches = frames.filter((frame) => typeof frame.result?.username === "string" && frame.result?.password);
    if (matches.length !== 1) throw new Error("Enter a username and password in one visible sign-in form, then try again.");
    capturedLogin = { ...matches[0].result, tabId: current.tabId, origin: current.origin };
    const host = new URL(current.origin).host;
    saveSummary.textContent = `Save ${capturedLogin.username || "a login with no username"} for ${host}?`;
    if (saveNameRow) saveNameRow.hidden = !supports("login_title");
    if (saveName) saveName.value = host.replace(/^www\./, "");
    reviewPassword.value = capturedLogin.password;
    saveReview.hidden = false;
    showMessage("Check the account, then choose Save login.");
  } catch (error) {
    clearCapture();
    showMessage(error.message);
  } finally {
    setBusy(false);
  }
});

cancelSaveButton.addEventListener("click", clearCapture);

saveButton.addEventListener("click", async () => {
  if (!capturedLogin) return;
  setBusy(true);
  try {
    const current = await currentHttpsTab();
    if (current.tabId !== capturedLogin.tabId || current.origin !== capturedLogin.origin) {
      throw new Error("The tab changed. Review the login again.");
    }
    const details = { username: capturedLogin.username, password: capturedLogin.password };
    const title = supports("login_title") ? cleanTitle(saveName?.value) : "";
    if (title) details.title = title; // Older hosts reject unknown fields, so only when supported.
    const response = await callHost(makeRequest("seal_login", capturedLogin.origin, details));
    if (response?.status !== "sealed" || !response.sealedLogin) {
      throw new Error(response?.message || "The Windows host could not encrypt this login. Update the native host and try again.");
    }
    const queued = await chrome.runtime.sendMessage({
      action: "queue_login", origin: capturedLogin.origin, sealed: response.sealedLogin,
    });
    if (queued?.status === "error") throw new Error(queued.message);
    clearCapture();
    showMessage(queued?.status === "saved" || queued?.status === "already_saved"
      ? "Saved in your Windows vault."
      : queued?.status === "review" ? "A different password is already saved. Open Pending to review the update."
      : "Encrypted locally. Nuvori saves it after the Windows vault unlocks.");
    await refreshPending();
  } catch (error) {
    showMessage(error.message);
  } finally {
    setBusy(false);
  }
});

// ---------------------------------------------------------------------------
// Pending queue

function pendingRow(item) {
  const row = document.createElement("li");
  row.className = "pending-row";
  const host = document.createElement("span");
  host.className = "pending-host";
  try { host.textContent = new URL(item.origin).host; } catch { host.textContent = item.origin; }
  const state = document.createElement("div");
  state.className = "pending-state";
  const text = document.createElement("span");
  if (item.state === "review") {
    state.dataset.tone = "warning";
    state.append(iconNode("info"));
    const count = item.choices?.length || 0;
    // "same_site_logins": an account saved for another page of this site names that page.
    const elsewhere = count === 1 && item.choices[0].related === true && item.choices[0].site ? ` on ${item.choices[0].site}` : "";
    text.textContent = count > 1 ? "Choose which saved account to update."
      : item.canUpdate ? `A different password is saved${item.username ? ` for ${item.username}` : ""}${elsewhere}. Choose Update to replace it.`
      : "A different password is saved for this site. Refresh the review to continue.";
  } else if (item.state === "confirm") {
    state.dataset.tone = "info";
    state.append(iconNode("key"));
    text.textContent = "Captured from a sign-in form. Choose Save to keep it.";
  } else if (item.state === "generated") {
    // A strong password Nuvori filled on a sign-up or change-password form, kept until it is saved.
    state.dataset.tone = "info";
    state.append(iconNode("key"));
    text.textContent = "A strong password Nuvori filled here. If you used it, choose Save to keep it as a login.";
  } else {
    state.dataset.tone = "neutral";
    state.append(iconNode("clock"));
    text.textContent = "Encrypted. Waiting for the Windows vault to unlock.";
  }
  state.append(text);

  const run = (work) => async () => {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (error) { showMessage(error.message); }
    finally { setBusy(false); }
  };
  const actions = document.createElement("div");
  actions.className = "actions";
  const many = item.state === "review" && (item.choices?.length || 0) > 1;
  let picked = null;
  let picker = null;
  let updateButton = null;
  if (many) {
    picker = document.createElement("div");
    picker.className = "choice-list";
    picker.setAttribute("role", "radiogroup");
    picker.setAttribute("aria-label", "Saved accounts");
    for (const choice of item.choices) {
      const label = document.createElement("label");
      label.className = "choice-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `choice-${item.id}`;
      radio.value = choice.id;
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        picked = choice.id;
        if (updateButton) updateButton.disabled = false;
      });
      const words = document.createElement("span");
      words.className = "row-text";
      const name = document.createElement("span");
      name.className = "title";
      name.textContent = choice.title || host.textContent;
      const user = document.createElement("span");
      user.className = "username";
      user.textContent = [choice.username || "No username", choice.related === true && choice.site ? choice.site : ""].filter(Boolean).join(" · ");
      words.append(name, user);
      label.append(radio, words);
      picker.append(label);
    }
  }
  if (item.state === "review" && item.canUpdate) {
    updateButton = textButton("Update", "btn primary small", run(async () => {
      if (many && !picked) { showMessage("Choose which saved account to update."); return; }
      const request = { action: "update_pending", id: item.id };
      if (many) request.credentialId = picked;
      const result = await chrome.runtime.sendMessage(request);
      showMessage(result?.status === "saved" ? "Password updated in your Windows vault."
        : result?.status === "queued_update" ? "Saved for later. Unlock Nuvori on Windows, then refresh this review to finish."
        : result?.message || "Review this account again before updating.");
      await refreshPending();
    }));
    if (many) updateButton.disabled = true;
    actions.append(updateButton);
  }
  if (item.state === "review" && item.canSaveNew) {
    // Only accounts saved for other pages of this site matched, so this may be another account.
    actions.append(textButton("Save as new", "btn small", run(async () => {
      const approved = await chrome.runtime.sendMessage({ action: "approve_pending", id: item.id });
      if (approved?.status !== "ok") { showMessage(approved?.message || "Refresh the review, then try again."); await refreshPending(); return; }
      const result = await chrome.runtime.sendMessage({ action: "flush_pending" });
      showMessage(result?.status === "review" ? "A password is already saved. Review its update below."
        : result?.pending ? "Encrypted. Saves when Windows unlocks." : "Login saved.");
      await refreshPending();
    })));
  }
  if (item.state === "review") {
    actions.append(textButton("Refresh review", "btn small", run(async () => {
      const result = await chrome.runtime.sendMessage({ action: "retry_pending", id: item.id });
      if (result?.status === "error") showMessage(result.message);
      await refreshPending();
    })));
  }
  if (item.state === "confirm" || item.state === "generated") {
    actions.append(textButton("Save", "btn primary small", run(async () => {
      await chrome.runtime.sendMessage({ action: "approve_pending", id: item.id });
      const result = await chrome.runtime.sendMessage({ action: "flush_pending" });
      showMessage(result?.status === "review" ? "A password is already saved. Review its update below."
        : result?.pending ? "Encrypted. Saves when Windows unlocks." : "Login saved.");
      await refreshPending();
    })));
  }
  actions.append(textButton("Discard", "btn small", run(async () => {
    if (!confirm(`Discard the pending login for ${host.textContent}?`)) return;
    await chrome.runtime.sendMessage({ action: "remove_pending", id: item.id });
    await refreshPending();
  })));
  row.append(host, state);
  if (picker) row.append(picker);
  row.append(actions);
  return row;
}

async function refreshPending() {
  const state = await chrome.runtime.sendMessage({ action: "pending_status" });
  if (state?.status === "error") throw new Error(state.message || "Could not read pending logins.");
  const items = state?.items || [];
  pendingList.replaceChildren(...items.map(pendingRow));
  if (pendingEmpty) pendingEmpty.hidden = items.length > 0;
  retryPendingButton.hidden = !items.some((item) => !["confirm", "review", "generated"].includes(item.state));
  const count = state?.pending || 0;
  $("#pending-title").textContent = count ? `Waiting to save (${count})` : "Waiting to save";
  const badge = $("#pending-count");
  badge.textContent = String(count);
  badge.dataset.zero = String(count === 0);
  if (!pendingLoaded && items.some((item) => ["confirm", "review"].includes(item.state))) selectView("pending");
  pendingLoaded = true;
}

retryPendingButton.addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  try {
    const result = await chrome.runtime.sendMessage({ action: "flush_pending" });
    if (result?.status === "error") throw new Error(result.message);
    await refreshPending();
    showMessage(result?.pending ? "Still waiting. Open and unlock Nuvori on Windows, then retry." : "All pending logins are saved.");
  } catch (error) { showMessage(error.message); }
  finally { setBusy(false); }
});

// ---------------------------------------------------------------------------
// Accounts for this site: fill, copy username, copy password

/** A new one-use token for the chosen login, from the listing it came from. */
async function freshToken(choice) {
  // A login found by search comes from the listing of every login, so it is refreshed from that.
  const refreshed = await callHost(makeRequest("query_credentials", origin, choice.searched ? { all: true } : {}));
  const replacement = refreshed?.credentials?.find((item) => item.id === choice.id);
  if (!replacement?.selectionToken) {
    throw new Error("This account is no longer available for this site. Refresh and try again.");
  }
  return replacement.selectionToken;
}

/** Ask Windows for one selected login, refreshing an expired one-use token once. */
async function releaseCredential(choice) {
  let response = await callHost(makeRequest("fill_credential", origin, {
    credentialId: choice.id,
    // A token works once, so a second Fill or Copy on the same row asks for a fresh one.
    selectionToken: choice.selectionToken || await freshToken(choice),
  }));
  if (response?.status === "selection_expired") {
    response = await callHost(makeRequest("fill_credential", origin, {
      credentialId: choice.id,
      selectionToken: await freshToken(choice),
    }));
  }
  choice.selectionToken = ""; // One use only; the next action asks for a fresh token.
  if (response?.status !== "ok" || !response.credential) {
    throw new Error(response?.message || "Nuvori could not release the selected password.");
  }
  if (response.credential.id !== choice.id) throw new Error("The selected account changed. Try again.");
  return response.credential;
}

async function fillSelected(choice) {
  setBusy(true);
  try {
    await sameTabStillOpen();
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: fillLoginForm,
      args: [null, origin],
    });
    const matches = frames.filter((frame) => frame.result?.fillable);
    if (matches.length !== 1) {
      if (matches.length > 1 || frames.some((frame) => frame.result?.multiplePasswordFields)) {
        throw new Error("More than one sign-in form is visible. Close the extra form and try again.");
      }
      throw new Error("No supported sign-in form was found. Open the site's login form and try again.");
    }

    const credential = await releaseCredential(choice);
    await sameTabStillOpen();

    // The page's own Nuvori script fills it, exactly as a login picked in the page's list. A page
    // opened before Nuvori was installed or updated has no such script: fill it from here instead.
    let filled = await fillThroughPage(matches[0], credential);
    if (filled === null) {
      const result = await chrome.scripting.executeScript({
        target: matches[0].documentId
          ? { tabId, documentIds: [matches[0].documentId] }
          : { tabId, frameIds: [matches[0].frameId] },
        func: fillLoginForm,
        args: [{ username: credential.username, password: credential.password }, origin],
      });
      filled = result[0]?.result || {};
    }
    credential.password = "";
    if (filled.wrongOrigin) throw new Error("The page changed before filling. Reopen Nuvori and try again.");
    const withheld = WITHHELD_REASON[filled.withheld];
    if (!filled.filled) {
      if (withheld) throw new Error(`${withheld}, so Nuvori didn't fill it.`);
      if (filled.multiplePasswordFields) throw new Error("This page has multiple sign-in forms. Choose a form before filling.");
      throw new Error("No visible sign-in form was found on this page.");
    }
    showMessage(withheld ? `${withheld}, so Nuvori filled only the username.` : "Filled the selected account. Review the form and submit it yourself.");
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "Could not fill this account.");
  } finally {
    setBusy(false);
  }
}

// "copy_secret": Nuvori for Windows copies a password or code itself, with the formats that keep it
// out of Windows clipboard history (Win+V) and the cloud clipboard, and later clears only its own
// copy. The secret never reaches the extension. An older app or host doesn't offer it: the browser
// copies instead, which history can keep, so the popup says so.
const HISTORY_NOTE = "It may appear in Windows clipboard history.";

/**
 * True only when the native host couldn't read the request at all: a host older than "copy_secret"
 * answers "Malformed JSON request." without the request's ID. Every other refusal is an error, so
 * no failure can send a copy to the browser's clipboard.
 */
function hostLacksAction(response) {
  return response?.status === "invalid_request" && !response.requestId && response.message === "Malformed JSON request.";
}

/**
 * Asks Nuvori to copy the chosen login's password, refreshing an expired token once. True when
 * copied; false only when the host doesn't know "copy_secret" (too old).
 */
async function copyInApp(choice) {
  const copy = (selectionToken) => callHost(makeRequest("copy_secret", origin, { credentialId: choice.id, selectionToken }));
  // A token works once (a failed copy uses it too), so a second copy on the same row asks for a fresh one.
  let response = await copy(choice.selectionToken || await freshToken(choice));
  if (response?.status === "selection_expired") response = await copy(await freshToken(choice));
  if (hostLacksAction(response)) return false; // Refused unread: the token is still unused.
  choice.selectionToken = ""; // One use only; the next action asks for a fresh token.
  if (response?.status !== "ok") throw new Error(response?.message || "Nuvori could not copy the selected password.");
  return true;
}

async function copyPassword(choice) {
  setBusy(true);
  try {
    await sameTabStillOpen();
    if (supports("copy_secret")) {
      if (await copyInApp(choice)) {
        showMessage("Password copied.");
        return;
      }
      // An older host. Copy in the browser for the rest of this popup.
      features = features.filter((feature) => feature !== "copy_secret");
    }
    const credential = await releaseCredential(choice);
    let secret = credential.password;
    credential.password = "";
    try { await navigator.clipboard.writeText(secret); }
    finally { secret = ""; }
    await chrome.runtime.sendMessage({ action: "clipboard_clear_later" });
    // The clear is best effort only (the browser may close first), so the message promises nothing.
    showMessage(`Password copied. ${HISTORY_NOTE}`);
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "Could not copy the password.");
  } finally {
    setBusy(false);
  }
}

async function copyUsername(choice) {
  try {
    await navigator.clipboard.writeText(choice.username || "");
    showMessage("Username copied.");
  } catch {
    showMessage("Could not copy the username.");
  }
}

const WITHHELD_REASON = {
  http: "This form would send your password without encryption",
  text: "This password box shows what is typed",
};

/**
 * Asks the frame's Nuvori content script to fill the login (fillTargets and setValue, the same
 * path as the in-page list). Returns { filled, withheld, multiplePasswordFields, wrongOrigin }, or
 * null when the frame has no Nuvori script to answer.
 */
async function fillThroughPage(frame, credential) {
  const message = {
    target: frame.frameId === 0 ? "nuvori-top" : "nuvori-frame", action: "popup_login", origin,
    username: credential.username || "", password: credential.password || "",
  };
  let reply = null;
  try {
    reply = await chrome.tabs.sendMessage(tabId, message, frame.documentId ? { documentId: frame.documentId } : { frameId: frame.frameId });
  } catch {
    reply = null;
  } finally {
    message.password = "";
  }
  if (!reply || typeof reply !== "object" || typeof reply.status !== "string") return null;
  return {
    filled: reply.status === "ok" && reply.filled > 0,
    withheld: typeof reply.withheld === "string" ? reply.withheld : "",
    multiplePasswordFields: reply.multiplePasswordFields === true,
    wrongOrigin: reply.wrongOrigin === true,
  };
}

// The fallback for a page without Nuvori's content script. With `credentials` null it only checks
// that the frame has one visible password field (every fill first asks each frame this way).
function fillLoginForm(credentials, expectedOrigin) {
  if (location.origin !== expectedOrigin) return { filled: false, wrongOrigin: true };
  for (let current = window; current !== current.top; current = current.parent) {
    const frame = current.frameElement;
    if (!frame) return { filled: false };
    const rect = frame.getBoundingClientRect();
    const style = frame.ownerDocument.defaultView.getComputedStyle(frame);
    if (!rect.width || !rect.height || style.visibility === "hidden" ||
        frame.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== frame) {
      return { filled: false };
    }
  }
  const inputs = (root) => {
    const found = [...root.querySelectorAll("input")];
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) found.push(...inputs(element.shadowRoot));
    }
    return found;
  };
  const visible = (input) => {
    const style = getComputedStyle(input);
    const rect = input.getBoundingClientRect();
    const hit = input.getRootNode().elementFromPoint?.(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0 && hit === input;
  };
  const passwords = inputs(document).filter((input) =>
    input.type === "password" && visible(input) && !input.disabled && !input.readOnly);
  if (passwords.length > 1) return { filled: false, multiplePasswordFields: true };
  const password = passwords[0];
  if (!password) return { filled: false };
  if (!credentials) return { fillable: true };

  const form = password.form;
  const candidate = (input) => visible(input) && !input.disabled && !input.readOnly && input !== password &&
    ["text", "email", "tel"].includes(input.type);
  // Only boxes before the password. Outside a form: the nearest block around the password with at
  // most 3 such boxes, never a box in page chrome (a header search, a footer newsletter) that the
  // password isn't in.
  const before = (input) => Boolean(input.compareDocumentPosition(password) & 4); // DOCUMENT_POSITION_FOLLOWING
  let fields = form ? inputs(form).filter((input) => candidate(input) && before(input)) : [];
  if (!form) {
    const chrome = "header, footer, nav, aside, search, [role=banner], [role=contentinfo], [role=navigation], [role=search], [role=complementary]";
    const chromeOf = (node) => node.parentElement?.closest?.(chrome) || null;
    for (let node = password.parentElement; node; node = node.parentElement) {
      const found = inputs(node).filter((input) => candidate(input) && before(input) && chromeOf(input) === chromeOf(password));
      if (found.length > 3) break;
      if (found.length) { fields = found; break; }
    }
  }
  // A box marked as the username or email, else the one right before the password.
  const username = fields.find((input) => input.autocomplete === "username" || input.type === "email") || fields[fields.length - 1];
  const action = form?.getAttribute("action");
  let clear = false;
  try { clear = Boolean(action && new URL(action, document.baseURI).protocol === "http:"); } catch { clear = false; }

  // As the page's own script fills: the native setter, then input and change; nothing when the value is already there.
  const setValue = (input, value) => {
    if (input.value === value) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, value);
    input.dispatchEvent(typeof InputEvent === "function"
      ? new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: value })
      : new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  };
  if (username && credentials.username) setValue(username, credentials.username);
  if (clear) return username && credentials.username ? { filled: true, withheld: "http" } : { filled: false, withheld: "http" };
  setValue(password, credentials.password);
  password.focus();
  return { filled: true };
}

function accountRow(choice, fill = fillSelected) {
  const item = document.createElement("li");
  item.className = "row";
  const text = document.createElement("span");
  text.className = "row-text";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = choice.title || choice.username || "Saved login";
  const username = document.createElement("span");
  username.className = "username";
  username.textContent = choice.searched || choice.sameSite
    ? [choice.username || "No username", choice.site || "No website saved"].join(" · ")
    : choice.username || "No username";
  text.append(titleLine(title, choice.passkey === true, choice.mostUsed === true, choice.favorite === true), username);
  const actions = document.createElement("span");
  actions.className = "row-actions";
  actions.append(...[
    iconButton("user", "Copy username", () => copyUsername(choice)),
    // A login from another page of this site is only filled into this page, with a token for that click.
    choice.sameSite ? null : iconButton("copy", "Copy password", () => copyPassword(choice)),
    textButton("Fill", "btn primary small", () => fill(choice)),
  ].filter(Boolean));
  item.append(loginAvatar(choice), text, actions);
  return item;
}

const Avatars = typeof NuvoriAvatar === "object" ? NuvoriAvatar : null;

/**
 * A login's avatar: the site's own logo when the app sent one with the list (`logo`, never while
 * "Website icons" is off or Nuvori is locked), else the tinted letter the apps draw for this login.
 */
function loginAvatar(choice) {
  if (!Avatars) return iconNode("key", "avatar");
  const tile = document.createElement("span");
  tile.setAttribute("aria-hidden", "true");
  const name = Avatars.nameOf(choice);
  const letter = () => {
    tile.className = `avatar tint-${Avatars.tintIndex(name)}`;
    tile.textContent = Avatars.monogram(name);
  };
  const logo = Avatars.iconText(choice.logo);
  if (!logo) { letter(); return tile; }
  tile.className = "avatar avatar-site";
  const image = document.createElement("img");
  image.alt = "";
  image.draggable = false;
  image.addEventListener("error", letter, { once: true });
  image.src = `data:image/png;base64,${logo}`;
  tile.append(image);
  return tile;
}

/**
 * A login's title with its marks after it, in the Windows app's order:
 * - a filled star named "Favorite", for a login the user starred.
 * - "passkey_mark": a fingerprint named "Passkey saved", when a passkey for this account is saved too.
 * - "Most used": a flame named "Most used", for one of the logins the user's devices use most.
 * The title alone when none applies. The list comes ordered star, flame, passkey from the app.
 */
function titleLine(title, passkey, mostUsed, favorite = false) {
  if (!passkey && !mostUsed && !favorite) return title;
  const line = document.createElement("span");
  line.className = "title-line";
  line.append(title);
  if (favorite) line.append(markNode("star", "favorite-mark", "Favorite", "You starred this login"));
  if (passkey) line.append(markNode("fingerprint", "passkey-mark", "Passkey saved",
    "A passkey for this account is saved in Nuvori. Sign in with it from the site's passkey option."));
  if (mostUsed) line.append(markNode("flame", "most-used", "Most used", "One of the logins you use most"));
  return line;
}

/** An icon that stands for a word: an image with its own name and tooltip. */
function markNode(icon, className, label, tooltip) {
  const mark = iconNode(icon, className);
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", label);
  mark.title = tooltip;
  return mark;
}

// ---------------------------------------------------------------------------
// Search all logins ("all_logins"), here in the popup only: pages never see this list (M-06).
// The app sends names, usernames and saved sites with one-use tokens for this tab's site, never a
// password; filling a login saved for another site needs a second, explicit confirmation.

const Search = typeof NuvoriLoginSearch === "object" ? NuvoriLoginSearch : null;
let searchListing = null;
let searchListingFor = "";
let searchLoading = null;
let searchTimer;
let searchPending = null;

function showSearch() {
  if (!searchSection) return;
  searchSection.hidden = !(Search && origin && supports("all_logins"));
}

function clearSearchConfirm() {
  searchPending = null;
  if (searchConfirm) searchConfirm.hidden = true;
  if (searchConfirmText) searchConfirmText.textContent = "";
}

function forgetSearch() {
  searchListing = null;
  searchListingFor = "";
  clearSearchConfirm();
  searchResults?.replaceChildren();
  if (searchResults) searchResults.hidden = true;
}

/** Every saved login for this tab's site to choose from: asked once per popup, kept in memory only. */
async function loadSearchListing() {
  if (searchListing && searchListingFor === origin) return searchListing;
  searchLoading ||= (async () => {
    const forOrigin = origin;
    const response = await callHost(makeRequest("query_credentials", forOrigin, { all: true }));
    if (response?.status !== "ok" || !Array.isArray(response.credentials)) {
      throw new Error(response?.status === "locked" ? "Unlock Nuvori on Windows to search your logins."
        : response?.message || "Could not search your logins.");
    }
    // Logos by saved site (apps with "Website icons" on; older apps never send them).
    const logos = Avatars ? Avatars.iconMap(response.icons) : new Map();
    searchListing = response.credentials
      .filter((choice) => typeof choice?.id === "string" && typeof choice.selectionToken === "string")
      .map((choice) => ({ id: choice.id, title: String(choice.title || ""), username: String(choice.username || ""),
        site: typeof choice.site === "string" ? choice.site : "", selectionToken: choice.selectionToken, searched: true,
        mostUsed: choice.mostUsed === true, favorite: choice.favorite === true, passkey: choice.passkey === true,
        logo: typeof choice.site === "string" ? logos.get(choice.site.toLowerCase()) : undefined }));
    searchListingFor = forOrigin;
    return searchListing;
  })().finally(() => { searchLoading = null; });
  return searchLoading;
}

async function runSearch() {
  if (!Search || !searchInput || !origin) return;
  const query = searchInput.value;
  clearSearchConfirm();
  if (!Search.queryWords(query).length) {
    searchResults.replaceChildren();
    searchResults.hidden = true;
    searchStatus.textContent = "";
    return;
  }
  let listing;
  try {
    await sameTabStillOpen();
    listing = await loadSearchListing();
  } catch (error) {
    searchResults.replaceChildren();
    searchResults.hidden = true;
    searchStatus.textContent = error instanceof Error ? error.message : "Could not search your logins.";
    return;
  }
  if (searchInput.value !== query) return; // A newer search runs next.
  const { results, total } = Search.search(listing, query);
  searchResults.replaceChildren(...results.map((choice) => accountRow(choice, fillSearched)));
  searchResults.hidden = results.length === 0;
  searchStatus.textContent = total === 0 ? "No saved login matches."
    : total > results.length ? `Showing ${results.length} of ${total}. Type more to narrow the list.` : "";
}

/** Fills a login found by search: straight away on its own site, after a warning anywhere else. */
async function fillSearched(choice) {
  if (busy) return;
  if (Search?.sameSite(choice.site, origin)) { clearSearchConfirm(); await fillSelected(choice); return; }
  searchPending = choice;
  const page = Search?.hostOf(origin) || "this site";
  searchConfirmText.textContent = choice.site
    ? `This login is saved for ${Search.hostOf(`https://${choice.site}`) || choice.site}, not ${page}. Fill it only if you trust this page.`
    : `This login has no website saved, and this page is ${page}. Fill it only if you trust this page.`;
  searchConfirm.hidden = false;
  searchConfirmFill.focus?.();
}

searchInput?.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, Search?.DEBOUNCE_MS ?? 150);
});
searchConfirmCancel?.addEventListener("click", clearSearchConfirm);
searchConfirmFill?.addEventListener("click", async () => {
  const choice = searchPending;
  clearSearchConfirm();
  if (choice) await fillSelected(choice);
});

// ---------------------------------------------------------------------------
// Logins from other pages of this site ("same_site_logins"): listed only after a click, each with
// the address it is saved for (samesite.js). The page's own list never has them.

const SameSite = typeof NuvoriSameSite === "object" ? NuvoriSameSite : null;
const sameSiteSection = $("#same-site-section");
const sameSiteButton = $("#same-site-show");
const sameSiteResults = $("#same-site-results");
const sameSiteList = $("#same-site");
const sameSiteStatus = $("#same-site-status");
const SAME_SITE_SHOW = "Show logins from other pages of this site";

function showSameSite() {
  if (!sameSiteSection) return;
  sameSiteSection.hidden = !(SameSite && origin && supports("same_site_logins"));
}

function resetSameSite() {
  if (!sameSiteSection) return;
  sameSiteList.replaceChildren();
  sameSiteResults.hidden = true;
  sameSiteStatus.textContent = "";
  sameSiteButton.textContent = SAME_SITE_SHOW;
  sameSiteButton.setAttribute("aria-expanded", "false");
}

/** This tab's logins from other pages of its site, each with a one-use token for this page; throws with the reason when there is no list. */
async function loadSameSite(forOrigin) {
  const response = await callHost(makeRequest("query_credentials", forOrigin, { sameSite: true }));
  const rows = SameSite.listing(response);
  if (rows === null) throw new Error(SameSite.statusText(null, response));
  // The site's logo: every row is saved for this same site.
  for (const row of rows) row.logo = response.icon;
  return rows;
}

/** Fills with a token asked for on this click: the one from the list may be spent or expired. */
async function fillSameSite(choice) {
  if (busy) return;
  setBusy(true);
  try {
    await sameTabStillOpen();
    const fresh = (await loadSameSite(origin)).find((row) => row.id === choice.id);
    if (!fresh) throw new Error("This login is no longer saved for this site. Show the list again.");
    choice.selectionToken = fresh.selectionToken;
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "Could not fill this account.");
    return;
  } finally {
    setBusy(false);
  }
  await fillSelected(choice);
}

sameSiteButton?.addEventListener("click", async () => {
  if (busy || !SameSite || !origin) return;
  if (sameSiteButton.getAttribute("aria-expanded") === "true") { resetSameSite(); return; }
  setBusy(true);
  try {
    const forOrigin = origin;
    await sameTabStillOpen();
    const rows = await loadSameSite(forOrigin);
    if (origin !== forOrigin) return;
    sameSiteList.replaceChildren(...rows.map((row) => accountRow(row, fillSameSite)));
    sameSiteResults.hidden = rows.length === 0;
    sameSiteStatus.textContent = SameSite.statusText(rows);
    sameSiteButton.textContent = "Hide logins from other pages of this site";
    sameSiteButton.setAttribute("aria-expanded", "true");
  } catch (error) {
    sameSiteStatus.textContent = error instanceof Error ? error.message : SameSite.statusText(null);
  } finally {
    setBusy(false);
  }
});

// ---------------------------------------------------------------------------
// Sign-in methods for this site ("sign_in_methods"): the provider's mark with a sign-in badge, the
// account (or the provider's name when it is not known) and when. "Show" points at the site's
// matching button on the page; Nuvori never clicks it.

function relativeDay(at) {
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return !at ? "" : days <= 0 ? "today" : days === 1 ? "yesterday" : days < 30 ? `${days} days ago` : new Date(at).toLocaleDateString();
}

function signInRow(method) {
  const S = typeof NuvoriSignIns === "object" ? NuvoriSignIns : null;
  const item = document.createElement("li");
  item.className = "row signin-row";
  const text = document.createElement("span");
  text.className = "row-text";
  const title = document.createElement("span");
  title.className = "title";
  const name = S?.nameOf(method.provider) || method.provider;
  title.textContent = method.account || name;
  const account = document.createElement("span");
  account.className = "username";
  account.textContent = relativeDay(method.lastUsedAt);
  text.append(title, account);
  const actions = document.createElement("span");
  actions.className = "row-actions";
  actions.append(textButton("Show", "btn small", async () => {
    let result;
    try { result = await chrome.tabs.sendMessage(tabId, { target: "nuvori-top", action: "signin_point", provider: method.provider }, { frameId: 0 }); } catch { result = null; }
    showMessage(result?.status === "ok" ? "" : `No ${S?.nameOf(method.provider) || ""} sign-in button found on this page.`);
  }));
  const mark = S ? S.markNode(document, method.provider, 32, { badge: true }) : iconNode("key", "avatar");
  // The mark names the provider for screen readers too, since the text shows only the account.
  mark.removeAttribute("aria-hidden");
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", `Signed in with ${name}`);
  item.append(mark, text, actions);
  return item;
}

async function loadSignIns() {
  const section = $("#signins-section");
  const list = $("#signins");
  if (!section || !list || !origin) return;
  let result;
  try { result = await chrome.runtime.sendMessage({ action: "popup_sign_ins", origin }); } catch { result = null; }
  const methods = result?.status === "ok" && Array.isArray(result.methods) ? result.methods : [];
  list.replaceChildren(...methods.map(signInRow));
  section.hidden = methods.length === 0;
}

// ---------------------------------------------------------------------------
// Authenticator codes for this site: copy the current code. The setup key stays in Nuvori.

async function copyCode(code) {
  let result;
  try { result = await chrome.runtime.sendMessage({ action: "popup_copy_code", origin, id: code.id }); } catch { result = { status: "error" }; }
  const changes = result?.secondsLeft > 0 ? ` It changes in ${result.secondsLeft} s.` : "";
  // "copy_secret": Nuvori copied it; the code never came here.
  if (result?.status === "copied") {
    showMessage(`Code copied.${changes}`);
    return;
  }
  if (result?.status !== "ok" || typeof result.value !== "string") {
    showMessage(result?.status === "locked" ? "Unlock Nuvori on Windows first."
      : result?.status === "copy_failed" && result.message ? result.message
      : "Could not get this code. Try again.");
    return;
  }
  let value = result.value;
  result.value = "";
  try {
    await navigator.clipboard.writeText(value);
    await chrome.runtime.sendMessage({ action: "clipboard_clear_later" });
    showMessage(`Code copied.${changes} ${HISTORY_NOTE}`);
  } catch {
    showMessage("Could not copy the code.");
  } finally {
    value = "";
  }
}

function codeRow(code) {
  const item = document.createElement("li");
  item.className = "row";
  const text = document.createElement("span");
  text.className = "row-text";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = code.title || "Authenticator code";
  const account = document.createElement("span");
  account.className = "username";
  account.textContent = code.subtitle || "";
  text.append(title, account);
  const actions = document.createElement("span");
  actions.className = "row-actions";
  actions.append(textButton("Copy code", "btn small", () => copyCode(code)));
  item.append(iconNode("clock", "avatar"), text, actions);
  return item;
}

async function loadCodes() {
  if (!codesSection || !codesList || !origin) return;
  let result;
  try { result = await chrome.runtime.sendMessage({ action: "popup_codes", origin }); } catch { result = null; }
  const items = result?.status === "ok" && Array.isArray(result.items) ? result.items : [];
  codesList.replaceChildren(...items.map(codeRow));
  codesSection.hidden = items.length === 0;
}

// ---------------------------------------------------------------------------
// Cards and addresses for the page's form. Shown only when the page has that kind of form; the
// card or address goes to the form the user is working in (in Firefox this is the only way).

async function fillItem(kind, item) {
  setBusy(true);
  try {
    await sameTabStillOpen();
    let result;
    try { result = await chrome.runtime.sendMessage({ action: "popup_fill_item", tabId, kind, id: item.id }); } catch { result = null; }
    if (result?.status === "ok") {
      showMessage(result.codeAsked ? "Filled. Approve the security code in the Nuvori window." : "Filled. Review the form before you submit it.");
    } else {
      showMessage(result?.status === "locked" ? "Unlock Nuvori on Windows first." : result?.message || "Could not fill this page. Click a field of the form, then try again.");
    }
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "Could not fill this page.");
  } finally {
    setBusy(false);
  }
}

function itemRow(kind, item) {
  const row = document.createElement("li");
  row.className = "row";
  const text = document.createElement("span");
  text.className = "row-text";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = item.title || item.subtitle || (kind === "card" ? "Card" : "Address");
  const sub = document.createElement("span");
  sub.className = "username";
  sub.textContent = item.subtitle || "";
  text.append(title, sub);
  const actions = document.createElement("span");
  actions.className = "row-actions";
  actions.append(textButton("Fill", "btn primary small", () => fillItem(kind, item)));
  row.append(iconNode(kind === "card" ? "card" : "user", "avatar"), text, actions);
  return row;
}

async function loadItems() {
  if (!tabId || !origin) return;
  let forms;
  try { forms = await chrome.runtime.sendMessage({ action: "popup_forms", tabId }); } catch { forms = null; }
  for (const kind of ["card", "profile"]) {
    const [section, list] = itemSections[kind];
    if (!section || !list) continue;
    section.hidden = true;
    if (!forms?.[kind]) continue;
    let result;
    try { result = await chrome.runtime.sendMessage({ action: "popup_items", tabId, kind }); } catch { result = null; }
    const items = result?.status === "ok" && Array.isArray(result.items) ? result.items : [];
    list.replaceChildren(...items.map((item) => itemRow(kind, item)));
    section.hidden = items.length === 0;
  }
}

// Firefox lets the user take back an extension's access to websites; without it nothing works.
const HTTPS_SITES = { origins: ["https://*/*"] };
async function checkSiteAccess() {
  const panel = $("#site-access");
  if (!panel || !chrome.permissions?.contains) return;
  try { panel.hidden = await chrome.permissions.contains(HTTPS_SITES); } catch { panel.hidden = true; }
}
$("#grant-sites")?.addEventListener("click", async () => {
  try { if (await chrome.permissions.request(HTTPS_SITES)) $("#site-access").hidden = true; } catch { /* the user said no */ }
});
void checkSiteAccess();

async function findAccounts() {
  if (finding) return;
  clearTimeout(retryTimer);
  finding = true;
  findButton.disabled = true;
  choices.replaceChildren();
  emptyAccounts.hidden = true;
  resetSameSite();
  try {
    ({ tabId, origin } = await currentHttpsTab());
    const response = await callHost(makeRequest("query_credentials", origin));
    if (response?.status !== "ok" || !Array.isArray(response.credentials)) {
      throw new Error(response?.status === "locked" ? "Unlock Nuvori on Windows. Accounts refresh automatically."
        : response?.status === "desktop_unavailable" ? "Open Nuvori on Windows. Retrying the connection..."
        : response?.message || "Could not find matching accounts.");
    }
    retryDelay = 2000;
    showSearch();
    showSameSite();
    void loadSignIns();
    void loadCodes();
    void loadItems();
    const usable = response.credentials.filter((choice) => typeof choice.id === "string" && typeof choice.selectionToken === "string");
    if (usable.length === 0) {
      emptyAccounts.hidden = false;
      showMessage("");
      return;
    }
    showMessage("");
    // Each row gets the site's logo the app sent with this page's list, if any.
    choices.append(...usable.map((choice) => accountRow({ ...choice, logo: response.icon })));
    // Rows drawn while another action runs wait for it like the rest.
    if (busy) for (const button of choices.querySelectorAll("button")) button.disabled = true;
  } catch (error) {
    showMessage(error instanceof Error ? error.message : "Could not reach Nuvori for Windows.");
    if (["locked", "offline"].includes(connection.dataset.state)) {
      if (searchSection) searchSection.hidden = true;
      if (sameSiteSection) sameSiteSection.hidden = true;
      forgetSearch();
      retryTimer = setTimeout(findAccounts, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 15000);
    }
  } finally {
    finding = false;
    findButton.disabled = busy;
  }
}

findButton.addEventListener("click", findAccounts);

// ---------------------------------------------------------------------------
// Settings: inline suggestions, site lists, diagnostics

function siteList(listSelector, emptySelector, key, entries) {
  const list = $(listSelector);
  const empty = $(emptySelector);
  const valid = Array.isArray(entries) ? entries.filter((entry) => typeof entry === "string") : [];
  list.replaceChildren(...valid.map((entry) => {
    const row = document.createElement("li");
    const label = document.createElement("span");
    try { label.textContent = new URL(entry).host; } catch { label.textContent = entry; }
    row.append(label, textButton("Remove", "text-btn", async () => {
      const saved = await chrome.storage.local.get(key);
      const next = (Array.isArray(saved[key]) ? saved[key] : []).filter((value) => value !== entry);
      await chrome.storage.local.set({ [key]: next });
      await loadSettings();
    }));
    return row;
  }));
  empty.hidden = valid.length > 0;
}

async function loadSettings() {
  const saved = await chrome.storage.local.get(["inlineSuggestions", "neverSave", "noSuggest", "neverSignIn", "unlockOnStartup", ...Object.values(SWITCHES)]);
  inlineToggle.checked = saved?.inlineSuggestions !== false;
  for (const [selector, key] of Object.entries(SWITCHES)) { const toggle = $(selector); if (toggle) toggle.checked = saved?.[key] !== false; }
  if (startupUnlockToggle) startupUnlockToggle.checked = saved?.unlockOnStartup !== false;
  siteList("#never-list", "#never-empty", "neverSave", saved?.neverSave);
  siteList("#nosuggest-list", "#nosuggest-empty", "noSuggest", saved?.noSuggest);
  if ($("#neversignin-list")) siteList("#neversignin-list", "#neversignin-empty", "neverSignIn", saved?.neverSignIn);
}

// ---------------------------------------------------------------------------
// Browser password manager: chrome.privacy (optional "privacy" permission, asked for on click).
// Turning a switch off clears our value, which hands control back to the browser.

const BROWSER_SETTINGS = { saving: ["passwordSavingEnabled"], autofill: ["autofillAddressEnabled", "autofillCreditCardEnabled"] };
const BLOCKED_TEXT = {
  not_controllable: "Your organization controls this setting, so Nuvori can't change it.",
  controlled_by_other_extensions: "Another extension controls this setting, so Nuvori can't change it.",
};
const PASSWORD_SETTINGS = { chrome: "chrome://password-manager/settings", brave: "brave://password-manager/settings", edge: "edge://wallet/passwords", firefox: "about:logins" };
const IS_FIREFOX = String(chrome.runtime.getURL?.("") || "").startsWith("moz-extension:");
const browserSavingToggle = $("#browser-saving-toggle");
const browserAutofillToggle = $("#browser-autofill-toggle");
const browserNote = $("#browser-pm-note");

function browserKind() {
  if (IS_FIREFOX) return "firefox";
  const brands = (navigator.userAgentData?.brands || []).map((entry) => entry.brand);
  if (navigator.brave || brands.includes("Brave")) return "brave";
  if (brands.includes("Microsoft Edge") || /Edg\//.test(navigator.userAgent || "")) return "edge";
  return "chrome";
}

const privacySetting = (name) => chrome.privacy?.services?.[name];

async function hasPrivacyPermission() {
  try { return Boolean(await chrome.permissions.contains({ permissions: ["privacy"] })); } catch { return false; }
}

async function readPrivacy(name) {
  const setting = privacySetting(name);
  if (!setting) return null;
  try { return await setting.get({}); } catch { return null; }
}

function browserMessage(text) {
  browserNote.textContent = text;
  browserNote.hidden = !text;
}

/** Set (enable) or clear one group of browser settings. Never reports success it didn't get. */
async function applyBrowserSettings(group, enable) {
  const names = BROWSER_SETTINGS[group];
  if (!enable) {
    for (const name of names) { try { await privacySetting(name)?.clear({}); } catch { /* already the browser's */ } }
    return "cleared";
  }
  for (const name of names) {
    const state = await readPrivacy(name);
    if (!state) return "unavailable";
    if (BLOCKED_TEXT[state.levelOfControl]) return state.levelOfControl;
  }
  for (const name of names) {
    try { await privacySetting(name).set({ value: false }); } catch { return "error"; }
  }
  for (const name of names) {
    const state = await readPrivacy(name);
    if (state?.levelOfControl !== "controlled_by_this_extension" || state.value !== false) return BLOCKED_TEXT[state?.levelOfControl] ? state.levelOfControl : "error";
  }
  return "ok";
}

async function renderBrowserState() {
  const kind = browserKind();
  $("#browser-pm-path").textContent = PASSWORD_SETTINGS[kind];
  // Only Chrome reliably opens its own password page from an extension; elsewhere the path is shown as text.
  $("#open-password-settings").hidden = kind !== "chrome";
  // Firefox has no switch for its address and card autofill that an extension can turn off.
  const autofillRow = browserAutofillToggle.closest?.("label");
  if (autofillRow) autofillRow.hidden = IS_FIREFOX;
  const granted = await hasPrivacyPermission();
  const [saving, address, card] = granted
    ? await Promise.all([...BROWSER_SETTINGS.saving, ...BROWSER_SETTINGS.autofill].map(readPrivacy))
    : [null, null, null];
  const ours = (state) => state?.levelOfControl === "controlled_by_this_extension" && state.value === false;
  const savingOurs = ours(saving);
  browserSavingToggle.checked = savingOurs;
  browserAutofillToggle.checked = savingOurs && ours(address) && ours(card);
  browserAutofillToggle.disabled = !savingOurs;
  browserSavingToggle.disabled = Boolean(saving && BLOCKED_TEXT[saving.levelOfControl]);
  $("#browser-chip").hidden = !savingOurs;
  if (saving && BLOCKED_TEXT[saving.levelOfControl]) browserMessage(BLOCKED_TEXT[saving.levelOfControl]);
  return { granted, savingOurs };
}

function reportBrowserResult(group, enable, result) {
  logEvent(`browser_${group}_${enable ? "on" : "off"}`, result, "");
  if (result === "ok" || result === "cleared") {
    browserMessage("");
    showMessage(group === "saving"
      ? (enable ? "The browser won't offer to save passwords. Nuvori will." : "The browser's password saving is back under its own settings.")
      : (enable ? "The browser's address and card autofill is off." : "The browser's address and card autofill is back under its own settings."));
  } else if (BLOCKED_TEXT[result]) {
    browserMessage(BLOCKED_TEXT[result]);
  } else if (result === "denied") {
    browserMessage("Nuvori needs permission to change this browser setting. Nothing was changed.");
  } else {
    browserMessage("This browser didn't accept the change. Nothing was changed.");
  }
}

browserSavingToggle.addEventListener("change", async () => {
  const enable = Boolean(browserSavingToggle.checked);
  if (enable) {
    // Asked for from the click itself: no install-time warning, and only if the user wants this.
    let granted = false;
    try { granted = await chrome.permissions.request({ permissions: ["privacy"] }); } catch { granted = false; }
    if (!granted) {
      reportBrowserResult("saving", true, "denied");
      await renderBrowserState();
      return;
    }
  }
  const result = await applyBrowserSettings("saving", enable);
  if (!enable) await applyBrowserSettings("autofill", false); // The second switch depends on the first.
  reportBrowserResult("saving", enable, result);
  await renderBrowserState();
});

browserAutofillToggle.addEventListener("change", async () => {
  const enable = Boolean(browserAutofillToggle.checked);
  const result = (await hasPrivacyPermission()) ? await applyBrowserSettings("autofill", enable) : "denied";
  reportBrowserResult("autofill", enable, result);
  await renderBrowserState();
});

$("#open-password-settings").addEventListener("click", async () => {
  const url = PASSWORD_SETTINGS[browserKind()];
  try {
    await chrome.tabs.create({ url });
    logEvent("open_password_settings", "ok", "");
  } catch {
    logEvent("open_password_settings", "error", "");
    showMessage(`Open a new tab and go to ${url}`);
  }
});

for (const [selector, key] of Object.entries(SWITCHES)) {
  const toggle = $(selector);
  toggle?.addEventListener?.("change", () => { void chrome.storage.local.set({ [key]: Boolean(toggle.checked) }); });
}

startupUnlockToggle?.addEventListener("change", () => {
  void chrome.storage.local.set({ unlockOnStartup: Boolean(startupUnlockToggle.checked) });
  showMessage(startupUnlockToggle.checked ? "Nuvori will ask for its password when the browser starts." : "Nuvori won't ask when the browser starts. Use Unlock Nuvori when you need it.");
});

const UNLOCK_TEXT = {
  ok: "Nuvori is already unlocked.",
  locked: "Enter your master password in the Nuvori window.",
  starting: "Nuvori is starting. Enter your master password in its window.",
  unsupported: "Update Nuvori for Windows to unlock it from here.",
  host_missing: "Nuvori for Windows isn't connected to this browser. See the steps above.",
};

unlockButton?.addEventListener("click", async () => {
  unlockButton.disabled = true;
  let result;
  try { result = await chrome.runtime.sendMessage({ action: "unlock_app" }); } catch { result = { status: "error" }; }
  unlockButton.disabled = false;
  showMessage(UNLOCK_TEXT[result?.status] || "Couldn't open Nuvori. Start it from the Windows Start menu.");
  if (result?.status === "ok") await checkConnection();
});

inlineToggle.addEventListener("change", () => {
  void chrome.storage.local.set({ inlineSuggestions: Boolean(inlineToggle.checked) });
  showMessage(inlineToggle.checked ? "Nuvori suggests logins in pages." : "In-page suggestions are off. Use this popup to fill.");
});

const ACTION_LABEL = {
  browser_saving_on: "Browser saving off", browser_saving_off: "Browser saving restored",
  browser_autofill_on: "Browser autofill off", browser_autofill_off: "Browser autofill restored",
  open_password_settings: "Open browser passwords",
  status: "Status check", query_credentials: "Find logins", fill_credential: "Release login", seal_login: "Encrypt capture",
  copy_secret: "Copy in Nuvori", copy_code: "Copy code",
  commit_login: "Save login", update_login: "Update password", review_login: "Review capture", inline_fill: "Fill in page",
  inline_never: "Never save", inline_dismiss: "Not now", inline_dont_suggest: "Stop suggestions",
};
const STATUS_TONE = {
  cleared: "success", denied: "warning", not_controllable: "warning", controlled_by_other_extensions: "warning", unavailable: "error",
  ok: "success", saved: "success", already_saved: "success", sealed: "success", needs_save: "success",
  locked: "warning", selection_expired: "warning", account_exists: "warning", missing: "warning", copy_failed: "warning",
  offline: "error", host_missing: "error", desktop_unavailable: "error", error: "error", invalid_request: "error", retry: "warning",
};

async function loadDiagnostics() {
  const list = $("#diag-list");
  const empty = $("#diag-empty");
  let entries = [];
  try {
    const saved = await chrome.storage.session?.get("diagnostics");
    entries = Array.isArray(saved?.diagnostics) ? saved.diagnostics : [];
  } catch { entries = []; }
  list.replaceChildren(...entries.slice(0, 20).map((entry) => {
    const row = document.createElement("li");
    const time = document.createElement("span");
    time.className = "diag-time";
    time.textContent = new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    const what = document.createElement("span");
    what.className = "diag-what";
    what.textContent = `${ACTION_LABEL[entry.action] || entry.action}${entry.host ? ` · ${entry.host}` : ""}`;
    const status = document.createElement("span");
    status.className = "diag-status";
    status.dataset.tone = STATUS_TONE[entry.status] || "neutral";
    status.textContent = String(entry.status || "").replace(/_/g, " ");
    row.append(time, what, status);
    return row;
  }));
  empty.hidden = entries.length > 0;
}

$("#test-connection").addEventListener("click", async () => {
  const state = await checkConnection();
  showMessage(state === "ready" ? "Connected. The Windows vault is unlocked."
    : state === "locked" ? "Connected, but the Windows vault is locked."
    : "Can't reach Nuvori for Windows. Follow the setup steps above.");
  await loadDiagnostics();
});

$("#diag-clear").addEventListener("click", async () => {
  await chrome.storage.session?.set({ diagnostics: [] });
  await loadDiagnostics();
});

$("#reconnect").addEventListener("click", async () => {
  retryDelay = 2000;
  if (origin) await findAccounts();
  else await checkConnection();
});

// ---------------------------------------------------------------------------
// Start

// Off Windows the setup notice says that Nuvori for Windows is needed, not how to connect it.
Promise.resolve(chrome.runtime.getPlatformInfo?.()).then((info) => {
  platformOs = typeof info?.os === "string" ? info.os : "";
  renderSetup();
}).catch(() => {});

void loadFeatures();
void renderBrowserState().catch(() => {});
void refreshPending().catch((error) => showMessage(error.message));
void loadSettings().catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.pendingLogins) void refreshPending().catch((error) => showMessage(error.message));
  if (area === "local" && (changes.inlineSuggestions || changes.neverSave || changes.noSuggest || changes.neverSignIn || changes.unlockOnStartup)) void loadSettings().catch(() => {});
  if (area === "session" && changes.diagnostics) void loadDiagnostics();
});

currentHttpsTab().then(({ tabId: currentTabId, origin: currentOrigin }) => {
  tabId = currentTabId;
  origin = currentOrigin;
  site.textContent = new URL(currentOrigin).host;
  setConnection("checking");
  void findAccounts();
}).catch((error) => {
  origin = undefined;
  site.textContent = "Not a secure site";
  findButton.disabled = true;
  captureButton.disabled = true;
  showMessage(error.message);
  void checkConnection();
});
