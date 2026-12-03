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
})();
