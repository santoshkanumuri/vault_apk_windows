// The browser's own password manager, through chrome.privacy (the optional "privacy" permission,
// asked for from the user's click). Shared by the popup's Settings switches and the welcome page's
// "Let Nuvori save passwords instead of …" switch. Turning a setting off clears Nuvori's value,
// which hands control back to the browser. Never reports success it didn't get.
// eslint-disable-next-line no-unused-vars
var NuvoriBrowserSettings = (() => {
  const GROUPS = { saving: ["passwordSavingEnabled"], autofill: ["autofillAddressEnabled", "autofillCreditCardEnabled"] };
  const BLOCKED_TEXT = {
    not_controllable: "Your organization controls this setting, so Nuvori can't change it.",
    controlled_by_other_extensions: "Another extension controls this setting, so Nuvori can't change it.",
  };

  const isFirefox = () => String(chrome.runtime.getURL?.("") || "").startsWith("moz-extension:");

  /** "firefox", "brave", "edge" or "chrome" (every other Chromium browser). */
  function browserKind() {
    if (isFirefox()) return "firefox";
    const brands = (navigator.userAgentData?.brands || []).map((entry) => entry.brand);
    if (navigator.brave || brands.includes("Brave")) return "brave";
    if (brands.includes("Microsoft Edge") || /Edg\//.test(navigator.userAgent || "")) return "edge";
    return "chrome";
  }

  const privacySetting = (name) => chrome.privacy?.services?.[name];

  async function hasPrivacyPermission() {
    try { return Boolean(await chrome.permissions.contains({ permissions: ["privacy"] })); } catch { return false; }
  }

  /** Asks for the permission. Call it from the user's click. */
  async function requestPrivacyPermission() {
    try { return Boolean(await chrome.permissions.request({ permissions: ["privacy"] })); } catch { return false; }
  }

  async function readPrivacy(name) {
    const setting = privacySetting(name);
    if (!setting) return null;
    try { return await setting.get({}); } catch { return null; }
  }

  /** True while Nuvori holds this setting off. */
  const ours = (state) => state?.levelOfControl === "controlled_by_this_extension" && state.value === false;

  /** Set (enable) or clear one group of settings: "ok", "cleared", "unavailable", "error" or a BLOCKED_TEXT key. */
  async function applyBrowserSettings(group, enable) {
    const names = GROUPS[group];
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
      if (!ours(state)) return BLOCKED_TEXT[state?.levelOfControl] ? state.levelOfControl : "error";
    }
    return "ok";
  }

  return { GROUPS, BLOCKED_TEXT, isFirefox, browserKind, hasPrivacyPermission, requestPrivacyPermission, readPrivacy, ours, applyBrowserSettings };
})();
