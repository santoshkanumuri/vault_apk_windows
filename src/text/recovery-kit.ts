/**
 * Recovery Kit (recovery_kit_commands.rs, pages/RecoveryKit.tsx, pages/RecoveryKitUnlock.tsx). A kit
 * is a key on paper that opens this PC's vault in place of a forgotten master password. Messages
 * about a typed key never repeat the key; only a wrong character is named, from the field itself.
 */
export const recoveryKitText = {
  // Settings > Security
  title: "Recovery Kit",
  rowOff: "Off. A kit on paper lets you set a new master password on this PC if you forget it.",
  rowOn: (kitId: string, made: string) => `On. Kit ID ${kitId}, made ${made}. It opens this PC only.`,
  rowNewer: "A newer version of Nuvori made this PC's kit. Update Nuvori to use or change it.",
  rowChecking: "Checking this PC's kit.",
  make: "Make a kit",
  addExisting: "Add a kit you have",
  check: "Check",
  makeNew: "Make a new kit",
  remove: "Remove",
  moreChoices: "More Recovery Kit choices",

  // One card at setup, one at Google Drive turn-on, each shown once (spec 7.1).
  setupCardTitle: "Make a Recovery Kit?",
  setupCardBody: "If you ever forget your master password, a Recovery Kit kept on paper lets you set a new one on this PC. It's optional.",
  driveCardTitle: "Add a Recovery Kit to your backups?",
  driveCardBody: "These backups open with your master password. With a Recovery Kit, backups made from then on also open with the kit, if you forget the password. It's optional.",
  notNow: "Not now",

  // Make a kit (spec 6.2, 6.4 and 7.1)
  makeTitle: "Make a Recovery Kit",
  makeNewTitle: "Make a new Recovery Kit",
  explainLead: "A Recovery Kit is a key you write down or print. It opens this PC's vault without your master password, so you can set a new one.",
  explainWarning: "Anyone who has this kit and your unlocked PC, a copy of its files, or your Google Drive backups can open your vault without your master password. Keep it on paper somewhere safe, like your passport. Don't photograph it, email it or store it in a notes app. If you lose it, make a new kit.",
  thisPcOnly: "The kit is for this PC only. Your phone and other devices keep their own way back in.",
  replaces: (kitId: string) => `This replaces kit ${kitId}. Once the new kit is saved, kit ${kitId} no longer opens this PC.`,
  exportedBefore: "Backup files you exported before today still open with the old kit. Delete them if the old kit may be lost.",
  makeAction: "Make a Recovery Kit",
  makeNewAction: "Make a new kit",
  passwordLead: "Enter your master password to continue.",
  masterPassword: "Master password",
  continue: "Continue",
  preparing: "Making the kit. This takes a few seconds.",

  // The key on screen (spec 1.4 and 7.3)
  showTitle: "Write down your Recovery Kit",
  showLead: "Write the key on paper exactly as shown, or print it. Nuvori shows it only now.",
  keyLabel: "Recovery key",
  groupLabel: (group: number, characters: string) => `Group ${group}: ${characters}`,
  kitId: "Kit ID",
  made: "Made",
  pc: "PC",
  print: "Print",
  written: "I've written it down",
  printWarningTitle: "Print on paper",
  printWarning: "If you choose Save as PDF or Print to PDF, that file opens your vault. Print on paper.",
  printAnyway: "Print",

  // The printed page (spec 7.3): no vault ID, account, email or QR code.
  printTitle: "Nuvori Recovery Kit",
  printHowTitle: "How to use it",
  printHow: "On this PC's lock screen, choose Forgot the password or starting over?, then Use your Recovery Kit. Type the key, then set a new master password. To restore a backup made while this kit was on, choose Restore from backup in Settings, then Use Recovery Kit instead.",
  printNever: "Nuvori never asks for this kit anywhere else. No person, email or website from Nuvori will ever ask for it.",

  // Typing it back (spec 6.2 step 4)
  typeBackTitle: "Type the key back",
  typeBackLead: "Type the whole key from your paper. This checks it's written down correctly.",
  count: (symbols: number) => `${symbols} of 28 characters`,
  back: "Back",
  save: "Save kit",
  saving: "Saving the kit.",
  done: (kitId: string) => `Recovery Kit is on. Kit ID ${kitId}.`,
  replaced: (kitId: string) => `New Recovery Kit is on. Kit ID ${kitId}.`,

  // Key field errors (spec 1.5). Too short, too long and typos come from the app.
  invalidCharacter: (character: string) => `“${character}” isn't used in Recovery Kit keys. Check this character on your printed kit.`,
  tooShort: "The key is too short. It has 28 characters, in 7 groups of 4.",
  tooLong: "The key is too long. It has 28 characters, in 7 groups of 4.",
  failed: "That didn't work. Nothing changed.",

  // Check (spec 6.3)
  checkTitle: "Check your Recovery Kit",
  checkLead: "Type the key from your kit. Nothing is saved, and no password is needed.",
  checkAction: "Check kit",
  checked: (kitId: string, made: string) => `This kit opens this PC. Kit ID ${kitId}, made ${made}.`,
  close: "Close",

  // Remove (spec 6.5)
  removeTitle: "Remove the Recovery Kit?",
  removeBody: "The kit will no longer open this PC. Backups made from now on won't open with it.",
  removeAction: "Remove kit",
  removed: "Recovery Kit removed.",

  // Add a kit you have (spec 6.6)
  addTitle: "Add a kit you have",
  addLead: "Type a Recovery Kit you made earlier on this PC, then your master password. It becomes this PC's kit.",
  addReplaces: (kitId: string) => `This replaces kit ${kitId}.`,
  addAction: "Add kit",
  added: (kitId: string) => `Recovery Kit added. Kit ID ${kitId}.`,

  // One-time notices after an unlock
  removedNoticeTitle: "Recovery Kit removed",
  removedNotice: "This PC's Recovery Kit no longer matched the vault, so Nuvori removed it. Make a new kit in Settings > Security if you want one.",
  offerTitle: "Your new master password is set",
  offerBody: "Your Recovery Kit still opens this PC. If someone else may have seen it, you can make a new one.",
  ok: "OK",

  // Lock screen (spec 5.1)
  lockChoice: "Use your Recovery Kit",
  lockChoiceDetail: "Type the key from your kit, then set a new master password. Everything on this PC is kept.",
  lockTitle: "Use your Recovery Kit",
  lockLead: "Type the 28-character key from your kit.",
  open: "Open",
  backToChoices: "Back",

  // After a kit unlock: the one screen (spec 5.2)
  newPasswordTitle: "Set a new master password",
  newPasswordLead: "Your Recovery Kit opened this PC's vault. Set a new master password to finish; nothing else opens until you do.",
  newPassword: "New master password",
  confirmPassword: "Confirm new master password",
  passwordsDontMatch: "The passwords don't match.",
  newPasswordKeepKit: "Your kit keeps working. Keep it somewhere safe.",
  setPassword: "Set password",
  settingPassword: "Saving the new master password. This takes a few seconds.",
  cancel: "Cancel",
  lock: "Lock",
  unlocked: "New master password set. Vault unlocked.",
  pairedTitle: "Set the new password on your phone first",
  paired: (phone: string) => `Set a new master password on ${phone} first (Settings > Security > Forgot your master password?). Then open this PC with your Recovery Kit again, and it will ask for that password.`,
  pairedNote: "This PC is paired, so its master password changes only on the phone that manages your devices.",
  tryAgain: "Try again",
  stillWaiting: "This PC hasn't received a new master password yet.",
  switchTitle: "Enter your phone's new master password",
  switchLead: (phone: string) => `${phone} has a new master password. Enter it to unlock this PC.`,
  phonePassword: "Phone's new master password",
  switchAction: "Unlock",
  sessionEnded: "The Recovery Kit screen closed. Nothing changed.",

  // Restore (spec 5.3)
  useKitInstead: "Use Recovery Kit instead",
  usePasswordInstead: "Use the backup password instead",
  restoreKeyHint: "The key from the kit that was on when the backup was made.",
  restoreOfferTitle: "Use this Recovery Kit on this PC too?",
  restoreOfferBody: "The kit you just used can also open this PC's vault if you forget its master password. Enter this PC's master password to add it.",

  // Google Drive card (spec 4.7)
  driveKitChangedTitle: "This PC's Recovery Kit changed",
  driveKitChanged: "This PC's Recovery Kit changed, so Google Drive backup needs your master password once to keep backing up.",
} as const;

/** Help answers (lib/help.ts). */
export const recoveryKitHelp = {
  section: "Recovery Kit",
  whatQuestion: "What is a Recovery Kit?",
  whatAnswer:
    "A key on paper that opens this PC's vault without your master password, so you can set a new one if you forget it. It's off unless you make one, in Settings under Security. It works on this PC only: your phone and other devices need their own. Anyone who has the kit and this PC, a copy of its files, or your Google Drive backups can open your vault, so keep it on paper somewhere safe, like your passport, and don't photograph it, email it or keep it in a notes app.",
  forgotQuestion: "How do I use my Recovery Kit if I forget my master password?",
  forgotAnswer:
    "On the unlock screen, choose Forgot the password or starting over?, then Use your Recovery Kit, and type the 28-character key. Then set a new master password: nothing else opens until you do, and everything on this PC is kept. The kit keeps working afterwards. If this PC is paired, its master password changes only on the phone that manages your devices: set the new one there first, then use the kit here again.",
  backupQuestion: "Do my backups open with the Recovery Kit?",
  backupAnswer:
    "Backups made while a kit is on open with your master password and with the kit: encrypted backups you export, and Google Drive backups. To restore one with the kit, choose Restore from backup in Settings, then Use Recovery Kit instead. Making a new kit or removing it stops the old kit opening this PC and future backups, and this PC's older Google Drive backups go once a new one is up. Files you exported earlier still open with the old kit, so delete them if it may be lost.",
  phishingQuestion: "Will Nuvori ever ask me for my Recovery Kit?",
  phishingAnswer:
    "Nuvori never asks for your Recovery Kit except on its own lock screen or restore screen. No person, email or website from Nuvori will ever ask for it. If anything else asks for it, don't type it, and make a new kit in Settings under Security if you already did.",
  goLabel: "Open Security settings",
  backupsLabel: "Open Backups",
} as const;
