/* Nuvori Password Fill features pages, "On websites" (/features/extension/in-page/): what the kit's
   attributes can't do. Loaded after ../../mock.js and ../extension.js (all defer). Every timer starts
   from a press; nothing loads from the network and nothing is stored. Start over rebuilds a mock's
   markup, so elements are always looked up again. Texts are the extension's own (suggestions.js). */
(() => {
  "use strict";
  const M = window.NuvoriMock;
  if (!M) return;
  const FEEDBACK_MS = 2500; // suggestions.js FEEDBACK_MS
  const TONES = {
    success: ["mk-tone-ok", "mi-check"], info: ["mk-tone-info", "mi-info"], progress: ["mk-tone-info", "mi-progress"],
    warning: ["mk-tone-warn", "mi-lock"], error: ["mk-tone-err", "mi-error"], neutral: ["mk-tone-neutral", "mi-info"],
  };
  // What the card says after a choice (suggestions.js decide), and the notices with no choice.
  const MESSAGES = {
    saved: ["success", () => "Saved ✓"],
    updated: ["success", () => "Updated ✓"],
    queued: ["warning", () => "Saved for later. Unlock Nuvori on Windows to finish.", 5000],
    never: ["neutral", (host) => `Nuvori won't offer to save logins on ${host}.`],
    remembered: ["success", () => "Remembered ✓ Nuvori reminds you next time."],
    never_signin: ["neutral", (host) => `Nuvori won't ask about sign-ins on ${host}.`],
    already: ["success", () => "Already saved in Nuvori."],
    generated: ["success", () => "Strong password filled. Nuvori keeps a copy in Pending until you save the login.", 6000],
  };
  const CARD_CODES = { everyday: "314", travel: "271" }; // the sample cards (KIT section 11)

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
  /** When a press hid the button that had focus, put focus on the first visible match instead. */
  function rescueFocus(fig, selector) {
    const active = document.activeElement;
    if (active && active !== document.body && !(fig.contains(active) && !shown(active))) return;
    const next = [...fig.querySelectorAll(selector)].find(shown);
    if (next) next.focus({ preventScroll: true });
  }
  /** Sets a field the way the kit's data-fill does, so the page sees an input event. */
  function setField(field, value) {
    if (!field) return;
    field.value = value;
    field.classList.toggle("is-filled", value !== "");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const fieldOf = (fig, name) => fig.querySelector(`[data-field="${name}"]`);

  /** The small card at the top right that carries no decision. `ms` 0 keeps it until the next one. */
  function note(fig, tone, text, ms) {
    const box = fig.querySelector(".ext-note");
    if (!box) return;
    clearTimeout(fig.extNoteTimer);
    const head = make("div", "mk-drop__head");
    head.setAttribute("aria-hidden", "true");
    const mark = make("span", "mk-mark");
    mark.append(icon("mi-ext-key"));
    head.append(mark, make("strong", "", "Nuvori"), make("span", "mk-drop__host", box.dataset.host || ""));
    const [toneClass, iconName] = TONES[tone] || TONES.info;
    const state = make("div", "ext-state " + toneClass);
    state.append(icon(iconName, tone === "progress" ? "mk-spin" : ""), make("div", "", text));
    box.replaceChildren(head, state);
    if (ms !== 0) fig.extNoteTimer = setTimeout(() => clearNote(fig), ms || FEEDBACK_MS);
  }
  function clearNote(fig) {
    clearTimeout(fig.extNoteTimer);
    const box = fig.querySelector(".ext-note");
    if (box) box.replaceChildren();
  }
  function say(fig, key) {
    const [tone, text, ms] = MESSAGES[key];
    const box = fig.querySelector(".ext-note");
    note(fig, tone, text(box ? box.dataset.host : ""), ms);
  }

  /** Focus on the open card's heading (the one its state shows), where the choice is. */
  function focusCard(fig) {
    const card = [...fig.querySelectorAll(".mk-prompt[data-overlay]")].find((c) => !c.hidden);
    const heading = card && [...card.querySelectorAll("h4")].find(shown);
    if (!heading) return;
    heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }

  /* ---------- Every mock on this page ---------- */
  function common(fig) {
    // The list's keys (suggestions.js onListKey), in the capture phase so they replace the kit's
    // wrap-around: Down and Up move and stop at the ends, Up from the top goes back to the field, Home
    // and End jump, Enter fills and Space never does, Tab closes the list and keeps the cursor in the
    // field. Esc is the kit's, and does the same. Down from a field into its list is the kit's too.
    const LIST_KEYS = ["ArrowDown", "ArrowUp", "Home", "End", "Tab", " "];
    fig.addEventListener("keydown", (event) => {
      const list = event.target.closest && event.target.closest(".mk-drop.mk-ext");
      if (!list || !LIST_KEYS.includes(event.key)) return;
      // Space still presses the list's own buttons (Start Nuvori, Don't suggest on this site).
      if (event.key === " " && !event.target.matches(".mk-drop__option")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === " ") return;
      if (event.key === "Tab") { M.close(fig, list.dataset.overlay); return; }
      const items = [...list.querySelectorAll("button")].filter(shown);
      const at = items.indexOf(event.target);
      if (event.key === "ArrowUp" && at <= 0) {
        const field = fig.querySelector(`input[data-open="${list.dataset.overlay}"]`);
        if (shown(field)) field.focus({ preventScroll: true });
        return;
      }
      const next = { ArrowDown: Math.min(at + 1, items.length - 1), ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
      if (items[next]) items[next].focus();
    }, true);
    fig.addEventListener("keyup", (event) => {
      if (event.key === " " && event.target.matches && event.target.matches(".mk-drop.mk-ext .mk-drop__option")) event.preventDefault();
    }, true);
    // Down in a field whose list is closed (after Esc, Tab or a fill) opens it again, as a click does.
    fig.addEventListener("keydown", (event) => {
      const input = event.target;
      if (event.key !== "ArrowDown" || event.defaultPrevented || !input.matches || !input.matches("input[data-open]")) return;
      const drop = fig.querySelector(`[data-overlay="${input.dataset.open}"]`);
      if (!drop || !drop.hidden) return;
      input.click();
      if (drop.hidden) return;
      event.preventDefault();
      const first = [...drop.querySelectorAll("button")].find(shown);
      if (first) first.focus();
    });
    // The card's choices and notices. The kit has already run the button's own attributes (the card
    // closed, the state changed), because its listener on the figure came first.
    fig.addEventListener("click", (event) => {
      const button = event.target.closest && event.target.closest("[data-ext-say]");
      if (!button || !fig.contains(button) || button.getAttribute("aria-disabled") === "true") return;
      say(fig, button.dataset.extSay);
      setTimeout(() => rescueFocus(fig, ".mk-site__btn, .mk-site h4"), 0);
    });
    // A submitted sign-in: the card offers to save or update, or, for a login Nuvori already has, a
    // short "Already saved" note instead. The kit has already moved the site to its next page.
    fig.addEventListener("click", (event) => {
      const button = event.target.closest && event.target.closest("[data-ext-signin]");
      if (!button || !fig.contains(button)) return;
      const [key, value] = (button.dataset.extAlready || "").split("=");
      if (key && String(M.get(fig, key)) === value) say(fig, "already");
      else { M.open(fig, button.dataset.extSignin); focusCard(fig); }
    });
    fig.addEventListener("mk:open", (event) => {
      const card = fig.querySelector(`.mk-prompt[data-overlay="${event.detail.overlay}"]`);
      if (!card) return;
      // A new card takes the place of a notice, as in the extension. Its fields start from the form.
      clearNote(fig);
      card.querySelectorAll("[data-ext-from]").forEach((input) => {
        const from = fieldOf(fig, input.dataset.extFrom);
        if (from) input.value = from.value.trim();
      });
    });
    // A sign-in moved to the next page while the card opened: put focus on the card, where the choice is.
    fig.addEventListener("mk:screen", () => focusCard(fig));
    fig.addEventListener("mk:close", () => setTimeout(() => rescueFocus(fig, ".mk-site__btn, .mk-site h4"), 0));
    fig.addEventListener("mk:reset", () => clearTimeout(fig.extNoteTimer));
  }

  /* ---------- Two-step sign-ins (#two-step) ---------- */
  function twoStep(fig) {
    // suggestions.js asks for the account name used on the previous page (stepName); that login comes first.
    const ACCOUNTS = { "ada.park@northwind.example": "park", "ada.work@northwind.example": "work" };
    fig.addEventListener("mk:screen", (event) => {
      if (event.detail.screen !== "t-pw") return;
      const typed = (fieldOf(fig, "t-user") || { value: "" }).value.trim();
      M.set(fig, "tacct", typed);
      M.set(fig, "tfirst", ACCOUNTS[typed.toLowerCase()] || "none");
    });
  }

  /* ---------- Strong passwords (#generate) ---------- */
  function generate(fig) {
    fig.addEventListener("change", (event) => {
      const box = event.target.closest && event.target.closest("[data-ext-show]");
      if (!box) return;
      fig.querySelectorAll(`[data-field="${box.dataset.extShow}"]`).forEach((input) => { input.type = box.checked ? "text" : "password"; });
    });
  }

  /* ---------- Cards and addresses (#cards) ---------- */
  function cards(fig) {
    let answer = "";
    // Before the kit closes the window, note which button closed it (Esc or the scrim count as Don't fill).
    fig.addEventListener("click", (event) => {
      const button = event.target.closest && event.target.closest("[data-ext-cvc]");
      if (button) answer = button.dataset.extCvc;
    }, true);
    fig.addEventListener("click", (event) => {
      const option = event.target.closest && event.target.closest("[data-ext-card]");
      if (option && fig.contains(option)) {
        // Number, name and expiry are in (data-fill). The security code waits for Nuvori's own window.
        answer = "";
        note(fig, "progress", "Approve the security code in the Nuvori window.", 0);
        M.open(fig, "c-code");
        return;
      }
      const pay = event.target.closest && event.target.closest("[data-ext-pay]");
      if (pay && fig.contains(pay)) offerCard(fig);
    });
    fig.addEventListener("mk:close", (event) => {
      if (event.detail.overlay !== "c-code") return;
      const card = M.get(fig, "ccard");
      if (answer === "approve") setField(fieldOf(fig, "c-cvc"), CARD_CODES[card] || "");
      note(fig, answer === "approve" ? "success" : "neutral", answer === "approve" ? "Security code filled." : "Security code not filled.");
      answer = "";
      // The security code field is next on the form; it has no list, so focus there opens nothing.
      setTimeout(() => { const cvc = fieldOf(fig, "c-cvc"); if (shown(cvc)) cvc.focus({ preventScroll: true }); }, 0);
    });
  }
  /** After Place order with a card Nuvori doesn't have: "Save this card to Nuvori?" (background.js handleDetailsCapture). */
  function offerCard(fig) {
    const number = ((fieldOf(fig, "c-num") || { value: "" }).value || "").replace(/[\s-]/g, "");
    if (!/^\d{12,19}$/.test(number) || ["4242424242424242", "5555555555554444"].includes(number)) return;
    const network = /^4/.test(number) ? "Visa" : /^(5[1-5]|2[2-7])/.test(number) ? "Mastercard" : /^3[47]/.test(number) ? "Amex" : "";
    const title = `${network || "Card"} •••• ${number.slice(-4)}`;
    const expiry = ((fieldOf(fig, "c-exp") || { value: "" }).value || "").trim();
    const name = ((fieldOf(fig, "c-cname") || { value: "" }).value || "").trim();
    const card = fig.querySelector('[data-overlay="c-save"]');
    if (!card) return;
    const rows = { card: title, expires: /^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry) ? expiry : "", name };
    card.querySelectorAll("[data-ext-sum]").forEach((dd) => {
      const value = rows[dd.dataset.extSum];
      dd.textContent = value;
      dd.parentElement.hidden = !value;
    });
    const nameInput = card.querySelector("[data-ext-title]");
    if (nameInput) nameInput.value = title;
    M.open(fig, "c-save");
  }

  /* ---------- Authenticator codes (#codes) ---------- */
  function codes(fig) {
    fig.addEventListener("click", async (event) => {
      const option = event.target.closest && event.target.closest("[data-ext-code]");
      if (!option || !fig.contains(option)) return;
      const period = 30;
      const left = Math.max(1, Math.ceil(period - (Date.now() / 1000) % period));
      let code = option.dataset.current;
      if (!code) { try { code = await M.totp(option.dataset.totp); } catch (_) { code = null; } }
      setField(fieldOf(fig, option.dataset.extCode), code || "287082");
      note(fig, "success", `Code filled. It changes in ${left} s.`);
    });
  }

  /* ---------- Sign-in methods (#sign-in-methods) ---------- */
  function methods(fig) {
    let timer = 0;
    // Back on the sign-in page after Nuvori remembered the method: the small reminder card, which
    // hides by itself after 20 seconds (suggestions.js offerReminder).
    fig.addEventListener("mk:screen", (event) => {
      if (event.detail.screen !== "m-signin" || !M.get(fig, "mrem")) return;
      clearNote(fig);
      M.set(fig, "mshow", true);
      clearTimeout(timer);
      timer = setTimeout(() => M.set(fig, "mshow", false), 20000);
    });
    fig.addEventListener("click", (event) => {
      const row = event.target.closest && event.target.closest("[data-ext-point]");
      if (!row || !fig.contains(row)) return;
      clearTimeout(timer);
      M.set(fig, "mshow", false);
      point(fig);
    });
    // Dismiss (or the reminder itself) hides the card under the focus: go on to the site's button.
    fig.addEventListener("mk:state", (event) => {
      if (event.detail.key === "mshow" && event.detail.value === false) setTimeout(() => rescueFocus(fig, ".ext-provider-btn, .mk-site__btn"), 0);
    });
    fig.addEventListener("mk:reset", () => clearTimeout(timer));
  }
  /** Outlines the site's own sign-in button for a moment and focuses it. Nuvori never clicks it. */
  function point(fig) {
    const target = [...fig.querySelectorAll(".ext-provider-btn")].find(shown);
    if (!target) return;
    clearTimeout(fig.extPointTimer);
    target.classList.add("ext-pointed");
    target.focus({ preventScroll: true });
    fig.extPointTimer = setTimeout(() => target.classList.remove("ext-pointed"), 2600);
  }

  const setups = { "ext-two-mock": twoStep, "ext-gen-mock": generate, "ext-cards-mock": cards, "ext-codes-mock": codes, "ext-methods-mock": methods };
  document.querySelectorAll("figure.mk[data-mk]").forEach((fig) => {
    common(fig);
    if (setups[fig.id]) setups[fig.id](fig);
  });
})();
