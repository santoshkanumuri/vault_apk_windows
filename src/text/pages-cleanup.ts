/**
 * The pages outside Settings, cleaned up like Settings (UI cleanup, PR 6): Backups (Google Drive),
 * Check for updates and the update screen, Devices & sync, Recently deleted, Password health and
 * Sign-in methods. Each row keeps one short line; the longer explanation sits behind (i). Words the
 * screens already used come from src/strings.ts and src/text/*; only new or shortened ones are
 * here, kept out of src/strings.ts to keep merges simple.
 */
export const pagesCleanupText = {
  // Backups: Google Drive backup
  driveHowTitle: "How Drive backup works",
  driveAndroidBody: "Install Nuvori on a phone, sign in to the same Google account and restore the backup there. Drive backups restore on Android. On a PC, restore from a backup file you exported.",
  driveNotSetUp: "This build of Nuvori can't back up to Google Drive. Backup files still work.",
  driveConnectLine: "Sign in to the Google account you want the backups in.",
  intervalLabels: { hour: "Every hour", day: "Every day", week: "Every week", month: "Every month" },
  groupBackup: "Backup",
  groupRestore: "Restore",
  checkInfo: "Opens your newest Drive backup with the password you enter, to confirm it works. Nothing in your vault changes.",
  checkDialog: "Nuvori downloads this PC's newest Drive backup and opens it with the password you enter. Nothing in your vault changes, and nothing of the backup is kept.",
  restoreDriveTitle: "Restore from Google Drive",
  restoreDriveRow: "On your phone",
  backupFilesTitle: "Backup files",
  backupFilesRow: "Export or restore a .pvault file",

  // Devices & sync
  pairingInfoTitle: "How pairing works",
  pairingConnect: "Scan the QR from your phone, or show a QR for your phone to scan. Both must be on the same Wi-Fi.",
  pairingConfirm: "Make sure both screens show the same code. Same Wi-Fi never grants trust on its own.",
  pairingImport: "This PC receives an encrypted copy and keeps any items it already has. Items already on your phone are not added twice.",
  waitingForKeysLine: "Changes made here stay on this PC until they arrive.",
  needsUpdateTitle: (changes: string, from: string, one: boolean) => `${changes} from ${from} ${one ? "needs" : "need"} a newer Nuvori`,
  needsUpdateDevices: (count: number) => `${count} devices`,
  needsUpdateBody: (one: boolean) => `Update Nuvori on this PC to apply ${one ? "it" : "them"}. Other changes still sync.`,
  setAsideTitle: (changes: string) => `${changes} couldn't be read`,
  setAsideBody: "Tried again on each sync. Update Nuvori on this PC and on your phone.",
  setAsideInfo: (one: boolean) => `Nuvori set ${one ? "it" : "them"} aside and tries again on each sync. Other changes still sync.`,
  addDeviceTitle: "Add or remove a device",
  addDeviceValue: (phone: string) => `On ${phone}`,
  addDeviceInfo: "Only the managing device adds and removes devices; this PC can't.",
  groupOptions: "Sync options",
  groupDrive: "Google Drive sync",
  driveOff: "Sync when your devices are apart",
  driveInfoTitle: "Google Drive sync",
  driveWorksAnywhere: "Your phone and this PC sync through your Drive when they are not on the same Wi-Fi.",
  driveEncrypted: "Every change is encrypted on this PC before it is uploaded. Your Drive holds encrypted changes only.",
  driveFolder: "Nuvori can't see or change your other Drive files.",
  driveSameAccount: "Sign in to the same Google account on each device.",
  drivePhone: "On your phone, open Settings > Devices & sync and connect the same Google account. Changes then sync through Drive whenever a device is unlocked and online.",
  groupManaging: "Managing device",
  lostRow: "Stop taking its changes. You can undo this.",
  leaveRow: "Keep this PC's items or start with an empty vault",

  // Check for updates
  storeAutoRow: "Daily, while Nuvori runs",
  storeAutoInfo: "Once a day while Nuvori runs, Nuvori asks the Microsoft Store whether an update is waiting. Nothing from your vault is sent. With this off, it asks only when you select Check now. The Store can still update Nuvori on its own.",
  storeInfoTitle: "How updates arrive",
  githubAvailable: (version: string, current: string) => `Version ${version} is available. You have ${current}.`,
  githubReleaseInfo: "Download the installer from the release page and run it over this one.",
  githubDailyRow: "Daily, while Nuvori runs. GitHub sees your PC's IP address.",
  githubDailyInfo: "While Nuvori runs, it asks GitHub once a day and tells you here when a new version is out. With this off, it asks only when you select Check now.",
  checked: (ago: string) => `Checked ${ago}`,
  // The screen after unlock
  storeHow: "Update opens the Microsoft Store, where you can install it.",
  githubHow: "Update opens the release page. Run the installer there over this one.",
  later: "It's also in Settings > About > Check for updates.",

  // Recently deleted
  trashLine: (days: number) => `Items stay here for ${days} days`,
  trashInfoTitle: "Recently deleted",

  // Sign-in methods
  signInsLine: "Which account you used to sign in to each site",
  signInsInfoTitle: "Sign-in methods",
  signInsEmpty: "Use “Continue with Google” or another provider on a site, then choose Save when the extension asks.",
} as const;
