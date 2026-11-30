# Nuvori 2.3.2

Windows version 2.3.2. Browser extension version 0.8.0. Pairs with Android 2.3.5 (version code 76).

**Update every device in a sync group together.** The new sync features turn on only when every device announces them. Until then a group keeps the 2.3.1 behaviour.

## Fixes

- **Pairing after a device was removed.** When a device leaves, the phone changes the group's keys. Windows 2.3.1 then refused the phone's changes, so pairing failed with "snapshot checkpoint is invalid", and Wi-Fi and Google Drive stopped bringing changes to this PC. 2.3.2 reads them.
- **Sign-in methods in the extension:**
  - A Google popup that closes by itself, a popup that starts at Google's account chooser, and sign-ins through Firebase, Auth0, Okta or Cognito are now noticed.
  - The Google or Microsoft account is read when the sign-in page changes without a reload.
  - A page's keyboard shortcuts no longer react to typing in Nuvori's card (Netlify's "t" opened team search).
  - **Save** works with one click.
  - Sign-ins finished in the browser's own account dialog (Google One Tap and some "Sign in with Google" buttons in Chrome) are invisible to extensions. The extension and the **Sign-ins** page say so.

## New on Windows, as on Android

- **Change the master password** in **Settings > Security**, and **rename this PC** in the device list. While this PC shares its vault, the change is refused there.
- **When the managing phone changes the master password**, this PC keeps opening with its old password and pauses sync. After each unlock it asks for the new password. Once you type it, it becomes this PC's password and sync resumes.
- **Ask for the master password again** after a set time with Windows Hello: every unlock, after 1 day (the default) or after 1 week. The first unlock after this update asks for it once.
- **Slower tries after wrong master passwords:** the first 5 are free, then each waits longer, from 30 seconds up to 15 minutes, also after a restart. Windows Hello is not slowed.
- **Export encrypted backup** (`.pvault`) in **Settings > Your data**. Nuvori for Android restores it.
- **Google Drive backup** on a schedule (every hour, day, week or month) in **Settings > Your data**. The file is encrypted with your master password. This PC keeps its newest two backups.
- **Import passwords** from Chrome, Edge, Firefox, Safari, Bitwarden, 1Password, LastPass and KeePass exports, with a review before anything is saved.
- **Import authenticator codes** from Google Authenticator transfer QRs (camera or saved images), `otpauth://` links and Zoho OneAuth exports.
- **Duplicate** an item or a note. The copy leaves out the password, card number, security code and answer.
- **Find exact duplicate logins** in Settings and delete the copies you choose. They go to **Recently deleted**.
- **Link a login to its code:** the login's page shows the live code.
- **Set a photo as an item's cover.**
- **Expired and expiring cards** show on Home and on the card's page.
- **Passkey requests:** the activity page lists what Windows asked Nuvori's passkey provider, and why Nuvori did or didn't offer a passkey.
- **Help:** **More > Help** answers common questions, with a search box.

## Sync

- **Status:** the headline says "N changes from <device> haven't arrived here yet" until they have. Each device's own failure shows on its row. A Google Drive sign-in need shows on the headline, the tray and as a Windows notification.
- **Reliability:**
  - One change that can't apply no longer stops the others.
  - Waiting changes apply right after unlock.
  - One unreadable Google Drive file no longer stops a pass.
  - Google Drive refills itself when it lacks older changes.
  - A device that lost ground gets its changes again.
- **Before an idle or Windows-lock auto-lock**, this PC runs one Google Drive pass, at most 20 seconds, so its changes leave before it locks. Sleep still locks at once.
- **Edits to different fields merge.** Edits to different fields of the same login on two devices merge on their own. A conflict stays only when the same field changed to two different values, the type changed, or an edit met a delete.
- **Changes from a newer app version** are stored and applied after an update, and the sync page names the device. They no longer hold up that device's other changes.
- **Refusals:** a device that refuses what this PC sent says so, and the PC stops retrying at once.
- **Photo transfers** confirm their progress as they go.
- **New Wi-Fi port range:** Wi-Fi sync moves to ports 20000-32767. Older devices are still reached on the old port until every device has updated.
- **Only proven members:** only a device that proved it belongs to the group can hold the sync lock, so a stranger on the network can't stall sync.

## Security notes

- **The master password check** that the managing phone sends travels only inside the group's end-to-end encrypted, signed changes. Someone who already holds the group's sync key could try to guess the new password offline, at Argon2id cost, as with a Google Drive backup.
- **The Google Drive backup key** is derived once from the master password and kept inside the encrypted vault. After a password change, no backup uploads until you type the new password.
- **A `.pvault` file is as sensitive as the vault.** Keep it out of shared folders.

## Checks

- **Rust tests** (`cargo test --lib`): 552 pass. One test (`named_pipe_releases_only_one_selected_password_and_locks`) fails only while the installed Nuvori runs on the same PC, because both use the same pipe name.
- **Front-end:** `npm test` 328 pass, and `npx tsc --noEmit` is clean.
- **Extension end-to-end:** the 5 sign-in scenarios pass. 35 of 37 Chrome scenarios pass. L16 still expects in-page "Search all logins", which moved to the toolbar popup. S4 depends on a real website.
- **`.pvault` compatibility:** a `.pvault` written by this build was restored by Nuvori for Android's own restore code on an emulator. Logins, cards, codes, links, folders and photos came back, and a wrong password was refused.
- **Shared test vectors:** the field-merge, port, refusal and master-password vectors are byte-identical in both repositories.

## Downloads

- `artifacts/msix/Nuvori_2.3.2.0_x64_store.msix` (for Partner Center).
- The extension packages `artifacts/Nuvori_extension_0.8.0_chrome_web_store.zip` and `_firefox.zip`.
- Checksums: `artifacts/SHA256SUMS-2.3.2.txt`.

## Store listings to update

- **Chrome Web Store and Firefox Add-ons:**
  - No new permissions.
  - The new content script `guard.js` runs at `document_start` on https pages. It keeps a page's scripts from seeing keys and clicks inside Nuvori's own card, and it reads nothing from the page.
- **Microsoft Store:** add the new features to the description: password and code import, encrypted and Google Drive backups, master password change, duplicate cleanup and Help.
