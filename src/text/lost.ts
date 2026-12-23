/**
 * The managing phone is lost: what to do on this PC (pages/sync/LostManager.tsx), and the short lines at each
 * place that says only the managing device can change something. What they promise about leaving and pairing
 * again is run in src-tauri/src/lost_manager_tests.rs. Kept out of src/strings.ts to keep merges simple.
 */
export const lostText = {
  // The row on Devices & sync, and the rows elsewhere that lead to it.
  title: (phone: string) => `Lost ${phone}?`,
  row: "See how to go on without it",
  passwordRow: "Change this PC's master password without it",

  // The dialog
  lead: "This PC keeps working, and all its items stay here.",
  leadMarked: "This PC no longer takes changes from it. All its items stay here.",
  /** Under the lead, while the lock code is on. */
  lockCode: "Your lock code still opens your locked items. So does your master password.",
  another: "You have another phone or tablet",
  anotherSteps: (phone: string) => [
    ["On it:", "make it the managing device in Devices & sync."],
    ["Here:", `mark ${phone} as lost, then pair with it.`],
  ] as const,
  markAsLost: "Mark as lost",
  onlyThisPc: "This PC is all you have",
  onlyThisPcBody: "Leave the group. This PC keeps every item and lock, and you change its lock code, master password and Google account here. You can pair a new phone at any time.",
  notNow: "Not now",
  leave: "Leave the group",

  // Marked as lost: the banner on Devices & sync
  markedAnother: "On the phone or tablet that now manages your devices, tap Create QR. Then pair this PC with it below. This PC keeps its items, with no duplicates.",
  markedOnlyPc: "No phone or tablet any more? Leave the group. This PC keeps every item and lock, and you change its lock code, master password and Google account here.",

  /** While conflicts are open: the join drops them (vault.rs `keep_unapplied_before_joining`). */
  markedConflicts: "Review your sync conflicts before you pair. For an item you leave open, this PC's version stays and the other one goes to Recently deleted.",

  // The leave dialog
  leaveTold: (phone: string) => `${phone} is lost, so nothing waits for it. Afterwards you can change this PC's master password and Google account.`,
  leaveLead: "This PC stops syncing. Any other device keeps its copy.",
  emptyWarning: "Passwords, cards, codes, notes, passkeys, and photos are deleted from this PC. With your phone lost, this may be the only copy. This can't be undone.",
  photosNeverCame: (count: number) => count === 1
    ? "1 photo never reached this PC. Leaving gives it up here, unless the device that has it pairs with this PC again."
    : `${count} photos never reached this PC. Leaving gives them up here, unless the device that has them pairs with this PC again.`,
  inCharge: "Left the group. Your items are all here, and you change this PC's master password and Google account here now.",

  // One line after "change it on <phone>"
  onDevicesPage: "If you lost it, see Devices & sync.",
  onThisPage: "If you lost it, see Managing device below.",
  info: (phone: string) => `If you lost ${phone}, open Devices & sync and choose Lost ${phone}?`,
  infoHere: (phone: string) => `If you lost ${phone}, choose Lost ${phone}? below.`,
  scheduleLost: (phone: string) => `Set by ${phone}, which is marked as lost. The device that manages next sets it.`,
  waysMarked: (phone: string) => `${phone} is marked as lost. See how to set one without it`,
  unknownNewPassword: (phone: string) => `Lost ${phone} and don't know its new password?`,
  seeWhat: "See what to do",
} as const;
