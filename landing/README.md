# Nuvori landing page

A static site: `index.html`, one stylesheet (`site.css`) and one script (`site.js`) for every page, plus images and fonts in `assets/`, the FAQ, three guides (`browsers/`, `import-passwords/`, `android/`), the privacy policy, the terms and `404.html`. It has no build step and no runtime dependencies, and it loads nothing from other servers. Every page works without JavaScript. For the look, see [Design](#design). For search and speed, see [Search and speed](#search-and-speed).

## Preview locally

```powershell
python -m http.server 8765 --directory landing
```

Then open http://127.0.0.1:8765/.

## Host on GitHub Pages

GitHub Pages can publish only the repository root or a `docs/` folder from a branch. To publish this folder, use one of these options:

1. **A separate repository.** Copy the contents of `landing/` to the root of a new public repository. Then open **Settings > Pages** and choose **Deploy from a branch**, `main`, `/ (root)`.
2. **This repository, through GitHub Actions.** Open **Settings > Pages** and choose **GitHub Actions**. Then add `.github/workflows/pages.yml`:

```yaml
name: Landing page
on:
  push:
    branches: [main]
    paths: [landing/**]
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
concurrency: { group: pages, cancel-in-progress: true }
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: { name: github-pages, url: "${{ steps.deployment.outputs.page_url }}" }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/upload-pages-artifact@v3
        with: { path: landing }
      - id: deployment
        uses: actions/deploy-pages@v4
```

The empty `.nojekyll` file stops GitHub from running Jekyll over the files.

After the first deploy, open the page URL in a private window. Then you can use it as the **Website** in Partner Center.

## Update the content

- **Privacy policy and terms of service** are `privacy/index.html` and `terms/index.html` (shared at `/privacy/` and `/terms/`). When an app changes what data it handles, update the policy and its effective date in the same release.
- **The watch app is the only app still in closed testing.** Its sign-up form (Google Form) is the **Join watch testing** button in the Wear OS row of `#download` (`#join-testing`) and the footer link of the same name on every page. When the watch app leaves closed testing:
  - On the home page, set its status to `.get__status--ok`, give the row an **Open Google Play** button, and remove the sign-up button, the `.get__tester` line and the "No public watch app yet" item in `#limits`. In the JSON-LD for Android, add "Wear OS 3 or later for the watch app" back to `operatingSystem`.
  - Remove the footer link on every page, and the "in testing" wording in `/android/`, `/features/`, `/features/android/settings-and-watch/`, the FAQ (`#which-devices`) and `llms.txt`. Searching `landing/` for "testing" finds it all.
  - Update the test versions section of the terms and the tester form parts of the privacy policy, with new effective dates.
- **Store status** is the `.get__status` line in each `#download` row: amber for "Under review" or "Closed testing" (now only Wear OS), `.get__status--ok` (green) for "Available". The extension row links to the Chrome Web Store item `lpohaakdindhljdhpofnfmggbfllgdil`, with `assets/qr-chrome-web-store.svg`. **Store links** are each row's buttons and the `data-copy` of its **Copy link** button.
- **QR codes** (`assets/qr-*.svg`) are made from the store URLs. If a URL changes, make the QR code again, and scan it before you publish.
- **No palette file.** The site no longer offers the app's color picker, so it does not use `palette.js`. `scripts/appearance/generate.py` in the Android repository still writes `landing/palette.js` when it runs; nothing loads that file, so delete it or remove those lines from the script.
- **Browser names** (the browser picker in the home hero, the diagram, `/browsers/`, FAQ "Switching browsers") must match what Nuvori for Windows recognizes in `src-tauri/src/browsers.rs` (`classify`). In the picker, each radio's `data-engine` (`chromium`, `firefox`, `safari`, `other`) chooses the answer panel; a note for one browser goes in `NOTES` in `site.js`. Name browsers as text only, never with their logos.
- **Screenshots** in `assets/` are WebP copies of `card_app/docs/assets/screenshots` and `store-assets/`, with synthetic sample data only. `extension-popup-light.webp` and `extension-popup-dark.webp` are 2x renders of the real `extension/popup.html` with a stubbed `chrome.*` API and sample data. A screenshot with a light and a dark version uses two `<img>` elements with `only-light` and `only-dark`.

## FAQ page

The FAQ is `faq/index.html`, shared at `/faq/`. `site.css` styles it. `faq/faq.js` adds search, the topic filter, deep links and the **Copy link** buttons. The script reads the page, so a new question needs no script change. Without JavaScript, every question still shows, and the topic links jump to their section.

### Add a question

1. Open `faq/index.html` and find the section of the topic, for example `<section ... data-faq-category="backup">`.
2. Copy this block into its `<div class="faq__list">`:

```html
<details class="qa" id="short-question-id">
  <summary><span class="qa__q">The question, as a reader asks it?</span><span class="faq__plus" aria-hidden="true"></span></summary>
  <div class="faq__body">
    <p>One-line answer first.</p>
    <ol>
      <li>One step per item. Put app labels in <strong>bold</strong>, exactly as the app shows them.</li>
    </ol>
    <p class="note">An optional note. Use <code>note note--warn</code> for a warning.</p>
    <figure>
      <img src="../assets/faq/android-backup.webp" alt="What the screenshot shows" width="540" height="960" loading="lazy">
      <figcaption>Optional caption.</figcaption>
    </figure>
  </div>
</details>
```

3. Give it a new `id`: lowercase words with hyphens, unique on the page. The id is the deep link (`/faq/#short-question-id`). Never rename a published id, because people share these links.
4. Keep the `<span class="qa__q">` around the question. The search highlights words inside it.
5. Leave out the `<figure>` when there is no screenshot. Put the image in `assets/faq/` as WebP, with synthetic sample data only, and set its real `width` and `height`.
6. Optional: add `data-keywords="words people search for"` to `<details>` for words that are not in the text. Search reads them, and they do not show.
7. Check every label and step against the app code before you publish. Mark an unsure part with `<!-- verify: what to check -->`. Comments never show and are not searched.

To add a topic, copy a whole `<section class="faq-cat">` with a new `data-faq-category` and `id="cat-..."`, and add a chip with the same `data-faq-filter` to the topic list at the top.

### Search

- Search is instant and runs in the browser. It ignores case and accents. Every word must match, in any order, in the question, the answer, the keywords or the topic name. Small words such as "how", "my" and "the" are ignored.
- A typed word matches the start of a word ("sync" finds "syncing"). Some words have synonyms, in `SYNONYMS` in `faq/faq.js`: for example "lost" also finds "stolen", "phone" finds "Android", and "pc" finds "Windows".
- Keys: <kbd>/</kbd> focuses the search, <kbd>Esc</kbd> clears it.
- The search and the topic go into the address (`/faq/?q=lost+phone&cat=lost-device`), so a search can be shared.

After you add or change a question, rebuild the FAQPage structured data (see [Search and speed](#search-and-speed)). Deep links such as `/faq/#which-browsers` are fragments of one page, not separate pages: search engines index `/faq/`, which is its canonical URL, and `?q=` and `?cat=` addresses point to it too.

## Features section

`/features/` shows how each app works, screen by screen. Its examples are interactive mocks: HTML and CSS drawn like the apps, filled with sample data, that visitors can tap and click through. They are code, not screenshots, so they follow light and dark mode, stay sharp at any size and weigh little.

| File | What it is for |
| --- | --- |
| `features/index.html` | The hub: one live example (the same login on the phone, the PC and in the browser) and one entry per page. |
| `features/android/`, `features/windows/`, `features/extension/`, `features/setup-and-sync/` | One page each. A page keeps its own styles and scripts in its folder (`android.css`, `android.js`, and so on). |
| `features/mock.css` | The shared kit. `fp-` classes lay out every features page; `mk-` classes draw the apps; `mi-` classes are the icons. |
| `features/tabs.css`, `features/tabs.js` | One screen per page: the App and Page rows, and the Topic and Try tabs that show one example at a time. |
| `features/mock.js` | The engine. It reads `data-` attributes and makes the mocks work: screens, tabs, sheets, copy, reveal, live authenticator codes, toasts. No dependencies, nothing stored, nothing sent. Page scripts can use `window.NuvoriMock`. |
| `../scripts/check-feature-mocks.py` | Static checks for every features page (see [Check a features page](#check-a-features-page)). |
| `../scripts/landing-mock.test.mjs` | Tests for the engine's codes, site initials and password generator. |

### Build a features page

A page in `features/<name>/` links, in this order: `../../site.css?v=…`, `../mock.css?v=…`, `../tabs.css?v=…`, its own CSS; and at the end of `<body>`: `../../site.js?v=…`, `../mock.js?v=…` (both `defer`), its own script, then `../tabs.js?v=…`. It also needs everything in [Every new page needs](#every-new-page-needs), a `Features` crumb in its `BreadcrumbList`, and a run of `seo.py`.

- **One screen.** Every features page, the hub included, has the same `nav.fp-nav` right after `.fp-head`: a row of links to each app (**App**) and, for an app with more than one page, a row of its pages (**Page**). Copy it from a page at the same depth, mark this page's link `aria-current="page"` and its app's link `aria-current="true"`. When you add a page, add its link to that block on every features page. On a page with an "On this page" list (`.fp-toc`), `tabs.js` turns the sections into a row of tabs (**Topic**) and the `.fp-demo` examples of the chosen section into a second row (**Try**), so one example shows at a time under the buttons, with **Previous** and **Next** below it. The address follows the example (`#passwords`, or the section's id when it has one example), and any id inside a section opens it. The labels are the `.fp-toc` link texts and each example's `h3`, so a new section or example needs no script change. Without JavaScript the page stays one long page.

- **Layout.** `.fp` holds the page. `.fp-head` has the `h1` and `.fp-lead`; `.fp-toc` lists the sections. Each part of the page (setup, daily use, a screen) is a `.fp-section` with an `h2`. Each feature in it is a `.fp-demo`: `.fp-demo__intro` (an `h3` and what it is for), `.fp-demo__mock` (the mock) and `.fp-demo__parts` (a `dl.fp-parts`: the app's exact label, then a plain sentence on what it does). On wide screens a phone or watch sits beside the text; use `.fp-demo--wide` for a Windows window or a browser, which need the full width.
- **A mock** is a `<figure class="mk" data-mk aria-label="Interactive example of Nuvori for Android, not the real app">` around one frame, with a `<figcaption class="mk-cap">` that says what it is and holds the **Start over** button (`data-reset`).
- **Frames:** an Android phone (`.mk-phone > .mk-app.mk-android`), a round Wear OS watch (`.mk-watch > .mk-app.mk-wear`, always dark), a Windows window (`.mk-window > .mk-window__frame.mk-app.mk-win`, which lays itself out as sidebar, icon rail or bottom bar by its width), and a browser (`.mk-browser > .mk-browser__frame.mk-app`) with the extension's popup (`.mk-popup.mk-ext`), its save and update prompt (`.mk-prompt.mk-ext`), its list under a field (`.mk-drop.mk-ext`), and a small Nuvori for Windows window that steps in over the browser (`.mk-appwin.mk-win`).
- **Screens.** A `.mk-viewport` holds the `.mk-screen` elements, each with `data-screen="name"`. Every screen but the first has `hidden`. Without JavaScript the first screen shows as plain markup, and the text beside it still explains everything.
- **Behaviour** comes from attributes (below), not page scripts. A page script is only for what the attributes can't do; it listens for the mock's events (`mk:start`, `mk:screen`, `mk:open`, `mk:close`, `mk:state`, `mk:copy`, `mk:reset`) and calls `NuvoriMock.go`, `.back`, `.open`, `.close`, `.set`, `.get`, `.toast` or `.reset`.

| Attribute | On | What it does |
| --- | --- | --- |
| `data-mk`, `data-state="key=value; key2"` | the `figure` | Makes it a mock, with its starting state. |
| `data-screen="name"`, `data-panel="name"` | a screen, a tab panel | Names it. |
| `data-go="name"`, `data-back`, `data-tab="name"` | a button | Opens a screen (Back returns to the one before), or switches a tab or the bottom bar. |
| `data-overlay="name"`, `data-open="name"`, `data-close` | a sheet, dialog, menu, popup, prompt; its buttons | Opens and closes it, with the scrim, focus and <kbd>Esc</kbd> handled. `data-open-when="key"` opens only while that state is on. |
| `data-toggle="key"`, `data-set="key=value"`, `data-unset="key"` | a switch, choice or button | Changes the mock's state. `data-label-on`, `data-icon-on` and `data-toast-on` / `-off` change what the control says. |
| `data-when="key"`, `data-unless="key=value"`, `data-text="key"`, `data-theme-from="key"`, `data-bind="key"` | anything | Shows, hides, writes or themes a part from the state; `data-bind` ties an input to it. |
| `data-secret="text"`, `data-reveal`, `data-copy`, `data-copy-toast` | a value and its buttons | Shows and hides a secret, copies the value next to the button, and says so in a toast. |
| `data-totp="SECRET"` (`data-digits`, `data-period`, `data-algo`) | a code tile | A live code, with `data-code-value`, `data-code-next`, `data-code-seconds`, `.mk-ring` or `.mk-wbar` inside, and `data-copy-code` to copy it. |
| `data-field="name"`, `data-fill="name=value; name2=value2"` | an input; a button | Fills the sample form. |
| `data-search`, `data-item`, `data-filter`, `data-kind`, `data-none` | a search box, a chip; the items | Filters a list, and shows the empty state when nothing matches. |
| `data-generate="field"`, `data-length`, `data-auto` | a button | The generator, with the Android app's rules; options come from the state keys `gen.length`, `gen.symbols` and so on. |
| `data-toast="text"`, `data-toast-tone` | a button | Shows a toast: `ok`, `info`, `warn`, `err` or `neutral`. |
| `data-reset` | the Start over button | Puts the mock back as it was. |

- **Colors** are the apps' own, as `--mk-` tokens at the top of the mock part of `mock.css`, light and dark. A mock follows the site's theme, including the theme switch. `.mk-light` or `.mk-dark` fixes one part, and `data-theme-from` lets a mocked Appearance setting change it.
- **Motion** only answers a press: a screen slides in, a sheet rises, a toast appears. Nothing moves on load or scroll, and nothing moves with `prefers-reduced-motion`. A mock starts when it scrolls into view; its codes tick once a second only while it is on screen.
- **Accessibility.** Every control is a real `<button>`, link or input with a name. Focus moves to the new screen's heading, into an opened sheet and back to the button that opened it; <kbd>Esc</kbd> closes. Toasts are read out from one live region per mock. Icons are `aria-hidden="true"` unless they carry meaning.

### Content rules for features pages

- **Sample data only**, from `NuvoriMock.sample` in `mock.js`: Ada Park, sites under `.example`, published test card numbers, and the RFC 6238 test keys for authenticator codes (the codes are real, the accounts are not). Copy buttons copy only this sample text.
- **No other company's logo, mark or icon.** Where the app itself names another company (a card network, a sign-in provider, a browser), show the name as plain text in a neutral tile: `.mk-provider`, `.mk-avatar--neutral`, or `.mk-cardface__net` on a card. Sample sites, people and banks stay fictional.
- **Every label as the app says it**, checked against the string files on `main`, and nothing the app doesn't do.
- **Icons** are Lucide 0.544.0 (ISC License, credit in `mock.css`), the set both apps use, drawn as CSS masks: `<span class="mi mi-copy" aria-hidden="true"></span>`. `scripts/check-feature-mocks.py` lists unknown icon names.

### Check a features page

Run from the repository root, then click through every mock at 360 px and desktop widths, light and dark, with the keyboard, and once with JavaScript turned off.

```powershell
python scripts/check-feature-mocks.py          # every features page; exit 1 on an error
node --test scripts/landing-mock.test.mjs      # codes, initials, generator
```

The checker finds duplicate ids, anything loaded from another server, controls without a name, icons that don't exist, mocks without the "not the real app" label, and `data-go`, `data-open` or `data-fill` targets that aren't in the same mock.

## Design

The site has one idea: the vault stays put, the browsers change. The home hero sets the browsers Nuvori recognizes as large type, and the visitor picks theirs to get its exact setup. Everything else is quiet.

- **Colors** (tokens at the top of `site.css`, light and dark): Porcelain `#f3f5f1` / `#101b15` (page), Shackle `#0a3b22` (ink, buttons; from the logo's shackle), Leaf `#44b048` (the logo's green; used only as a field: the selected browser, the FAQ topic, edges), Stone `#d9e0d6` (lines), Amber `#8a5a00` (store status only). Dark mode has its own values, not an inversion.
- **Type:** Atkinson Hyperlegible Next for everything, Atkinson Hyperlegible Mono only for literal code (URLs, keys). Both are under the SIL Open Font License (`assets/fonts/OFL-*.txt`). The family was drawn so that no letter is mistaken for another (I, l, 1, O, 0), which suits a product where people read passwords and codes.
- **Rules of the system:** sentence case, no labels above headings, no arrows on buttons, no load or scroll animations, real screenshots only (the one exception is the interactive mocks in `/features/`, which are code drawn like the apps; see [Features section](#features-section)), numbers only for real steps.

## Search and speed

### Pages and files

| Path | What it is for |
| --- | --- |
| `/` | Home. JSON-LD: `WebSite`, `Organization`, and one `SoftwareApplication`/`MobileApplication` each for Windows, the extension and Android (all free, `price` 0). |
| `/browsers/` | Searches such as "password manager for Zen / Helium / Arc / Comet", "switch browsers keep passwords". Setup for each browser. |
| `/import-passwords/` | "Import passwords from Chrome / Edge / Brave / Firefox". |
| `/android/` | "Android autofill password manager", "passkeys on Android", Wear OS codes. |
| `/features/` | The features hub: one live example and a link to each features page. JSON-LD `WebPage` and `BreadcrumbList`. |
| `/features/android/`, `/features/windows/`, `/features/extension/`, `/features/setup-and-sync/` | Every screen of each app, with interactive mocks. See [Features section](#features-section). |
| `/faq/`, `/privacy/`, `/terms/` | JSON-LD `BreadcrumbList`; `/faq/` also `FAQPage`. |
| `404.html` | GitHub Pages serves it for every missing path, at any depth, so it uses root paths (`/assets/...`) only. `noindex`. |
| `robots.txt`, `sitemap.xml` | Crawl rules and the page list. |
| `llms.txt` | A plain-text summary for AI answer engines. Update the facts and the "Status" line when they change. |
| `site.webmanifest`, `favicon.ico`, `assets/favicon-48.png`, `assets/logo-96.webp`, `assets/logo-256.webp` | Icons. The two WebP logos replace the large PNGs on the pages. |

`browsers/`, `import-passwords/` and `android/` use the long-form styles in `site.css` (`.legal`, `.guide`). Name browsers as text only, never with logos, and check every step against the app code, as for the FAQ.

### Rebuild the structured data and the sitemap

Run this in the Android repository after you add a page or change a FAQ question:

```powershell
python scripts/landing/seo.py ..\card_app_windows          # writes faq/index.html (FAQPage) and sitemap.xml
python scripts/landing/seo.py ..\card_app_windows --check  # changes nothing; exit 1 if out of date
```

- The FAQPage JSON-LD sits between the `seo:faq-jsonld` markers in the `<head>` of `faq/index.html`. Never edit it by hand.
- The sitemap lists every `index.html` without `noindex`. `lastmod` is the page's last commit date, or today for a page with uncommitted changes.
- The script also checks that each page has one absolute canonical URL that matches its path, and that every JSON-LD block parses.
- Google shows FAQ rich results only for a few sites, and software rich results only with ratings. Nuvori has no ratings, and the site must never invent them. The markup still helps other search engines and AI answers.

### Every new page needs

1. A unique `<title>` (at most about 60 characters) and a `meta description` (70 to 160 characters).
2. An absolute `<link rel="canonical">`, the `og:*` and `twitter:*` tags with the absolute `og-image.jpg`, and a `BreadcrumbList`.
3. Links to it from at least one other page (the footer is enough), so it is not an orphan.
4. `width`, `height` and `alt` on every image; `loading="lazy"` below the fold.
5. A run of `seo.py`.

### Speed

- **Fonts.** Self-hosted in `assets/fonts/` (about 52 KB together), so no font service sees visitors. Every page preloads `atkinson-hyperlegible-next.woff2`. The `"Atkinson Fallback"` faces in `site.css` scale Arial per weight (size, ascent and descent measured from the font file), so text doesn't move when the font arrives (CLS 0).
- **Hero.** No animation. The `h1` is plain text and is the LCP element.
- **Images.** Screenshots and QR codes load lazily (`loading="lazy"`); QR codes sit in closed `<details>`, so they load only when opened.
- After changing `site.css`, `site.js` or `faq/faq.js`, change their `?v=` in every page. After changing `features/mock.css`, `features/mock.js`, `features/tabs.css` or `features/tabs.js`, change their `?v=` in every page under `features/`.

### Off-site checklist (for the owner)

These need your accounts. Do them once, after the deploy.

1. **Google Search Console.** Add the domain property `santoshkanumuri.com` (DNS TXT record), or a URL-prefix property for `https://nuvori.santoshkanumuri.com/` (HTML tag or file). Submit `https://nuvori.santoshkanumuri.com/sitemap.xml`. Use **URL inspection > Request indexing** for `/`, `/browsers/`, `/android/` and `/import-passwords/`. Check **Enhancements** for structured-data errors after a few days.
2. **Bing Webmaster Tools.** Import the site from Search Console (one click) or verify it the same way. Submit the sitemap. Bing also feeds DuckDuckGo, Yahoo, Ecosia and Copilot answers. Turn on IndexNow if you want faster updates.
3. **Store listings.** Use the same words as the site:
   - Microsoft Store: the description still names only "Chrome, Edge and Brave" for the extension. Add "Zen, Helium, Arc, Comet, Vivaldi, Firefox and other browsers built on Chromium or Firefox". Search terms: keep "password manager", "passkeys", "authenticator"; consider "browser switching" or "offline password manager". Set the **Website** to `https://nuvori.santoshkanumuri.com/` once it loads reliably.
   - Chrome Web Store and Firefox Add-ons: title "Nuvori Password Fill"; put "Works in Zen, Helium, Arc, Comet, Brave, Vivaldi and more" in the first line of the description, and set the homepage URL to the site.
   - Google Play: put "password manager", "autofill" and "passkeys" in the short description, and the site as the website.
4. **Links you can ethically earn.** Never buy links or post fake reviews.
   - AlternativeTo: list Nuvori as an alternative to the browser password managers and to other password managers, with an honest description.
   - Product Hunt: launch once the Windows app is public in the Microsoft Store.
   - Browser communities: the Zen Browser and Helium subreddits or discussions, Arc and Brave community forums, and Firefox add-on collections. Answer real "which password manager works in X?" questions, and say that you made it.
   - GitHub: the site URL in the "About" box of both repositories, and a link in each README.
   - Privacy-focused directories (for example PrivacyTools-style lists) accept submissions with their own review rules.
5. **Check after each deploy.** Open the Rich Results Test and the Schema Markup Validator for `/` and `/faq/`.
