/* Recovery Kit page: the example keys and the key field, on top of ../mock.js.
   Keys follow the shared spec: 16 random bytes as 26 Crockford Base32 symbols plus two check
   symbols over GF(32), so a typo or a swap is caught exactly as in the apps. Kit IDs here are
   random too (the apps derive them from the kit's public key). Nothing is stored or sent:
   the keys live in this page until it closes. */
(function () {
  "use strict";
  const M = window.NuvoriMock;
  if (!M || !window.crypto || !window.crypto.getRandomValues || typeof BigInt !== "function") return;
  const figOf = (n) => n && n.closest && n.closest("figure.mk[data-mk]");

  /* ---------- The key (SPEC 1.2 to 1.5) ---------- */
  const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  function gmul(a, b) {
    let p = 0;
    for (let i = 0; i < 5; i += 1) {
      if (b & 1) p ^= a;
      b >>= 1; a <<= 1;
      if (a & 0x20) a ^= 0x25;
    }
    return p;
  }
  const horner = (s) => s.reduce((v, x) => gmul(v, 2) ^ x, 0);
  const xor = (s) => s.reduce((a, x) => a ^ x, 0);

  function symbolsOf(bytes) {
    let x = 0n;
    bytes.forEach((b) => { x = (x << 8n) | BigInt(b); });
    x <<= 2n;
    const d = [];
    for (let i = 0; i < 26; i += 1) d.push(Number((x >> BigInt(125 - 5 * i)) & 31n));
    const a = xor(d), b = gmul(gmul(horner(d), 2), 2);
    const c0 = gmul(a ^ b, 28);
    return d.concat([c0, a ^ c0]);
  }
  const text = (s) => s.map((v) => ALPHABET[v]).join("").replace(/(.{4})(?!$)/g, "$1-");
  const groups = (s) => text(s).split("-");

  const SKIP = new Set([0x09, 0x0A, 0x0D, 0x20, 0x2D, 0xA0, 0xAD, 0x2007, 0x200B, 0x2010, 0x2011, 0x2012,
    0x2013, 0x2014, 0x2015, 0x2212, 0x202F, 0xFEFF]);
  function parse(input) {
    const points = Array.from(String(input), (c) => c.codePointAt(0));
    if (points.length > 256) return { kind: "too-long", count: 0 };
    const s = [];
    for (let c of points) {
      if (c >= 0xFF01 && c <= 0xFF5E) c -= 0xFEE0;
      else if (c === 0x3000) c = 0x20;
      if (SKIP.has(c)) continue;
      if (c >= 0x61 && c <= 0x7A) c -= 0x20;
      if (c === 0x4F) c = 0x30;
      else if (c === 0x49 || c === 0x4C) c = 0x31;
      const value = c < 0x80 ? ALPHABET.indexOf(String.fromCharCode(c)) : -1;
      if (value < 0) return { kind: "invalid-character", character: String.fromCodePoint(c), count: s.length };
      s.push(value);
      if (s.length > 64) return { kind: "too-long", count: s.length };
    }
    if (s.length < 28) return { kind: "too-short", count: s.length };
    if (s.length > 28) return { kind: "too-long", count: s.length };
    if ((s[25] & 3) !== 0 || xor(s) !== 0 || horner(s) !== 0) return { kind: "checksum", count: 28 };
    return { kind: "ok", count: 28, symbols: s };
  }

  /* ---------- The example kits: one per device, made when the page opens ---------- */
  const random = (n) => window.crypto.getRandomValues(new Uint8Array(n));
  function kitId() {
    const b = random(5);
    let k = 0n;
    b.forEach((x) => { k = (k << 8n) | BigInt(x); });
    let out = "";
    for (let j = 0; j < 8; j += 1) out += ALPHABET[Number((k >> BigInt(35 - 5 * j)) & 31n)];
    return out.slice(0, 4) + "-" + out.slice(4);
  }
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const newKit = (made) => ({ symbols: symbolsOf(random(16)), id: kitId(), made: made || today });
  // Ada's phone and Ada's PC each have their own kit (it doesn't sync). "made" is the key the
  // Settings example shows; "saved" is the kit that example saved.
  const kits = { phone: newKit("Nov 18, 2026"), pc: newKit("Nov 20, 2026"), made: null, saved: null };

  /* ---------- Writing kits into the page ---------- */
  function render(root) {
    root.querySelectorAll("[data-rk-groups]").forEach((box) => {
      const kit = kits[box.dataset.rkGroups];
      box.textContent = "";
      if (!kit) return;
      groups(kit.symbols).forEach((g, i) => {
        const li = document.createElement("li");
        li.className = "rk-group";
        li.setAttribute("aria-label", "Group " + (i + 1) + ": " + g.split("").join(", "));
        const n = document.createElement("span");
        n.className = "rk-group__n"; n.setAttribute("aria-hidden", "true"); n.textContent = String(i + 1);
        const v = document.createElement("span");
        v.className = "rk-group__v"; v.setAttribute("aria-hidden", "true"); v.textContent = g;
        li.append(n, v);
        box.append(li);
      });
    });
    root.querySelectorAll("[data-rk-id]").forEach((n) => { const k = kits[n.dataset.rkId]; n.textContent = k ? k.id : ""; });
    root.querySelectorAll("[data-rk-made]").forEach((n) => { const k = kits[n.dataset.rkMade]; n.textContent = k ? k.made : ""; });
  }

  /* ---------- A key field: <input data-rk-key="state" data-rk-want="kit" data-rk-other="… {id} …"> ----------
     Sets state.hint ("n of 28 characters", or what's wrong), state.ready (a whole, valid key),
     state.res ("mine" when it is the wanted kit, "other" when it's another valid key) and clears state.err. */
  const MESSAGES = {
    "invalid-character": (c) => "“" + c + "” isn't used in Recovery Kit keys. Check this character on your printed kit.",
    "too-long": () => "The key is too long. It has 28 characters, in 7 groups of 4.",
    checksum: () => "This key has a typo. Check each group against your printed kit."
  };
  function typed(input) {
    const fig = figOf(input), key = input.dataset.rkKey;
    if (!fig || !key) return;
    const r = parse(input.value);
    const problem = MESSAGES[r.kind] ? MESSAGES[r.kind](r.character) : "";
    const want = kits[input.dataset.rkWant];
    const mine = r.kind === "ok" && want && want.symbols.every((v, i) => v === r.symbols[i]);
    M.set(fig, key + ".hint", problem || r.count + " of 28 characters");
    M.set(fig, key + ".bad", !!problem);
    M.set(fig, key + ".ready", r.kind === "ok");
    M.set(fig, key + ".res", r.kind !== "ok" ? "" : mine ? "mine" : "other");
    M.set(fig, key + ".err", "");
  }
  document.addEventListener("input", (e) => {
    if (e.target.matches && e.target.matches("input[data-rk-key]")) typed(e.target);
  });

  /* A press that tries the key: <button data-rk-try="state" [data-rk-toast]>. Says why the key was refused:
     what's wrong with it, or that it's another kit. With data-rk-toast it says so in a toast, as the apps do
     for a backup; otherwise under the field. */
  const SHORT = "The key is too short. It has 28 characters, in 7 groups of 4.";
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-rk-try]");
    if (!b || b.disabled) return;
    const fig = figOf(b), key = b.dataset.rkTry;
    const input = fig && fig.querySelector("input[data-rk-key=\"" + key + "\"]");
    if (!input) return;
    const r = parse(input.value), want = kits[input.dataset.rkWant];
    const template = input.dataset.rkOther || "This is a different Recovery Kit. The kit for this device has kit ID {id}.";
    const message = r.kind === "ok" ? template.replace("{id}", want ? want.id : "")
      : r.kind === "too-short" ? SHORT : MESSAGES[r.kind](r.character);
    if (b.hasAttribute("data-rk-toast")) M.toast(fig, message, "err");
    else M.set(fig, key + ".err", message);
  });

  /* Clear key fields: <button data-rk-clear="state1 state2">. */
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-rk-clear]");
    if (!b || b.disabled) return;
    const fig = figOf(b);
    if (!fig) return;
    b.dataset.rkClear.split(/\s+/).forEach((key) => {
      fig.querySelectorAll("input[data-rk-key=\"" + key + "\"], input[data-rk-pw=\"" + key + "\"], input[data-rk-pw2=\"" + key + "\"]").forEach((input) => {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    });
  }, true);

  /* Keep the typed key as this device's kit: <button data-rk-adopt="state"> (Add a kit you already have). */
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-rk-adopt]");
    if (!b || b.disabled) return;
    const fig = figOf(b), input = fig && fig.querySelector("input[data-rk-key=\"" + b.dataset.rkAdopt + "\"]");
    const r = input ? parse(input.value) : null;
    if (!r || r.kind !== "ok") return;
    const same = Object.keys(kits).map((k) => kits[k]).find((k) => k && k.symbols.every((v, i) => v === r.symbols[i]));
    kits.saved = { symbols: r.symbols, id: same ? same.id : kitId(), made: today };
    render(fig);
  }, true);

  /* A new key for the Settings example: <button data-rk-new>. Saving it: <button data-rk-save>. */
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-rk-new], [data-rk-save], [data-rk-unsave]");
    if (!b || b.disabled) return;
    if (b.hasAttribute("data-rk-new")) kits.made = newKit();
    if (b.hasAttribute("data-rk-save")) kits.saved = kits.made;
    if (b.hasAttribute("data-rk-unsave")) kits.saved = null;
    const fig = figOf(b);
    if (fig) render(fig);
  }, true);

  /* Outside an example: <button data-rk-fill="inputId" data-rk-kit="phone" [data-rk-typo]> types a key in. */
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-rk-fill]");
    if (!b) return;
    const input = document.getElementById(b.dataset.rkFill), kit = kits[b.dataset.rkKit];
    if (!input || !kit) return;
    let s = kit.symbols.slice();
    if (b.hasAttribute("data-rk-typo")) { const i = 9; s[i] = (s[i] + 1 + (s[i] === 30 ? 1 : 0)) % 32; }
    if (input.disabled || !input.getClientRects().length) {
      M.toast(figOf(input) || input, "Open the screen with the key field first.", "info");
      return;
    }
    input.value = text(s);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  });

  /* ---------- Scenario buttons: <fieldset class="rk-scn" data-rk-targets="id"> <button data-rk-scn="k=v"> ---------- */
  function setAll(fig, pairs) {
    String(pairs || "").split(";").map((p) => p.trim()).filter(Boolean).forEach((p) => {
      const at = p.indexOf("=");
      const k = at < 0 ? p : p.slice(0, at).trim(), raw = at < 0 ? true : p.slice(at + 1).trim();
      M.set(fig, k, raw === "true" ? true : raw === "false" ? false : raw);
    });
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".rk-scn [data-rk-scn]");
    if (!b) return;
    const box = b.closest(".rk-scn");
    box.querySelectorAll("[data-rk-scn]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    box.dataset.rkTargets.split(/\s+/).forEach((id) => {
      const fig = document.getElementById(id);
      if (!fig) return;
      M.reset(fig);
      setAll(fig, b.dataset.rkScn);
    });
  });

  /* ---------- Follow-ups after a press: data-rk-after="k=v>ms>k2=v2, k3=v3; …" (on the figure) ---------- */
  document.addEventListener("mk:state", (e) => {
    const fig = e.target, rules = fig.dataset && fig.dataset.rkAfter;
    if (!rules) return;
    rules.split(";").forEach((rule) => {
      const [when, ms, then] = rule.split(">").map((x) => x && x.trim());
      if (!when || !then) return;
      const at = when.indexOf("="), k = when.slice(0, at).trim(), v = when.slice(at + 1).trim();
      if (k !== e.detail.key || String(e.detail.value) !== v) return;
      setTimeout(() => { if (String(M.get(fig, k)) === v) setAll(fig, then.replace(/,/g, ";")); }, Number(ms) || 0);
    });
  });

  /* ---------- Derived flags: data-rk-derive="flag=key:v1|v2; …" (on the figure) ---------- */
  function derive(fig) {
    String(fig.dataset.rkDerive || "").split(";").forEach((rule) => {
      const m = rule.trim().match(/^([^=]+)=([^:]+):(.+)$/);
      if (!m) return;
      const flag = m[1].trim(), on = m[3].trim().split("|").includes(String(M.get(fig, m[2].trim())));
      if (M.get(fig, flag) !== on) M.set(fig, flag, on);
    });
  }
  document.addEventListener("mk:state", (e) => { if (e.target.dataset && e.target.dataset.rkDerive) derive(e.target); });

  /* ---------- New master password: <input data-rk-pw="state"> and <input data-rk-pw2="state" data-rk-mismatch="…"> ----------
     state.ok once it has 12 or more characters and both match; state.msg says what's missing. */
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (!t.matches || !t.matches("input[data-rk-pw], input[data-rk-pw2]")) return;
    const fig = figOf(t), key = t.dataset.rkPw || t.dataset.rkPw2;
    const a = fig.querySelector("input[data-rk-pw=\"" + key + "\"]"), b = fig.querySelector("input[data-rk-pw2=\"" + key + "\"]");
    if (!a || !b) return;
    const mismatch = b.value !== "" && b.value !== a.value && b.value.length >= Math.min(a.value.length, 1);
    M.set(fig, key + ".ok", a.value.length >= 12 && a.value === b.value);
    M.set(fig, key + ".msg", mismatch ? b.dataset.rkMismatch : a.value && a.value.length < 12 ? "Use at least 12 characters." : "");
  });

  /* ---------- Start ---------- */
  function start() {
    render(document);
    document.querySelectorAll("input[data-rk-key]").forEach(typed);
    document.querySelectorAll("figure[data-rk-derive]").forEach(derive);
  }
  document.addEventListener("mk:reset", (e) => {
    const fig = e.target;
    setTimeout(() => {
      render(fig);
      fig.querySelectorAll("input[data-rk-key]").forEach(typed);
      if (fig.dataset.rkDerive) derive(fig);
    }, 0);
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  document.documentElement.classList.add("rk-ready");
})();
