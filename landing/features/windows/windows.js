/* Nuvori for Windows features pages: what the shared mock engine (../mock.js) can't declare.
   Nothing runs before a press or a keystroke, nothing is stored, and nothing is sent anywhere.
   Start over replaces a mock's markup, so every handler looks elements up when it runs. */
(function () {
  "use strict";
  var M = window.NuvoriMock;
  if (!M) return;
  function mockOf(node) { return node && node.closest ? node.closest("[data-mk]") : null; }

  /* The login editor's strength bar: the app's own estimate (src/lib/strength.ts). */
  var COMMON = ["password", "123456", "qwerty", "letmein", "welcome", "admin", "iloveyou", "monkey", "dragon", "abc123", "nuvori"];
  var LABELS = ["Weak", "Fair", "Good", "Strong", "Very strong"];
  function strength(pw) {
    if (!pw) return -1;
    var pool = 0, lower = pw.toLowerCase();
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^A-Za-z0-9]/.test(pw)) pool += 33;
    var unique = new Set(pw).size;
    var bits = Math.log2(Math.max(pool, 1)) * pw.length * Math.min(1, unique / Math.max(4, pw.length * 0.6));
    if (COMMON.some(function (w) { return lower.indexOf(w) >= 0; })) bits -= 25;
    if (/(.)\1{2,}/.test(pw)) bits -= 10;
    if (/^(?:[a-z]+|\d+)$/i.test(pw)) bits -= 8;
    return bits < 35 ? 0 : bits < 50 ? 1 : bits < 65 ? 2 : bits < 85 ? 3 : 4;
  }
  function showStrength(input) {
    var mock = mockOf(input), key = input.getAttribute("data-strength");
    var score = strength(input.value);
    M.set(mock, key, score < 0 ? "" : LABELS[score]);
    var meter = mock.querySelector('[data-meter="' + key + '"] span');
    if (meter) {
      meter.style.setProperty("--w", score < 0 ? "0%" : ((score + 1) * 20) + "%");
      meter.style.setProperty("--c", score < 2 ? "var(--mk-err)" : score < 3 ? "var(--mk-warn)" : "var(--mk-primary)");
    }
  }

  /* "Nuvori will offer this login on <host>": only an https address with a host. */
  function hostOf(text) {
    try { var u = new URL(text.trim()); return u.protocol === "https:" && u.hostname.indexOf(".") > 0 ? u.hostname : ""; } catch (e) { return ""; }
  }

  document.addEventListener("input", function (e) {
    var t = e.target;
    if (!(t instanceof Element) || !mockOf(t)) return;
    if (t.hasAttribute("data-strength")) showStrength(t);
    if (t.hasAttribute("data-host")) M.set(mockOf(t), t.getAttribute("data-host"), hostOf(t.value));
  });

  /* Caps Lock is on, under a password field. */
  function caps(e) {
    var t = e.target;
    if (!(t instanceof Element) || !t.hasAttribute("data-caps") || typeof e.getModifierState !== "function") return;
    M.set(mockOf(t), t.getAttribute("data-caps"), e.getModifierState("CapsLock"));
  }
  document.addEventListener("keydown", caps);
  document.addEventListener("keyup", caps);

  /* Sorting a list: Recent first, Name A–Z, Favorites first. */
  document.addEventListener("mk:state", function (e) {
    var key = e.detail.key, value = e.detail.value;
    if (!/sort$/.test(key)) return;
    var list = e.target.querySelector("[data-sort-recent]");
    list = list && list.parentElement;
    if (!list) return;
    var rows = Array.prototype.slice.call(list.children);
    rows.sort(function (a, b) {
      var ra = +a.getAttribute("data-sort-recent"), rb = +b.getAttribute("data-sort-recent");
      if (value === "name") return a.getAttribute("data-sort-name").localeCompare(b.getAttribute("data-sort-name"));
      if (value === "fav") return (+a.getAttribute("data-sort-fav") - +b.getAttribute("data-sort-fav")) || ra - rb;
      return ra - rb;
    });
    rows.forEach(function (r) { list.appendChild(r); });
  });

  /* Folder picker: shows one folder's items (the kit's chip filter works only inside a chip group). */
  document.addEventListener("mk:state", function (e) {
    if (!/folder$/.test(e.detail.key)) return;
    var kind = String(e.detail.value).toLowerCase(), all = kind === "all folders";
    var input = null;
    e.target.querySelectorAll("[data-kind]").forEach(function (item) {
      item.mkOutFilter = !(all || item.getAttribute("data-kind") === kind);
      var screen = item.closest("[data-screen]");
      input = input || (screen && screen.querySelector("[data-search]"));
    });
    if (input) input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  document.addEventListener("mk:start", function (e) {
    e.target.querySelectorAll("[data-strength]").forEach(showStrength);
  });

  /* Rich note editor: the toolbar of the app's note editor, with the browser's own editing. */
  var saved = null;
  document.addEventListener("selectionchange", function () {
    var sel = document.getSelection();
    if (!sel || !sel.rangeCount) return;
    var node = sel.anchorNode, el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (el && el.closest(".w-rn__doc")) saved = sel.getRangeAt(0).cloneRange();
  });
  function docOf(node) { var rn = node.closest(".w-rn"); return rn && rn.querySelector(".w-rn__doc"); }
  function color(doc, name) { return getComputedStyle(doc).getPropertyValue("--rn-" + name).trim(); }
  function runNote(doc, cmd) {
    doc.focus();
    if (saved && doc.contains(saved.startContainer)) { var sel = document.getSelection(); sel.removeAllRanges(); sel.addRange(saved); }
    var exec = function (c, v) { try { document.execCommand(c, false, v); } catch (err) { /* not supported */ } };
    var parts = cmd.split(":");
    if (parts[0] === "block") exec("formatBlock", parts[1]);
    else if (parts[0] === "fg") exec("foreColor", color(doc, parts[1]));
    else if (parts[0] === "bg") { exec("styleWithCSS", true); exec("hiliteColor", color(doc, "bg-" + parts[1])); exec("styleWithCSS", false); }
    else if (cmd === "code") { var s = document.getSelection().toString() || "code"; exec("insertHTML", "<code>" + s.replace(/[&<>]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]; }) + "</code>&#8203;"); }
    else if (cmd === "checklist") exec("insertHTML", '<ul class="w-checklist"><li><label><input type="checkbox"> New item</label></li></ul>');
    else if (cmd === "table") exec("insertHTML", "<table><tr><th>Header</th><th>Header</th></tr><tr><td>Cell</td><td>Cell</td></tr></table><p><br></p>");
    else exec(cmd);
  }
  document.addEventListener("mousedown", function (e) {
    var b = e.target instanceof Element && e.target.closest(".w-rn__bar [data-rn]");
    if (b) e.preventDefault(); // keep the selection in the note
  });
  document.addEventListener("click", function (e) {
    var t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    var rn = t.closest("[data-rn]");
    if (rn) { var doc = docOf(rn); if (doc) runNote(doc, rn.getAttribute("data-rn")); return; }

    /* The generator's Use password: puts the generated password in the editor's field. */
    var use = t.closest("[data-use-generated]");
    if (use) {
      var ids = use.getAttribute("data-use-generated").split(":"), mock = mockOf(use);
      var from = mock.querySelector('[data-field="' + ids[0] + '"]'), to = mock.querySelector('[data-field="' + ids[1] + '"]');
      if (from && to) { to.value = from.textContent; to.dispatchEvent(new Event("input", { bubbles: true })); }
    }
    /* Discard changes: back to where the example started. */
    if (t.closest("[data-reset-mock]")) { var m = mockOf(t); setTimeout(function () { M.reset(m); }, 0); }
    /* Delete from a list: the row goes (Start over brings it back). */
    var del = t.closest("[data-delete-row]");
    if (del) {
      var mk = mockOf(del), k = M.get(mk, del.getAttribute("data-delete-row"));
      var row = mk.querySelector('[data-row="' + k + '"]');
      if (row) row.remove();
    }
  });
  var KEYS = { "X": "strikeThrough", "*": "insertUnorderedList", "8": "insertUnorderedList", "&": "insertOrderedList", "7": "insertOrderedList", "(": "checklist", "9": "checklist" };
  document.addEventListener("keydown", function (e) {
    var t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    var doc = t.closest(".w-rn__doc");
    if (doc && (e.ctrlKey || e.metaKey)) {
      var k = e.key.length === 1 ? e.key.toUpperCase() : e.key, cmd = null;
      if (e.altKey && /^[0-3]$/.test(e.key)) cmd = "block:" + ["p", "h1", "h2", "h3"][+e.key];
      else if (e.shiftKey && KEYS[k]) cmd = KEYS[k];
      else if (!e.shiftKey && k === "E") cmd = "code";
      else if (!e.shiftKey && k === "\\") cmd = "removeFormat";
      if (cmd) { e.preventDefault(); runNote(doc, cmd); }
      return;
    }
    /* Quick search: arrows move through the results, Ctrl+Enter copies the result's secret. */
    var pal = t.closest(".w-palette");
    if (!pal) return;
    var rows = Array.prototype.slice.call(pal.querySelectorAll(".mk-row__main")).filter(function (r) { return r.offsetParent !== null; });
    var i = rows.indexOf(t.closest(".mk-row__main"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      var next = e.key === "ArrowDown" ? (i < 0 ? 0 : Math.min(i + 1, rows.length - 1)) : (i <= 0 ? -1 : i - 1);
      if (next < 0) pal.querySelector("input[type=search]").focus(); else if (rows[next]) rows[next].focus();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      var row = i >= 0 ? rows[i] : rows[0];
      var copy = row && row.parentElement.querySelector("[data-copy]");
      if (copy) { e.preventDefault(); copy.click(); }
    }
  });
  /* ---------- Cards and vault care ---------- */
  function on(v) { return v !== undefined && v !== null && v !== false && v !== "" && v !== "0"; }

  /* Lists that follow the state. data-moves="key>list key>list" with data-home="list": the row sits
     in the first list whose key is on. data-count-of="selector": how many of those rows show
     (data-count-any: how many there are), written with data-count-one or data-count-many ({n});
     data-count-hide0 hides it at none. data-some-of and data-none-of show an element while some,
     or none, of those rows show. A row shows when it has no hidden attribute of its own. */
  function shown(scope, sel, any) {
    return Array.prototype.filter.call(scope.querySelectorAll(sel), function (el) { return any || !el.hidden; }).length;
  }
  function refresh(mock) {
    mock.querySelectorAll("[data-moves]").forEach(function (row) {
      var to = row.getAttribute("data-home");
      row.getAttribute("data-moves").split(" ").some(function (rule) {
        var p = rule.split(">");
        if (on(M.get(mock, p[0]))) { to = p[1]; return true; }
        return false;
      });
      var list = mock.querySelector('[data-list="' + to + '"]');
      if (list && row.parentElement !== list) list.appendChild(row);
    });
    /* Sign-ins: the provider chips and the account picker together. */
    mock.querySelectorAll("[data-pf]").forEach(function (bar) {
      var keys = bar.getAttribute("data-pf").split(" "), prov = M.get(mock, keys[0]) || "", acct = M.get(mock, keys[1]) || "";
      (bar.closest("[data-screen]") || mock).querySelectorAll("[data-kind][data-acct-key]").forEach(function (row) {
        var a = M.get(mock, row.getAttribute("data-acct-key")) || "";
        row.mkOutFilter = !((!prov || row.getAttribute("data-kind") === prov) && (!acct || (acct === "none" ? !a : a === acct)));
      });
    });
    mock.querySelectorAll("[data-search]").forEach(function (input) { input.dispatchEvent(new Event("input", { bubbles: true })); });
    counts(mock);
  }
  function counts(mock) {
    mock.querySelectorAll("[data-count-of]").forEach(function (el) {
      var n = shown(mock, el.getAttribute("data-count-of"), el.hasAttribute("data-count-any"));
      var text = (n === 1 && el.getAttribute("data-count-one")) || el.getAttribute("data-count-many");
      el.textContent = text ? text.replace("{n}", n) : String(n);
      if (el.hasAttribute("data-count-hide0")) el.hidden = n === 0;
    });
    mock.querySelectorAll("[data-some-of]").forEach(function (el) { el.hidden = shown(mock, el.getAttribute("data-some-of")) === 0; });
    mock.querySelectorAll("[data-none-of]").forEach(function (el) { el.hidden = shown(mock, el.getAttribute("data-none-of")) > 0; });
    mock.querySelectorAll("[data-sites-count]").forEach(function (el) {
      var scope = el.closest("[data-screen]") || mock, sites = shown(scope, "[data-item-group]"), methods = shown(scope, ".w-method");
      el.hidden = sites === 0;
      el.textContent = sites + (sites === 1 ? " site · " : " sites · ") + methods + (methods === 1 ? " sign-in method" : " sign-in methods");
    });
  }
  /* Typing in a search box hides rows, so the counts follow it. */
  document.addEventListener("input", function (e) {
    var t = e.target instanceof Element ? e.target : null, mock = t && t.matches("[data-search]") && mockOf(t);
    if (mock && mock.querySelector("[data-count-of],[data-some-of],[data-none-of],[data-sites-count]")) counts(mock);
  });
  /* After the engine has applied a change: a press can set several keys before it redraws. */
  document.addEventListener("mk:state", function (e) {
    var mock = e.target;
    if (mock.mkPending || !mock.querySelector("[data-moves],[data-count-of],[data-some-of],[data-none-of],[data-pf],[data-sites-count]")) return;
    mock.mkPending = true;
    Promise.resolve().then(function () { mock.mkPending = false; refresh(mock); });
  });

  /* "Hides in 30 s": data-countdown="key" counts down once a press turns the key on, then turns it off. */
  document.addEventListener("mk:state", function (e) {
    var mock = e.target, key = e.detail.key;
    if (!on(e.detail.value)) return;
    mock.querySelectorAll("[data-countdown]").forEach(function (el) {
      if (el.getAttribute("data-countdown") !== key) return;
      var n = +el.getAttribute("data-countdown-from") || 30, text = el.getAttribute("data-countdown-text");
      var paint = function () { if (text) el.textContent = text.replace("{n}", n); };
      clearInterval(el.mkTimer);
      paint();
      el.mkTimer = setInterval(function () {
        if (!el.isConnected || !on(M.get(mock, key))) { clearInterval(el.mkTimer); return; }
        n -= 1;
        if (n > 0) { paint(); return; }
        clearInterval(el.mkTimer);
        M.set(mock, key, false);
      }, 1000);
    });
  });

  /* Card rules, as the app's src/lib/cardRules.ts and src/lib/cardColors.ts. */
  function digitsOf(s) { return String(s == null ? "" : s).replace(/\D/g, ""); }
  function luhn(d) {
    var sum = 0, dbl = false;
    for (var i = d.length - 1; i >= 0; i--) { var x = +d[i]; if (dbl) { x *= 2; if (x > 9) x -= 9; } sum += x; dbl = !dbl; }
    return d.length > 0 && sum % 10 === 0;
  }
  function detect(d) {
    if (!d) return "";
    var first = function (n) { return d.length >= n ? +d.slice(0, n) : -1; };
    var two = first(2), three = first(3), four = first(4), six = first(6);
    if (d[0] === "4") return "Visa";
    if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) return "Mastercard";
    if (two === 34 || two === 37) return "American Express";
    if (two === 60) return four === -1 ? "" : four === 6011 ? "Discover" : "RuPay";
    if (two === 65) return six === -1 ? "" : six >= 652150 && six <= 653149 ? "RuPay" : "Discover";
    if (three === 508 || two === 81 || two === 82) return "RuPay";
    if ((three >= 644 && three <= 649) || (six >= 622126 && six <= 622925)) return "Discover";
    if (four >= 3528 && four <= 3589) return "JCB";
    if (two === 62) return "UnionPay";
    if ((three >= 300 && three <= 305) || two === 36 || two === 38 || two === 39) return "Diners Club";
    return "";
  }
  var NET = { visa: "visa", mastercard: "mastercard", americanexpress: "amex", amex: "amex", rupay: "rupay", discover: "discover", jcb: "jcb", unionpay: "unionpay", chinaunionpay: "unionpay", dinersclub: "diners", diners: "diners" };
  var NET_WORD = { visa: "Visa", mastercard: "Mastercard", amex: "Amex", rupay: "RuPay", discover: "Discover", jcb: "JCB", unionpay: "UnionPay", diners: "Diners" };
  function netKey(name) { return NET[String(name || "").toLowerCase().replace(/[\s-]/g, "")] || "other"; }
  function netWord(name) { var k = netKey(name); return k === "other" ? String(name || "").trim() : NET_WORD[k]; }
  function grouped(d, amex) {
    var sizes = amex ? [4, 6, 5] : [], out = [], at = 0, i;
    for (i = 0; !amex && i < Math.ceil(d.length / 4); i++) sizes.push(4);
    sizes.forEach(function (n) { if (at < d.length) { out.push(d.slice(at, at + n)); at += n; } });
    if (at < d.length) out.push(d.slice(at));
    return out.join(" ");
  }
  function masked(d) {
    if (d.length < 4) return { dots: "•••• •••• •••• ", last: (d + "••••").slice(0, 4) };
    var g = grouped(new Array(d.length - 3).join("•") + d.slice(-4), d.length === 15);
    return { dots: g.slice(0, -4), last: g.slice(-4) };
  }
  function typeExpiry(v) {
    var d = ((/^\s*\d\s*[/\-. ]/.test(v) ? "0" : "") + digitsOf(v)).slice(0, 4);
    return d.length > 2 ? d.slice(0, 2) + "/" + d.slice(2) : d;
  }
  function parseExpiry(v) {
    var s = String(v).trim(), m = /^(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})$/.exec(s), month, year;
    if (m) { month = +m[1]; year = +m[2]; } else if (/^\d{4}$/.test(s)) { month = +s.slice(0, 2); year = +s.slice(2); } else return null;
    if (year < 100) year += 2000;
    return { month: month, year: year, valid: month >= 1 && month <= 12 };
  }
  function expiryEnd(x) { return new Date(x.year, x.month, 1).getTime() - 1; }
  function inkFor(hex) {
    var n = parseInt(String(hex).slice(1), 16) || 0;
    var lin = function (c) { var v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    var l = 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255);
    return { ink: (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? "#000000" : "#FFFFFF", outline: l > 0.9 || l < 0.03 };
  }

  /* Add card: the preview, the network as you type, and checks that warn but never block. */
  function addCard(form, saving) {
    var mock = mockOf(form), get = function (n) { return form.querySelector('[data-ac="' + n + '"]'); };
    var set = function (k, v) { M.set(mock, k, v); };
    var num = get("number"), exp = get("exp"), code = get("code");
    var d = digitsOf(num.value).slice(0, 19), detected = detect(d);
    var caret = num.selectionStart == null ? num.value.length : num.selectionStart;
    var before = digitsOf(num.value.slice(0, caret)).length, value = grouped(d, detected === "American Express");
    if (num.value !== value) {
      num.value = value;
      if (document.activeElement === num) {
        var pos = 0;
        for (var seen = 0; pos < value.length && seen < before; pos++) if (/\d/.test(value[pos])) seen++;
        num.setSelectionRange(pos, pos);
      }
    }
    var e = typeExpiry(exp.value);
    if (exp.value !== e) exp.value = e;
    var c = digitsOf(code.value).slice(0, 4);
    if (code.value !== c) code.value = c;
    var typed = get("net").value, network = typed.trim() ? typed : detected, len = netKey(network) === "amex" ? 4 : 3;
    var parsed = parseExpiry(e), month = e.length >= 2 ? +e.slice(0, 2) : null, today = new Date();
    var past = Boolean(parsed && parsed.valid && expiryEnd(parsed) < today.getTime());
    var thisMonth = Boolean(parsed && parsed.valid && !past && parsed.year === today.getFullYear() && parsed.month === today.getMonth() + 1);
    var tried = form.mkAttempted;
    var errors = {
      caerrname: tried && !get("name").value.trim() ? "Add a name." : "",
      caerrnum: tried && d.length < 12 ? "Enter the full card number." : "",
      caerrexp: month !== null && (month < 1 || month > 12) ? "Month must be 01 to 12." : tried && e !== "" && !(parsed && parsed.valid) ? "Enter the expiry as MM/YY." : ""
    };
    var luhnBad = d.length >= 12 && !luhn(d), mask = masked(d);
    set("catitle", get("name").value.trim() || "New card");
    set("cakind", get("kind").value);
    set("cadots", mask.dots);
    set("calast", mask.last);
    set("caholder", get("holder").value.trim() || " ");
    set("caexp", e || "--/--");
    set("canetface", netWord(network));
    set("catag", Boolean(detected));
    set("catagtext", netWord(detected) + " detected");
    set("cahint2", !detected && d.length >= 2);
    set("caluhn", luhnBad);
    set("canethint", typed.trim() ? "You typed this. Clear it to use the detected network." : detected ? "Filled in from the number until you change it." : "");
    set("cacodehint", c && c.length !== len ? (netWord(network) || "This card's") + " codes have " + len + " digits." : len === 4 ? "4 digits, printed on the front." : "3 digits, on the back.");
    set("caexpnote", past ? "This date has passed. Save it only to keep an old card on record." : thisMonth ? "Expires at the end of this month." : "");
    Object.keys(errors).forEach(function (k) { set(k, errors[k]); });
    get("name").setAttribute("aria-invalid", String(Boolean(errors.caerrname)));
    num.setAttribute("aria-invalid", String(Boolean(errors.caerrnum)));
    exp.setAttribute("aria-invalid", String(Boolean(errors.caerrexp)));
    var face = form.querySelector("[data-preview]"), key = netKey(network);
    if (face) face.setAttribute("data-net", key === "other" ? "" : key);
    var hasErrors = Boolean(errors.caerrname || errors.caerrnum || errors.caerrexp);
    var warnings = [luhnBad ? "number" : "", past ? "expiry" : ""].filter(Boolean), warnKey = warnings.join();
    set("cawarntitle", warnings.length === 1 ? "One detail looks off" : "Two details look off");
    set("cawarnbody", warnings.length === 1 ? "Fix it, or select Save card again to keep it as typed." : "Fix them, or select Save card again to keep them as typed.");
    if (saving && !hasErrors && warnings.length && form.mkAcked !== warnKey) { form.mkAcked = warnKey; saving = false; }
    else if (saving && !hasErrors) { form.mkAcked = undefined; M.toast(mock, "Card saved"); }
    set("cachk", Boolean(tried && hasErrors));
    set("cawarn", !hasErrors && warnings.length > 0 && form.mkAcked === warnKey);
    if (saving && hasErrors) { var bad = form.querySelector('[aria-invalid="true"]'); if (bad) bad.focus(); }
  }
  document.addEventListener("mk:state", function (e) {
    if (e.detail.key !== "cacolor") return;
    var mock = e.target, face = mock.querySelector("[data-preview]"), hex = String(e.detail.value), c = inkFor(hex);
    if (!face) return;
    face.style.setProperty("--mk-card", hex);
    face.style.setProperty("--mk-card-ink", c.ink);
    face.classList.toggle("is-outlined", c.outline);
    mock.querySelectorAll(".w-netswatch").forEach(function (s) { s.style.background = hex; });
  });
  function cardInput(e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    var form = t.closest("[data-addcard]");
    if (form && t.hasAttribute("data-ac")) { addCard(form, false); return; }
    if (t.hasAttribute("data-expiry")) {
      var v = typeExpiry(t.value);
      if (t.value !== v) t.value = v;
      M.set(mockOf(t), t.getAttribute("data-expiry"), "");
      t.setAttribute("aria-invalid", "false");
    }
    if (t.hasAttribute("data-digits")) {
      var dg = digitsOf(t.value).slice(0, +t.getAttribute("data-digits"));
      if (t.value !== dg) t.value = dg;
    }
  }
  document.addEventListener("input", cardInput);
  document.addEventListener("change", function (e) { if (e.target instanceof HTMLSelectElement) cardInput(e); });

  document.addEventListener("click", function (e) {
    var t = e.target instanceof Element ? e.target : null;
    if (!t || !mockOf(t)) return;
    var mock = mockOf(t);
    /* Got the new card?: the new expiry, checked as the app checks it. */
    var renew = t.closest("[data-renew]");
    if (renew) {
      var p = renew.getAttribute("data-renew"), box = renew.closest("[data-renew-form]"), input = box && box.querySelector("[data-expiry]");
      if (!input) return;
      var parsed = parseExpiry(typeExpiry(input.value));
      var problem = !(parsed && parsed.valid) ? "Enter the new expiry as MM/YY." : expiryEnd(parsed) < Date.now() ? "That date has passed. Check the new card." : "";
      M.set(mock, p + "renewerr", problem);
      input.setAttribute("aria-invalid", String(Boolean(problem)));
      if (problem) { input.focus(); return; }
      M.set(mock, p + "newexp", ("0" + parsed.month).slice(-2) + "/" + String(parsed.year).slice(-2));
      M.set(mock, p + "kept", false);
      M.set(mock, p + "renewed", true);
      M.set(mock, p + "fixed", true);
      M.toast(mock, "Card updated. It's back in In use.");
      return;
    }
    var save = t.closest("[data-ac-save]");
    if (save) { var form = save.closest("[data-addcard]"); form.mkAttempted = true; addCard(form, true); return; }
    /* Edit account: the field starts from the saved account; Save puts it back. */
    var cs = t.closest("[data-copy-state]");
    if (cs) { var pair = cs.getAttribute("data-copy-state").split(":"); M.set(mock, pair[1], M.get(mock, pair[0]) || ""); }
    /* Forget, Delete: the row goes (Start over brings it back). */
    var rr = t.closest("[data-remove-row]");
    if (rr) {
      mock.querySelectorAll('[data-row="' + rr.getAttribute("data-remove-row") + '"]').forEach(function (row) { row.remove(); });
      refresh(mock);
    }
    var ft = t.closest("[data-focus-to]");
    if (ft) { var to = mock.querySelector(ft.getAttribute("data-focus-to")); if (to) to.focus(); }
  });

  /* Ctrl+S saves a new card; on a card's details, Ctrl+C copies the number and Ctrl+Shift+C the code. */
  document.addEventListener("keydown", function (e) {
    var t = e.target instanceof Element ? e.target : null;
    if (!t || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    var form = t.closest("[data-addcard]");
    if (form && e.key.toLowerCase() === "s") { e.preventDefault(); var s = form.querySelector("[data-ac-save]"); if (s) s.click(); return; }
    var panel = t.closest("[data-card-keys]");
    if (!panel || e.key.toLowerCase() !== "c" || t.matches("input, textarea, select")) return;
    var sel = document.getSelection();
    if (sel && !sel.isCollapsed) return;
    var btn = Array.prototype.filter.call(panel.querySelectorAll(e.shiftKey ? "[data-key-copy-code]" : "[data-key-copy-number]"), function (b) { return b.offsetParent !== null; })[0];
    if (btn) { e.preventDefault(); btn.click(); }
  });

  /* ---------- Settings and other apps ---------- */
  /* The engine's own test, for data-enable-when (several expressions, all must hold). */
  function holds(mock, expr) {
    var e = expr.trim(), ne = e.indexOf("!="), eq = e.indexOf("=");
    if (e.charAt(0) === "!") return !on(M.get(mock, e.slice(1)));
    if (ne > 0) return String(M.get(mock, e.slice(0, ne))) !== e.slice(ne + 2);
    if (eq > 0) return String(M.get(mock, e.slice(0, eq))) === e.slice(eq + 1);
    return on(M.get(mock, e));
  }
  /* Appearance: each swatch carries its colors in data-pal; the picker and its preview take the chosen ones. */
  var PAL = { aacc: ["--acc-l", "--onacc-l", "--acc-d", "--onacc-d"],
    asurf: ["--bg-l", "--card-l", "--line-l", "--text-l", "--muted-l", "--bg-d", "--card-d", "--line-d", "--text-d", "--muted-d"] };
  function paint(mock) {
    mock.querySelectorAll("[data-appearance]").forEach(function (box) {
      Object.keys(PAL).forEach(function (key) {
        var b = mock.querySelector('[data-set="' + key + "=" + M.get(mock, key) + '"][data-pal]');
        if (!b) return;
        b.getAttribute("data-pal").split(" ").forEach(function (v, i) { box.style.setProperty(PAL[key][i], v); });
      });
    });
    mock.querySelectorAll("[data-appearance-reset]").forEach(function (b) { b.hidden = M.get(mock, "aacc") === "green" && M.get(mock, "asurf") === "sage"; });
  }
  document.addEventListener("mk:state", function (e) {
    var mock = e.target, key = e.detail.key;
    if (key === "aacc" || key === "asurf") paint(mock);
    /* A toast that names the current value: data-toast-on-tpl="Quick search: {sqsk}". */
    mock.querySelectorAll("[data-toast-on-tpl]").forEach(function (el) {
      el.setAttribute("data-toast-on", el.getAttribute("data-toast-on-tpl").replace(/\{(\w+)\}/g, function (_, k) { return M.get(mock, k); }));
    });
    mock.querySelectorAll("[data-enable-when]").forEach(function (el) {
      el.disabled = !el.getAttribute("data-enable-when").split(" ").every(function (x) { return holds(mock, x); });
    });
    mock.querySelectorAll("select[data-select]").forEach(function (sel) { sel.value = String(M.get(mock, sel.getAttribute("data-select"))); });
  });
  /* Selects: a toast for the new value (data-change-toast, with {v}, and data-change-toast-0 for off), and
     data-select with data-confirm: that one value asks first, through the hidden button data-confirm-for opens. */
  document.addEventListener("change", function (e) {
    var t = e.target instanceof Element ? e.target : null, mock = t && mockOf(t);
    if (!mock || !t.matches("select")) return;
    var key = t.getAttribute("data-select");
    if (key) {
      var before = String(M.get(mock, key));
      if (t.value === t.getAttribute("data-confirm") && before !== t.value) {
        t.value = before;
        var opener = mock.querySelector('[data-confirm-for="' + key + '"]');
        if (opener) opener.click();
        return;
      }
      M.set(mock, key, t.value);
    }
    var tpl = t.getAttribute("data-change-toast");
    if (tpl) M.toast(mock, (t.value === "0" && t.getAttribute("data-change-toast-0")) || tpl.replace("{v}", t.value));
  });
  /* Change master password: the button waits for the current password, 12 characters and a match, as in the app. */
  document.addEventListener("input", function (e) {
    var t = e.target instanceof Element ? e.target : null, form = t && t.closest("[data-mp-form]");
    if (!form) return;
    var v = function (k) { var i = form.querySelector('[data-mp="' + k + '"]'); return i ? i.value : ""; };
    var cur = v("cur"), next = v("new"), conf = v("conf"), mismatch = conf !== "" && conf !== next && conf.length >= next.length;
    form.querySelectorAll("[data-mp-mismatch]").forEach(function (el) { el.hidden = !mismatch; });
    form.querySelectorAll("[data-mp-submit]").forEach(function (b) { b.disabled = !cur || next.length < 12 || next !== conf; });
  });
  /* Closing it, by Cancel or by changing the password, empties it again. */
  document.addEventListener("click", function (e) {
    var t = e.target instanceof Element ? e.target.closest("[data-close]") : null, form = t && t.closest("[data-mp-form]");
    if (!form) return;
    form.querySelectorAll("[data-mp]").forEach(function (i) { i.value = ""; });
    form.querySelectorAll("[data-mp-mismatch]").forEach(function (el) { el.hidden = true; });
    form.querySelectorAll("[data-mp-submit]").forEach(function (b) { b.disabled = true; });
  });
  /* Auto-type: "types" the login into the sample app, and signs in there when Press Enter after typing is on. */
  document.addEventListener("click", function (e) {
    var t = e.target instanceof Element ? e.target.closest("[data-autotype]") : null, mock = t && mockOf(t);
    if (!mock) return;
    var parts = t.getAttribute("data-autotype").split("|");
    M.set(mock, "atuser", parts[0]);
    M.set(mock, "atpw", new Array(parts[1].length + 1).join("•"));
    M.set(mock, "atsigned", on(M.get(mock, "atenter")));
  });
  document.addEventListener("keydown", function (e) {
    var t = e.target instanceof Element ? e.target : null, mock = t && mockOf(t);
    if (!mock || !(e.ctrlKey && e.shiftKey) || e.altKey || e.key.toLowerCase() !== "u") return;
    var btn = Array.prototype.filter.call(mock.querySelectorAll("[data-at-shortcut]"), function (b) { return b.offsetParent !== null || !b.closest("[hidden]"); })[0];
    if (btn) { e.preventDefault(); btn.click(); }
  });

})();
