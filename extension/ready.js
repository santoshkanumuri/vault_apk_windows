// "Ready in Zen" (FILL-1): once the welcome page sees Nuvori connected and unlocked, it names this
// browser and offers three things: let Nuvori save passwords instead of the browser, pin Nuvori to
// the toolbar, and sign back in to the user's usual sites. Everything here is pure; welcome.js asks
// the browser and the background and draws the rows. Loaded by the welcome page only.
// eslint-disable-next-line no-unused-vars
var NuvoriReady = (() => {
  /** Brands that say nothing about which browser this is (GREASE names such as "Not A(Brand"). */
  const PLAIN = /^(chromium|not.?a.?brand.*)$/i;
  const SHORT = { "Google Chrome": "Chrome", "Microsoft Edge": "Edge", "Opera GX": "Opera GX" };

  /** Keeps a name the browser gave short and plain, or "". */
  function clean(name) {
    const text = typeof name === "string" ? name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim() : "";
    return /^[\p{L}\p{N} .+-]{1,32}$/u.test(text) ? text : "";
  }

  /**
   * This browser's name, or "" when it can't tell.
   * - `firefox`: runtime.getBrowserInfo().name, which Firefox's forks set ("Zen", "LibreWolf" ...).
   * - `brands`: navigator.userAgentData.brands; `brave`: navigator.brave exists; `userAgent` the last resort.
   */
  function browserName({ firefox = "", brands = [], brave = false, userAgent = "" } = {}) {
    const named = clean(firefox);
    if (named) return named;
    if (brave) return "Brave";
    const listed = (Array.isArray(brands) ? brands : []).map((entry) => clean(entry?.brand)).filter((brand) => brand && !PLAIN.test(brand));
    if (listed.length) return SHORT[listed[0]] ?? listed[0];
    if (/\bEdg\//.test(userAgent)) return "Edge";
    if (/\bOPR\//.test(userAgent)) return "Opera";
    if (/\bVivaldi\//.test(userAgent)) return "Vivaldi";
    return "";
  }

  /** The page's heading and lead once connected. */
  function heading(name) {
    return { title: name ? `Ready in ${name}` : "Ready in this browser", lead: "Your vault is the same here." };
  }

  /** The saving switch's label. */
  function savingLabel(name) {
    return `Let Nuvori save passwords instead of ${name || "the browser"}`;
  }

  /** How to pin the extension, for this kind of browser (browsersettings.js `browserKind`). */
  function pinLine(kind, onToolbar = false) {
    if (onToolbar) return "Nuvori is on the toolbar.";
    if (kind === "firefox") return "Select Extensions (the puzzle piece) in the toolbar, then the gear next to Nuvori Password Fill, and choose Pin to Toolbar.";
    if (kind === "edge") return "Select Extensions (the puzzle piece) in the toolbar, then the eye next to Nuvori Password Fill.";
    return "Select Extensions (the puzzle piece) in the toolbar, then the pin next to Nuvori Password Fill.";
  }

  /** The background's usual sites, kept only when each is a name and an https origin (never anything else). */
  function sites(answer) {
    if (answer?.status !== "ok" || !Array.isArray(answer.sites)) return [];
    const origin = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/;
    return answer.sites.slice(0, 8).filter((site) => typeof site?.origin === "string" && origin.test(site.origin))
      .map((site) => {
        const host = site.origin.slice("https://".length);
        const name = typeof site.name === "string" ? site.name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 80) : "";
        return { name: name || host, host, origin: site.origin, icon: typeof site.icon === "string" ? site.icon : "" };
      });
  }

  /** What the saving switch's result says. */
  function savingMessage(result, enable) {
    if (result === "ok") return "";
    if (result === "cleared") return enable ? "" : "Password saving is back under the browser's own settings.";
    if (result === "denied") return "Nuvori needs permission to change this browser setting. Nothing was changed.";
    if (result === "not_controllable") return "Your organization controls this setting, so Nuvori can't change it.";
    if (result === "controlled_by_other_extensions") return "Another extension controls this setting, so Nuvori can't change it.";
    return "This browser didn't accept the change. Nothing was changed.";
  }

  return { browserName, heading, savingLabel, pinLine, sites, savingMessage };
})();
