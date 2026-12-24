# Publish the browser extension on Firefox Add-ons (AMO)

This guide publishes **Nuvori Password Fill** (`extension/`) on [addons.mozilla.org](https://addons.mozilla.org) for Firefox on Windows. The Firefox package is built from the same code as the Chrome package.

## What you need

| Item | Where |
| --- | --- |
| A Firefox Add-ons developer account (free) | [Developer Hub](https://addons.mozilla.org/developers/) |
| Firefox package | `artifacts/Nuvori_extension_<version>_firefox.zip`. Make it with `scripts\package-extension.ps1 -Firefox`. |
| Privacy policy | AMO keeps its own copy of the text. Paste the one under [Privacy policy](#privacy-policy). |
| At least 1 screenshot | AMO accepts the Chrome Web Store screenshots (`store-assets/chrome-web-store/`). Screenshot 2 was corrected on December 24, 2026; replace the old one. |
| A Nuvori for Windows release with Firefox support | The first release built from the change that added `FIREFOX_EXTENSION_ID` to `src-tauri/src/browser_setup.rs`. Older releases don't register the host for Firefox, so the add-on can't reach them. |

## The add-on ID

The ID is `password-fill@nuvori.santoshkanumuri.com`. It is written into the package by `scripts\package-extension.ps1` (`$FirefoxId`) and trusted by Nuvori for Windows (`FIREFOX_EXTENSION_ID`). A Rust test checks that both use the same value.

AMO fixes the ID on the first upload. It can never change afterwards.

## What the Firefox package changes

`-Firefox` changes only `manifest.json`. All code is the same as for Chrome.

| Chrome manifest | Firefox manifest | Why |
| --- | --- | --- |
| `background.service_worker` | `background.scripts` | Firefox runs the background as an event page. |
| `key`, `minimum_chrome_version` | removed | Chrome-only keys. |
| `offscreen` permission and `offscreen.*` files | removed | Firefox has no offscreen documents. The background page clears the clipboard itself. |
| none | `browser_specific_settings.gecko`: the ID, `strict_min_version` 140.0, `data_collection_permissions` | Firefox requires these. |

The zip is written with forward slashes in its paths. AMO rejects the backslashes that `Compress-Archive` writes on Windows PowerShell 5.1.

Firefox 140 is the minimum version. It is the current ESR, and the first version that reads `data_collection_permissions`. It also covers popover (125), `sender.origin` (126) and `match_origin_as_fallback` (128).

## How Nuvori behaves in Firefox

Firefox has no IntersectionObserver v2 (`trackVisibility` / `isVisible`; [MDN compatibility data](https://github.com/mdn/browser-compat-data/blob/main/api/IntersectionObserverEntry.json)). In Chrome, the extension uses that observer to prove that its in-page list is really visible before a click counts. This is the clickjacking defence. Firefox can't give that proof, so the extension splits its features by risk:

- **In the page:** logins saved for the page's own site, and authenticator codes that match the site. The other defences still apply: a trusted event, a 400 ms delay, a hit test, the top layer, and a re-raise plus delay restart whenever another popover, dialog or fullscreen element appears. The save, update and "Already saved" cards also work.
- **Only in the toolbar popup:** cards, addresses, **Search all logins** and **Show all codes**. These are not tied to the site, so a disguised click must never release them. The popup's **Cards** and **Addresses** sections appear when the page has that kind of form, and **Fill** puts the item into the form the user is working in.

The code checks for the observer, not for the browser name (`LIMITED_PAGE_UI` in `suggestions.js`). The background also refuses these requests from a page when it runs as `moz-extension:` (`LIMITED_PAGE_UI` in `background.js`).

Firefox can't turn off its own address and card autofill from an extension. The popup therefore hides that switch in Firefox. The password-saving switch works. The password page is `about:logins`, which an extension can't open, so the popup shows the address instead.

Users can take back the add-on's access to websites in `about:addons`. In that case the popup shows **Allow on HTTPS websites**.

## Native messaging on Windows

Firefox reads `HKCU\Software\Mozilla\NativeMessagingHosts\com.nuvori.desktop`. The manifest it names lists add-on IDs (`allowed_extensions`), not extension origins. Nuvori for Windows writes `%LOCALAPPDATA%\Nuvori\BrowserHost\com.nuvori.desktop.firefox.json` and that key itself. It does this when Firefox is installed (`%APPDATA%\Mozilla\Firefox`) or was registered before, at start and from **Settings > Autofill & browser > Reconnect all browsers**.

Firefox starts the host with two arguments: the manifest's path and the add-on ID. The host accepts the call only when the path is Nuvori's own Firefox manifest and that manifest lists the ID (`is_registered_firefox_caller` in `nuvori-native-host.rs`).

For a development build, run `browser-host\register-native-host.ps1 -Firefox -HostExecutable .\src-tauri\target\release\nuvori-native-host.exe`.

## Steps

1. Release Nuvori for Windows with Firefox support first, or together with the add-on.
2. Run `scripts\package-extension.ps1 -Firefox`.
3. Optional, recommended: run `npx web-ext lint --source-dir <the unzipped package>`. It runs the same validator as AMO. The expected result is 0 errors and 3 warnings, which are explained in the reviewer notes below.
4. In the Developer Hub, choose **Submit a New Add-on**, then **On this site**, and upload the zip.
5. **Do you need to submit source code?** Choose **No**. The package is the source: it isn't minified, bundled or generated.
6. Fill in the listing and the reviewer notes below, then submit. The add-on is signed when the review passes.

## Listing

**Name**: Nuvori Password Fill

**Summary** (250 characters at most):

```text
Fill and save logins, cards, addresses and authenticator codes from Nuvori for Windows, the offline password vault. Needs Nuvori for Windows on the same PC.
```

**Description**:

```text
Nuvori Password Fill connects Firefox to Nuvori for Windows, the offline password vault that syncs with the Nuvori Android app.

Requires Nuvori for Windows on the same PC. The add-on has no vault of its own.

What it does
- Fills logins on HTTPS websites. Choose an account from the list under the sign-in field.
- Saves new logins and updates changed passwords after you sign in.
- Fills authenticator codes on two-step sign-in pages.
- Fills cards and addresses from the toolbar button.
- Can turn off Firefox's own password saving, so only one tool offers to save.

Private by design
- Your vault stays in Nuvori for Windows. The add-on never receives your master password, your vault key or your vault.
- It talks only to Nuvori for Windows on your PC, through Firefox's native messaging. Its only network request fetches the icon of a site you have a login or passkey for, without cookies, when Website icons is on.
- In the page, it offers only the logins and codes saved for that website. Any other login fills only when you pick it from the toolbar button.
- When you use a button such as "Continue with Google", it asks whether to remember which one, and reminds you next time. You can turn this off.
- To look up your logins, it tells Nuvori for Windows which website you are on. That stays on your PC.
- No account, no ads, no analytics.

Get started
1. Install Nuvori for Windows and unlock your vault.
2. Install this add-on and restart Firefox. Nuvori connects it automatically.
3. Open a sign-in page and choose an account from the Nuvori list.
```

**Categories**: Privacy & Security.

**Homepage**: `https://nuvori.santoshkanumuri.com/`.

**Support site**: `https://github.com/santoshkanumuri/vault_apk_windows/issues`.

**License**: the license you use for the extension's code.

### Privacy policy

AMO shows this text on a page of its own, so it does not change with the website. Paste it again when section 9 of the [privacy policy](https://nuvori.santoshkanumuri.com/privacy/#extension) changes.

```text
No account, no developer server. You create a vault on your own PC, in Nuvori for Windows. There is no Nuvori account and no Nuvori server to send it to. The add-on has no vault of its own and works only together with Nuvori for Windows on the same PC.

What it reads. The add-on runs on HTTPS pages, including frames inside them, to find sign-in, card, address and authenticator-code fields. It looks at form fields and their labels to know what each field is. It does not collect or send page content or what you type, with two exceptions. When you submit a form, it keeps those details only to offer to save them. When you sign in with a button such as "Continue with Google", it notices which button you used, and may read the account name shown or typed on that company's page. It asks before it remembers a new one. It does nothing with sign-in buttons in private windows, and you can turn this off in Nuvori for Windows.

What it exchanges with Nuvori for Windows. Through Firefox's native messaging, which stays on your PC, it tells Nuvori for Windows which website you are on (such as https://example.com, not which page), so that it can look up what you saved. It does this when a page loads, and about once a minute for the tab in front, also for websites you have no login for. If you allow the add-on in private windows, this includes the websites you visit there. It also sends the address of a frame with a sign-in form, and your fill or save requests. Nuvori for Windows does not save these website addresses; its Activity list shows them until you quit it. Nuvori for Windows answers with the names and account names of the logins saved for that website, with its icon; the names of matching authenticator codes (all of them if you choose Show all codes); the sign-in buttons and accounts you asked it to remember there; for cards, each card's name, network, last four digits and color; for addresses, the saved address details; on the add-on's welcome page, the names, web addresses and logos of up to eight sites you use most; and the one login, card, address or code you pick. If you search all logins in the toolbar popup, it answers with their names, usernames and websites. The add-on never receives your master password, your vault key or your vault. If you choose to remember a sign-in button, Nuvori for Windows keeps the site, the button, the account and when you used them in your encrypted vault, and shares them with your own devices if you sync.

What it stores in Firefox. Details waiting to be saved and passwords Nuvori made for you, for at most 7 days. Passwords and card numbers are encrypted by Nuvori for Windows. The website, and the names, usernames and other details that the question to save them shows, are not. For up to 6 hours, which of your saved websites it fetched an icon for. The account name of a sign-in under way, for up to 10 minutes. Its settings, your site lists, and its last 20 diagnostic events (action, result, website host and time; never usernames or passwords). Removing the add-on deletes all of it.

Network requests. The add-on makes one kind: when you use a website that already has a login or passkey in Nuvori, it may fetch that website's icon, without cookies, at most once every 6 hours per website and never in a private window. Turn off Website icons in Nuvori for Windows to stop this.

No ads, no analytics, no tracking. Nothing goes to the developer, and nothing is sold or shared.

The full privacy policy covers the apps too: https://nuvori.santoshkanumuri.com/privacy/
Questions: santosh.kanumuri@hotmail.com
```

## Data collection

The manifest declares `required`: `authenticationInfo`, `personallyIdentifyingInfo`, `financialAndPaymentInfo`, `websiteContent` and `browsingActivity`.

Mozilla counts data "handled outside the add-on or the local browser" as transmitted. Nuvori for Windows runs outside the browser, so the logins, cards, addresses and form contents that the add-on passes to it are declared. So is `browsingActivity`, "information about the websites users visit, such as specific URLs, domains": the add-on passes on the address of each HTTPS site as it loads in a tab, and of the active tab about once a minute, and the site of a sign-in the user asked it to remember. These are the same types as in the Chrome Web Store disclosure. Nothing goes to the developer or to any server. Firefox shows these types when the user installs the add-on.

Packages up to 0.10.4 do not declare `browsingActivity`. It takes effect with the next version you upload, which needs a higher `version` than the live one. People who already have the add-on are shown the added type when Firefox updates it ([Mozilla's guide](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)).

## Notes to reviewer

```text
This add-on works only with the desktop app Nuvori for Windows, which holds the user's vault. It talks to that app through native messaging (host "com.nuvori.desktop"). Its only network request fetches the icon of a website that has a saved login or passkey (no cookies, no referrer, at most once every 6 hours per site, never in a private window), and only while Website icons is on in Nuvori for Windows.

To test:
1. Install Nuvori for Windows (free) from the Microsoft Store: https://apps.microsoft.com/detail/9MWN4TC0RWQK
2. Open Nuvori and create a vault with any master password. Add a login for an HTTPS sign-in page, for example https://the-internet.herokuapp.com/login (username tomsmith, password SuperSecretPassword!).
3. Install the add-on and restart Firefox. Nuvori registers its native messaging host for Firefox by itself.
4. Open the sign-in page, click the username field, and choose the account from the Nuvori list.

Linter warnings:
- "offscreen.* is not supported" (3): the clipboard code calls chrome.offscreen only when it exists (Chrome). In Firefox, the background page clears the clipboard with navigator.clipboard instead.

Permissions:
- nativeMessaging: the only connection to the user's vault (Nuvori for Windows on the same PC). The add-on tells it the address of the site, to look up saved logins (declared as browsingActivity).
- https://*/*: a password manager must find sign-in fields on any HTTPS site. HTTP pages are excluded.
- scripting: fills the account chosen in the toolbar popup into the current page.
- storage, alarms: settings and site lists, the last 20 diagnostic events without usernames or passwords, the account name of a sign-in under way (up to 10 minutes), and details waiting to be saved and generated passwords not saved yet (passwords and card numbers encrypted by Nuvori for Windows; site, name and username not). Once a minute it retries those and asks Nuvori for Windows about the site in the active tab, to refresh the toolbar icon.
- webRequest (non-blocking): notices which sign-in provider the user chose on a site, such as "Continue with Google", so Nuvori can remind them next time. It uses page addresses only to recognize a provider's sign-in page and the return to the site, never blocks or changes a request, and ignores private windows. It asks before it remembers a new choice, and sends the choice only to Nuvori for Windows.
- clipboardWrite: Copy username, password or code in the popup. The clipboard is cleared about 30 seconds later.
- privacy (optional): asked for only when the user turns on "Use Nuvori instead of the browser's password manager".

The code is not minified, bundled or generated. The package is the source.
```

## Updates

1. Raise `version` in `extension/manifest.json`.
2. Run `scripts\package-extension.ps1 -Firefox`.
3. In the Developer Hub, open the add-on, choose **Upload New Version**, and upload the zip.
