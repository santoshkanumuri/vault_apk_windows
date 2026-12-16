/* Features pages as one screen. Each page's topics (its .fp-section elements) become a row of tabs, and the
   examples in a topic (its .fp-demo elements) a second row, so one example shows at a time under the buttons.
   The address follows the example (#passwords), so a link opens it. Without JavaScript the page stays one
   long page with its own "On this page" list. Nothing is stored or sent. */
(() => {
  "use strict";
  const doc = document;
  const fp = doc.querySelector(".fp");
  if (!fp || !fp.querySelector(":scope > .fp-toc")) return;
  const sections = [...fp.querySelectorAll(":scope > .fp-section")];
  if (sections.length < 2) return;

  const text = (n) => (n ? n.textContent.replace(/\s+/g, " ").trim() : "");
  const tocLabel = new Map();
  fp.querySelectorAll(":scope > .fp-toc a[href^='#']").forEach((a) => tocLabel.set(a.getAttribute("href").slice(1), text(a)));

  let n = 0;
  const topics = sections.map((sec) => {
    if (!sec.id) sec.id = "fp-topic-" + ++n;
    const demos = [...sec.querySelectorAll(":scope > .fp-demo")].map((d, i) => {
      const made = !d.id;
      if (made) d.id = sec.id + "-example-" + (i + 1);
      return { el: d, made, label: text(d.querySelector(".fp-demo__intro h3, h3")) || "Example " + (i + 1) };
    });
    return { sec, label: tocLabel.get(sec.id) || text(sec.querySelector("h2")), demos };
  });
  /** Every stop in page order: a topic with no examples is one stop, a topic with examples one stop per example. */
  const stops = [];
  topics.forEach((t) => (t.demos.length ? t.demos.map((d) => ({ t, d })) : [{ t, d: null }]).forEach((s) => stops.push(s)));

  /* The two rows of buttons, after the app and page links (or after the heading) */
  const box = doc.createElement("div");
  box.className = "fp-tabs";
  const topicRow = row("fp-tabs-topic", "Topic");
  const exampleRow = row("fp-tabs-example", "Try", "fp-bar--sub");
  box.append(topicRow.wrap, exampleRow.wrap);
  const nav = fp.querySelector(":scope > .fp-nav");
  (nav || fp.querySelector(":scope > .fp-head")).after(box);

  topics.forEach((t) => {
    const b = tab(t.label, t.sec.id, "fp-tab-" + t.sec.id);
    b.addEventListener("click", () => show(t, t.demos[0] || null, { focusTab: false }));
    t.tab = b;
    topicRow.list.append(b);
    t.sec.setAttribute("role", "tabpanel");
  });

  const pager = doc.createElement("div");
  pager.className = "fp-pager";
  const prev = pagerButton("fp-pager__prev");
  const next = pagerButton("fp-pager__next");
  pager.append(prev, next);
  sections[sections.length - 1].after(pager);

  // Links to the app's pages before and after this one, for the first and last stop.
  const parts = nav ? [...nav.querySelectorAll(".fp-nav__parts a")] : [];
  const here = parts.findIndex((a) => a.getAttribute("aria-current") === "page");
  const prevPage = here > 0 ? parts[here - 1] : null;
  const nextPage = here >= 0 && here < parts.length - 1 ? parts[here + 1] : null;

  fp.classList.add("is-tabbed");
  let current = null;

  function row(id, label, extra) {
    const wrap = doc.createElement("div");
    wrap.className = "fp-tabs__row";
    const name = doc.createElement("span");
    name.className = "fp-tabs__label";
    name.id = id + "-label";
    name.textContent = label;
    const list = doc.createElement("div");
    list.className = extra ? "fp-bar " + extra : "fp-bar";
    list.id = id;
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-labelledby", name.id);
    list.addEventListener("keydown", keys);
    wrap.append(name, list);
    return { wrap, list };
  }
  function tab(label, controls, id) {
    const b = doc.createElement("button");
    b.type = "button";
    b.id = id;
    b.textContent = label;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-controls", controls);
    b.setAttribute("aria-selected", "false");
    b.tabIndex = -1;
    return b;
  }
  function pagerButton(cls) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = "btn btn--ghost btn--sm " + cls;
    return b;
  }

  /** Arrow keys, Home and End move along a row and open what they land on. */
  function keys(e) {
    const tabs = [...e.currentTarget.querySelectorAll("[role=tab]")];
    const i = tabs.indexOf(doc.activeElement);
    if (i < 0) return;
    let j = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    tabs[j].click();
    tabs[j].focus();
  }

  /** Keeps a button in view inside its own row, without scrolling the page. */
  function reveal(b) {
    const list = b.parentElement;
    if (list.scrollWidth <= list.clientWidth) return;
    const left = b.offsetLeft, right = left + b.offsetWidth; // the row is the button's offsetParent (position: relative)
    if (left < list.scrollLeft) list.scrollLeft = left - 16;
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth + 16;
  }

  function show(t, d, opts) {
    const o = opts || {};
    topics.forEach((x) => {
      const on = x === t;
      x.sec.hidden = !on;
      x.tab.setAttribute("aria-selected", String(on));
      x.tab.tabIndex = on ? 0 : -1;
    });
    t.demos.forEach((x) => { x.el.hidden = x !== d; });
    if (!current || current.t !== t) {
      exampleRow.list.replaceChildren(...t.demos.map((x) => {
        const b = tab(x.label, x.el.id, "fp-tab-" + x.el.id);
        b.addEventListener("click", () => show(t, x, { focusTab: false }));
        x.el.setAttribute("role", "tabpanel");
        x.el.setAttribute("aria-labelledby", b.id);
        x.tab = b;
        return b;
      }));
      exampleRow.wrap.hidden = t.demos.length < 2;
    }
    t.demos.forEach((x) => {
      const on = x === d;
      x.tab.setAttribute("aria-selected", String(on));
      x.tab.tabIndex = on ? 0 : -1;
    });
    current = { t, d };
    reveal(t.tab);
    if (d) reveal(d.tab);

    const i = stops.findIndex((s) => s.t === t && s.d === d);
    label(prev, "Previous", stops[i - 1], prevPage);
    label(next, "Next", stops[i + 1], nextPage);

    if (o.hash !== false) {
      const id = d && !d.made && t.demos.length > 1 ? d.el.id : t.sec.id;
      // Some browsers refuse this for a page opened from a file; the tabs still work.
      try { if (location.hash.slice(1) !== id) history.replaceState(history.state, "", "#" + id); } catch (e) { /* ignore */ }
    }
    if (o.scroll) box.scrollIntoView({ block: "start" });
    if (o.focusTab) ((d && t.demos.length > 1) ? d.tab : t.tab).focus({ preventScroll: true });
  }

  /** The Previous and Next buttons: the stop before or after, or the app's page before or after this one. */
  function label(b, word, stop, page) {
    b.hidden = !stop && !page;
    b.onclick = null;
    if (stop) {
      b.textContent = word + ": " + (stop.d && stop.t.demos.length > 1 ? stop.d.label : stop.t.label);
      b.onclick = () => show(stop.t, stop.d, { scroll: true, focusTab: true });
    } else if (page) {
      b.textContent = word + " page: " + text(page);
      b.onclick = () => { location.href = page.href; };
    }
  }

  /** Opens the topic or example an address points to (a topic, an example or anything inside one). */
  function fromHash(scroll) {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id ? doc.getElementById(id) : null;
    const t = target && topics.find((x) => x.sec === target || x.sec.contains(target));
    if (!t) return false;
    const d = t.demos.find((x) => x.el === target || x.el.contains(target)) || t.demos[0] || null;
    show(t, d, { hash: false, scroll });
    if (scroll && target !== t.sec && !(d && target === d.el)) target.scrollIntoView({ block: "start" });
    return true;
  }

  if (!fromHash(true)) show(topics[0], topics[0].demos[0] || null, { hash: false });
  window.addEventListener("hashchange", () => fromHash(true));
})();
