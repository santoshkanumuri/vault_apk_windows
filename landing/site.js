/* Nuvori website: theme, year, Copy link, menu, choices, turning cards, and the two scenes.
   Every page works without this file. Each part finds its pieces by data attribute inside its own root and runs once per root.
   Nothing is stored except the theme choice. */
(() => {
  "use strict";
  const page = document.documentElement;
  const all = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const later = (ms, fn) => setTimeout(fn, ms);
  let count = 0;

  /* Run setup once for each root on the page. */
  function each(sel, setup) {
    all(sel).forEach((root) => {
      const key = "ready" + sel.replace(/\W/g, "");
      if (root[key]) return;
      root[key] = true;
      setup(root);
    });
  }

  /* ---------- Theme: follows the system until the visitor picks one ---------- */
  const KEY = "nuvori.site.theme";
  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  const isDark = () => (page.dataset.theme ? page.dataset.theme === "dark" : systemDark.matches);
  const THEME = "[data-theme-toggle], #theme"; // #theme: the older pages
  const nameTheme = () => all(THEME).forEach((b) => b.setAttribute("aria-label", isDark() ? "Use light theme" : "Use dark theme"));
  each(THEME, (button) => button.addEventListener("click", () => {
    page.dataset.theme = isDark() ? "light" : "dark";
    try { localStorage.setItem(KEY, page.dataset.theme); } catch { /* private window: the choice lasts for this page only */ }
    nameTheme();
  }));
  systemDark.addEventListener?.("change", nameTheme);
  nameTheme();

  /* ---------- Year ---------- */
  all("[data-year]").forEach((el) => { el.textContent = String(new Date().getFullYear()); });

  /* ---------- Copy link: the button says "Copied", and a short message says it aloud ---------- */
  let toastBox = document.querySelector("[data-toast], #snack");
  let toastTimer;
  function toast(text) {
    if (!toastBox) {
      toastBox = document.createElement("div");
      toastBox.className = "toast";
      toastBox.setAttribute("data-toast", "");
      toastBox.setAttribute("role", "status");
      document.body.append(toastBox);
    }
    // The box is announced only if it is there before its text changes.
    later(30, () => { toastBox.textContent = text; toastBox.classList.add("is-on"); });
    clearTimeout(toastTimer);
    toastTimer = later(2600, () => toastBox.classList.remove("is-on"));
  }
  each("[data-copy]", (button) => {
    const label = button.querySelector("[data-copy-label]") || button;
    const name = label.textContent;
    let back;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        label.textContent = "Copied";
        clearTimeout(back);
        back = later(2000, () => { label.textContent = name; });
        toast("Link copied");
      } catch {
        toast("Couldn’t copy. Open the link and copy it from the address bar.");
      }
    });
  });

  /* ---------- Phone menu: Escape, a tap outside or a chosen link closes it ---------- */
  each("[data-menu]", (menu) => {
    const close = () => { menu.open = false; };
    menu.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !menu.open) return;
      close();
      menu.querySelector("summary")?.focus();
    });
    menu.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });
    document.addEventListener("click", (e) => { if (!menu.contains(e.target)) close(); });
  });

  /* ---------- Choices: a row of buttons that shows one of several panels ----------
     <div data-choices> <div data-choices-bar><button data-choice="phone">…</button></div> <div data-panel="phone">…</div> </div> */
  each("[data-choices]", (root) => {
    const own = (sel) => all(sel, root).filter((el) => el.closest("[data-choices]") === root);
    const panels = own("[data-panel]");
    const buttons = own("[data-choice]").filter((b) => panels.some((p) => p.dataset.panel === b.dataset.choice));
    if (!buttons.length) return;
    const bar = own("[data-choices-bar]")[0];
    bar?.setAttribute("role", "tablist");
    const panelOf = (b) => panels.find((p) => p.dataset.panel === b.dataset.choice);
    function pick(button, focus) {
      buttons.forEach((b) => {
        const on = b === button;
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
        panelOf(b).hidden = !on;
      });
      if (focus) button.focus();
    }
    buttons.forEach((b, i) => {
      const p = panelOf(b);
      count += 1;
      b.id ||= `choice-${count}`;
      p.id ||= `panel-${count}`;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", p.id);
      p.setAttribute("role", "tabpanel");
      p.setAttribute("aria-labelledby", b.id);
      b.addEventListener("click", () => pick(b));
      b.addEventListener("keydown", (e) => {
        const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: buttons.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        pick(buttons[(to + buttons.length) % buttons.length], true);
      });
    });
    pick(buttons.find((b) => b.getAttribute("aria-selected") === "true") || buttons[0]);
  });

  /* ---------- Turn: a button that flips a card or a PIN and says what the next press does ----------
     <div data-turn-root> <div class="turn">front, back</div> <button data-turn data-on="Hide the code">Show the code</button> </div> */
  each("[data-turn-root]", (root) => {
    const card = root.querySelector(".turn");
    const button = root.querySelector("[data-turn]");
    if (!card || !button) return;
    const off = button.textContent;
    button.addEventListener("click", () => {
      const on = card.classList.toggle("is-turned");
      button.textContent = on ? button.dataset.on || off : off;
    });
  });

  /* Call fn once, when enough of el is on screen. */
  function whenSeen(el, fn) {
    if (!("IntersectionObserver" in window)) { fn(); return; }
    const eye = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      eye.disconnect();
      fn();
    }, { threshold: 0.35 });
    eye.observe(el);
  }

  /* A scene has two states: none (the end state, also what shows without a script) and `cls` (the start). */
  function scene(root, { cls, button, startLabel, endLabel, hold, length }) {
    const stage = root.firstElementChild;
    let timer;
    const label = () => { if (button) button.textContent = root.classList.contains(cls) ? startLabel : endLabel; };
    const settle = () => { clearTimeout(timer); timer = later(length, () => root.classList.remove("is-moving")); };
    function set(start, move) {
      clearTimeout(timer);
      root.classList.toggle("is-moving", move && !calm.matches);
      if (move) void root.offsetWidth; // so the browser sees the start before the change
      root.classList.toggle(cls, start);
      label();
      if (move) settle();
    }
    button?.addEventListener("click", () => {
      root.dataset.touched = "1";
      set(!root.classList.contains(cls), true);
    });
    if (hold !== undefined && !calm.matches) {
      set(true, false);
      whenSeen(stage || root, () => later(hold, () => { if (!root.dataset.touched) set(false, true); }));
    } else {
      label();
    }
    root.classList.add("is-ready");
  }

  /* ---------- Scraps on the table: tidies itself once, then the button makes a mess or tidies up ---------- */
  each("[data-scene]", (root) => {
    const button = root.querySelector("[data-scene-toggle]");
    scene(root, { cls: "is-messy", button, startLabel: button?.dataset.tidy || "Tidy up", endLabel: button?.dataset.mess || "Make a mess", hold: 900, length: 2300 });
  });

  /* ---------- Moving to a new phone: starts on the old one and waits for the button ---------- */
  each("[data-move]", (root) => {
    const button = root.querySelector("[data-move-toggle]");
    if (button && !calm.matches) root.classList.add("is-before");
    scene(root, { cls: "is-before", button, startLabel: button?.dataset.go || "Move to a new phone", endLabel: button?.dataset.back || "Start again", length: 2300 });
  });

  page.classList.add("js-ready");
})();

/* Home and downloads: a drawing with several pictures and one button, and the visitor's own device first in the product list. */
(() => {
  "use strict";
  const all = (sel, el = document) => Array.from(el.querySelectorAll(sel));

  /* <div data-demo> pictures [data-state][data-next="what the button says next"], and one [data-demo-next] button */
  all("[data-demo]").forEach((root) => {
    if (root.demoReady) return;
    root.demoReady = true;
    const states = all("[data-state]", root);
    const button = root.querySelector("[data-demo-next]");
    if (!button || states.length < 2) return;
    let at = 0;
    button.addEventListener("click", () => {
      at = (at + 1) % states.length;
      states.forEach((s, i) => { s.hidden = i !== at; });
      button.textContent = states[at].dataset.next;
    });
  });

  /* An old #address whose answer now lives on another page: <span id="old" data-moved="../features/#new"> */
  function moved() {
    let el = null;
    try { el = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null; } catch { return; }
    if (el?.dataset.moved) location.replace(el.dataset.moved);
  }
  moved();
  window.addEventListener("hashchange", moved);

  /* On a Windows PC, Nuvori for Windows comes first. Android is first in the page. */
  if (/Windows NT/.test(navigator.userAgent)) {
    all("[data-get]").forEach((list) => {
      const row = list.querySelector('[data-for="windows"]');
      if (row) list.prepend(row);
    });
  }
})();

/* Nuvori website, features page: small drawings that answer a press, and links that open the right how-to.
   Same rules as site.js: each part finds its pieces by data attribute inside its own root and runs once per root. Loaded after site.js. */
(() => {
  "use strict";
  const all = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  function each(sel, setup) {
    all(sel).forEach((root) => {
      const key = "ready" + sel.replace(/\W/g, "");
      if (root[key]) return;
      root[key] = true;
      setup(root);
    });
  }

  /* ---------- A link to a feature (#pins) opens its steps ---------- */
  function openTarget() {
    let el = null;
    try { el = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null; } catch { return; }
    const how = el?.matches(".ft") ? el.querySelector(".ft-how") : null;
    if (!how || how.open) return;
    how.open = true;
    el.scrollIntoView();
  }
  openTarget();
  window.addEventListener("hashchange", openTarget);

  /* ---------- Password maker: samples only, nothing here is a real password ----------
     [data-gen] holds [data-gen-out], [data-gen-kind="one|two"][data-gen-size], [data-gen-length], [data-gen-next] */
  each("[data-gen]", (root) => {
    const out = root.querySelector("[data-gen-out]");
    const size = root.querySelector("[data-gen-length]");
    const kinds = all("[data-gen-kind]", root);
    if (!out || !kinds.length) return;
    let kind = kinds[0];
    let at = 0;
    function show() {
      const samples = kind.dataset.genKind.split("|");
      out.textContent = samples[at % samples.length];
      if (size) size.textContent = kind.dataset.genSize;
      kinds.forEach((b) => b.setAttribute("aria-pressed", String(b === kind)));
    }
    kinds.forEach((b) => b.addEventListener("click", () => { kind = b; at = 0; show(); }));
    root.querySelector("[data-gen-next]")?.addEventListener("click", () => { at += 1; show(); });
  });

  /* ---------- A list with ticks ---------- */
  each("[data-ticks]", (root) => {
    const ticks = all("[data-tick]", root);
    const count = root.querySelector("[data-ticks-count]");
    const on = (b) => b.getAttribute("aria-pressed") === "true";
    const say = () => { if (count) count.textContent = `${ticks.filter(on).length} of ${ticks.length}`; };
    ticks.forEach((b) => b.addEventListener("click", () => { b.setAttribute("aria-pressed", String(!on(b))); say(); }));
    root.querySelector("[data-ticks-clear]")?.addEventListener("click", () => { ticks.forEach((b) => b.setAttribute("aria-pressed", "false")); say(); });
  });

  /* ---------- Fill a sign-in page ---------- */
  each("[data-fill]", (root) => {
    const part = (name) => root.querySelector(`[data-fill-${name}]`);
    const list = part("list"), name = part("name"), pass = part("pass"), say = part("say"), again = part("again");
    const picks = all("[data-fill-pick]", root);
    if (!list || !name || !pass) return;
    const start = say?.textContent;
    picks.forEach((b) => b.addEventListener("click", () => {
      name.textContent = b.dataset.fillPick;
      pass.textContent = "•".repeat(14);
      list.hidden = true;
      if (say) say.textContent = say.dataset.done || "Filled.";
      if (again) { again.hidden = false; again.focus({ preventScroll: true }); }
    }));
    again?.addEventListener("click", () => {
      name.textContent = pass.textContent = "\u00a0";
      list.hidden = false;
      if (say) say.textContent = start;
      picks[0]?.focus({ preventScroll: true });
      again.hidden = true;
    });
  });

  /* ---------- Press a code, get the app's short message ---------- */
  each("[data-says]", (root) => {
    const box = root.querySelector("[data-says-box]");
    const text = box?.firstElementChild;
    if (!text) return;
    let timer;
    all("[data-say]", root).forEach((b) => b.addEventListener("click", () => {
      text.textContent = b.dataset.say;
      box.classList.add("is-on");
      clearTimeout(timer);
      timer = setTimeout(() => box.classList.remove("is-on"), 3500);
    }));
  });

  /* ---------- A card or PIN that hides itself again. site.js turns it; this counts down and presses the button ---------- */
  each("[data-turn-hide]", (root) => {
    const card = root.querySelector(".turn");
    const button = root.querySelector("[data-turn]");
    const line = root.querySelector("[data-turn-left]");
    if (!card || !button) return;
    let left = 0;
    let timer;
    const stop = () => { clearInterval(timer); if (line) line.textContent = ""; };
    const say = () => { if (line) line.textContent = `Hides in ${left} ${left === 1 ? "second" : "seconds"}`; };
    button.addEventListener("click", () => {
      stop();
      if (!card.classList.contains("is-turned")) return;
      left = Number(root.dataset.turnHide) || 15;
      say();
      timer = setInterval(() => {
        left -= 1;
        if (left > 0) { say(); return; }
        stop();
        if (card.classList.contains("is-turned")) button.click();
      }, 1000);
    });
  });

  /* ---------- Search six sample rows as you type ---------- */
  each("[data-find]", (root) => {
    const box = root.querySelector("[data-find-box]");
    const list = root.querySelector("[data-find-list]");
    const say = root.querySelector("[data-find-say]");
    const rows = all("[data-words]", root);
    if (!box || !list || !rows.length) return;
    const start = say?.textContent;
    const none = document.createElement("li");
    none.className = "ft-none";
    none.hidden = true;
    none.append(document.createElement("span"));
    list.append(none);
    list.parentElement.classList.add("is-live");
    const plain = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim();
    rows.forEach((r) => { r.words = plain(r.dataset.words); });
    function find() {
      const words = plain(box.value).split(/\s+/).filter(Boolean);
      const hits = rows.filter((r) => words.every((w) => r.words.includes(w)));
      rows.forEach((r) => { r.hidden = !hits.includes(r); r.classList.toggle("is-top", r === hits[0]); });
      none.hidden = hits.length > 0;
      none.firstElementChild.textContent = `No results for “${box.value.trim()}”.`;
      if (say) say.textContent = !words.length ? start : hits.length === 1 ? "1 result. Try another:" : `${hits.length || "No"} results. Try another:`;
    }
    box.addEventListener("input", find);
    box.addEventListener("keydown", (e) => { if (e.key === "Escape" && box.value) { box.value = ""; find(); } });
    all("[data-find-try]", root).forEach((b) => b.addEventListener("click", () => { box.value = b.dataset.findTry; find(); }));
    find();
  });

  /* ---------- A locked note: four digits open it ---------- */
  each("[data-lock]", (root) => {
    const part = (name) => root.querySelector(`[data-lock-${name}]`);
    const shut = part("shut"), open = part("open"), say = part("say"), slots = part("slots"), again = part("again");
    const keys = all("[data-key]", root);
    if (!shut || !open || !slots || !keys.length) return;
    const code = root.dataset.code || "1234";
    const ask = say?.textContent || "";
    let typed = "";
    let tries = 5;
    let busy = false;
    const tell = (t) => { if (say) say.textContent = t; };
    const draw = () => Array.from(slots.children).forEach((s, i) => s.classList.toggle("is-on", i < typed.length));
    const swap = (isOpen) => { shut.hidden = isOpen; open.hidden = !isOpen; typed = ""; tries = 5; busy = false; tell(ask); draw(); };
    function press(key) {
      if (busy) return;
      if (key === "back") typed = typed.slice(0, -1);
      else if (key === "master") { tell("Your master password opens it too."); return; }
      else if (tries > 0) typed += key;
      draw();
      if (typed.length < code.length) return;
      busy = true;
      setTimeout(() => {
        if (typed === code) { swap(true); again?.focus({ preventScroll: true }); return; }
        typed = "";
        tries -= 1;
        busy = false;
        draw();
        if (!calm.matches) { slots.classList.remove("ft-shake"); void slots.offsetWidth; slots.classList.add("ft-shake"); }
        if (tries > 0) { tell(`Wrong code. ${tries} ${tries === 1 ? "try" : "tries"} left.`); return; }
        tell("Five wrong tries. Now it needs the master password.");
        setTimeout(() => { if (!open.hidden) return; tries = 5; tell("Let’s start again. The code is " + code + "."); }, 4000);
      }, 180);
    }
    keys.forEach((k) => k.addEventListener("click", () => press(k.dataset.key)));
    shut.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") { e.preventDefault(); press("back"); }
    });
    again?.addEventListener("click", () => { swap(false); keys[0].focus({ preventScroll: true }); });
  });
})();

/* How it works: six small demos. Each [data-how] is one demo. The page reads fully without this: every answer is in a list under its drawing.
   The chosen state is a class on the demo (is-off, is-you, is-fake ...); css_how.css draws it. One live line says it in words. */
(() => {
  "use strict";
  const all = (sel, el = document) => Array.from(el.querySelectorAll(sel));
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  function each(kind, setup) {
    all(`[data-how~="${kind}"]`).forEach((root) => {
      if (root.howReady) return;
      root.howReady = true;
      const live = root.querySelector("[data-how-live]");
      const answers = {};
      all("[data-how-say]", root).forEach((li) => { answers[li.dataset.howSay] = li.innerHTML; });
      let now = Array.from(root.classList).find((c) => c.startsWith("is-"));
      setup(root, {
        /* Show one state: its class on the demo. */
        show(name) {
          if (now) root.classList.remove(now);
          now = name ? `is-${name}` : "";
          if (now) root.classList.add(now);
        },
        /* Say one of the answers already written on the page, or a line of our own. */
        say(name) { if (live && answers[name]) live.innerHTML = answers[name]; },
        tell(bold, rest) {
          if (!live) return;
          const b = document.createElement("b");
          b.textContent = bold;
          live.replaceChildren(b, ` ${rest}`);
        },
      });
      // From here on, changes may move. The first state never does.
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add("is-live")));
    });
  }

  /* ---------- Internet, Google Drive, the browser: a row of radios ---------- */
  ["net", "drive", "web"].forEach((kind) => each(kind, (root, { show, say }) => {
    const picks = all("[data-how-pick]", root);
    const set = (input) => { show(input.value); say(input.value); };
    picks.forEach((input) => input.addEventListener("change", () => { if (input.checked) set(input); }));
    // A browser may bring back an earlier choice after a reload.
    const on = picks.find((input) => input.checked);
    if (on && !on.defaultChecked) set(on);
  }));

  /* ---------- One password: every try turns the dial once ---------- */
  each("pass", (root, { show, say, tell }) => {
    const FREE = 5;
    const slips = all("[data-how-slip]", root);
    const [open, guess] = ["open", "guess"].map((n) => root.querySelector(`[data-how-do="${n}"]`));
    let count = 0;
    let busy = false;
    const lay = () => slips.forEach((s, i) => s.classList.toggle("is-laid", i < count));
    root.classList.add("is-armed"); // the script lays the slips down itself
    lay();
    function turn(done) {
      if (busy) return;
      busy = true;
      show("");
      const end = () => { root.classList.remove("is-turning"); busy = false; done(); };
      if (calm.matches) { end(); return; }
      root.classList.add("is-turning");
      setTimeout(end, 1000);
    }
    open?.addEventListener("click", () => turn(() => { count = 0; lay(); show("open"); say("open"); }));
    guess?.addEventListener("click", () => {
      if (busy) return;
      if (count >= FREE) { count = 0; lay(); }
      turn(() => {
        count += 1;
        lay();
        if (count >= FREE) say("wait");
        else if (count === 1) say("guess");
        else tell(`${count} guesses:`, `about ${count} seconds. A thief has millions to try.`);
      });
    });
  });

  /* ---------- Pairing: compare, then the envelope crosses or nothing does ---------- */
  each("pair", (root, { show, say }) => {
    all("[data-how-do]", root).forEach((button) => button.addEventListener("click", () => {
      // Go back to the question first, without moving, so a second press shows it all again.
      root.classList.remove("is-live");
      show("ask");
      void root.offsetWidth;
      root.classList.add("is-live");
      show(button.dataset.howDo);
      say(button.dataset.howDo);
    }));
  });

  /* ---------- Spare keys: what you have, what went wrong, and whether you get back in ---------- */
  const SHUT = false;
  const OPEN = true;
  function outcome(have, trouble) {
    if (trouble === "lost") {
      if (have.device) return [OPEN, "Open.", "Your things are on the other device. Only changes that never synced are gone."];
      if (have.backup && have.kit) return [OPEN, "Open.", "You\u2019re back to the day of the backup. Its password opens it, or the kit if you made that first."];
      if (have.backup) return [OPEN, "Open.", "You\u2019re back to the day of the backup. It needs the password you had then."];
      if (have.kit) return [SHUT, "Shut.", "The kit was for the device you lost. It needs a backup too."];
      return [SHUT, "Shut.", "It can\u2019t be recovered. Try hanging up a key."];
    }
    if (have.kit) return [OPEN, "Open.", "Your kit opens this device. Then you set a new password."];
    if (have.device) return [SHUT, "Maybe.", "Only if a fingerprint, face or Windows Hello still opens one of them."];
    if (have.backup) return [SHUT, "Maybe.", "A backup needs the password too. Your fingerprint, face or Windows Hello may still work for a while."];
    return [SHUT, "Maybe.", "Only if your fingerprint, face or Windows Hello still works here."];
  }
  each("spare", (root, { show, tell }) => {
    const keys = all("[data-how-key]", root);
    const picks = all("[data-how-pick]", root);
    function look(quiet) {
      const have = {};
      keys.forEach((k) => {
        have[k.value] = k.checked;
        k.closest(".how-hang")?.classList.toggle("is-held", k.checked);
      });
      const [open, bold, rest] = outcome(have, picks.find((p) => p.checked)?.value || "lost");
      show(open ? "open" : "");
      if (!quiet) tell(bold, rest);
    }
    [...keys, ...picks].forEach((el) => el.addEventListener("change", () => look()));
    look(!keys.some((k) => k.checked) && !!picks[0]?.checked);
  });

  /* ---------- A link to a folded part opens it ---------- */
  function unfold() {
    const fold = location.hash.length > 1 && document.getElementById(location.hash.slice(1));
    if (fold && fold.matches("details.fold")) fold.open = true;
  }
  if (document.querySelector("[data-how]")) {
    addEventListener("hashchange", unfold);
    unfold();
  }
})();
