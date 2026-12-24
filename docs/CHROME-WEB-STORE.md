# Publish the browser extension in the Chrome Web Store

This guide publishes **Nuvori Password Fill** (`extension/`). Chrome and Brave install it from the Chrome Web Store. Edge can install it from the Chrome Web Store too, after the user allows extensions from other stores.

## What you need

| Item | Where |
| --- | --- |
| Chrome Web Store developer account (one-time USD 5 fee) | [Developer Dashboard](https://chrome.google.com/webstore/devconsole) |
| Store package | `artifacts/Nuvori_extension_<version>_chrome_web_store.zip`. Make it with `scripts\package-extension.ps1 -Store`. |
| Privacy policy link | The public link of `card_app/docs/privacy-policy.html`. It covers the extension in section 9, "The browser extension", and says the same as [nuvori.santoshkanumuri.com/privacy/](https://nuvori.santoshkanumuri.com/privacy/). Push it first. |
| At least 1 screenshot, 1280 x 800 or 640 x 400 | See [Screenshots](#screenshots). |
| A public download of Nuvori for Windows | The extension does nothing without it. Reviewers and users need a link: the [Microsoft Store](https://apps.microsoft.com/detail/9MWN4TC0RWQK) has the current version. GitHub releases can be older. |

The 128 x 128 store icon is inside the package (`extension/icons/icon-128.png`).

## Why the store package has no `key`

`extension/manifest.json` has a `key` field. It gives the unpacked extension the fixed ID `kapellkbongejlglcengbmjnpblemmjm` on every PC. Nuvori for Windows trusts only known IDs (`src-tauri/src/browser_setup.rs`, `EXTENSION_ID`).

The Chrome Web Store refuses a new item whose manifest has a `key`. The `-Store` switch removes only that line. The store then gives the item a new ID. Nuvori for Windows must trust that ID too, so the order of steps matters.

The store item ID is `lpohaakdindhljdhpofnfmggbfllgdil`. Nuvori for Windows trusts it from 2.2.1 (`STORE_EXTENSION_ID` in `browser_setup.rs`), next to the unpacked ID.

## Steps

1. Push the privacy policy, so that its public link shows the new text.
2. Run `scripts\package-extension.ps1 -Store`.
3. In the Developer Dashboard, select **New item** and upload the store zip.
4. Copy the **Item ID** (32 letters) from the dashboard. Copy the **Public key** from the **Package** tab too.
5. Make sure that a Nuvori for Windows build trusts the new ID (done in 2.2.1). Release that build before or together with the extension. Without it, the store extension cannot reach Nuvori.
6. Fill in the tabs below.
7. Select **Submit for review**. A review usually takes a few days. Broad host access (`https://*/*`) can make it take longer.

## Store listing tab

**Name** (from the manifest): Nuvori Password Fill

**Summary** (from the manifest, 132 characters at most): Fill and save logins from Nuvori for Windows, right on the page.

**Description**:

```text
Nuvori Password Fill connects Chrome, Edge and Brave to Nuvori for Windows, the offline password vault that syncs with the Nuvori Android app.

Requires Nuvori for Windows on the same PC. The extension has no vault of its own.

What it does
- Fills logins on HTTPS websites. Choose an account from the list under the sign-in field.
- Saves new logins and updates changed passwords after you sign in.
- Fills logins, cards, addresses and authenticator codes, also inside sign-in and payment frames.
- Search all logins from the toolbar popup: find any saved login by site, name or username, and fill it after a warning when it was saved for another site.
- Can turn off the browser's own password manager, so only one tool offers to save.

Private by design
- Your vault stays in Nuvori for Windows. The extension never receives your master password, your vault key or your vault.
- It talks only to Nuvori for Windows on your PC, through the browser's native messaging. Its only network request fetches the icon of a site you have a login or passkey for, without cookies, when Website icons is on.
- In the page, it offers only the logins saved for that website. Any other login fills only when you pick it in the toolbar popup.
- When you use a button such as "Continue with Google", it asks whether to remember which one, and reminds you next time. You can turn this off.
- To look up your logins, it tells Nuvori for Windows which website you are on. That stays on your PC.
- Passwords waiting to be saved are encrypted by Nuvori for Windows before the extension keeps them.
- No account, no ads, no analytics.

Get started
1. Install Nuvori for Windows and unlock your vault.
2. Install this extension. Nuvori connects it automatically.
3. Open a sign-in page and choose an account from the Nuvori list.
```

**Category**: choose the closest one in the list, such as **Tools** or **Privacy & Security**.

**Language**: English.

**Icon**: comes from the package. **Screenshots**: see below. Promo tiles are optional.

**Official URL / Homepage URL**: `https://nuvori.santoshkanumuri.com/`.

**Support URL**: `https://github.com/santoshkanumuri/vault_apk_windows/issues`.

## Privacy practices tab

**Single purpose**:

```text
Fill and save the user's logins, cards, addresses and authenticator codes on HTTPS websites, using the user's own Nuvori for Windows vault on the same PC.
```

**Permission justification**:

| Permission | Justification to paste |
| --- | --- |
| `nativeMessaging` | Talks to Nuvori for Windows on the same PC, which holds the user's encrypted vault. All account lists, fills and saves go through this local connection. |
| `storage` | Stores the extension's settings, the user's lists of sites where Nuvori should not save, suggest or remember a sign-in, the last 20 diagnostic events without usernames or passwords, and, for up to 10 minutes, the account name of a sign-in under way. Passwords and card numbers waiting to be saved, and passwords Nuvori made that are not saved yet, are stored encrypted by Nuvori for Windows; their site, name and username are not. Also keeps, for up to 6 hours, which saved sites it fetched an icon for. |
| `webRequest` | Notices which sign-in provider the user chose on a site, such as "Continue with Google", so Nuvori can remind them next time. It uses page addresses only to recognize a provider's sign-in page and the return to the site. It never blocks or changes a request, and it ignores private windows. It asks before it remembers a new choice, and sends the choice only to Nuvori for Windows on the same PC. The user can turn this off in Nuvori for Windows. |
| `scripting` | When the user selects an account in the toolbar popup, fills it into the current HTTPS page, and reads the page's form to offer a manual save. |
| `alarms` | Once a minute, retries logins waiting to be saved, and refreshes the toolbar icon by asking Nuvori for Windows on the same PC about the site in the active tab. Also starts clearing a copied password after about 30 seconds. |
| `clipboardWrite` | Copies a username, password or authenticator code when the user selects Copy in the popup. |
| `offscreen` | Opens a hidden offscreen document to clear a copied password from the clipboard after about 30 seconds. A service worker cannot write to the clipboard. |
| Host permission `https://*/*` | Finds sign-in, card, address and code fields on the HTTPS sites the user visits, and shows Nuvori's account list there. A password manager must work on any site. When Website icons is on, it also fetches the icon of a site that has a saved login or passkey, without cookies. HTTP pages are excluded. |
| `privacy` (optional) | Asked for only when the user turns on "Use Nuvori instead of the browser's password manager". It turns off the browser's own password saving and autofill. |

**Remote code**: No, I am not using remote code.

**Data usage**. The store asks to disclose data the extension handles, also when it stays on the device. Check:

- **Personally identifiable information** (names and addresses it fills or saves)
- **Financial and payment information** (cards it fills or saves)
- **Authentication information** (passwords and authenticator codes)
- **Website content** (the form fields it reads to fill and save)
- **Web history** (the address of each HTTPS site as it loads in a tab, and of the active tab about once a minute, without the page, which it passes to Nuvori for Windows on the same PC to look up saved logins, the sites of the sign-ins the user asked it to remember, with when they were last used, and the host names in its last 20 diagnostic events)

Google counts "any information about the websites or other web resources a user requests or interacts with" as user data, and asks to disclose it "even when data is processed or stored locally" ([User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), questions 3 and 4).

**User activity**: read the examples the form shows beside it. If they name clicks or network monitoring, check it too: the extension notices a click on a "Continue with" button, and the page requests of that sign-in.

Leave the other types unchecked: health, personal communications and location.

Check all three certifications. They are true for this extension: it doesn't sell or transfer data to third parties, doesn't use it for other purposes, and doesn't use it for credit decisions.

**Privacy policy URL**: `https://nuvori.santoshkanumuri.com/privacy/`.

## Test instructions tab

```text
This extension works only with the desktop app Nuvori for Windows, which holds the vault.
1. Install Nuvori for Windows (free) from the Microsoft Store: https://apps.microsoft.com/detail/9MWN4TC0RWQK
2. Open Nuvori and create a vault with any master password. On the Home page, select Add, choose a login, and save one for an HTTPS sign-in page you can open.
3. Install the extension and restart the browser. Nuvori connects it automatically. Settings > Autofill & browser then shows a "Last contact" time.
4. Open a sign-in page on an HTTPS site. Select the username field and choose the account from the Nuvori list.
No account or sign-in is needed. The extension's only network request fetches the icon of a site that has a saved login or passkey, without cookies.
```

## Distribution tab

- **Visibility**: **Public**.
- **Regions**: all regions.
- **Payments**: free.

## Screenshots and promo images

The images are in `store-assets/chrome-web-store/`:

| File | Size | Dashboard field |
| --- | --- | --- |
| `store-icon-128.png` | 128 x 128 | Store icon (the same file as `extension/icons/icon-128.png`) |
| `screenshot-1-fill.png` | 1280 x 800 | Screenshot 1 |
| `screenshot-2-private.png` | 1280 x 800 | Screenshot 2 |
| `screenshot-3-settings.png` | 1280 x 800 | Screenshot 3 |
| `small-promo-440x280.png` | 440 x 280 | Small promo tile |
| `marquee-1400x560.png` | 1400 x 560 | Marquee promo tile (optional) |

Screenshot 2 was corrected on December 24, 2026: it said the extension makes no network requests and fills only the exact site. Upload the new file in place of the old one, here and on Firefox Add-ons.

The popup in the screenshots is the real `popup.html`, `popup.css` and `popup.js`, rendered by headless Chrome with demo data only (Northwind and `example.com` accounts). The browser APIs and Nuvori for Windows were replaced by a small stand-in script that returns that demo data.

## Updates

1. Raise `version` in `extension/manifest.json`.
2. Run `scripts\package-extension.ps1 -Store`.
3. Upload the zip on the item's **Package** tab, then submit for review.

Changes to the texts, the pictures or the data disclosure need no new package: save them, then submit for review.
