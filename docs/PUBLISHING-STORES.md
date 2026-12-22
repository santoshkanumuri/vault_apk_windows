# Upload to the stores from the command line

Two scripts send finished packages to the stores and submit them for review:

| Store | Script | Package it sends |
| --- | --- | --- |
| Microsoft Store | `scripts\publish-msstore.ps1` | `artifacts\msix\Nuvori_<version>.0_x64_store.msix` from `scripts\package-msix.ps1 -Store` |
| Chrome Web Store | `node scripts/publish-extension.mjs chrome` | `artifacts\Nuvori_extension_<version>_chrome_web_store.zip` from `scripts\package-extension.ps1 -Store` |
| Firefox Add-ons | `node scripts/publish-extension.mjs firefox` | `artifacts\Nuvori_extension_<version>_firefox.zip` from `scripts\package-extension.ps1 -Firefox` |

Each store reviews the upload. The new version goes live when its review passes. The scripts only update existing listings; each store's first version was made by hand.

Every script takes `--check` (`-Check` for PowerShell). It signs in and prints the live version, and uploads nothing.

Keys stay outside the repository. The extension keys live in `%USERPROFILE%\.private-vault-signing\store-publishing.json` (or the path in `NUVORI_PUBLISHING_FILE`):

```json
{
  "chrome": { "clientId": "", "clientSecret": "", "refreshToken": "", "publisherId": "" },
  "firefox": { "apiKey": "", "apiSecret": "" }
}
```

## Microsoft Store: one-time setup

1. Install the CLI: `winget install Microsoft.DotNet.DesktopRuntime.9`, then `winget install "Microsoft Store Developer CLI"`.
2. In [Partner Center](https://partner.microsoft.com/dashboard), open **Account settings > Tenants** and associate a Microsoft Entra ID tenant. Create a new one if the account has none.
3. Open **Account settings > User management > Microsoft Entra applications**, add an application, and give it the **Manager** role. Note its **Tenant ID** and **Client ID**.
4. On the application's page, choose **Add new key** and copy the client secret. Partner Center shows it only once.
5. Find the **Seller ID** under **Account settings > Legal info > Developer**.
6. Run `msstore reconfigure --tenantId <tenant> --sellerId <seller> --clientId <client> --clientSecret <secret>`. The CLI keeps the secret in Windows Credential Manager.
7. Optional: `msstore settings --enableTelemetry false` turns off the CLI's telemetry.
8. Check: `powershell -File scripts\publish-msstore.ps1 -Check` prints the app (Store ID `9MWN4TC0RWQK`).

Upload: `powershell -File scripts\publish-msstore.ps1`. It replaces the package in a new submission, keeps the listing, and submits for certification. `-NoCommit` leaves the submission as a draft in Partner Center. The client secret expires (1 or 2 years); make a new key and run step 6 again.

## Chrome Web Store: one-time setup

The script uses the Chrome Web Store API v2 with an OAuth refresh token.

1. In the [Google Cloud console](https://console.cloud.google.com/), pick a project and enable the **Chrome Web Store API**.
2. Set up the **OAuth consent screen**: External, the app name, your email as support and developer contact. Add your Google account under **Test users**.
3. **Credentials > Create credentials > OAuth client ID**, type **Web application**, with `https://developers.google.com/oauthplayground` as an authorized redirect URI. Copy the client ID and secret.
4. Open the [OAuth Playground](https://developers.google.com/oauthplayground). In its settings (gear), tick **Use your own OAuth credentials** and enter the client ID and secret. Enter the scope `https://www.googleapis.com/auth/chromewebstore`, choose **Authorize APIs**, sign in with the account that owns the item, then **Exchange authorization code for tokens**. Copy the refresh token.
5. Copy the **Publisher ID** from the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) under **Account**.
6. Fill the `chrome` part of `store-publishing.json`.
7. Check: `node scripts/publish-extension.mjs chrome --check` prints the published and submitted versions of item `lpohaakdindhljdhpofnfmggbfllgdil`.

A consent screen left in **Testing** issues refresh tokens that expire after 7 days. Publish the consent screen (it needs no Google review for your own account) to keep the token.

Upload: `node scripts/publish-extension.mjs chrome`. It uploads the zip, waits for processing, and submits it for review.

## Firefox Add-ons: one-time setup

1. Sign in to the Developer Hub and open [Manage API Keys](https://addons.mozilla.org/en-US/developers/addon/api/key/). Generate new credentials.
2. Put the **JWT issuer** in `apiKey` and the **JWT secret** in `apiSecret` in the `firefox` part of `store-publishing.json`.
3. Check: `node scripts/publish-extension.mjs firefox --check` prints the live version of `password-fill@nuvori.santoshkanumuri.com`.

Upload: `node scripts/publish-extension.mjs firefox --notes "<release notes>"`. It uploads the zip as a listed version, waits for the validator, prints its errors and warnings, and creates the version. The 3 offscreen warnings are expected (see [FIREFOX-ADD-ONS.md](FIREFOX-ADD-ONS.md)).
