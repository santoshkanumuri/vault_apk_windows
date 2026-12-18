/**
 * UI cleanup, phase 2: Devices & sync, pairing, passkey requests and the import dialogs. Each
 * screen keeps short lines in view; the longer explanation sits behind (i). Words the screens
 * already used come from src/strings.ts and src/text/*; only new or shortened ones are here, kept
 * out of src/strings.ts to keep merges simple.
 */
export const p2SyncText = {
  // Pairing: short numbered steps, the detail behind (i)
  stepsLabel: "Steps",
  scanSteps: (createQr: string) => [
    `On your phone, open Devices & sync > ${createQr}`,
    "Scan it here, or paste its link below",
    "Enter your phone's master password",
  ],
  scanInfoTitle: "Scanning your phone's QR",
  scanInfo: "Scan the QR with this PC's camera, or choose a saved picture of it. If neither works, copy the setup link on your phone and paste it below.",
  showSteps: (showQr: string, scanWindowsQr: string) => [
    "Enter your phone's master password",
    `Choose ${showQr}`,
    `On your phone, choose ${scanWindowsQr}`,
  ],
  showInfoTitle: "Showing a QR to your phone",
  showInfo: (scanWindowsQr: string) => `Use this when your phone can't reach this PC. This PC shows a QR, and your phone scans it from Devices & sync > ${scanWindowsQr}.`,
  offering: (scanWindowsQr: string) => `On your phone, open Devices & sync > ${scanWindowsQr} and point it at this code.`,
  phonePasswordHint: "After pairing, this PC opens with this password too.",

  // Devices & sync
  addressBlank: "Leave blank to find devices automatically",
  removedBy: (by: string, at: string) => `Removed by ${by}${at}. Your items stay on this PC.`,
  removedInfoTitle: "Syncing again",
  removedInfo: "To sync again, pair from your phone. This PC joins as a new device, and its items are added to the group as new copies.",
  removedKept: (items: string, one: boolean) => `${items} from your other devices hadn't finished syncing. ${one ? "It's" : "They're"} in Recently deleted: restore ${one ? "it" : "them"} within 30 days.`,
  cleanupInfoTitle: "Removing a device",

  // Passkey requests (Activity)
  requestsInfoTitle: "Passkey requests",

  // Import passwords
  passwordLine: "You review every login before it's saved.",
  passwordInfoTitle: "What you can import",
  matchLine: "Match each heading to a column.",
  matchInfoTitle: "Matching columns",
  changedTitle: "Changed passwords",
  changedInfoTitle: "Changed passwords",
  ambiguousLine: "Logins with multiple matches are left as they are.",

  // Import from KeePass
  keepassLine: "KeePassXC, KeePass 2, KeePassDX or Strongbox (.kdbx)",
  keepassInfoTitle: "Importing from KeePass",
  keepassPrivate: "The file is opened on this PC only and is not stored.",
  keepassSlow: "Opening can take a few seconds.",
  keepassHoldsInfoTitle: "What gets imported",
  keepassLogins: "Logins",
  keepassCodes: "Authenticator codes",
  keepassCodesInfo: "Codes are linked to their logins.",
  keepassNotes: "Notes",
  keepassNotesInfo: "Entries without a password become notes.",

  // Import authenticator codes
  authSteps: [
    "In Google Authenticator, choose Transfer accounts > Export accounts",
    "Read every QR page with the camera, or choose saved pictures of them",
  ],
  authInfoTitle: "Other ways to import",
  reviewLine: "Check a code on each site before you delete the original.",
  reviewInfoTitle: "Before you delete the originals",
} as const;
