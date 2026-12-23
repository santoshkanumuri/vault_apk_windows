/**
 * Places in Settings that search finds (lib/searchEverything.ts). Each one opens its Settings page.
 * The words are what someone might type for it besides its title. Kept out of src/strings.ts to keep
 * merges simple.
 */
export const settingsPlacesText = {
  waysBackIn: { title: "Ways back in", hint: "What brings your vault back on a bad day", words: "ways back in lost pc forgot master password backup recovery restore" },
  security: { title: "Lock & unlock", hint: "Windows Hello, auto-lock and copied secrets", words: "security lock locking protect protection unlock" },
  hello: { title: "Windows Hello", hint: "Unlock with your face, fingerprint or PIN", words: "hello fingerprint face pin biometric unlock" },
  masterPassword: { title: "Change master password", hint: "In Lock & unlock", words: "master password change new forgot" },
  lockCode: { title: "Lock code", hint: "A code for chosen notes, questions and PINs", words: "lock code pin private hide note question keypad scramble digits" },
  recoveryKit: { title: "Recovery Kit", hint: "A paper key for a forgotten password", words: "recovery kit forgot lost emergency print paper" },
  autoLock: { title: "Auto-lock", hint: "Lock after a while without use", words: "auto lock timeout idle minutes inactivity" },
  clipboard: { title: "Clear copied secrets", hint: "Clear the clipboard after copying", words: "clipboard copy copied clear seconds" },
  quickSearch: { title: "Quick search shortcut", hint: "Search your vault from any app", words: "quick search shortcut hotkey keyboard global" },
  autoType: { title: "Auto-type", hint: "Type a login into a desktop app", words: "auto type autotype desktop app hotkey keyboard" },
  passkeyProvider: { title: "Passkeys in Windows", hint: "Sign in with passkeys saved in Nuvori", words: "passkey passkeys provider windows webauthn" },
  screenCapture: { title: "Allow screenshots of Nuvori", hint: "In Lock & unlock", words: "screenshot screen capture recording share" },
  browser: { title: "Browser extension", hint: "Fill logins in Chrome, Edge and Firefox", words: "browser extension chrome edge firefox brave reconnect fill autofill" },
  theme: { title: "Theme", hint: "Light, dark or like Windows", words: "theme dark light mode appearance" },
  colors: { title: "Accent color", hint: "Accent and background colors", words: "accent color colour background appearance" },
  siteIcons: { title: "Website icons", hint: "In Appearance", words: "website site icons logos favicon" },
  startAtSignIn: { title: "Start Nuvori when you sign in to Windows", hint: "In General", words: "start startup sign in windows boot launch" },
  importPasswords: { title: "Import", hint: "Passwords, KeePass and authenticator codes", words: "import csv bitwarden keepass chrome export move codes authenticator" },
  export: { title: "Export encrypted backup", hint: "In Backup & restore", words: "export backup file save copy pvault" },
  restore: { title: "Restore from backup", hint: "In Backup & restore", words: "restore backup pvault replace" },
  exportPlain: { title: "Export", hint: "Unencrypted copies for other apps", words: "export csv unencrypted plain codes otpauth" },
  duplicates: { title: "Find duplicate logins", hint: "In Password tools", words: "duplicate duplicates copies same identical" },
  trash: { title: "Recently deleted", hint: "Restore deleted items", words: "trash bin deleted restore undo" },
  about: { title: "About Nuvori for Windows", hint: "Version and build", words: "about version build privacy" },
  updates: { title: "Check for updates", hint: "New versions of Nuvori", words: "update updates upgrade version new release" },
  danger: { title: "Reset this PC's vault", hint: "In General", words: "reset delete erase remove vault start over danger" },
} as const;
