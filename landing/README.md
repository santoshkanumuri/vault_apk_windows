# Nuvori website

The public site at https://nuvori.santoshkanumuri.com/. Plain HTML pages, one stylesheet (`site.css`), one script (`site.js`), fonts and pictures in `assets/`. There is no build step, nothing loads from another server, and every page can be read without JavaScript. A merge to `main` that touches this folder puts the site live (`.github/workflows/pages.yml`).

## Look at it on your computer

```powershell
python -m http.server 8765 --directory landing
```

Then open http://127.0.0.1:8765/.

## Check it before you publish

```powershell
python scripts/check-landing.py            # checks every page; exit 1 on an error
python scripts/check-landing.py --write    # first rebuilds the FAQ's structured data and sitemap.xml
```

Run it with `--write` after you change a FAQ question or add a page. It checks links and #anchors, ids, picture sizes, titles, descriptions, that nothing loads from elsewhere, and that every old address still leads somewhere. Then look at the page at phone and desktop width, in light and dark, and once with the keyboard.

It replaces `scripts/landing/seo.py` in the Android repository, which expects the older FAQ and no longer fits this site. `scripts/appearance/generate.py` there still writes a `landing/palette.js` that nothing uses: don't commit that file.

## Pages

| Address | What it is for |
| --- | --- |
| `/` | The idea, a normal day with Nuvori, why it exists, what to know before trusting it, downloads. |
| `/features/` | Everything Nuvori does, grouped from the first day to the extras, with the app's screens and how to use each part. |
| `/how-it-works/` | Where things are kept and who can see them, in six drawings. The exact technical details are in the folds. |
| `/faq/` | Short, definite answers. |
| `/get/` | Every download with its store link, **Copy link** button and QR code. |
| `/browsers/`, `/import-passwords/`, `/android/` | Guides: the browser extension, moving in from a browser, Nuvori on Android. |
| `/privacy/`, `/terms/` | Privacy policy and terms of service. |
| `404.html` | Shown for every missing address, at any depth, so it uses root paths (`/assets/…`) only. |
| `/features/android/` and the ten other pages under `/features/` | The old addresses. Each one only sends the visitor to the right part of `/features/`. Keep them: stores, apps and people link to them. |

`scripts/landing-old-addresses.json` lists every address and #anchor that has been public, and where it leads now. Never remove a line. If you rename or move an id, change the right-hand side.

## The idea and the look

**The idea:** private things shouldn't be all over the place. People keep passwords in one app, codes in another, PINs in a note and answers to security questions nowhere. Nuvori is one place for them that belongs to the person and not to a phone maker or a browser. The home page shows it once, as paper scraps tidying themselves into a phone. The rest stays quiet.

**The look:** a tidy table. Flat colour, square paper, app screens drawn in code. The sections of `site.css` are numbered and say what each part is for.

- **Colours** are tokens at the top of `site.css`, light and dark: mint `#bdf4bc` (openings), shackle `#0a3b22` (words and buttons, from the logo's shackle), leaf `#44b048` (the logo's green). Each kind of thing (password, code, card, PIN, answer, note) has one colour everywhere: put `k-pass`, `k-code` and so on on an element.
- **Fonts**, all self-hosted under the SIL Open Font License: Gabarito for headings, Atkinson Hyperlegible Next for text, Atkinson Hyperlegible Mono for codes and keys, Gochi Hand only for what a person wrote on paper.
- **Motion** happens once at the top of the home page and once at the new-phone scene. Everything else moves only when someone presses it. Nothing moves with "reduce motion" on.
- **Screens are drawings, not screenshots.** They follow the real apps' layout and words, with sample data only: made-up people, `.example` sites, test card numbers.

## Words

- Write for someone who has never used a password manager. Short sentences, everyday words, the answer first. Technical words belong in the folds on `/how-it-works/`.
- Every claim must be true in the released apps. Check it in the code or the store listing first.
- No made-up users, numbers, reviews or awards. No "unhackable", "military-grade" or "100% safe". Say limits plainly.
- Use each button's exact name from the app.
- Name browsers as text, never with their logos, and only those Nuvori recognizes in `src-tauri/src/browsers.rs`.

## Change something

- **A FAQ question.** In `faq/index.html`, copy an `<article class="faq-item">` in the right group, give it a new `id` (lowercase words with hyphens), write the question in the `<h3>` and one short answer, then run the checker with `--write`. Never rename an id.
- **A download.** A product's store link, its `data-copy` and its QR code must match, on both `/` and `/get/`. If a store address changes, make `assets/qr-*.svg` again and scan it before you publish. `src/lib/extensionStores.test.mjs` checks that the extension's addresses match the app's.
- **The watch app leaves testing.** Search this folder for "testing" (the pages and `llms.txt`), make the watch a normal product row on `/` and `/get/`, and update the test sections of the terms and the privacy policy with new effective dates. The sign-up form is linked from `/get/#watch`; the home page points there (`#join-testing`).
- **Interest in an iPhone app.** The FAQ answer is `#iphone-app`. To let people say they want it, link a form there and add a line to section 12 of the privacy policy.
- **Privacy policy or terms.** Change the effective date, and in the Android repository both copies: `docs/privacy-policy.html`, the address the stores link to, and `app/src/main/assets/privacy-policy.txt`, the one inside the app. Firefox Add-ons keeps its own text, in `docs/FIREFOX-ADD-ONS.md`.
- **`site.css` or `site.js`.** Change their `?v=` in every page, so returning visitors get the new file.
- **A new page** needs a title of at most 65 characters, a description of 60 to 165, a canonical address, the `og:` tags, and a link from the footer. Copy the `<head>` of a page at the same depth.
- **`llms.txt`** is a plain summary for AI search. Update its facts and its status line when they change.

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

## Off-site checklist (for the owner)

These need your accounts. Do them once, after the deploy.

1. **Google Search Console.** Add the domain property `santoshkanumuri.com` (DNS TXT record), or a URL-prefix property for `https://nuvori.santoshkanumuri.com/` (HTML tag or file). Submit `https://nuvori.santoshkanumuri.com/sitemap.xml`. Use **URL inspection > Request indexing** for `/`, `/browsers/`, `/android/` and `/import-passwords/`. Check **Enhancements** for structured-data errors after a few days.
2. **Bing Webmaster Tools.** Import the site from Search Console (one click) or verify it the same way. Submit the sitemap. Bing also feeds DuckDuckGo, Yahoo, Ecosia and Copilot answers. Turn on IndexNow if you want faster updates.
3. **Store listings.** The texts to paste are in `docs/MICROSOFT-STORE.md`, `docs/CHROME-WEB-STORE.md` and `docs/FIREFOX-ADD-ONS.md`, and in `docs/GOOGLE-PLAY.md` of the Android repository. Change them there first. Ideas for search words:
   - Microsoft Store: the description still names only "Chrome, Edge and Brave" for the extension. Add "Zen, Helium, Arc, Comet, Vivaldi, Firefox and other browsers built on Chromium or Firefox". Search terms: keep "password manager", "passkeys", "authenticator"; consider "browser switching" or "offline password manager". Set the **Website** to `https://nuvori.santoshkanumuri.com/`.
   - Chrome Web Store and Firefox Add-ons: title "Nuvori Password Fill"; put "Works in Zen, Helium, Arc, Comet, Brave, Vivaldi and more" in the first line of the description, and set the homepage URL to the site.
   - Google Play: put "password manager", "autofill" and "passkeys" in the short description, and the site as the website.
4. **Links you can ethically earn.** Never buy links or post fake reviews.
   - AlternativeTo: list Nuvori as an alternative to the browser password managers and to other password managers, with an honest description.
   - Product Hunt: launch once the Windows app is public in the Microsoft Store.
   - Browser communities: the Zen Browser and Helium subreddits or discussions, Arc and Brave community forums, and Firefox add-on collections. Answer real "which password manager works in X?" questions, and say that you made it.
   - GitHub: the site URL in the "About" box of both repositories, and a link in each README.
   - Privacy-focused directories (for example PrivacyTools-style lists) accept submissions with their own review rules.
5. **Check after each deploy.** Open the Rich Results Test and the Schema Markup Validator for `/` and `/faq/`.
