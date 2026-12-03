/* Nuvori Password Fill features pages: the few things the kit's attributes can't do.
   Loaded after ../mock.js (both defer) on /features/extension/ and its subpages. Every timer here
   starts from a press; nothing loads from the network and nothing is stored. Start over rebuilds a
   mock's markup, so elements are always looked up again. */
(() => {
  "use strict";
  const M = window.NuvoriMock;
  if (!M) return;
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Visible on screen: connected, not inside anything hidden, and laid out. */
  function shown(node) {
    return Boolean(node && node.isConnected && !node.closest("[hidden]") && node.getClientRects().length);
  }

  /** When a press hid the button that had focus, put focus on the first visible match instead. */
  function rescueFocus(fig, selector) {
    const active = document.activeElement;
    if (active && active !== document.body && !(fig.contains(active) && !shown(active))) return;
    const next = [...fig.querySelectorAll(selector)].find(shown);
    if (next) next.focus({ preventScroll: true });
  }

  // A button that cycles (the extension's theme button: system, light, dark) is three buttons, one
  // shown at a time. After a press, focus follows to the one now shown. This runs after the engine's
  // own click handler on the figure, because it listens on the document.
  document.addEventListener("click", (event) => {
    const button = event.target.closest && event.target.closest(".ext-cycle");
    if (!button) return;
    const group = button.parentElement;
    const next = [...group.querySelectorAll(".ext-cycle")].find((b) => b !== button && shown(b));
    if (next && !shown(button)) next.focus({ preventScroll: true });
  });

  /* ---------- The welcome page (#welcome) ---------- */
  function welcome(fig) {
    const OFFLINE = ["not_running", "missing", "outdated", "not_answering"];
    let timer = 0;
    fig.addEventListener("click", (event) => {
      // Picking another case starts fresh: no message from the last one.
      if (event.target.closest(".ext-scen [role=radio]")) { clearTimeout(timer); M.set(fig, "wmsg", ""); }
    });
    fig.addEventListener("mk:state", (event) => {
      const { key, value } = event.detail;
      if (key === "wpick") { clearTimeout(timer); M.set(fig, "ws", value); }
      // The toolbar icon keeps its last answer while the page checks.
      if (key === "ws" && value !== "checking") M.set(fig, "woff", OFFLINE.includes(value));
      if (key === "ws" && value === "checking") {
        // Check again: "Checking…" for a moment, then the same answer as before (in the example
        // nothing changed on the PC), with the page's own line when it is still not connected.
        clearTimeout(timer);
        M.set(fig, "wmsg", "");
        timer = setTimeout(() => {
          const now = M.get(fig, "wpick");
          M.set(fig, "ws", now);
          if (!["ready", "locked"].includes(now)) M.set(fig, "wmsg", "Still not connected. Follow the steps above, then check again.");
          rescueFocus(fig, ".w-recheck");
        }, reduced() ? 250 : 900);
      }
    });
    fig.addEventListener("mk:close", () => setTimeout(() => rescueFocus(fig, ".w-primary, .w-recheck, .ext-welcome h4"), 0));
    fig.addEventListener("mk:reset", () => clearTimeout(timer));
  }

  /* ---------- The toolbar button and popup (#badge) ---------- */
  function badge(fig) {
    const CONNECTION = { count: "ready", review: "ready", none: "ready", locked: "locked", off: "off" };
    const OPEN_MESSAGE = {
      locked: "Unlock Nuvori on Windows. Accounts refresh automatically.",
      off: "Open Nuvori on Windows. Retrying the connection...",
    };
    let timer = 0;
    fig.addEventListener("mk:state", (event) => {
      const { key, value } = event.detail;
      if (key === "bs") { M.set(fig, "bconn", CONNECTION[value] || "ready"); M.set(fig, "bdisc", false); }
      if (key === "bchk" && value === true) {
        // Retry and Refresh: "Checking…" for a moment, then the same answer.
        clearTimeout(timer);
        timer = setTimeout(() => { M.set(fig, "bchk", false); rescueFocus(fig, ".mk-popup .mk-tab[aria-selected=true]"); }, reduced() ? 250 : 700);
      }
    });
    fig.addEventListener("mk:open", (event) => {
      if (event.detail.overlay !== "b-popup") return;
      // The real popup starts fresh each time it opens, and opens on Pending when a login waits there.
      const state = M.get(fig, "bs");
      M.set(fig, "bmsg", OPEN_MESSAGE[state] || "");
      M.set(fig, "bdisc", false);
      const tab = fig.querySelector(state === "review" ? '[data-tab="b-pending"]' : '[data-tab="b-site"]');
      if (tab && tab.getAttribute("aria-selected") !== "true") {
        const focus = document.activeElement;
        tab.click();
        if (focus && shown(focus)) focus.focus({ preventScroll: true });
      }
    });
    fig.addEventListener("mk:state", (event) => {
      if (event.detail.key === "bs") setTimeout(() => rescueFocus(fig, ".mk-popup .mk-tab[aria-selected=true]"), 0);
    });
    fig.addEventListener("mk:reset", () => clearTimeout(timer));
  }

  const setups = { "ext-welcome-mock": welcome, "ext-badge-mock": badge };
  Object.entries(setups).forEach(([id, setup]) => { const fig = document.getElementById(id); if (fig) setup(fig); });
})();
