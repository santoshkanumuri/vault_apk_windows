<p align="center">
  <img src="app-icon.png" alt="Nuvori logo" width="110">
</p>

<h1 align="center">Nuvori for Windows</h1>

<p align="center"><b>Yours, by design.</b><br>
Your Nuvori vault on the PC, and in Chrome, Edge, Brave and Firefox.<br>
No Nuvori account, no server, no ads.</p>

<p align="center">
  <a href="https://nuvori.santoshkanumuri.com/"><img src="https://img.shields.io/badge/Website-nuvori.santoshkanumuri.com-2E7034" alt="Website"></a>
  <a href="https://apps.microsoft.com/detail/9MWN4TC0RWQK"><img src="https://img.shields.io/badge/Microsoft_Store-Windows-0078D4" alt="Get it from the Microsoft Store"></a>
  <a href="https://chromewebstore.google.com/detail/lpohaakdindhljdhpofnfmggbfllgdil"><img src="https://img.shields.io/badge/Chrome_Web_Store-Extension-4285F4?logo=googlechrome&logoColor=white" alt="Chrome Web Store"></a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/nuvori-password-fill/"><img src="https://img.shields.io/badge/Firefox_Add--ons-Extension-FF7139?logo=firefoxbrowser&logoColor=white" alt="Firefox Add-ons"></a>
  <a href="https://play.google.com/store/apps/details?id=com.application.private_vault"><img src="https://img.shields.io/badge/Google_Play-Android-34A853?logo=googleplay&logoColor=white" alt="Get it on Google Play"></a>
</p>

This repository is the **Windows app** and the **Nuvori Password Fill** browser extension. The Android app lives in [vault_apk](https://github.com/santoshkanumuri/vault_apk).

## Screenshots

<p align="center">
  <img src="store-assets/microsoft-store/screenshot-8-home-dark.png" alt="Home, dark mode" width="49%">
  <img src="store-assets/microsoft-store/screenshot-2-passwords.png" alt="Passwords" width="49%">
</p>
<p align="center">
  <img src="store-assets/microsoft-store/screenshot-3-codes-passkeys.png" alt="Authenticator codes and passkeys" width="49%">
  <img src="store-assets/microsoft-store/screenshot-5-sync.png" alt="Devices and sync" width="49%">
</p>
<p align="center">
  <img src="store-assets/chrome-web-store/screenshot-1-fill.png" alt="Browser extension filling a login" width="49%">
  <img src="https://raw.githubusercontent.com/santoshkanumuri/vault_apk/main/docs/assets/screenshots/02-nuvori-home-dark.png" alt="Nuvori for Android home" width="17%">
  <img src="https://raw.githubusercontent.com/santoshkanumuri/vault_apk/main/docs/assets/screenshots/04-nuvori-cards-dark.png" alt="Nuvori for Android cards" width="17%">
</p>

All screenshots show demo data only.

## Get Nuvori

| Platform | Get it |
|---|---|
| Windows 10 and 11 | [Microsoft Store](https://apps.microsoft.com/detail/9MWN4TC0RWQK) (latest) · [older installer (.exe / .msi)](https://github.com/santoshkanumuri/vault_apk_windows/releases/latest) |
| Chrome, Edge, Brave | [Chrome Web Store](https://chromewebstore.google.com/detail/lpohaakdindhljdhpofnfmggbfllgdil) |
| Firefox | [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/nuvori-password-fill/) |
| Android 10 or newer | [Google Play](https://play.google.com/store/apps/details?id=com.application.private_vault) · [direct APK](https://github.com/santoshkanumuri/vault_apk/tree/main/downloads) |

The extension works with Nuvori for Windows installed and unlocked on the same PC. Help and guides: [website](https://nuvori.santoshkanumuri.com/) · [FAQ](https://nuvori.santoshkanumuri.com/faq/) · [privacy policy](https://nuvori.santoshkanumuri.com/privacy/)

## Features

**The full vault on your PC**
- Passwords, cards (in their own colors), authenticator codes, passkeys, security questions, notes, photos and address details.
- Password and passphrase generator. Last 10 passwords per login, and Recently deleted for 30 days.
- Import from KeePass (`.kdbx`), and from the same browser and password-manager exports as Android.

**Browser extension: fill and save**
- Fills logins, cards, addresses and authenticator codes on HTTPS sites. A card's security code needs Windows Hello or the master password.
- Offers to save new sign-ups and to update changed passwords, including script sign-in buttons and password changes in a site's settings. It stays quiet when a login is already saved.
- Remembers which "Continue with Google", GitHub, Microsoft or Apple account you used on a site, and shows it as the provider's logo next time.

**Made for Windows**
- Windows Hello unlock, and a passkey provider for every browser and app (Microsoft Store build).
- Runs in the tray so browser filling keeps working. Quick search anywhere with **Ctrl+Shift+Space**.
- Optional auto-type of a login into desktop apps.

**Sync and backup, on your terms**
- Sync with up to six phones and two PCs over your Wi-Fi, end-to-end encrypted, with conflict review.
- Optional sync and scheduled backups through your own Google Drive. Google stores only encrypted files.

**Private by default**
- SQLCipher database, with Argon2id protecting the vault key. The extension never receives the vault key or the full vault.
- Light and dark themes with 16 accent colors, synced with your phone.

## Build from source

Prerequisites: Node.js 22+, Rust 1.88+ (MSVC), Microsoft C++ Build Tools, WebView2 Runtime, .NET 8 SDK, and Perl for the vendored OpenSSL build (`scripts\ensure-perl.ps1` finds it).

```powershell
npm install
npm test
npm run prepare:pairing
. .\scripts\ensure-perl.ps1
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri dev
```

- Installer: `npm run package:windows`. Store package: `scripts\package-msix.ps1 -Store`.
- Extension zips: `scripts\package-extension.ps1 -Store` (Chrome Web Store) or `-Firefox`.
- Google Drive sync needs `src-tauri/cloud-oauth.json`, which is not in Git. See [cloud sync](docs/CLOUD-SYNC.md).

More: [installation and distribution](docs/DISTRIBUTION.md) · [extension](extension/README.md)

## Repository layout

```text
src/              React interface
src-tauri/src/    Rust core: vault, sync, pairing, browser host, Windows integration
extension/        Browser extension (Chrome, Edge, Brave, Firefox)
pairing-helper/   .NET J-PAKE pairing helper
docs/             Distribution, cloud sync, store listings, release notes
store-assets/     Store screenshots and promo images
```

## Non-negotiable security rules

- The browser extension never receives the master key, vault key, or full vault.
- Being on the same Wi-Fi never grants trust. Users pair devices explicitly.
- Sync moves authenticated operations, not a live SQLite database file.
- Deletions are durable tombstone operations so another device cannot resurrect an item.
- The app must preserve concurrent conflicts for review instead of silently choosing a winner.
- Local secret changes stay in the encrypted vault until an authenticated peer path is connected.

## Third-party notices

Payment-network marks on cards are adapted from [svg-credit-card-payment-icons](https://github.com/aaronfagan/svg-credit-card-payment-icons) under the [Apache-2.0 license](docs/licenses/payment-icons-LICENSE.txt), except the American Express mark, which uses the [Simple Icons](https://simpleicons.org/) path under CC0 1.0; `scripts/make-network-marks.py` generates them from the Android app's copies. The RuPay logo comes from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:RuPay.svg) as a public-domain text logo; RuPay remains an NPCI trademark. Network names and logos identify stored cards and do not imply affiliation or endorsement.

Built-in website icons (`src/lib/site-icons.json`) are the CC0-licensed icons of [Simple Icons](https://simpleicons.org) 16.36.0, matched to domains from the [Tranco](https://tranco-list.eu) top-sites list (ID 46YVX) by `scripts/build-site-icons.py`. Brand names and logos belong to their owners and are shown only to identify a saved site.

Sign-in provider marks (`src/lib/sign-in-marks.json`, and the same block in `extension/signins.js`) are the CC0-licensed Google, Apple, GitHub, Facebook, X and Discord icons of [Simple Icons](https://simpleicons.org) 16.36.0, built by `scripts/build-sign-in-marks.py`. Simple Icons has no Microsoft, LinkedIn, Amazon or Slack mark, so those show a letter in a brand color. The marks only identify the sign-in method the user chose.

The passphrase generator uses the [EFF large word list](https://www.eff.org/dice) (`src/lib/eff-large-wordlist.txt`, the 7,776 words without their dice numbers) by the Electronic Frontier Foundation, under [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/).
