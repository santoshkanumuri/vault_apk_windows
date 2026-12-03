/* Nuvori for Android features pages: the parts of the examples that the kit's attributes can't do.
   Everything here answers a press or a keystroke; nothing runs on load or on scroll, nothing is stored or sent.
   The kit's Start over replaces a mock's markup, so elements are looked up on each event. */
(() => {
  "use strict";
  const NM = () => window.NuvoriMock;
  if (!NM()) return;
  const figOf = (el) => (el && el.closest ? el.closest("figure.mk") : null);
  const get = (fig, k) => NM().get(fig, k);
  const set = (fig, k, v) => NM().set(fig, k, v);
  const on = (v) => !(v === undefined || v === null || v === false || v === "" || v === "0" || v === 0 || v === "false");
  const rnd = (n) => { // uniform 0..n-1 from crypto
    const lim = Math.floor(0x100000000 / n) * n, a = new Uint32Array(1);
    do { crypto.getRandomValues(a); } while (a[0] >= lim);
    return a[0] % n;
  };

  // ---------------------------------------------------------------- sorting and disclosures
  function sortLists(fig) {
    fig.querySelectorAll("[data-an-sort]").forEach((list) => {
      const by = String(get(fig, list.dataset.anSort) || "");
      if (!by) return;
      const key = "order" + by.charAt(0).toUpperCase() + by.slice(1);
      const kids = [...list.children].filter((c) => c.dataset[key] !== undefined);
      kids.sort((a, b) => Number(a.dataset[key]) - Number(b.dataset[key])).forEach((k) => list.appendChild(k));
    });
  }
  function syncExpands(fig) {
    fig.querySelectorAll("[data-an-expands]").forEach((b) => b.setAttribute("aria-expanded", on(get(fig, b.dataset.toggle)) ? "true" : "false"));
  }

  // ---------------------------------------------------------------- password health
  function health(fig) {
    const mm = on(get(fig, "hl.mm")), lf = on(get(fig, "hl.lf")), te = on(get(fig, "hl.te"));
    const n = (mm ? 0 : 1) + (lf ? 0 : 1) + (te ? 0 : 1);
    set(fig, "an.attn", n === 1 ? "1 login needs attention" : `${n} logins need attention`);
    set(fig, "an.good", n === 0);
    set(fig, "an.reused1", mm !== lf);
    set(fig, "an.reusedAny", !(mm && lf));
    set(fig, "an.weakAny", !(mm && lf));
    set(fig, "an.oldAny", !te);
    set(fig, "an.ignAny", mm || lf || te);
  }

  // ---------------------------------------------------------------- generator (PasswordGenerator.kt)
  const SAFE = "!@#$%^&*-_=+?", ALL = "!@#$%^&*-_=+?\"'(),./:;<>[\\]`{|}~";
  const LOWER = "abcdefghijklmnopqrstuvwxyz", UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ", DIGITS = "0123456789", SIMILAR = "lIO01";
  const normSymbols = (t) => [...new Set([...t].filter((c) => c > " " && c <= "~" && !/[A-Za-z0-9]/.test(c)))].join("");
  const symbolsOf = (fig) => {
    const s = get(fig, "an.symset");
    return s === "all" ? ALL : s === "custom" ? (get(fig, "an.custom") || SAFE) : SAFE;
  };
  function opts(fig) {
    return {
      length: Number(get(fig, "gen.length")) || 20, upper: on(get(fig, "gen.uppercase")), lower: on(get(fig, "gen.lowercase")),
      digits: on(get(fig, "gen.digits")), symbols: on(get(fig, "gen.symbols")), similar: on(get(fig, "gen.avoidSimilar")),
      minD: Number(get(fig, "an.minDigits")) || 1, minS: Number(get(fig, "an.minSymbols")) || 1,
    };
  }
  const required = (o) => (o.lower ? 1 : 0) + (o.upper ? 1 : 0) + (o.digits ? o.minD : 0) + (o.symbols ? o.minS : 0);
  function password(fig) {
    const o = opts(fig), strip = (s) => (o.similar ? [...s].filter((c) => !SIMILAR.includes(c)).join("") : s);
    const groups = [];
    if (o.lower) groups.push([strip(LOWER), 1]);
    if (o.upper) groups.push([strip(UPPER), 1]);
    if (o.digits) groups.push([strip(DIGITS), o.minD]);
    if (o.symbols) groups.push([symbolsOf(fig), o.minS]);
    if (!groups.length) groups.push([strip(LOWER), 1]);
    // The minimums fit in the length: the larger one gives way first (GeneratorRules.fitMinimums).
    while (groups.reduce((s, g) => s + g[1], 0) > o.length) {
      const big = groups.reduce((a, g) => (g[1] > a[1] ? g : a));
      if (big[1] <= 1) break;
      big[1] -= 1;
    }
    const pool = groups.map((g) => g[0]).join(""), out = [];
    groups.forEach(([chars, min]) => { for (let i = 0; i < min; i++) out.push(chars[rnd(chars.length)]); });
    while (out.length < o.length) out.push(pool[rnd(pool.length)]);
    for (let i = out.length - 1; i > 0; i--) { const j = rnd(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    const bits = Math.floor(o.length * Math.log2(pool.length));
    const strength = bits < 50 ? "Weak" : bits < 65 ? "Fair" : bits < 80 ? "Strong" : "Very strong";
    return { value: out.join(""), bits, strength };
  }
  function generate(fig) {
    const out = fig.querySelector("[data-an-genout]");
    if (!out) return;
    const r = get(fig, "gen.mode") === "passphrase"
      ? NM().generate({ mode: "passphrase", words: Number(get(fig, "gen.words")) || 5, separator: String(get(fig, "gen.separator") ?? "-"),
        capitalize: on(get(fig, "gen.capitalize")), includeNumber: on(get(fig, "gen.includeNumber")) })
      : password(fig);
    out.textContent = r.value;
    set(fig, "an.bits", String(r.bits));
    set(fig, "an.strength", r.strength);
  }
  function genSync(fig) {
    const o = opts(fig), sets = [["gen.uppercase", o.upper], ["gen.lowercase", o.lower], ["gen.digits", o.digits], ["gen.symbols", o.symbols]];
    const count = sets.filter((s) => s[1]).length;
    sets.forEach(([key, v]) => {
      const sw = fig.querySelector(`.mk-switch[data-toggle="${key}"]`);
      if (sw) { if (v && count === 1) sw.setAttribute("aria-disabled", "true"); else sw.removeAttribute("aria-disabled"); }
    });
    set(fig, "an.onlysym", o.symbols && count === 1);
    steppers(fig);
  }
  function steppers(fig) {
    fig.querySelectorAll("[data-an-step]").forEach((b) => {
      const key = b.dataset.anStep, by = Number(b.dataset.anBy), v = Number(get(fig, key)) || 0;
      const min = Number(b.dataset.anMin ?? 1), max = Number(b.dataset.anMax ?? 10);
      let ok = by < 0 ? v > min : v < max;
      if (ok && by > 0 && key.startsWith("an.min")) ok = required(opts(fig)) < opts(fig).length;
      if (ok) b.removeAttribute("aria-disabled"); else b.setAttribute("aria-disabled", "true");
    });
  }

  // ---------------------------------------------------------------- card security code (CardSecurityUi.kt)
  const timers = new Map();
  const tkey = (fig, k) => (fig.id || "") + ":" + k;
  function clearTimer(fig, k) { const t = timers.get(tkey(fig, k)); if (t) { clearInterval(t); clearTimeout(t); timers.delete(tkey(fig, k)); } }
  const prevStep = new Map();
  function cvStep(fig, k, step) {
    clearTimer(fig, k);
    const before = prevStep.get(tkey(fig, k));
    prevStep.set(tkey(fig, k), step);
    const amex = k === "gr";
    let moment = "";
    if (step === "waiting") moment = "Your phone is asking you to confirm it's you.";
    else if (step === "shown") {
      moment = amex ? "Amex prints this code on the front. Shown here only." : "Shown on this screen only. It hides by itself.";
      let left = 15;
      set(fig, `cv.${k}.left`, "15");
      timers.set(tkey(fig, k), setInterval(() => {
        left -= 1;
        if (left <= 0) { set(fig, `cv.${k}.step`, "hidden"); return; }
        set(fig, `cv.${k}.left`, String(left));
      }, 1000));
    } else if (step === "copied") {
      moment = "Copied without showing it.";
      timers.set(tkey(fig, k), setTimeout(() => set(fig, `cv.${k}.step`, "hidden"), 2500));
    } else if (step === "hidden") {
      moment = on(get(fig, `cv.${k}.declined`)) ? "Not confirmed. The security code stays hidden."
        : (before === "shown" || before === "copied") ? "Security code hidden." : "";
    }
    set(fig, `cv.${k}.moment`, moment);
  }

  // ---------------------------------------------------------------- card renewal and the card editor
  function fmtExpiry(input) {
    const d = input.value.replace(/\D/g, "").slice(0, 4);
    const v = d.length > 2 ? d.slice(0, 2) + "/" + d.slice(2) : d;
    if (v !== input.value) input.value = v;
  }
  function renew(fig, p, btn) {
    const scr = btn.closest(".mk-screen"), input = scr && scr.querySelector("[data-an-expiry]");
    const m = /^(\d{2})\/(\d{2})$/.exec((input && input.value.trim()) || "");
    let err = "";
    if (!m) err = "format";
    else if (+m[1] < 1 || +m[1] > 12) err = "month";
    else if ((2000 + +m[2]) * 12 + +m[1] < 2026 * 12 + 12) err = "passed"; // the wallet is drawn as of December 2026
    set(fig, `${p}.experr`, err || "none");
    if (err) { if (input) input.focus(); return; }
    set(fig, `${p}.newexp`, `${m[1]}/${m[2]}`);
    set(fig, `${p}.renewed`, true);
    NM().toast(fig, "Card updated", "ok");
  }
  function network(d) { // CardImport.kt cardNetwork()
    const two = +d.slice(0, 2) || 0, three = +d.slice(0, 3) || 0, four = +d.slice(0, 4) || 0, six = +d.slice(0, 6) || 0;
    if (d.startsWith("4")) return ["Visa", "visa"];
    if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) return ["Mastercard", "mastercard"];
    if (two === 34 || two === 37) return ["American Express", "amex"];
    if ((two === 60 && d.length >= 4 && four !== 6011) || three === 508 || two === 81 || two === 82 || (six >= 652150 && six <= 653149)) return ["RuPay", "rupay"];
    if (d.startsWith("6011") || two === 65 || (three >= 644 && three <= 649) || (six >= 622126 && six <= 622925)) return ["Discover", "discover"];
    if (four >= 3528 && four <= 3589) return ["JCB", "jcb"];
    if (two === 62) return ["UnionPay", "unionpay"];
    if ((three >= 300 && three <= 305) || [36, 38, 39].includes(two)) return ["Diners Club", "diners"];
    return ["", ""];
  }
  const WORD = { visa: "Visa", mastercard: "Mastercard", amex: "Amex", rupay: "RuPay", discover: "Discover", jcb: "JCB", unionpay: "UnionPay", diners: "Diners" };
  function slugOf(name) {
    const n = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return { visa: "visa", mastercard: "mastercard", americanexpress: "amex", amex: "amex", rupay: "rupay", discover: "discover", jcb: "jcb",
      unionpay: "unionpay", chinaunionpay: "unionpay", diners: "diners", dinersclub: "diners" }[n] || "";
  }
  function luhn(d) {
    if (d.length < 13 || d.length > 19 || /^0+$/.test(d)) return false;
    let s = 0;
    [...d].reverse().forEach((c, i) => { let x = +c; if (i % 2) { x *= 2; if (x > 9) x -= 9; } s += x; });
    return s % 10 === 0;
  }
  function inkFor(hex) {
    const c = hex.replace("#", ""), ch = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? "#000000" : "#FFFFFF";
  }
  function hsl2hex(h, s, l) {
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))).toString(16).padStart(2, "0");
    return ("#" + f(0) + f(8) + f(4)).toUpperCase();
  }
  function hexHue(hex) {
    const c = hex.replace("#", ""), [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (!d) return 0;
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return Math.round((h * 60 + 360) % 360);
  }
  function preview(fig) {
    const pv = fig.querySelector("[data-an-preview]");
    if (!pv) return;
    const scr = pv.closest(".mk-screen"), val = (k) => { const i = scr.querySelector(`[data-an-cc="${k}"]`); return i ? i.value.trim() : ""; };
    const face = pv.querySelector(".mk-cardface"), put = (k, t) => { const e = pv.querySelector(`[data-an-pv="${k}"]`); if (e) e.textContent = t; };
    const digits = val("number").replace(/\D/g, "");
    const netInput = scr.querySelector('[data-an-cc="network"]');
    const [detected, dslug] = network(digits);
    if (netInput && !netInput.dataset.anTouched) netInput.value = detected;
    const name = netInput ? netInput.value.trim() : detected, slug = slugOf(name) || (name ? "" : dslug);
    put("title", val("title") || "Card");
    put("last", digits.length >= 4 ? digits.slice(-4) : "••••");
    put("holder", val("holder"));
    put("exp", val("exp") || "MM/YY");
    put("net", slug ? WORD[slug] : name);
    face.dataset.net = slug;
    set(fig, "cc.netnote", detected && digits.length >= 1 ? `${detected} detected` : "");
    set(fig, "cc.numwarn", digits.length >= 12 && !luhn(digits) ? "This number fails the card check. Look for a typo." : "");
    const color = String(get(fig, "cc.color") || "#315B8C");
    face.style.setProperty("--mk-card", color);
    face.style.setProperty("--mk-card-ink", inkFor(color));
    face.classList.toggle("is-outlined", inkFor(color) === "#000000");
  }

  // ---------------------------------------------------------------- the note editor (RichNoteEditorUi.kt)
  const notes = new Map();
  const nstate = (fig) => { const k = fig.id || "nt"; if (!notes.has(k)) notes.set(k, { range: null, undo: [], redo: [], link: null }); return notes.get(k); };
  const editorOf = (fig) => fig.querySelector("[data-an-editor]");
  const blockOf = (ed, node) => { let n = node && (node.nodeType === 1 ? node : node.parentNode); while (n && n.parentNode !== ed) n = n.parentNode; return n && n !== ed ? n : null; };
  function normalize(ed) {
    const sel = getSelection(), r = sel.rangeCount ? sel.getRangeAt(0) : null, keep = r && r.collapsed && r.startContainer.nodeType === 3 ? [r.startContainer, r.startOffset] : null;
    [...ed.childNodes].forEach((n) => {
      if (n.nodeType === 3 && !n.textContent.trim()) { if (!(keep && keep[0] === n)) n.remove(); return; }
      if (n.nodeType === 1 && (n.classList.contains("an-nb") || n.tagName === "HR" || n.tagName === "TABLE")) return;
      if (n.nodeType === 1 && n.tagName === "BR" && ed.childNodes.length === 1) { n.remove(); return; }
      const b = document.createElement("div");
      b.className = "an-nb";
      n.replaceWith(b);
      b.appendChild(n);
    });
    if (keep && keep[0].isConnected) { const nr = document.createRange(); nr.setStart(keep[0], Math.min(keep[1], keep[0].length)); nr.collapse(true); sel.removeAllRanges(); sel.addRange(nr); }
  }
  function snapshot(fig) {
    const st = nstate(fig), ed = editorOf(fig);
    st.undo.push(ed.innerHTML);
    if (st.undo.length > 50) st.undo.shift();
    st.redo = [];
    undoButtons(fig);
  }
  function undoButtons(fig) {
    const st = nstate(fig);
    fig.querySelectorAll('[data-an-cmd="undo"], [data-an-cmd="redo"]').forEach((b) => {
      const can = b.dataset.anCmd === "undo" ? st.undo.length > 0 : st.redo.length > 0;
      if (can) b.removeAttribute("aria-disabled"); else b.setAttribute("aria-disabled", "true");
    });
  }
  function restore(fig) {
    const st = nstate(fig), ed = editorOf(fig);
    ed.focus({ preventScroll: true });
    const sel = getSelection();
    if (st.range && ed.contains(st.range.startContainer) && ed.contains(st.range.endContainer)) {
      sel.removeAllRanges(); sel.addRange(st.range);
    } else if (!sel.rangeCount || !ed.contains(sel.anchorNode)) {
      const r = document.createRange(); r.selectNodeContents(ed.lastElementChild || ed); r.collapse(false); sel.removeAllRanges(); sel.addRange(r);
    }
    return sel.getRangeAt(0);
  }
  function selectedBlocks(fig, r) {
    const ed = editorOf(fig);
    const list = [...ed.children].filter((b) => b.classList.contains("an-nb"));
    const hit = list.filter((b) => r.intersectsNode(b));
    if (hit.length) return hit;
    const b = blockOf(ed, r.startContainer);
    return b && b.classList.contains("an-nb") ? [b] : [];
  }
  const STYLE_CLASSES = ["an-nb--h1", "an-nb--h2", "an-nb--h3", "an-nb--quote", "an-nb--codeblock"];
  function setStyle(fig, style) {
    const r = restore(fig), blocks = selectedBlocks(fig, r);
    if (!blocks.length) return;
    snapshot(fig);
    const cls = style === "p" ? null : "an-nb--" + style, all = cls && blocks.every((b) => b.classList.contains(cls));
    blocks.forEach((b) => {
      b.classList.remove(...STYLE_CLASSES);
      delete b.dataset.kind; delete b.dataset.checked; delete b.dataset.indent;
      if (cls && !all) b.classList.add(cls);
    });
    toolbarState(fig);
  }
  function setKind(fig, kind) {
    const r = restore(fig), blocks = selectedBlocks(fig, r);
    if (!blocks.length) return;
    snapshot(fig);
    const all = blocks.every((b) => b.dataset.kind === kind);
    blocks.forEach((b) => {
      if (all && kind === "check") { if (b.dataset.checked === "true") delete b.dataset.checked; else b.dataset.checked = "true"; return; }
      b.classList.remove(...STYLE_CLASSES);
      if (all) { delete b.dataset.kind; delete b.dataset.checked; delete b.dataset.indent; } else { b.dataset.kind = kind; if (kind !== "check") delete b.dataset.checked; }
    });
    toolbarState(fig);
  }
  function indent(fig, by) {
    const r = restore(fig), blocks = selectedBlocks(fig, r).filter((b) => b.dataset.kind);
    if (!blocks.length) return;
    snapshot(fig);
    blocks.forEach((b) => { const v = Math.max(0, Math.min(4, (Number(b.dataset.indent) || 0) + by)); if (v) b.dataset.indent = String(v); else delete b.dataset.indent; });
  }
  const isMark = (n, prefix) => n.nodeType === 1 && n.tagName === "SPAN" && [...n.classList].some((c) => c.startsWith(prefix));
  function unwrap(el) { el.replaceWith(...el.childNodes); }
  function markAncestor(node, prefix, ed) {
    for (let n = node; n && n !== ed; n = n.parentNode) if (isMark(n, prefix)) return n;
    return null;
  }
  // Sets (cls) or clears (null) one kind of inline mark on the selection, block by block.
  function inline(fig, prefix, cls) {
    const ed = editorOf(fig), r = restore(fig);
    if (r.collapsed) return;
    snapshot(fig);
    const blocks = selectedBlocks(fig, r), made = [];
    blocks.forEach((b) => {
      const sub = document.createRange();
      if (b.contains(r.startContainer)) sub.setStart(r.startContainer, r.startOffset); else sub.setStart(b, 0);
      if (b.contains(r.endContainer)) sub.setEnd(r.endContainer, r.endOffset); else sub.setEnd(b, b.childNodes.length);
      if (sub.collapsed) return;
      const anc = markAncestor(sub.commonAncestorContainer, prefix, ed);
      if (anc) {
        const after = document.createRange(); after.setStart(sub.endContainer, sub.endOffset); after.setEnd(anc, anc.childNodes.length);
        const fa = after.extractContents();
        const before = document.createRange(); before.setStart(anc, 0); before.setEnd(sub.startContainer, sub.startOffset);
        const fb = before.extractContents();
        if (fb.textContent) { const c = anc.cloneNode(false); c.appendChild(fb); anc.before(c); }
        if (fa.textContent) { const c = anc.cloneNode(false); c.appendChild(fa); anc.after(c); }
        anc.querySelectorAll("span").forEach((s) => { if (isMark(s, prefix)) unwrap(s); });
        if (cls) { anc.className = cls; made.push(anc); } else { const first = anc.firstChild, last = anc.lastChild; unwrap(anc); if (first) made.push(first, last); }
        return;
      }
      const frag = sub.extractContents();
      frag.querySelectorAll("span").forEach((s) => { if (isMark(s, prefix)) unwrap(s); });
      if (cls) { const span = document.createElement("span"); span.className = cls; span.appendChild(frag); sub.insertNode(span); made.push(span); }
      else { const first = frag.firstChild, last = frag.lastChild; sub.insertNode(frag); if (first) made.push(first, last); }
    });
    if (made.length) {
      const nr = document.createRange(); nr.setStartBefore(made[0]); nr.setEndAfter(made[made.length - 1]);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(nr); nstate(fig).range = nr.cloneRange();
    }
    toolbarState(fig);
  }
  function exec(fig, cmd) {
    restore(fig);
    snapshot(fig);
    try { document.execCommand("styleWithCSS", false, false); document.execCommand(cmd, false, null); } catch (e) { /* older browsers */ }
    toolbarState(fig);
  }
  function insertAfterBlock(fig, el) {
    const ed = editorOf(fig), r = restore(fig);
    snapshot(fig);
    const b = blockOf(ed, r.endContainer);
    if (b) b.after(el); else ed.appendChild(el);
    if (!el.nextElementSibling) { const p = document.createElement("div"); p.className = "an-nb"; p.appendChild(document.createElement("br")); el.after(p); }
    return el;
  }
  function insertTable(fig) {
    const rows = Number(get(fig, "nt.rows")) || 3, cols = Number(get(fig, "nt.cols")) || 2, head = on(get(fig, "nt.header"));
    const t = document.createElement("table"); t.className = "an-ntable";
    for (let i = 0; i < rows; i++) {
      const tr = t.insertRow();
      for (let j = 0; j < cols; j++) { const c = document.createElement(head && i === 0 ? "th" : "td"); c.appendChild(document.createElement("br")); tr.appendChild(c); }
    }
    insertAfterBlock(fig, t);
    const cell = t.querySelector("th, td"), nr = document.createRange(); nr.setStart(cell, 0); nr.collapse(true);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(nr); nstate(fig).range = nr.cloneRange();
  }
  const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
  function linkFrom(input) { // RichNote.kt linkFromInput()
    const t = input.trim();
    if (!t || /\s/.test(t)) return null;
    if (SCHEME.test(t) && !t.includes("://") && !/^mailto:/i.test(t) && !/^[^:/]+:\d+(\/|$)/.test(t)) return null;
    const v = t.includes("://") || /^mailto:/i.test(t) ? t : t.includes("@") && !t.includes("/") ? "mailto:" + t : "https://" + t;
    if (/^https?:\/\/[^/\s.]+(\.[^/\s.]+)+(\/\S*)?$/i.test(v) || /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(v)) return v;
    return null;
  }
  function linkPrep(fig) {
    const ed = editorOf(fig), r = restore(fig), st = nstate(fig);
    const old = markAncestor(r.startContainer, "an-nlink", ed);
    st.link = old;
    const text = fig.querySelector("#nt-link-text"), addr = fig.querySelector("#nt-link-addr");
    if (text) text.value = old ? old.textContent : r.toString();
    if (addr) addr.value = old ? old.dataset.href || "" : "";
    set(fig, "nt.linkold", !!old);
    linkCheck(fig);
  }
  function linkCheck(fig) {
    const addr = fig.querySelector("#nt-link-addr"), v = addr ? addr.value : "", link = linkFrom(v);
    set(fig, "nt.linkbad", !!v.trim() && !link);
    if (addr) addr.setAttribute("aria-invalid", !!v.trim() && !link ? "true" : "false");
    const save = fig.querySelector('[data-an-cmd="link-save"]');
    if (save) { if (link) save.removeAttribute("aria-disabled"); else save.setAttribute("aria-disabled", "true"); }
    return link;
  }
  function linkSave(fig) {
    const link = linkCheck(fig);
    if (!link) return;
    const st = nstate(fig), ed = editorOf(fig), text = (fig.querySelector("#nt-link-text").value || "").trim() || link.replace(/^mailto:/i, "");
    snapshot(fig);
    if (st.link && st.link.isConnected) { st.link.textContent = text; st.link.dataset.href = link; return; }
    const r = restore(fig), b = blockOf(ed, r.startContainer);
    if (b && !b.contains(r.endContainer)) r.setEnd(b, b.childNodes.length);
    r.deleteContents();
    const span = document.createElement("span"); span.className = "an-nlink"; span.dataset.href = link; span.textContent = text;
    r.insertNode(span);
    const nr = document.createRange(); nr.setStartAfter(span); nr.collapse(true);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(nr); st.range = nr.cloneRange();
  }
  function linkRemove(fig) {
    const st = nstate(fig);
    if (st.link && st.link.isConnected) { snapshot(fig); unwrap(st.link); }
    st.link = null;
  }
  function clearFormatting(fig) {
    const r = restore(fig);
    selectedBlocks(fig, r).forEach((b) => { b.classList.remove(...STYLE_CLASSES); delete b.dataset.kind; delete b.dataset.checked; delete b.dataset.indent; });
    if (!r.collapsed) {
      try { document.execCommand("removeFormat", false, null); } catch (e) { /* older browsers */ }
      ["an-nc-", "an-nh-", "an-ncode", "an-nlink"].forEach((p) => inline(fig, p, null));
    }
    snapshot(fig);
  }
  function toolbarState(fig) {
    const ed = editorOf(fig), sel = getSelection();
    if (!ed || !sel.rangeCount || !ed.contains(sel.anchorNode)) return;
    const r = sel.getRangeAt(0), blocks = selectedBlocks(fig, r);
    const lineIs = (k) => blocks.length > 0 && blocks.every((b) => b.dataset.kind === k);
    const q = (c) => { try { return document.queryCommandState(c); } catch (e) { return false; } };
    const state = {
      bold: q("bold"), italic: q("italic"), underline: q("underline"), strike: q("strikeThrough"),
      bullet: lineIs("bullet"), num: lineIs("num"), check: lineIs("check"),
      code: !!markAncestor(r.startContainer, "an-ncode", ed), link: !!markAncestor(r.startContainer, "an-nlink", ed),
      color: !!markAncestor(r.startContainer, "an-nc-", ed), highlight: !!markAncestor(r.startContainer, "an-nh-", ed),
    };
    fig.querySelectorAll("[data-an-toolbar] [data-an-cmd]").forEach((b) => {
      const k = b.dataset.anCmd;
      if (k in state) {
        if (b.hasAttribute("aria-pressed")) b.setAttribute("aria-pressed", state[k] ? "true" : "false");
        else b.classList.toggle("is-on", state[k]);
      }
    });
    set(fig, "nt.incheck", state.check);
    const cur = blocks[0] ? (STYLE_CLASSES.find((c) => blocks[0].classList.contains(c)) || "an-nb--p").replace("an-nb--", "") : "p";
    fig.querySelectorAll("[data-an-style]").forEach((b) => b.setAttribute("aria-checked", b.dataset.anStyle === cur ? "true" : "false"));
  }
  function noteCommand(fig, cmd, el) {
    const st = nstate(fig), ed = editorOf(fig);
    switch (cmd) {
      case "undo": case "redo": {
        const from = cmd === "undo" ? st.undo : st.redo, to = cmd === "undo" ? st.redo : st.undo;
        if (!from.length) return;
        to.push(ed.innerHTML); ed.innerHTML = from.pop(); st.range = null; undoButtons(fig); return;
      }
      case "bold": case "italic": case "underline": return exec(fig, cmd);
      case "strike": return exec(fig, "strikeThrough");
      case "bullet": case "num": case "check": return setKind(fig, cmd);
      case "indent": return indent(fig, 1);
      case "outdent": return indent(fig, -1);
      case "code": { const r = restore(fig); return inline(fig, "an-ncode", markAncestor(r.startContainer, "an-ncode", ed) ? null : "an-ncode"); }
      case "divider": { const hr = document.createElement("hr"); insertAfterBlock(fig, hr); return; }
      case "clear": return clearFormatting(fig);
      case "table-insert": return insertTable(fig);
      case "link": return linkPrep(fig);
      case "link-save": return linkSave(fig);
      case "link-remove": return linkRemove(fig);
      default: if (el && (cmd === "style" || cmd === "color" || cmd === "highlight")) restore(fig);
    }
  }

  // ---------------------------------------------------------------- events
  document.addEventListener("mousedown", (e) => {
    if (e.target.closest && e.target.closest("[data-an-toolbar] button, .an-nsw, .an-nstyle")) e.preventDefault();
  }, true);

  document.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target.closest("button") : null, fig = figOf(t);
    if (!t || !fig || t.getAttribute("aria-disabled") === "true") return;
    if (t.matches("[data-an-generate]")) generate(fig);
    if (t.matches("[data-an-step]")) {
      const key = t.dataset.anStep, v = Number(get(fig, key)) || 0;
      const min = Number(t.dataset.anMin ?? 1), max = Number(t.dataset.anMax ?? 10);
      set(fig, key, String(Math.max(min, Math.min(max, v + Number(t.dataset.anBy)))));
      steppers(fig);
    }
    if (t.matches("[data-an-showpw]")) {
      const input = t.closest(".mk-input-wrap").querySelector("input"), show = input.type === "password", what = t.dataset.anWhat || "password";
      input.type = show ? "text" : "password";
      t.setAttribute("aria-label", (show ? "Hide " : "Show ") + what);
      const i = t.querySelector(".mi"); if (i) i.className = "mi mi-" + (show ? "eye-off" : "eye");
    }
    if (t.matches("[data-an-renew]")) renew(fig, t.dataset.anRenew, t);
    if (t.matches("[data-an-cmd]")) noteCommand(fig, t.dataset.anCmd, t);
    if (t.matches("[data-an-style]")) setStyle(fig, t.dataset.anStyle);
    if (t.matches("[data-an-color]")) inline(fig, "an-nc-", t.dataset.anColor === "default" ? null : "an-nc-" + t.dataset.anColor);
    if (t.matches("[data-an-hl]")) inline(fig, "an-nh-", t.dataset.anHl === "default" ? null : "an-nh-" + t.dataset.anHl);
  }, true);

  document.addEventListener("selectionchange", () => {
    const sel = getSelection();
    if (!sel.rangeCount) return;
    const n = sel.anchorNode, el = n && (n.nodeType === 1 ? n : n.parentElement), ed = el && el.closest("[data-an-editor]");
    if (!ed) return;
    const fig = figOf(ed);
    nstate(fig).range = sel.getRangeAt(0).cloneRange();
    toolbarState(fig);
  });

  document.addEventListener("beforeinput", (e) => {
    const ed = e.target.closest && e.target.closest("[data-an-editor]");
    if (ed && !/^history/.test(e.inputType)) { const fig = figOf(ed), st = nstate(fig); if (!st.typing) { snapshot(fig); st.typing = true; } }
  });
  document.addEventListener("input", (e) => {
    const t = e.target, fig = figOf(t);
    if (!fig) return;
    if (t.matches("[data-an-editor]")) {
      const st = nstate(fig);
      clearTimeout(st.typingTimer); st.typingTimer = setTimeout(() => { st.typing = false; }, 800);
      normalize(t);
      if (e.inputType === "insertParagraph") { const sel = getSelection(), b = sel.rangeCount && blockOf(t, sel.anchorNode); if (b && b.dataset) delete b.dataset.checked; }
      toolbarState(fig);
      return;
    }
    if (t.matches("[data-an-symfield]")) {
      const v = normSymbols(t.value);
      set(fig, "an.symempty", !v);
      if (v) { set(fig, "an.custom", v); set(fig, "an.symset", v === SAFE ? "safe" : v === ALL ? "all" : "custom"); }
    }
    if (t.matches("[data-an-expiry], [data-an-cc=\"exp\"]")) fmtExpiry(t);
    if (t.matches("[data-an-cc]")) { if (t.dataset.anCc === "network") t.dataset.anTouched = "1"; preview(fig); }
    if (t.matches("[data-an-hue]")) { const hex = hsl2hex(Number(t.value), 0.48, 0.37); set(fig, "cc.color", hex); const h = fig.querySelector("[data-an-hex]"); if (h) h.value = hex; }
    if (t.matches("[data-an-hex]")) { const v = t.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(v)) set(fig, "cc.color", ("#" + v.replace("#", "")).toUpperCase()); }
    if (t.matches("[data-an-linkaddr]")) linkCheck(fig);
  });

  const busy = new WeakSet(); // keys this script writes itself, so a write doesn't loop back
  document.addEventListener("mk:state", (e) => {
    const fig = e.target, { key, value } = e.detail || {};
    if (!key || busy.has(fig)) return;
    busy.add(fig);
    try {
      if (key === "pwsort" || key === "cdsort") sortLists(fig);
      if (fig.querySelector("[data-an-expands]")) syncExpands(fig);
      if (key.startsWith("hl.")) health(fig);
      let m = /^cv\.(\w+)\.step$/.exec(key);
      if (m) cvStep(fig, m[1], value);
      m = /^cv\.(\w+)\.declined$/.exec(key);
      if (m && get(fig, `cv.${m[1]}.step`) === "hidden") cvStep(fig, m[1], "hidden");
      if (key === "cc.color") {
        preview(fig);
        fig.querySelectorAll(".an-swatch").forEach((s) => s.setAttribute("aria-checked", s.dataset.set === `cc.color=${value}` ? "true" : "false"));
        const hue = fig.querySelector("[data-an-hue]"), hex = fig.querySelector("[data-an-hex]");
        if (hex && document.activeElement !== hex) hex.value = String(value);
        if (hue && document.activeElement !== hue) hue.value = String(hexHue(String(value)));
      }
      if (fig.querySelector("[data-an-genout]")) {
        if (key === "an.symset") {
          if (value === "none") set(fig, "gen.symbols", false);
          else {
            if (!on(get(fig, "gen.symbols"))) set(fig, "gen.symbols", true);
            const f = fig.querySelector("[data-an-symfield]");
            if (f && value !== "custom") { f.value = value === "all" ? ALL : SAFE; set(fig, "an.symempty", false); }
          }
        }
        if (key === "gen.symbols") {
          if (!on(value)) set(fig, "an.symset", "none");
          else if (get(fig, "an.symset") === "none") set(fig, "an.symset", "safe");
        }
        if (key === "an.use" && on(value)) {
          const out = fig.querySelector("[data-an-genout]"), field = fig.querySelector("[data-an-genfield]");
          if (out && field) field.value = out.textContent;
          set(fig, "an.use", 0);
        }
        if (/^gen\./.test(key) || key === "an.symset" || key === "an.custom" || key === "an.minDigits" || key === "an.minSymbols") {
          genSync(fig);
          generate(fig);
        }
      }
    } finally { busy.delete(fig); }
  });

  document.addEventListener("mk:close", (e) => {
    const fig = e.target, name = e.detail && e.detail.overlay;
    if (name !== "cw-bio") return;
    ["ev", "tr", "gr", "bi", "ot"].forEach((k) => {
      if (get(fig, `cv.${k}.step`) === "waiting") { set(fig, `cv.${k}.declined`, true); set(fig, `cv.${k}.step`, "hidden"); }
    });
  });
  document.addEventListener("mk:open", (e) => {
    const fig = e.target, name = e.detail && e.detail.overlay;
    if (name === "nt-link") linkCheck(fig);
  });
  document.addEventListener("mk:reset", (e) => {
    const fig = e.target;
    [...timers.keys()].filter((k) => k.startsWith((fig.id || "") + ":")).forEach((k) => { clearInterval(timers.get(k)); clearTimeout(timers.get(k)); timers.delete(k); });
    [...prevStep.keys()].filter((k) => k.startsWith((fig.id || "") + ":")).forEach((k) => prevStep.delete(k));
    notes.delete(fig.id || "nt");
  });
})();

/* ---------- Filling in apps and websites (autofill/) ----------
   The sample sites fill from Nuvori's window, the Quick copy notification, and two settings that depend on others.
   Like the rest, it only answers presses; it copies sample values to the clipboard, as the kit's copy buttons do. */
(() => {
  "use strict";
  const NM = () => window.NuvoriMock;
  if (!NM()) return;
  const figOf = (el) => (el && el.closest ? el.closest("figure.mk") : null);
  const get = (fig, k) => NM().get(fig, k);
  const set = (fig, k, v) => NM().set(fig, k, v);
  const on = (v) => !(v === undefined || v === null || v === false || v === "" || v === "0" || v === 0 || v === "false");
  const picks = new WeakMap(), sessions = new WeakMap(), busy = new WeakSet();
  const SPOKEN = { Number: "card number", Name: "name on card", CVV: "CVV", Code: "authenticator code" };

  function fillField(fig, name, value) {
    const f = fig.querySelector(`[data-field="${name}"]`);
    if (!f) return;
    f.value = value;
    f.classList.toggle("is-filled", value !== "");
    f.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function clip(text) {
    try { if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {}); } catch (_) { /* the toast still says what the app would */ }
  }
  /** A field's value: its text, or a code made now (Quick copy makes a code when it's copied). */
  async function valueOf(f) {
    if (f.v !== undefined) return f.v;
    let code = null;
    try { code = await NM().totp(f.totp, { digits: f.digits, algo: f.algo }); } catch (_) { code = null; }
    return code || "";
  }
  function fieldOf(b) {
    const d = b.dataset;
    return { label: d.anQf, done: d.anDone, v: d.anV, totp: d.anTotp, digits: Number(d.digits) || 6, algo: d.algo };
  }
  // QuickCopy.kt notificationFields: more than three drops the card's Name; at most three.
  const notifFields = (fields) => (fields.length > 3 ? fields.filter((f) => f.label !== "Name") : fields).slice(0, 3);

  function showSession(fig, s, msg) {
    set(fig, "qc.title", s.title);
    set(fig, "qc.msg", msg);
    fig.querySelectorAll("[data-an-qa]").forEach((b) => {
      const f = s.notif[Number(b.dataset.anQa)];
      if (f) { b.textContent = f.label; b.setAttribute("aria-label", `Copy ${SPOKEN[f.label] || f.label.toLowerCase()} for ${s.title}`); }
    });
    [0, 1, 2].forEach((i) => set(fig, `qc.f${i}`, !!s.notif[i]));
    set(fig, "qc.notif", true);
  }

  async function quickCopy(fig, b) {
    const item = b.closest("[data-an-qitem]");
    if (!item) return;
    const fields = [...item.querySelectorAll("[data-an-qf]")].map(fieldOf), f = fieldOf(b);
    const value = await valueOf(f);
    clip(value);
    if (fields.length < 2) { NM().toast(fig, f.done); return; }
    const s = { title: item.dataset.anQitem, fields, notif: notifFields(fields), copied: new Set([f.label]) };
    sessions.set(fig, s);
    showSession(fig, s, `${f.done}. Tap a field to copy it.`);
    NM().toast(fig, `${f.done}. The other fields are in your notifications.`);
  }

  async function notifCopy(fig, b) {
    const s = sessions.get(fig);
    if (!s) return;
    const f = s.notif[Number(b.dataset.anQa)];
    if (!f) return;
    clip(await valueOf(f));
    s.copied.add(f.label);
    if (s.notif.every((n) => s.copied.has(n.label))) {
      // Every field is copied: the notification goes away.
      sessions.delete(fig);
      set(fig, "qc.notif", false);
      const none = fig.querySelector(".an-qs__none");
      if (none) { none.setAttribute("tabindex", "-1"); none.focus(); }
      NM().toast(fig, `${f.done}. All fields copied.`);
      return;
    }
    set(fig, "qc.msg", `${f.done}. Tap a field to copy it.`);
    NM().toast(fig, f.done);
  }

  document.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target.closest("button") : null, fig = figOf(t);
    if (!t || !fig) return;
    if (t.matches("[data-an-pick]")) {
      picks.set(fig, { user: t.dataset.anUser || "", pass: t.dataset.anPass || "", code: t.hasAttribute("data-an-code") });
    }
    if (t.matches("[data-an-fillpick]")) {
      const p = t.dataset.anFillpick, pick = picks.get(fig);
      if (pick) {
        fillField(fig, `${p}-user`, pick.user);
        fillField(fig, `${p}-pass`, pick.pass);
        if (pick.code) NM().toast(fig, "Login filled. If the next screen asks for a code, choose Nuvori there.");
      }
    }
    if (t.matches("[data-an-fillcode]")) {
      const name = t.dataset.anFillcode;
      NM().totp(t.dataset.anTotp).then((c) => fillField(fig, name, c || "287082"), () => fillField(fig, name, "287082"));
    }
    if (t.matches("[data-an-cvc]")) fillField(fig, t.dataset.anCvc, on(get(fig, "cd.code")) ? t.dataset.anCvv : "");
    if (t.matches("[data-an-qf]")) quickCopy(fig, t);
    if (t.matches("[data-an-qa]")) notifCopy(fig, t);
  }, true);

  document.addEventListener("mk:state", (e) => {
    const fig = e.target, { key } = e.detail || {};
    if (!key || busy.has(fig)) return;
    busy.add(fig);
    try {
      // Fill the only match right away: never for a code field.
      if (key === "fl.mode" || key === "fl.one") set(fig, "fl.auto", get(fig, "fl.mode") === "login" && on(get(fig, "fl.one")));
      // The restart note shows while a browser still fills by itself.
      if (key === "tn.chrome" || key === "tn.edge") set(fig, "tn.own", !(on(get(fig, "tn.chrome")) && on(get(fig, "tn.edge"))));
    } finally { busy.delete(fig); }
  });

  document.addEventListener("mk:reset", (e) => { picks.delete(e.target); sessions.delete(e.target); });
})();

/* ---------- Settings, imports and the watch (settings-and-watch/) ----------
   Light mode and colors repaint the example's frame, the strength line follows what you type, Help keeps one answer open,
   and two lines count what's left. Like the rest, it only answers presses and typing. */
(() => {
  "use strict";
  const NM = () => window.NuvoriMock;
  if (!NM()) return;
  const figOf = (el) => (el && el.closest ? el.closest("figure.mk") : null);
  const get = (fig, k) => NM().get(fig, k);
  const set = (fig, k, v) => NM().set(fig, k, v);
  const on = (v) => !(v === undefined || v === null || v === false || v === "" || v === "0" || v === 0 || v === "false");
  const busy = new WeakSet();

  // AppearancePalette.kt (generated there from nuvori-appearance-v1.json): dark and light tones.
  // Accent: primary, onPrimary, primaryContainer, onPrimaryContainer.
  const ACCENTS = {
    green: { d: "#78d47b #09210b #173b1b #b9f3b9", l: "#2e7034 #ffffff #b9f3b9 #08210a" },
    lime: { d: "#80b12c #131f01 #27380a #cfeeaa", l: "#4d6e0e #ffffff #cfeeaa #131f01" },
    gold: { d: "#b89d1b #211a00 #3b3102 #f2e29f", l: "#766300 #ffffff #f2e29f #211a01" },
    amber: { d: "#d78e10 #281600 #472b00 #fedbb0", l: "#8a5a08 #ffffff #ffdbaf #281700" },
    orange: { d: "#f17e32 #2e1101 #4e250a #ffd8c4", l: "#a24b02 #ffffff #ffd8c4 #2e1201" },
    red: { d: "#fc7367 #300f0c #50211d #ffd6d1", l: "#b8332f #ffffff #ffd6d1 #300f0c" },
    rose: { d: "#ef7791 #2e0f16 #4e212b #fed5db", l: "#ad3b59 #ffffff #fed5db #2f0e16" },
    pink: { d: "#e779b0 #2b0f1e #4b2237 #fed3e6", l: "#a24175 #ffffff #ffd3e6 #2d0e1e" },
    magenta: { d: "#dd78d5 #281027 #462343 #fed0f9", l: "#9b4095 #ffffff #fed0f9 #291027" },
    purple: { d: "#c084ea #22132d #3d264d #edd8fe", l: "#834ba8 #ffffff #edd7fe #23122e" },
    violet: { d: "#a48df9 #1b1531 #332a53 #e1dcfe", l: "#6d51bb #ffffff #e1dcfe #1c1532" },
    indigo: { d: "#8797f6 #141830 #282e52 #d8e0ff", l: "#4f59c1 #ffffff #d9e0fe #141834" },
    blue: { d: "#64a1ee #0b1b2f #1c3350 #cfe3fe", l: "#1a64b8 #ffffff #cee3ff #071b34" },
    sky: { d: "#46aad9 #041e2a #103648 #c1e8fe", l: "#076b91 #ffffff #c0e8fe #001e2c" },
    teal: { d: "#3ab3ad #02201e #0b3a37 #b1efea", l: "#11706c #ffffff #adf0eb #00201f" },
    graphite: { d: "#999fa6 #191b1c #303235 #dee2e6", l: "#5f656b #ffffff #dde2e7 #191b1d" },
  };
  // Surface: background, containerLow, container, containerHigh, containerHighest, hover, text, muted, subtle, outline,
  // hairline, secondary, onSecondary, secondaryContainer, onSecondaryContainer, tertiary.
  const SURFACES = {
    sage: { d: "#050705 #0a0d0a #0c100c #131913 #192019 #202a20 #f0f4ed #bec9bb #8e998b #879184 #2a332a #b8ccb5 #243424 #334832 #d4e8d0 #c6cbb8", l: "#f8faf5 #ffffff #ffffff #eef2eb #e7ede4 #dde5da #181d17 #424940 #5f675d #727970 #d3dbd0 #536451 #ffffff #d6e8d2 #111f11 #5d6253" },
    neutral: { d: "#060606 #0c0c0c #0f0f0f #171717 #1e1e1e #272727 #f2f2f2 #c5c5c5 #959595 #8d8d8d #303030 #c5c5c5 #2f2f2f #414141 #e1e1e1 #c8c8c8", l: "#f9f9f9 #ffffff #ffffff #f0f0f0 #ebebeb #e2e2e2 #1b1b1b #464646 #646464 #767676 #d8d8d8 #5e5e5e #ffffff #e2e2e2 #1b1b1b #5f5f5f" },
    slate: { d: "#080c12 #0e1218 #0f151d #131d29 #182331 #1c2b3f #ecf3fc #b8c7d9 #8897a9 #828fa0 #263446 #afc8e7 #19304d #2b4361 #cfe3fe #b2cddb", l: "#f5faff #ffffff #ffffff #eaf1fa #e3ecf7 #d8e3f2 #161c24 #3e4753 #5b6573 #6e7783 #ced9e8 #4c607a #ffffff #cfe4ff #0c1b2f #4d636f" },
    stone: { d: "#0e0a06 #14100b #18130c #211a10 #292014 #342816 #f7f2ea #cfc3b3 #9f9383 #978c7d #3c3121 #d7c2a6 #3f2b0c #543d1a #f3dec1 #dac3b7", l: "#fcf9f3 #ffffff #ffffff #f5f0e8 #f1eae0 #eae1d4 #201a13 #4d453b #6c6357 #7d756b #e0d7ca #6d5b44 #ffffff #f2dfc5 #251805 #6d5b52" },
    ocean: { d: "#051013 #091619 #07191e #042229 #042930 #0a313a #e6f6fa #aaccd5 #799ca5 #74949c #143a42 #99d0de #003640 #0f4955 #b4ecfa #a8d2cf", l: "#f1fbfe #ffffff #ffffff #e4f4f8 #daeff5 #cee8ee #0e1e22 #344b51 #506970 #657b81 #c4dee4 #326774 #ffffff #b5edfb #001f26 #446765" },
    midnight: { d: "#0c111e #111625 #11182c #171f36 #1d253c #242d45 #edf2ff #b9c5e3 #8995b2 #828daa #2b354d #b4c5ed #222d4d #344062 #d5e1fe #b0cce4", l: "#f7f9ff #ffffff #ffffff #ebf0ff #e3ebff #d7e2fd #151b2a #3d465d #5a647d #6d768d #cdd8f3 #505d81 #ffffff #d6e2ff #0f1937 #496377" },
    plum: { d: "#130c14 #19121b #1d131f #27182a #2f1d31 #37253a #f8effa #d2bdd4 #a18da4 #99869c #3f2d42 #d8b9dd #3d2441 #513755 #f5d5f9 #cbc3e3", l: "#fdf7fe #ffffff #ffffff #f6edf8 #f3e6f4 #ecdcee #211822 #4e4150 #6d5f6f #7e7280 #e2d2e4 #6f5373 #ffffff #f5d5fa #27112a #625b74" },
    mocha: { d: "#150c06 #1b110b #20130a #2c180a #341e0d #3d2615 #fdf0e7 #dbbfad #ab8f7c #a18877 #462e1d #e5bca1 #46260e #5a3921 #ffd9c0 #e4beb7", l: "#fff8f3 #ffffff #ffffff #fbeee5 #f9e7dc #f3ddcf #241810 #544237 #746052 #857367 #e9d3c5 #79553d #ffffff #fedac2 #2d1300 #765751" },
  };
  const ACC_VARS = ["--mk-primary", "--mk-on-primary", "--mk-pc", "--mk-opc"];
  const SUR_VARS = { 0: "--mk-bg", 2: "--mk-surface", 3: "--mk-surface-high", 4: "--mk-surface-2", 5: "--mk-hover", 6: "--mk-text",
    7: "--mk-muted", 8: "--mk-subtle", 9: "--mk-outline", 10: "--mk-hairline", 13: "--mk-sc", 14: "--mk-osc" };
  const html = document.documentElement;
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const siteDark = () => html.dataset.theme === "dark" || (html.dataset.theme !== "light" && Boolean(mq && mq.matches));
  const appDark = (app) => app.classList.contains("mk-dark") || (!app.classList.contains("mk-light") && siteDark());
  // Android draws light hairlines 10% darker than the palette's (NuvoriDesign.kt), as the kit does for the default colors.
  const darker = (hex) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.9).toString(16).padStart(2, "0")).join("");
  const appOf = (fig) => fig.querySelector(".mk-app[data-an-colors]");

  /** Accent and background: the app's own tones for the frame's light or dark, set on the frame. Green on sage is the kit's own. */
  function paint(fig) {
    const app = appOf(fig);
    if (!app) return;
    const p = app.dataset.anColors, acc = get(fig, p + ".accent") || "green", sur = get(fig, p + ".surface") || "sage";
    const custom = acc !== "green" || sur !== "sage";
    if (on(get(fig, p + ".custom")) !== custom) set(fig, p + ".custom", custom);
    const names = ACC_VARS.concat(Object.values(SUR_VARS));
    if (!custom) { names.forEach((n) => app.style.removeProperty(n)); return; }
    const mode = appDark(app) ? "d" : "l";
    const a = (ACCENTS[acc] || ACCENTS.green)[mode].split(" "), s = (SURFACES[sur] || SURFACES.sage)[mode].split(" ");
    ACC_VARS.forEach((n, i) => app.style.setProperty(n, a[i]));
    Object.keys(SUR_VARS).forEach((i) => {
      const n = SUR_VARS[i];
      app.style.setProperty(n, n === "--mk-hairline" && mode === "l" ? darker(s[i]) : s[i]);
    });
  }
  /** Until the visitor flips Light mode, the frame follows the site, and the switch says which it is. */
  function syncTheme(fig) {
    const app = appOf(fig);
    if (!app) return;
    const p = app.dataset.anColors;
    if (get(fig, p + ".theme") === undefined && app.querySelector("[data-an-lightsw]")) {
      const light = !siteDark();
      if (on(get(fig, p + ".light")) !== light) set(fig, p + ".light", light);
    }
    paint(fig);
  }
  /** A choice that asks first (After 1 week): checked from the state, not from the press. */
  function checks(fig) {
    fig.querySelectorAll("[data-an-check]").forEach((r) => {
      const at = r.dataset.anCheck.indexOf("="), yes = String(get(fig, r.dataset.anCheck.slice(0, at))) === r.dataset.anCheck.slice(at + 1);
      r.setAttribute("aria-checked", String(yes));
      const group = yes ? r.closest('[role="radiogroup"]') : null;
      if (group) group.querySelectorAll('[role="radio"]').forEach((x) => { x.tabIndex = x === r ? 0 : -1; });
    });
  }
  /** Recently deleted: the empty line, and how many Empty forgets. */
  function trash(fig, p) {
    if (get(fig, p + ".t1") === undefined) return;
    const left = ["t1", "t2", "t3"].filter((k) => !on(get(fig, `${p}.${k}`))).length;
    if (on(get(fig, p + ".dnone")) !== (left === 0)) set(fig, p + ".dnone", left === 0);
    const msg = left === 1 ? "This phone forgets 1 deleted item. You can't undo this." : `This phone forgets all ${left} deleted items. You can't undo this.`;
    if (get(fig, p + ".dmsg") !== msg) set(fig, p + ".dmsg", msg);
  }
  function refresh(fig) {
    const app = appOf(fig);
    if (!app || busy.has(fig)) return;
    busy.add(fig);
    try { syncTheme(fig); checks(fig); trash(fig, app.dataset.anColors); } finally { busy.delete(fig); }
  }

  /* The master password check. The app runs zxcvbn on the phone with your name and email; this is a short stand-in
     that knows a few of the same patterns, and gives the app's reasons (MasterPasswordCheckUi.kt). */
  const MIN = 12;
  const COMMON = ["password", "qwerty", "letmein", "welcome", "iloveyou", "sunshine", "football", "baseball", "dragon", "monkey", "princess",
    "starwars", "whatever", "trustno", "superman", "batman", "shadow", "master", "freedom", "admin", "abc", "login", "secret", "summer", "winter"];
  const NAMES = ["michael", "jennifer", "jessica", "ashley", "daniel", "matthew", "andrew", "joshua", "elizabeth", "christopher", "charlie", "maria"];
  const REASON = {
    personal: "Your name, your email or the word Nuvori is easy to guess.",
    common: "This is one of the most common passwords.",
    changed: "A common password with a capital or a swap like @ for a is still easy to guess.",
    year: "A common word plus a year is easy to guess.",
    numbers: "A common word with numbers or symbols added is easy to guess.",
    word: "A single word is easy to guess.",
    names: "Names are easy to guess.",
    keyboard: "Keyboard patterns like qwerty are easy to guess.",
    repeats: "Repeats like aaa or abcabc are easy to guess.",
    sequence: "Sequences like abc or 6543 are easy to guess.",
    dates: "Dates and years are easy to guess.",
    simple: "This is too short or simple to hold up to guessing.",
  };
  function sequence(s) {
    for (let i = 0; i + 3 < s.length; i++) {
      const d = s.charCodeAt(i + 1) - s.charCodeAt(i);
      if ((d === 1 || d === -1) && s.charCodeAt(i + 2) - s.charCodeAt(i + 1) === d && s.charCodeAt(i + 3) - s.charCodeAt(i + 2) === d && /[a-z0-9]/.test(s[i])) return true;
    }
    return false;
  }
  function strength(pw) {
    if (!pw) return { hint: "", ok: false };
    if (pw.length < MIN) return { hint: `Use at least ${MIN} characters.`, ok: false };
    const low = pw.toLowerCase();
    const leet = (x) => x.replace(/[@4]/g, "a").replace(/3/g, "e").replace(/[1!]/g, "i").replace(/0/g, "o").replace(/[$5]/g, "s");
    const plain = leet(low), raw = low.replace(/[\d\W_]+$/, ""), tail = low.slice(raw.length), core = leet(raw);
    const parts = plain.split(/[^a-z]+/);
    let why = null;
    if (/nuvori|northwind|adapark|ada\.park/.test(plain) || parts.includes("ada") || parts.includes("park")) why = "personal";
    else if (COMMON.includes(core)) why = raw !== core || pw !== low ? "changed" : tail ? "numbers" : "common";
    else if (/qwert|asdf|zxcv|yxcv|azerty|1qaz|2wsx|uiop|hjkl/.test(low)) why = "keyboard";
    else if (/(.)\1\1/.test(low) || /^(.{2,})\1+$/.test(low) || /(.{4,})\1/.test(low)) why = "repeats";
    else if (sequence(low)) why = "sequence";
    else if (NAMES.includes(core)) why = "names";
    else if (/^[a-z]+$/.test(core) && /^[\W_]*(19|20)\d\d[\W_]*$/.test(tail)) why = "year";
    else if (/^[a-z]+$/.test(core) && tail && core.length < 12) why = "numbers";
    else if (/^[a-z]+$/.test(plain) && plain.length < 20) why = "word";
    else if (/^[\d\s/.:-]+$/.test(low)) why = "dates";
    else if (new Set(low).size < 6) why = "simple";
    if (why) return { hint: `${REASON[why]} Try four or more random words.`, ok: false };
    const words = pw.trim().split(/[\s\-._]+/).filter((w) => w.length >= 3).length;
    return { hint: words >= 4 || pw.length >= 20 ? "Strength: Very strong." : "Strength: Strong.", ok: true };
  }
  function checkForm(scope) {
    const cur = scope.querySelector("[data-an-cur]"), nw = scope.querySelector("[data-an-new]"), cf = scope.querySelector("[data-an-confirm]");
    if (!nw || !cf) return;
    const r = strength(nw.value), hint = scope.querySelector("[data-an-new-hint]"), mh = scope.querySelector("[data-an-confirm-hint]");
    if (hint && hint.textContent !== r.hint) hint.textContent = r.hint;
    const mismatch = cf.value !== "" && cf.value !== nw.value;
    if (mh) mh.textContent = mismatch ? "Passwords don't match." : "";
    cf.setAttribute("aria-invalid", String(mismatch));
    const ok = (!cur || cur.value !== "") && r.ok && cf.value === nw.value;
    scope.querySelectorAll("[data-an-submit]").forEach((b) => { b.disabled = !ok; });
  }
  function checkAny(scope) {
    const fields = [...scope.querySelectorAll("[data-an-any]")];
    scope.querySelectorAll("[data-an-submit]").forEach((b) => { b.disabled = !fields.every((f) => f.value !== ""); });
  }
  function clearForm(o) {
    o.querySelectorAll("[data-an-cur],[data-an-new],[data-an-confirm],[data-an-any]").forEach((i) => {
      i.value = ""; i.type = "password"; i.removeAttribute("aria-invalid");
    });
    o.querySelectorAll("[data-an-showpw]").forEach((b) => {
      b.setAttribute("aria-label", "Show " + (b.dataset.anWhat || "password"));
      const i = b.querySelector(".mi"); if (i) i.className = "mi mi-eye";
    });
    o.querySelectorAll("[data-an-new-hint],[data-an-confirm-hint]").forEach((h) => { h.textContent = ""; });
    o.querySelectorAll("[data-an-submit]").forEach((b) => { b.disabled = true; });
  }

  const quantity = (n, noun) => `${n} ${n === 1 ? noun : noun + "s"}`;
  /** VaultViewModel.confirmPasswordImport's message, from the sample file and the choices made. */
  function importDone(fig, p) {
    const added = ["i1", "i2"].filter((k) => on(get(fig, `${p}.${k}`))).length;
    const updated = ["d1", "d2"].filter((k) => get(fig, `${p}.${k}`) === "use").length;
    const codes = on(get(fig, `${p}.i2`)) ? 1 : 0;
    NM().toast(fig, `Added ${quantity(added, "login")} and updated ${updated}. Skipped ${quantity(1, "duplicate")} and ` +
      `${quantity(2 - updated, "incoming password change")}. ` + (codes ? `Also added ${quantity(codes, "code")}. ` : "") +
      "Delete the readable export file after checking your logins.", added + updated + codes > 0 ? "ok" : "info");
  }

  document.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target.closest("button") : null, fig = figOf(t);
    if (!t || !fig) return;
    if (t.matches("[data-an-lightsw]")) {
      const p = t.dataset.toggle.replace(/\.light$/, "");
      set(fig, p + ".theme", on(get(fig, p + ".light")) ? "light" : "dark");
    }
    if (t.matches("[data-an-help]")) {
      const at = t.dataset.anHelp.indexOf("="), k = t.dataset.anHelp.slice(0, at), v = t.dataset.anHelp.slice(at + 1);
      const open = String(get(fig, k)) === v;
      set(fig, k, open ? "" : v);
      fig.querySelectorAll("[data-an-help]").forEach((b) => b.setAttribute("aria-expanded", String(!open && b === t)));
    }
    if (t.matches("[data-an-import]")) importDone(fig, t.dataset.anImport);
  });

  document.addEventListener("input", (e) => {
    const i = e.target, scope = i.closest ? i.closest("[data-overlay]") : null;
    if (!scope) return;
    if (i.matches("[data-an-cur],[data-an-new],[data-an-confirm]")) checkForm(scope);
    if (i.matches("[data-an-any]")) checkAny(scope);
  });

  document.addEventListener("mk:state", (e) => {
    const fig = e.target, key = (e.detail || {}).key;
    if (!key || busy.has(fig) || !appOf(fig)) return;
    busy.add(fig);
    try {
      checks(fig);
      if (/\.(accent|surface|theme)$/.test(key)) paint(fig);
      if (/\.t[123]$/.test(key)) trash(fig, key.slice(0, key.indexOf(".")));
    } finally { busy.delete(fig); }
  });

  document.addEventListener("mk:close", (e) => {
    const fig = e.target, name = (e.detail || {}).overlay;
    if (!appOf(fig) || !name) return;
    const o = [...fig.querySelectorAll("[data-overlay]")].find((x) => x.dataset.overlay === name);
    if (o && o.querySelector("[data-an-new],[data-an-any]")) clearForm(o);
    // A dialog opened from Android's file picker: the picker has gone, so focus goes back to the button that opened it.
    const back = [...fig.querySelectorAll("[data-an-return]")].find((b) => b.dataset.anReturn === name && b.getClientRects().length);
    const a = document.activeElement;
    if (back && (!a || a === document.body || !a.getClientRects().length || !fig.contains(a))) back.focus({ preventScroll: true });
  });

  document.addEventListener("mk:reset", (e) => refresh(e.target));

  const all = () => document.querySelectorAll("figure.mk").forEach(refresh);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", all); else all();
  new MutationObserver(all).observe(html, { attributes: true, attributeFilter: ["data-theme"] });
  if (mq) { if (mq.addEventListener) mq.addEventListener("change", all); else if (mq.addListener) mq.addListener(all); }
})();
