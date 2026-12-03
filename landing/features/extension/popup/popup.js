/* Nuvori Password Fill features pages, "The popup" (/features/extension/popup/): what the kit's
   attributes can't do. Loaded after ../../mock.js and ../extension.js (all defer). Every timer starts
   from a press; nothing loads from the network and nothing is stored. Start over rebuilds a mock's
   markup, so elements are always looked up again. Texts are the extension's own (popup.js, samesite.js,
   loginsearch.js and suggestions.js on main). */
(() => {
  "use strict";
  const M = window.NuvoriMock;
  if (!M) return;
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FEEDBACK_MS = 2500; // suggestions.js FEEDBACK_MS
  const POINT_MS = 2600; // suggestions.js pointTo

  function shown(node) {
    return Boolean(node && node.isConnected && !node.closest("[hidden]") && node.getClientRects().length);
  }
  function make(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function icon(name, extra) {
    const node = make("span", "mi " + name + (extra ? " " + extra : ""));
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  /** When a press hid the button that had focus, put focus on the first visible match instead (of the
      first selector that has one). */
  function rescueFocus(fig, ...selectors) {
    const active = document.activeElement;
    if (active && active !== document.body && !(fig.contains(active) && !shown(active))) return;
    for (const selector of selectors) {
      const next = [...fig.querySelectorAll(selector)].find(shown);
      if (next) { next.focus({ preventScroll: true }); return; }
    }
  }
  const later = (fn) => setTimeout(fn, 0);
  /** Sets a field the way the kit's data-fill does. */
  function setField(field, value) {
    if (!field) return;
    field.value = value;
    field.classList.toggle("is-filled", value !== "");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const fieldOf = (fig, name) => fig.querySelector(`[data-field="${name}"]`);
  const onClick = (fig, selector, fn, capture) => fig.addEventListener("click", (event) => {
    const button = event.target.closest && event.target.closest(selector);
    if (button && fig.contains(button) && !button.disabled) fn(button, event);
  }, Boolean(capture));
  /** Shows a tab the way a click does, keeping focus where it was (the popup opens on a tab by itself). */
  function selectTab(fig, name) {
    const tab = fig.querySelector(`.mk-popup [data-tab="${name}"]`);
    if (!tab || tab.getAttribute("aria-selected") === "true") return;
    const focus = document.activeElement;
    tab.click();
    if (focus && shown(focus)) focus.focus({ preventScroll: true });
  }

  /** A note from Nuvori at the top right of the page (suggestions.js notice). `ms` 0 keeps it. */
  const TONES = { success: ["mk-tone-ok", "mi-check"], progress: ["mk-tone-info", "mi-progress"], neutral: ["mk-tone-neutral", "mi-info"] };
  function note(fig, tone, text, ms) {
    const box = fig.querySelector(".ext-note");
    if (!box) return;
    clearTimeout(fig.extNoteTimer);
    const head = make("div", "mk-drop__head");
    head.setAttribute("aria-hidden", "true");
    const mark = make("span", "mk-mark");
    mark.append(icon("mi-ext-key"));
    head.append(mark, make("strong", "", "Nuvori"), make("span", "mk-drop__host", box.dataset.host || ""));
    const [toneClass, iconName] = TONES[tone] || TONES.neutral;
    const state = make("div", "ext-state " + toneClass);
    state.append(icon(iconName, tone === "progress" ? "mk-spin" : ""), make("div", "", text));
    box.replaceChildren(head, state);
    if (ms !== 0) fig.extNoteTimer = setTimeout(() => box.replaceChildren(), ms || FEEDBACK_MS);
  }

  /* ---------- Every popup on this page ---------- */
  function common(fig, p) {
    let timer = 0;
    // Retry and Refresh: "Checking…" for a moment, then the same answer.
    fig.addEventListener("mk:state", (event) => {
      const { key, value } = event.detail;
      if (key !== p + "chk" || value !== true) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        M.set(fig, p + "chk", false);
        rescueFocus(fig, ".mk-popup .mk-tab[aria-selected=true]");
      }, reduced() ? 250 : 700);
    });
    // The real popup starts fresh each time it opens: no message from last time.
    fig.addEventListener("mk:open", (event) => {
      if (event.detail.overlay === p + "-popup") M.set(fig, p + "msg", "");
    });
    fig.addEventListener("mk:reset", () => { clearTimeout(timer); clearTimeout(fig.extNoteTimer); });
  }

  /* ---------- This site (#this-site) ---------- */
  function site(fig) {
    const SAVED = { "ada.park@northwind.example": "Lantern-Orbit-Maple-42", "ada.work@northwind.example": "Tidal-Lamp-Fjord-26" };
    const HOST = "mail.northwind.example";
    let pointTimer = 0;
    fig.addEventListener("mk:open", (event) => {
      if (event.detail.overlay !== "s-popup") return;
      // A fresh popup: the lists folded, no search, no review; Pending first when a login waits there.
      ["sss", "swarn", "srev"].forEach((key) => M.set(fig, key, false));
      M.set(fig, "ssstat", "");
      const search = fig.querySelector("#s-q");
      if (search && search.value) {
        // Through the kit's own input handling, so the result list and its status reset too.
        search.value = "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
      }
      selectTab(fig, M.get(fig, "spend") ? "s-pending" : "s-site");
    });
    // Show / Hide logins from other pages of this site (samesite.js statusText).
    onClick(fig, ".ext-samesite", () => M.set(fig, "sss", !M.get(fig, "sss")));
    fig.addEventListener("mk:state", (event) => {
      const { key, value } = event.detail;
      if (key === "sss") {
        const button = fig.querySelector(".ext-samesite");
        if (button) {
          button.textContent = value ? "Hide logins from other pages of this site" : "Show logins from other pages of this site";
          button.setAttribute("aria-expanded", String(Boolean(value)));
        }
        M.set(fig, "ssstat", value ? "Each is saved for the address shown. Fill one only if it's the account for this page." : "");
      }
      if (key === "srev" && !value) resetReview();
    });
    // Search: a login saved for another site, or for none, asks first (popup.js fillSearched).
    onClick(fig, "[data-ext-warn]", (button) => {
      const site = button.dataset.extWarn;
      M.set(fig, "swarntext", site
        ? `This login is saved for ${site}, not ${HOST}. Fill it only if you trust this page.`
        : `This login has no website saved, and this page is ${HOST}. Fill it only if you trust this page.`);
      const anyway = fig.querySelector("[data-ext-anyway]");
      if (anyway) anyway.dataset.fill = button.dataset.extFill;
      M.set(fig, "swarn", true);
      if (anyway) anyway.focus({ preventScroll: true });
    });
    onClick(fig, "[data-ext-anyway], [data-ext-cancel]", () => later(() => rescueFocus(fig, "#s-q")));
    // A new search clears the question (popup.js runSearch).
    fig.addEventListener("input", (event) => { if (event.target.id === "s-q") M.set(fig, "swarn", false); });
    // Sign-in methods: Show outlines the site's button for a moment; Nuvori never clicks it.
    onClick(fig, "[data-ext-show]", (button) => {
      const target = [...fig.querySelectorAll(".ext-site-alt")].find(shown);
      if (!target) { M.set(fig, "smsg", `No ${button.dataset.extShow} sign-in button found on this page.`); return; }
      M.set(fig, "smsg", "");
      clearTimeout(pointTimer);
      target.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
      target.classList.add("ext-pointed");
      pointTimer = setTimeout(() => target.classList.remove("ext-pointed"), POINT_MS);
    });
    // Copy code: Nuvori for Windows copies it and says how long it has left.
    onClick(fig, "[data-ext-code]", () => {
      const left = 30 - (Math.floor(Date.now() / 1000) % 30);
      M.set(fig, "smsg", `Code copied. It changes in ${left} s.`);
    });

    // Save this page's login: Review reads the one visible sign-in form (popup.js readLoginForm).
    function resetReview() {
      const password = fig.querySelector("#s-rev-pw");
      const show = fig.querySelector("[data-ext-showpw]");
      if (password) { password.value = ""; password.type = "password"; }
      if (show) { show.textContent = "Show"; show.setAttribute("aria-label", "Show password"); show.setAttribute("aria-pressed", "false"); }
      fig.extCapture = null;
    }
    onClick(fig, "[data-ext-review]", () => {
      M.set(fig, "srev", false);
      const user = fieldOf(fig, "s-user");
      const pass = fieldOf(fig, "s-pass");
      if (!shown(pass) || !pass.value) {
        M.set(fig, "smsg", "Enter a username and password in one visible sign-in form, then try again.");
        return;
      }
      const username = user.value.trim();
      fig.extCapture = { username, password: pass.value };
      M.set(fig, "srevsum", `Save ${username || "a login with no username"} for ${HOST}?`);
      const name = fig.querySelector("#s-rev-name");
      if (name) name.value = HOST.replace(/^www\./, "");
      fig.querySelector("#s-rev-pw").value = pass.value;
      M.set(fig, "srev", true);
      M.set(fig, "smsg", "Check the account, then choose Save login.");
    });
    onClick(fig, "[data-ext-showpw]", (button) => {
      const password = fig.querySelector("#s-rev-pw");
      const visible = password.type === "password";
      password.type = visible ? "text" : "password";
      button.textContent = visible ? "Hide" : "Show";
      button.setAttribute("aria-label", visible ? "Hide password" : "Show password");
      button.setAttribute("aria-pressed", String(visible));
    });
    onClick(fig, "[data-ext-savelogin]", () => {
      const captured = fig.extCapture;
      if (!captured) return;
      const saved = SAVED[captured.username.toLowerCase()];
      if (saved && saved !== captured.password) {
        M.set(fig, "spenduser", captured.username);
        M.set(fig, "spend", true);
        M.set(fig, "smsg", "A different password is already saved. Open Pending to review the update.");
      } else {
        M.set(fig, "smsg", "Saved in your Windows vault.");
      }
      M.set(fig, "srev", false);
      later(() => rescueFocus(fig, "[data-ext-review]"));
    });
    onClick(fig, "[data-ext-cancelsave]", () => later(() => rescueFocus(fig, "[data-ext-review]")));
    fig.addEventListener("mk:state", (event) => {
      if (event.detail.key === "spend" && event.detail.value === false) later(() => rescueFocus(fig, ".mk-popup .mk-tab[aria-selected=true]"));
    });
    fig.addEventListener("mk:reset", () => clearTimeout(pointTimer));
  }

  /* ---------- Cards and addresses (#forms) ---------- */
  function forms(fig) {
    const CODES = { everyday: "314", travel: "271" }; // the sample cards (KIT section 11)
    let answer = "";
    // Cards and addresses show only while the page has that kind of form.
    fig.addEventListener("mk:screen", (event) => M.set(fig, "fform", event.detail.screen === "f-form"));
    onClick(fig, "[data-ext-card]", () => {
      answer = "";
      note(fig, "progress", "Approve the security code in the Nuvori window.", 0);
    });
    onClick(fig, "[data-ext-cvc]", (button) => { answer = button.dataset.extCvc; }, true);
    fig.addEventListener("mk:close", (event) => {
      if (event.detail.overlay !== "f-code") return;
      const cvc = fieldOf(fig, "f-cvc");
      if (answer === "approve") {
        setField(cvc, CODES[M.get(fig, "fcard")] || "");
        note(fig, "success", "Security code filled.");
      } else {
        note(fig, "neutral", "Security code not filled.");
      }
      answer = "";
      later(() => { if (shown(cvc)) cvc.focus({ preventScroll: true }); });
    });
  }

  /* ---------- Pending (#pending) ---------- */
  function pending(fig) {
    const ITEMS = ["pa", "pb", "pc", "pd", "pe", "pf", "pg", "ph"];
    const OPEN_MESSAGE = "Unlock Nuvori on Windows. Accounts refresh automatically.";
    const visibleItems = () => [...fig.querySelectorAll(".ext-pend")].filter((li) => !li.hidden);
    function recount() {
      const items = visibleItems();
      M.set(fig, "pcount", String(items.length));
      M.set(fig, "pwait", items.some((li) => [...li.querySelectorAll("[data-pwait]")].some((line) => !line.hidden)));
    }
    let busy = false;
    fig.addEventListener("mk:state", (event) => {
      const { key, value } = event.detail;
      if (busy) return;
      if (key === "plock") {
        // Another case: every login back as it was.
        busy = true;
        ITEMS.forEach((item) => { M.set(fig, item, "on"); M.set(fig, item + "d", false); });
        M.set(fig, "pdpick", "");
        M.set(fig, "pmsg", "");
        busy = false;
      }
      // A press's own state is set before the kit shows or hides anything, so count once it has.
      if (key === "plock" || ITEMS.includes(key)) {
        later(recount);
        if (value === "gone" || value === "wait") later(() => rescueFocus(fig, ".mk-popup .ext-pend button", ".mk-popup .mk-tab[aria-selected=true]"));
      }
      if (/^p[a-h]d$/.test(key)) later(() => rescueFocus(fig, `.mk-popup .ext-pend [data-set^="${key.slice(0, 2)}d="]`));
    });
    fig.addEventListener("mk:open", (event) => {
      if (event.detail.overlay !== "p-popup") return;
      if (M.get(fig, "plock")) M.set(fig, "pmsg", OPEN_MESSAGE);
      // The popup opens on Pending when a login waits for your answer (popup.js refreshPending).
      const asks = visibleItems().some((li) => ["confirm", "review"].includes(li.dataset.pkind) && ![...li.querySelectorAll("[data-pwait]")].some((line) => !line.hidden));
      selectTab(fig, asks ? "p-pending" : "p-site");
    });
  }

  /* ---------- Settings (#settings) ---------- */
  function settings(fig) {
    const PATHS = { chrome: "chrome://password-manager/settings", managed: "chrome://password-manager/settings", brave: "brave://password-manager/settings", edge: "edge://wallet/passwords", firefox: "about:logins" };
    const SAY = {
      gsug: ["Nuvori suggests logins in pages.", "In-page suggestions are off. Use this popup to fill."],
      gunl: ["Nuvori will ask for its password when the browser starts.", "Nuvori won't ask when the browser starts. Use Unlock Nuvori when you need it."],
      gbs: ["The browser won't offer to save passwords. Nuvori will.", "The browser's password saving is back under its own settings."],
      gba: ["The browser's address and card autofill is off.", "The browser's address and card autofill is back under its own settings."],
    };
    const switchOf = (key) => fig.querySelector(`.mk-switch[data-toggle="${key}"]`);
    let quiet = false;
    fig.addEventListener("mk:state", (event) => {
      const { key, value } = event.detail;
      if (key === "gb") {
        quiet = true;
        M.set(fig, "gbs", false);
        M.set(fig, "gba", false);
        quiet = false;
        M.set(fig, "gpath", PATHS[value] || PATHS.chrome);
        M.set(fig, "gchrome", value === "chrome" || value === "managed");
        M.set(fig, "gbnote", value === "managed" ? "Your organization controls this setting, so Nuvori can't change it." : "");
        M.set(fig, "gmsg", "");
        const saving = switchOf("gbs");
        if (saving) saving.disabled = value === "managed";
        const autofill = switchOf("gba");
        if (autofill) autofill.disabled = true;
      }
      if (key === "gbs") {
        const autofill = switchOf("gba");
        if (autofill) autofill.disabled = !value;
        // The second switch depends on the first: turning saving back on to the browser clears both.
        if (!value && M.get(fig, "gba")) { const was = quiet; quiet = true; M.set(fig, "gba", false); quiet = was; }
      }
      if (!quiet && SAY[key]) M.set(fig, "gmsg", SAY[key][value ? 0 : 1]);
      if (["gnever", "gnosug", "gnosign"].includes(key) && !value) later(() => rescueFocus(fig, ".mk-popup .ext-sites button", ".mk-popup [data-ext-test]"));
    });
    // Diagnostics (popup.js loadDiagnostics): newest first, time in 24 hours.
    onClick(fig, "[data-ext-test]", () => {
      M.set(fig, "gchk", true);
      setTimeout(() => {
        M.set(fig, "gmsg", "Connected. The Windows vault is unlocked.");
        const list = fig.querySelector(".ext-diag");
        if (!list) return;
        const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
        const row = make("li");
        row.append(make("span", "ext-diag__time", time), make("span", "ext-diag__what", "Status check"), make("span", "ext-diag__status mk-tone-ok", "ok"));
        list.prepend(row);
        while (list.children.length > 20) list.lastElementChild.remove();
        const empty = fig.querySelector(".ext-diag-empty");
        if (empty) empty.hidden = true;
      }, reduced() ? 250 : 700);
    });
    onClick(fig, "[data-ext-clear]", () => {
      const list = fig.querySelector(".ext-diag");
      if (list) list.replaceChildren();
      const empty = fig.querySelector(".ext-diag-empty");
      if (empty) empty.hidden = false;
    });
  }

  const setups = { "ext-site-mock": ["s", site], "ext-forms-mock": ["f", forms], "ext-pending-mock": ["p", pending], "ext-settings-mock": ["g", settings] };
  Object.entries(setups).forEach(([id, [p, setup]]) => {
    const fig = document.getElementById(id);
    if (!fig) return;
    common(fig, p);
    setup(fig);
  });
})();
