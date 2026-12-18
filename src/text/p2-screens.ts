/**
 * Phase 2 of the UI cleanup: the screens outside Settings (Home, More, search, the lock screen and its
 * prompts, Recently deleted, Activity, Sign-in methods, Cards, and the backup, export and restore
 * dialogs). Each screen keeps one short line where it had a paragraph; the longer words moved behind
 * an (i) button, and warnings stay in view. Words the screens already used come from src/strings.ts
 * and src/text/*; only new or shortened ones are here, kept out of src/strings.ts to keep merges simple.
 */
import { plural } from "../lib/format.ts";

export const p2ScreensText = {
  // Search (Ctrl+K): the footer keeps moving and opening; the copy keys are behind (i).
  keyMove: "move",
  keyOpen: "open",
  keysTitle: "Copy keys",
  keyCopySecret: "copies the password or other secret",
  keyCopyUsername: "copies the username",
  keyCopyPassword: "copies the password",
  keyCopyCode: "copies the one-time code",

  // Lock screen
  createLead: "Pick a master password you'll remember. It can differ from your phone's.",
  lockNoRecovery: "Nuvori can't recover it. Start fresh on this PC, then pair with your phone again to get its items back.",
  kitChoiceDetail: "Everything on this PC is kept.",

  // First run on a PC with no vault
  firstRunIntro: "Do you already use Nuvori on your phone?",
  phoneChoice: "Pair to copy your vault to this PC",
  newChoice: "Create a vault with a new master password",
  phoneLead: "This PC uses the same master password as your phone. You pair next.",

  // Settings > Change master password > Don't remember it?
  forgotLead: "Windows Hello confirms it's you instead of your current password.",

  // After unlocking with a master password that fails the rule
  weakBody: "Anyone with a copy of a backup or export can keep guessing at it. Four or more random words make a strong one.",
  weakInfoTitle: "About this check",

  // Check a backup
  checkLead: "Opens your newest Drive backup to confirm it works. Nothing changes.",
  checkPasswordHint: "Usually your current master password.",
  checkOpened: (items: number, photos: number, made: string) => `${plural(items, "item")}, ${plural(photos, "photo")}, made ${made}.`,

  // Find duplicate logins
  duplicatesFound: (copies: number, sets: number) =>
    `${plural(copies, "removable copy", "removable copies")} in ${plural(sets, "set")}. The oldest copy in each set stays.`,
  duplicatesInfoTitle: "What counts as a copy",
  duplicatesInfo: "Every saved field and folder matches. Nothing is selected until you choose it.",

  // Get the extension
  installStep: "Install Nuvori Password Fill.",
  installInfoTitle: "Installing the extension",

  // Recently deleted
  trashFootnote: "Kept on this PC only. Photos aren't kept.",
  trashInfoMore: "Logins keep their previous passwords, and passkeys come back as they were.",
  joinBody: (one: boolean) => `Your phone's version is kept. Restore this PC's version as a new item, or delete ${one ? "it" : "them"}.`,
  joinInfoTitle: "Why this needs review",
  joinInfo: (one: boolean) =>
    `When this PC joined your phone's vault, your phone had another version of ${one ? "this item" : "these items"}. Compare, then restore this PC's version as a new item, or delete it. ${one ? "It stays" : "They stay"} here until you choose.`,

  // Activity
  activityEmpty: "Events are kept until you close Nuvori.",
  activityUnavailable: "The log couldn't be read.",

  // Sign-in methods
  signInsOffBody: "Saved methods stay until you forget them.",
  signInsEmpty: "Sign in with Google or another provider, then choose Save.",
  signInsUnavailable: "Nuvori couldn't read them. Try again, or restart Nuvori.",
  accountHint: "Email or user name. Leave it empty if you don't know.",

  // Cards
  cardsEmptyLine: "Number, expiry and security code, encrypted.",
  cardsEmptyInfoTitle: "Cards in Nuvori",
  cardsKeysTitle: "Copy keys",
  keepOrDelete: "Keep it for refunds and disputes, or delete it.",
  keepInfoTitle: "Old cards",
  keepInfo: "Home stops reminding you about this card either way.",
} as const;
