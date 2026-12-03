#!/usr/bin/env python3
"""Checks the interactive mocks on the website's feature pages (landing/features/**/index.html).

    python scripts/check-feature-mocks.py            # every feature page
    python scripts/check-feature-mocks.py landing/features/android/index.html

Static checks only (no browser): every data- reference points at something in the same mock, every control has a
name, icons exist in mock.css, ids are unique, nothing loads from another server. Exit 1 on an error.
"""
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "landing"
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}


class Node:
    def __init__(self, tag, attrs, parent, line):
        self.tag, self.attrs, self.parent, self.line = tag, dict(attrs), parent, line
        self.children, self.text = [], []

    def classes(self):
        return (self.attrs.get("class") or "").split()

    def walk(self):
        yield self
        for c in self.children:
            yield from c.walk()

    def all_text(self):
        return "".join(self.text) + "".join(c.all_text() for c in self.children)


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", {}, None, 0)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs, self.cur, self.getpos()[0])
        self.cur.children.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(Node(tag, attrs, self.cur, self.getpos()[0]))

    def handle_endtag(self, tag):
        node = self.cur
        while node is not self.root and node.tag != tag:
            node = node.parent
        if node is not self.root:
            self.cur = node.parent

    def handle_data(self, data):
        self.cur.text.append(data)


def pairs(value):
    out = []
    for part in (value or "").split(";"):
        part = part.strip()
        if part:
            out.append(part.split("=", 1)[0].strip())
    return out


def check(path, icons):
    errors, warnings = [], []
    tree = Tree()
    tree.feed(path.read_text(encoding="utf-8"))
    nodes = list(tree.root.walk())
    where = lambda n: f"{path.relative_to(ROOT.parent)}:{n.line}"

    ids = {}
    for n in nodes:
        i = n.attrs.get("id")
        if i:
            if i in ids:
                errors.append(f"{where(n)} duplicate id {i!r} (first at line {ids[i]})")
            ids.setdefault(i, n.line)
        for attr in ("src", "srcset"):
            v = n.attrs.get(attr) or ""
            if re.match(r"(https?:)?//", v):
                errors.append(f"{where(n)} loads from another server: {v}")
        if n.tag == "link" and (n.attrs.get("rel") in ("stylesheet", "preload", "modulepreload")) and re.match(r"(https?:)?//", n.attrs.get("href") or ""):
            errors.append(f"{where(n)} loads from another server: {n.attrs.get('href')}")
        if n.tag == "img":
            for a in ("alt", "width", "height"):
                if a not in n.attrs:
                    errors.append(f"{where(n)} <img> without {a}")
        if "mi" in n.classes():
            names = [c[3:] for c in n.classes() if c.startswith("mi-") and not c.startswith("mi--")]
            for name in names:
                if name not in icons:
                    errors.append(f"{where(n)} unknown icon mi-{name}")
            if n.attrs.get("aria-hidden") != "true" and not n.attrs.get("aria-label"):
                errors.append(f"{where(n)} icon needs aria-hidden=\"true\" or role=\"img\" with aria-label")
        for label in ("aria-labelledby", "aria-describedby", "aria-controls"):
            for ref in (n.attrs.get(label) or "").split():
                if ref not in {x.attrs.get("id") for x in nodes}:
                    errors.append(f"{where(n)} {label} points at missing id {ref!r}")
        if n.tag == "label" and n.attrs.get("for") and n.attrs["for"] not in {x.attrs.get("id") for x in nodes}:
            errors.append(f"{where(n)} label for missing id {n.attrs['for']!r}")

    mocks = [n for n in nodes if "data-mk" in n.attrs]
    for mock in mocks:
        inside = list(mock.walk())
        label = mock.attrs.get("aria-label") or ""
        if not label.startswith("Interactive example of ") or "not the real" not in label:
            errors.append(f"{where(mock)} mock label should read \"Interactive example of <app>, not the real app\"")
        screens = {n.attrs["data-screen"]: n for n in inside if "data-screen" in n.attrs}
        panels = {n.attrs["data-panel"]: n for n in inside if "data-panel" in n.attrs}
        overlays = {n.attrs["data-overlay"]: n for n in inside if "data-overlay" in n.attrs}
        fields = {n.attrs["data-field"] for n in inside if "data-field" in n.attrs}
        if not any("data-reset" in n.attrs for n in inside):
            warnings.append(f"{where(mock)} mock has no Start over button (data-reset)")
        groups = {}
        for s in screens.values():
            groups.setdefault(id(s.parent), []).append(s)
        for group in groups.values():
            shown = [s for s in group if "hidden" not in s.attrs]
            if len(shown) != 1:
                errors.append(f"{where(group[0])} exactly one screen per stack should be without hidden (found {len(shown)})")
        for o in overlays.values():
            if "hidden" not in o.attrs:
                warnings.append(f"{where(o)} overlay {o.attrs['data-overlay']!r} starts open")
        for n in inside:
            a = n.attrs
            for attr in ("data-go", "data-tab"):
                if a.get(attr) and a[attr] not in screens and a[attr] not in panels:
                    errors.append(f"{where(n)} {attr}={a[attr]!r} has no matching data-screen or data-panel in this mock")
            if a.get("data-back") and a["data-back"] not in screens:
                errors.append(f"{where(n)} data-back={a['data-back']!r} has no matching data-screen")
            for attr in ("data-open", "data-close"):
                if a.get(attr) and a[attr] not in overlays:
                    errors.append(f"{where(n)} {attr}={a[attr]!r} has no matching data-overlay in this mock")
            for f in pairs(a.get("data-fill")):
                if f not in fields:
                    errors.append(f"{where(n)} data-fill names field {f!r}, which isn't in this mock")
            if "data-generate" in a and a["data-generate"] and a["data-generate"] not in fields:
                errors.append(f"{where(n)} data-generate names field {a['data-generate']!r}, which isn't in this mock")
            if "data-close" in a and not a.get("data-close") and not any("data-overlay" in p.attrs for p in ancestors(n)):
                errors.append(f"{where(n)} data-close without a name must sit inside an overlay")
            if n.tag in ("button", "a") or a.get("role") in ("button", "tab", "switch", "radio", "menuitem", "checkbox"):
                name = a.get("aria-label") or a.get("aria-labelledby") or n.all_text().strip() or a.get("title")
                if not name:
                    errors.append(f"{where(n)} control without a name")
            if n.tag == "button" and "type" not in a:
                errors.append(f"{where(n)} <button> without type")
            if n.tag == "input" and a.get("type") not in ("hidden", "submit", "button") and not (
                    a.get("aria-label") or a.get("aria-labelledby") or (a.get("id") and any(x.tag == "label" and x.attrs.get("for") == a["id"] for x in nodes))
                    or any(p.tag == "label" for p in ancestors(n))):
                errors.append(f"{where(n)} input without a label")
    return errors, warnings


def ancestors(n):
    p = n.parent
    while p is not None:
        yield p
        p = p.parent


def main():
    css = (ROOT / "features" / "mock.css").read_text(encoding="utf-8")
    icons = set(re.findall(r"^\.mi-([a-z0-9-]+) \{ --mi:", css, re.M))
    files = [Path(a).resolve() for a in sys.argv[1:]] or sorted((ROOT / "features").rglob("index.html"))
    failed = False
    for f in files:
        errors, warnings = check(f, icons)
        for w in warnings:
            print("warning:", w)
        for err in errors:
            print("error:", err)
        failed |= bool(errors)
        print(f"{f.relative_to(ROOT.parent)}: {len(errors)} errors, {len(warnings)} warnings")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
