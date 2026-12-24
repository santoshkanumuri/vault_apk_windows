/**
 * Settings as a list of pages (pages/SettingsPage.tsx, pages/SettingsHome.tsx, lib/settingsSections.ts):
 * the list's groups and rows, each page's title, and the short lines and (i) texts of the rows that
 * were rewritten for it. Rows keep one short line; the longer explanation sits behind (i). Kept out
 * of src/strings.ts to keep merges simple.
 */
export const settingsPagesText = {
  settings: "Settings",

  // The list
  groupSecurity: "Security",
  groupAutofill: "Autofill & passkeys",
  groupDevices: "Devices",
  groupData: "Data",
  groupApp: "App",
  lockTitle: "Lock & unlock",
  lockRow: "Windows Hello, auto-lock and master password",
  kitTitle: "Recovery Kit",
  autofillTitle: "Autofill & browser",
  autofillRow: "Browser extension and auto-type",
  passkeysTitle: "Passkeys",
  passkeysRow: "Passkeys in Windows and saved passkeys",
  devicesTitle: "Devices & sync",
  backupTitle: "Backup & restore",
  backupRow: "Google Drive and backup files",
  importTitle: "Import",
  importRow: "Passwords, KeePass and authenticator codes",
  exportTitle: "Export",
  exportRow: "Unencrypted copies for other apps",
  toolsTitle: "Password tools",
  toolsRow: "Password health and duplicate logins",
  trashTitle: "Recently deleted",
  trashRow: "Kept 30 days",
  appearanceTitle: "Appearance",
  appearanceRow: "Theme, colors and website icons",
  generalTitle: "General",
  generalRow: "Startup, quick search and activity",
  helpTitle: "Help",
  aboutTitle: "About",
  on: "On",
  off: "Off",
  version: (version: string) => `Version ${version}`,

  // Lock & unlock
  groupUnlock: "Unlock",
  groupLocking: "Locking",
  groupPrivacy: "Privacy",
  hello: "PIN, face or fingerprint",
  helloInfo: "Windows Hello opens the vault on this Windows account. Your master password still works, and Nuvori asks for it again after the time you choose.",
  askAgainTitle: "Ask for the master password",
  askAgainInfo: "In between, Windows Hello unlocks the vault, for up to 1 week.",
  changePaired: (phone: string) => `Change it on ${phone}`,
  changePairedInfo: (phone: string) => `Paired devices keep the same master password, so it changes on ${phone}, under Settings > Lock & unlock. This PC asks for the new one at the next sync. To give this PC a password of its own, leave the sync group on the Devices & sync page; it keeps every item. Windows Hello can't set a new one on a paired PC either.`,
  keepSyncingWarning: "Anyone signed in to your Windows account could sync as this PC.",
  autoLockNever: "Stays unlocked until you lock or quit Nuvori.",
  autoLockInfo: "Counted from your last mouse or keyboard use. Nuvori also locks whenever Windows locks or the PC sleeps, unless you choose Never.",
  clipboardInfo: "Clears a copied password, code or card number after this many seconds, while Nuvori is open.",
  screenshotsAllowed: "Screenshots can capture revealed passwords.",
  screenshotsThisRun: "On until Nuvori closes, because it started with --allow-screencapture.",
  screenshotsInfo: "Nuvori's windows normally show as blank in screenshots, screen sharing and Windows Recall. Turn this on only while you need it, and off again when you're done. PINs, the lock code's keypad and an open locked item stay out of them either way.",

  // Recovery Kit
  kitOn: (kitId: string, made: string) => `On · Kit ${kitId}, made ${made}`,
  kitOff: "Lets you reset a forgotten master password",
  kitInfo: "A key on paper that opens this PC's vault without your master password, so you can set a new one. It opens this PC only. Your phone and other devices keep their own way back in.",
  kitCheck: "Check the kit",
  kitRemove: "Remove the kit",

  // Autofill & browser
  groupExtension: "Browser extension",
  groupBrowsers: "Browsers",
  groupDesktopApps: "Desktop apps",
  groupTroubleshooting: "Troubleshooting",
  browsersInfoTitle: "Connecting a browser",
  reconnectTitle: "Reconnect all browsers",
  signInsRow: "Remember which “Continue with” account you use",
  signInsInfo: "The extension asks to remember when you use “Continue with Google”, GitHub or another provider, and reminds you on that site next time. Never in private windows.",
  autoTypeRow: "Fill logins in desktop apps",
  autoTypeInfo: (shortcut: string) => `In an app's sign-in window, press ${shortcut} and pick a login. Nuvori types it into that window only.`,
  pressEnterRow: "Submit the form after typing",
  pressEnterInfo: "Signs in right away. Turn this off to check the form first.",

  // Passkeys
  passkeysOff: "Turn on Nuvori in Windows Settings",
  passkeysInfo: "Windows offers your Nuvori passkeys in every browser and app on this PC. Windows asks you to turn Nuvori on once, under Passkey managers.",
  passkeysNotRegistered: "Windows didn't accept Nuvori. Restart Nuvori.",
  passkeysNotRegisteredInfo: "Windows didn't accept Nuvori as a passkey manager. Restart Nuvori, or see the activity log for what Windows said.",
  passkeysUnsupported: "Needs a newer version of Windows 11",
  passkeysInstallerBuild: "Needs the Microsoft Store build",
  passkeysInstallerBuildInfo: "Signing in with passkeys on this PC needs the Microsoft Store build of Nuvori. Your passkeys still sync.",
  savedPasskeys: "Saved passkeys",

  // Backup & restore
  exportBackupRow: "Encrypted .pvault file",
  exportBackupInfo: "The file opens with your master password at the time, or with your Recovery Kit if this PC had one then, on this PC or in Nuvori for Android.",
  restoreRow: "Replace this vault from a .pvault file",

  // Import
  keepassRow: "KeePass or KeePassXC (.kdbx)",

  // Export
  exportLoginsRow: "CSV for other password managers",
  exportCodesRow: "otpauth links, one per line",

  // Password tools
  healthRow: "Reused, weak and old passwords",
  duplicatesTitle: "Find duplicate logins",
  duplicatesRow: "Logins that match exactly",
  duplicatesInfo: "Finds logins whose saved fields, tags, folders and website all match. IDs and the dates an item was made or opened are ignored. A login with a photo is never included. Copies you delete go to Recently deleted.",

  // Appearance
  colorsInfoTitle: "Colors",
  websiteIconsInfoTitle: "Website icons",

  // General
  groupReset: "Reset",
  startAtSignIn: "Waits in the tray, locked",
  startAtSignInInfo: "Nuvori starts in the tray with your vault locked, so the shortcuts and the browser extension work right away. Sync and backups run once you unlock.",
  startAtSignInDisabledByUser: "Turned off in Windows Settings under Apps > Startup",
  startAtSignInEnabledByPolicy: "Your organization starts Nuvori when you sign in",
  quickSearchRow: "Search from any app",
  quickSearchInfo: (shortcut: string) => `Press ${shortcut} in any app to open Nuvori's search, with that app's logins first. A locked vault asks for your password first. Nuvori reads the window's title when you press the shortcut and forgets it when search closes.`,
  useCountsRow: "On this PC only",
  useCountsInfo: "The Passwords list shows how often you used each login, on all your devices. With this off, the Most used flame and the order stay.",
  resetUseCountsRow: "On all your devices",
  resetVaultRow: "Deletes everything on this PC. Other devices keep theirs.",

  // About
  buildLine: (version: string, store: boolean) => `Version ${version} · ${store ? "Microsoft Store build" : "Installer build"}`,
  installerBuildWarning: "If its uninstaller offers “Delete the application data”, leave that unticked: it deletes the vault both builds share.",
  installerBuildInfo: "Starting the installer build opens this Store build, so you can keep it or uninstall it. In Installed apps, the Store build shows a four-part version such as 2.1.9.0.",
  protects: "How Nuvori protects you",

  // A shortcut an update moved
  shortcutMoved: (to: string) => `Changed to ${to}`,
  shortcutMovedInfoTitle: "Why the shortcut changed",
} as const;
