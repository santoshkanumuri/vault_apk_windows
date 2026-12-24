#!/usr/bin/env python3
"""Checks the website in landing/, and rebuilds the two parts that repeat its words. Python 3.9+, standard library only, no browser.

    python scripts/check-landing.py           # check; exit 1 on an error
    python scripts/check-landing.py --write   # first rebuild the FAQ's structured data and sitemap.xml, then check

Checks every page: internal links and #anchors resolve, nothing loads from another server, ids are unique, images have alt text and a size, title,
description and canonical address are right, JSON-LD parses, no stand-in text is left, QR codes and Copy link buttons sit beside their store link,
and every old address (scripts/landing-old-addresses.json) still leads somewhere.
"""
import datetime, html, json, re, sys
from html.parser import HTMLParser
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent / "landing"
SITE = "https://nuvori.santoshkanumuri.com/"
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
errors = []


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path, self.tags, self.ids, self.text = path, [], [], []
        self.skip = 0
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self.tags.append((tag, a, self.getpos()[0]))
        if a.get("id"):
            self.ids.append(a["id"])
        if tag in ("script", "style"):
            self.skip += 1

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip -= 1

    def handle_data(self, data):
        if not self.skip:
            self.text.append(data)


def address(path):
    rel = path.relative_to(ROOT).as_posix()
    return "" if rel == "index.html" else rel.removesuffix("index.html")


def is_redirect(source):
    return 'http-equiv="refresh"' in source


def rebuild():
    """The FAQ's structured data from its questions, and the sitemap from the pages."""
    faq = ROOT / "faq" / "index.html"
    source = faq.read_text(encoding="utf-8")
    entries = []
    for body in re.findall(r'<article class="faq-item"[^>]*>(.*?)</article>', source, re.S):
        question, answer = re.search(r"<h3>(.*?)</h3>(.*)", body, re.S).groups()
        plain = lambda t: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"</?(?:a|strong)\b[^>]*>", "", t)))).strip()
        entries.append({"@type": "Question", "name": plain(question), "acceptedAnswer": {"@type": "Answer", "text": plain(answer)}})
    data = json.dumps({"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": entries}, indent=1, ensure_ascii=False)
    block = f'<script type="application/ld+json" data-faq>\n{data}\n</script>'
    faq.write_text(re.sub(r'<script type="application/ld\+json" data-faq>.*?</script>', lambda _: block, source, flags=re.S), encoding="utf-8")
    old = dict(re.findall(r"<loc>(.*?)</loc>\s*<lastmod>(.*?)</lastmod>", (ROOT / "sitemap.xml").read_text(encoding="utf-8")))
    changed = set(sys.argv[2:])  # addresses to date today, such as faq/ ; none: all
    today = datetime.date.today().isoformat()
    urls = []
    for path in sorted(ROOT.rglob("index.html")):
        if 'content="noindex"' in path.read_text(encoding="utf-8"):
            continue
        loc = SITE + address(path)
        day = today if not changed or address(path) in changed or loc not in old else old[loc]
        urls.append(f"  <url>\n    <loc>{loc}</loc>\n    <lastmod>{day}</lastmod>\n  </url>\n")
    (ROOT / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + "".join(urls) + "</urlset>\n", encoding="utf-8")


def main():
    if "--write" in sys.argv:
        rebuild()
    pages = {p: Page(p) for p in sorted(ROOT.rglob("*.html"))}
    ids = {p: set(page.ids) for p, page in pages.items()}

    def fail(path, line, message):
        errors.append(f"{path.relative_to(ROOT).as_posix()}:{line}: {message}")

    def resolve(path, url):
        """The file and #anchor a link in this page leads to."""
        target, _, anchor = url.partition("#")
        target = target.partition("?")[0]
        if not target:
            return path, anchor
        file = (ROOT / target.lstrip("/")) if target.startswith("/") else (path.parent / target)
        file = file.resolve()
        return (file / "index.html" if file.is_dir() or target.endswith("/") else file), anchor

    for path, page in pages.items():
        source = path.read_text(encoding="utf-8")
        for name in {i for i in page.ids if page.ids.count(i) > 1}:
            fail(path, 0, f"id used twice: {name}")
        for word in ("STAND-IN", "TODO", "OWNER TO CONFIRM", "lorem ipsum"):
            if word.lower() in source.lower():
                fail(path, 0, f"left-over text: {word}")
        for block in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', source, re.S):
            try:
                json.loads(block)
            except ValueError as problem:
                fail(path, 0, f"structured data doesn't parse: {problem}")
        for tag, a, line in page.tags:
            loads = a.get("src") or (a.get("href") if tag == "link" and a.get("rel") not in ("canonical",) else None)
            if loads and re.match(r"(https?:)?//", loads):
                fail(path, line, f"loads from another server: {loads}")
            for url in {a.get("href"), a.get("src")} - {None}:
                if re.match(r"(https?:|mailto:|data:)", url):
                    continue
                file, anchor = resolve(path, url)
                if not file.exists():
                    fail(path, line, f"no such file: {url}")
                elif anchor and anchor not in ids.get(file, ()):
                    fail(path, line, f"no such #anchor: {url}")
            if tag == "img" and ("alt" not in a or "width" not in a or "height" not in a):
                fail(path, line, f"image needs alt, width and height: {a.get('src')}")
        if is_redirect(source):
            continue
        title = re.search(r"<title>(.*?)</title>", source, re.S)
        if not title or len(html.unescape(title[1])) > 65:
            fail(path, 0, "title is missing or longer than 65 characters")
        if path.name != "404.html":
            canonical = re.search(r'<link rel="canonical" href="(.*?)"', source)
            if not canonical or canonical[1] != SITE + address(path):
                fail(path, 0, "canonical address is missing or wrong")
            description = re.search(r'<meta name="description" content="(.*?)"', source)
            if not description or not 60 <= len(html.unescape(description[1])) <= 165:
                fail(path, 0, "description should be 60 to 165 characters")
        stores = {u for t, a, _ in page.tags if t == "a" for u in [a.get("href", "")] if re.match(r"https://(play\.google|apps\.microsoft|chromewebstore|addons\.mozilla)", u)}
        copies = {a["data-copy"] for _, a, _ in page.tags if a.get("data-copy")}
        for url in copies - stores:
            fail(path, 0, f"Copy link has no matching store link: {url}")
    old = json.loads((HERE / "landing-old-addresses.json").read_text(encoding="utf-8"))
    for start, end in old.items():
        a_file, a_id = resolve(ROOT / "index.html", start)
        file, anchor = resolve(ROOT / "index.html", end)
        if not a_file.exists():
            errors.append(f"old address gone: {start}")
        if not file.exists() or (anchor and anchor not in ids.get(file, ())):
            errors.append(f"old address {start} leads nowhere: {end}")
    print("\n".join(errors) or f"{len(pages)} pages, {len(old)} old addresses: all good")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
