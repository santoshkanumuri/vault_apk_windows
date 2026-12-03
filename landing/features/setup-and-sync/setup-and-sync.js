/* Setup and sync page: what the kit's attributes can't do on their own.
   No network, no storage, no timers before a press. Start over replaces a mock's markup,
   so everything here looks elements up from the event each time. */
(function () {
  "use strict";
  const M = window.NuvoriMock;
  if (!M) return;
  const figOf = (n) => n && n.closest && n.closest("figure.mk[data-mk]");

  /* ---------- Master password check (a small stand-in for the apps' zxcvbn check) ---------- */
  const TEXT = {
    android: {
      short: "Use at least 12 characters.", strong: "Strength: Strong.", very: "Strength: Very strong.",
      weak: (r) => r + " Try four or more random words.", mismatch: "Passwords do not match",
      refused: "Choose a master password that's harder to guess: four or more random words, or a longer mix of characters.",
      personal: "Your name, your email or the word Nuvori is easy to guess.",
      common: "This is one of the most common passwords.",
      changes: "A common password with a capital or a swap like @ for a is still easy to guess.",
      year: "A common word plus a year is easy to guess.",
      numbers: "A common word with numbers or symbols added is easy to guess.",
      word: "A single word is easy to guess.", names: "Names are easy to guess.",
      keyboard: "Keyboard patterns like qwerty are easy to guess.",
      repeats: "Repeats like aaa or abcabc are easy to guess.",
      sequence: "Sequences like abc or 6543 are easy to guess.",
      dates: "Dates and years are easy to guess.",
      simple: "This is too short or simple to hold up to guessing."
    },
    windows: {
      short: "Use at least 12 characters.", strong: "Strong", very: "Very strong",
      weak: (r) => "Weak. " + r + " Try four or more random words.", mismatch: "The passwords don't match.",
      refused: "Try four or more random words.",
      personal: "Words like your name, your email address or Nuvori are easy to guess.",
      common: "This is one of the most common passwords.",
      changes: "A common password with small changes is easy to guess.",
      year: "A common word plus a year is easy to guess.",
      numbers: "A common word plus a few numbers or symbols is easy to guess.",
      word: "A single word is easy to guess, even with capitals or swapped letters.",
      names: "Names are easy to guess.", keyboard: "Keys next to each other on the keyboard are easy to guess.",
      repeats: "Repeated letters or words are easy to guess.", sequence: "Runs like abcd or 4321 are easy to guess.",
      dates: "Dates and years are easy to guess.", simple: "This password is easy to guess."
    }
  };
  const COMMON = ["password", "qwerty", "letmein", "iloveyou", "sunshine", "football", "baseball", "monkey", "dragon",
    "welcome", "princess", "admin", "master", "trustno", "starwars", "superman", "whatever", "shadow", "passwordpassword",
    "qwertyuiop", "changeme", "secret", "freedom", "computer"];
  const NAMES = ["michael", "jennifer", "jessica", "daniel", "maria", "david", "sarah", "thomas", "anna", "robert", "emily"];
  const PERSONAL = ["ada", "park", "nuvori", "northwind"];
  const KEYS = ["qwert", "werty", "asdfg", "sdfgh", "zxcvb", "xcvbn", "1qaz", "qazws", "yuiop", "hjkl"];
  const leet = (s) => s.replace(/[@4]/g, "a").replace(/0/g, "o").replace(/[1!|]/g, "i").replace(/3/g, "e").replace(/[$5]/g, "s").replace(/7/g, "t");
  function hasRun(s) {
    for (let i = 0; i + 3 < s.length; i++) {
      const a = s.charCodeAt(i), d = s.charCodeAt(i + 1) - a;
      if ((d === 1 || d === -1) && s.charCodeAt(i + 2) - s.charCodeAt(i + 1) === d && s.charCodeAt(i + 3) - s.charCodeAt(i + 2) === d &&
        /[a-z0-9]{4}/.test(s.slice(i, i + 4))) return true;
    }
    return false;
  }
  /** { level: 0 too short, 1 easy to guess, 2 strong, 3 very strong, reason } */
  function check(pw) {
    if ([...pw].length < 12) return { level: 0, reason: "short" };
    const s = pw.toLowerCase();
    const tail = (s.match(/[\d\W_]+$/) || [""])[0], head = s.slice(0, s.length - tail.length);
    const base = leet(head).replace(/[^a-z]/g, ""), isYear = /^(19|20)\d\d$/.test(tail);
    if (PERSONAL.some((w) => leet(s).replace(/[^a-z]/g, "").includes(w))) return { level: 1, reason: "personal" };
    if (COMMON.includes(s)) return { level: 1, reason: "common" };
    if (COMMON.includes(base) && base.length >= head.length - 1) {
      if (head !== base || pw.slice(0, head.length) !== head) return { level: 1, reason: "changes" };
      return { level: 1, reason: isYear ? "year" : "numbers" };
    }
    if (KEYS.some((k) => s.includes(k))) return { level: 1, reason: "keyboard" };
    if (/(.)\1\1/.test(s) || /(.{3,})\1/.test(s)) return { level: 1, reason: "repeats" };
    if (/^[\d\s./-]+$/.test(s) || /\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/.test(s)) return { level: 1, reason: "dates" };
    if (/^[a-z]+$/.test(head) && tail.length > 0 && tail.length <= 6) {
      if (NAMES.includes(head)) return { level: 1, reason: "names" };
      return { level: 1, reason: isYear ? "year" : "numbers" };
    }
    if (hasRun(s)) return { level: 1, reason: "sequence" };
    if (NAMES.some((w) => s === w || s.startsWith(w) && /^[a-z]*$/.test(s))) return { level: 1, reason: "names" };
    if (/^[a-z]+$/.test(s) && s.length < 16) return { level: 1, reason: "word" };
    const words = s.split(/[\s\-_.,+]+/).filter((w) => w.length >= 3);
    if (words.length >= 4) return { level: 3 };
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^a-zA-Z\d]/.test(pw)) pool += 33;
    const bits = [...pw].length * Math.log2(pool || 1);
    if (bits >= 90) return { level: 3 };
    if (bits >= 66 && words.length >= 2) return { level: 2 };
    if (bits >= 72) return { level: 2 };
    return { level: 1, reason: "simple" };
  }
  function updateStrength(fig, key) {
    const scope = fig.querySelector("[data-ss-strength=\"" + key + "\"]");
    if (!scope) return;
    const t = TEXT[scope.dataset.ssLang === "windows" ? "windows" : "android"];
    const confirm = fig.querySelector("[data-ss-confirm=\"" + key + "\"]");
    const pw = scope.value, r = check(pw);
    let msg = "", why = "";
    if (!pw) msg = "";
    else if (r.level === 0) { msg = t.short; why = t.short; }
    else if (r.level === 1) { msg = t.weak(t[r.reason]); why = t.refused; }
    else msg = r.level === 3 ? t.very : t.strong;
    const mismatch = confirm && confirm.value && confirm.value !== pw;
    const matched = !confirm || confirm.value === pw;
    if (!why && pw && !matched) why = t.mismatch;
    if (!pw) why = t.short;
    M.set(fig, key + ".msg", mismatch && r.level >= 2 ? t.mismatch : msg);
    M.set(fig, key + ".why", why);
    M.set(fig, key + ".ok", !!pw && r.level >= 2 && matched);
    const out = fig.querySelector("[data-text=\"" + key + ".msg\"]");
    if (out) out.classList.toggle("is-ok", r.level >= 2 && !mismatch);
    fig.querySelectorAll("[data-ss-meter=\"" + key + "\"]").forEach((m) => { m.dataset.ssLevel = pw ? String(r.level) : "0"; });
  }

  function updateMin(input) {
    const fig = figOf(input), key = input.dataset.ssMin;
    const short = input.value.length > 0 && [...input.value].length < 12;
    M.set(fig, key + ".msg", short ? input.dataset.ssMinMsg || "" : "");
    M.set(fig, key + ".ok", [...input.value].length >= 12);
  }

  document.addEventListener("input", (e) => {
    const el = e.target, fig = figOf(el);
    if (!fig) return;
    const key = el.dataset && (el.dataset.ssStrength || el.dataset.ssConfirm);
    if (key) updateStrength(fig, key);
    if (el.dataset && el.dataset.ssMin) updateMin(el);
  });

  /* A press that the app refuses: the toast says why (data-ss-refuse="key" reads key.why). */
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-ss-refuse]");
    if (!b) return;
    const fig = figOf(b), key = b.dataset.ssRefuse;
    const why = M.get(fig, key + ".why") || b.dataset.ssRefuseText || "";
    if (why) M.toast(fig, why, "warn");
  });

  /* ---------- Counters: data-ss-count="k1 k2 …" data-ss-count-into="key" data-ss-count-text="{n} of {total} done" ---------- */
  function recount(fig) {
    const keys = (fig.dataset.ssCount || "").split(/\s+/).filter(Boolean);
    const n = keys.filter((k) => { const v = M.get(fig, k); return v !== undefined && v !== false && v !== "" && v !== "0"; }).length;
    M.set(fig, fig.dataset.ssCountInto, (fig.dataset.ssCountText || "{n} of {total}").replace("{n}", n).replace("{total}", keys.length));
    M.set(fig, fig.dataset.ssCountInto + ".all", n === keys.length);
  }
  document.addEventListener("mk:state", (e) => {
    const fig = e.target;
    if (fig.dataset && fig.dataset.ssCount && fig.dataset.ssCount.split(/\s+/).includes(e.detail.key)) recount(fig);
  });

  /* ---------- Two devices that share a story: data-ss-link="group" data-ss-keys="k1 k2" ---------- */
  let resetting = false;
  document.addEventListener("mk:state", (e) => {
    const fig = e.target, group = fig.dataset && fig.dataset.ssLink;
    if (!group) return;
    document.querySelectorAll("figure[data-ss-link=\"" + group + "\"]").forEach((other) => {
      if (other === fig) return;
      const keys = (other.dataset.ssKeys || "").split(/\s+/);
      if (keys.includes(e.detail.key) && M.get(other, e.detail.key) !== e.detail.value) M.set(other, e.detail.key, e.detail.value);
    });
  });
  document.addEventListener("mk:reset", (e) => {
    const fig = e.target, group = fig.dataset && fig.dataset.ssLink;
    if (!group || resetting) return;
    resetting = true;
    try { document.querySelectorAll("figure[data-ss-link=\"" + group + "\"]").forEach((other) => { if (other !== fig) M.reset(other); }); }
    finally { resetting = false; }
  });
})();
