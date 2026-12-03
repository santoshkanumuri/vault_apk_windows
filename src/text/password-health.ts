// On-screen text for Password health (PWD-1). Kept out of src/strings.ts to keep merges simple.

const logins = (count: number) => (count === 1 ? "1 login" : `${count} logins`);

export const passwordHealthText = {
  title: "Password health",
  settingsRowTitle: "Reused, weak and old passwords",
  settingsRow: "Checked on this PC only. Nothing is sent anywhere.",
  paletteHint: "Reused, weak and old passwords",
  paletteKeywords: "password passwords health reused reuse same shared weak old security check audit report",
  intro: "Checked on this PC only. Nothing is sent anywhere, and no password is shown on this page.",
  checked: (count: number) => `Checked ${logins(count)} with a password.`,
  checking: "Checking your passwords",
  couldntCheck: "Couldn't check your passwords.",
  tryAgain: "Try again",

  reusedTitle: "Reused passwords",
  reusedAbout: "Logins for different websites that share a password. If one website leaks it, the others are open too. Give each login its own password.",
  reusedGroup: (count: number) => `${count} logins share a password`,
  reusedGroupIgnored: (count: number) => `${count} ignored`,
  noneReused: "No password is used on more than one website.",

  weakTitle: "Weak passwords",
  weakAbout: "Rated Weak or Fair by the strength meter in the login editor. A long passphrase from the generator is much stronger.",
  noneWeak: "No weak passwords.",

  oldTitle: "Not changed in over a year",
  oldAbout: "Changing a password now and then limits what an old leak can reach. This PC counts from the last change it saw, or from when the login was saved.",
  noneOld: "Every password was changed or saved in the last year.",
  noneButIgnored: "Nothing to fix here, apart from the logins you ignored.",
  changedOn: (when: string) => `Changed ${when}`,
  savedOn: (when: string) => `Saved ${when}`,

  allGoodTitle: "Your passwords look healthy",
  allGoodBody: (count: number, ignored: number) => ignored > 0
    ? `Nothing left to fix among ${logins(count)}, apart from ${ignored === 1 ? "the one" : `the ${ignored}`} you ignored.`
    : `No reused, weak or year-old passwords among ${logins(count)}.`,
  noLoginsTitle: "No passwords to check yet",
  noLoginsBody: "Logins you add or import are checked here.",

  openLogin: (title: string) => `Open ${title}`,
  changePassword: "Change password",
  changePasswordLabel: (title: string, site: string) => `Change password: opens ${site || title} in your browser`,
  couldntOpen: "Couldn't open the website.",
  ignore: "Ignore",
  ignoreLabel: (title: string) => `Ignore ${title} on this PC`,
  ignoredToast: (title: string) => `${title} is ignored on this PC`,
  undo: "Undo",

  ignoredTitle: "Ignored on this PC",
  ignoredAbout: "Logins you chose to leave as they are. They don't show in the lists above. Only this PC keeps this list.",
  stopIgnoring: "Stop ignoring",
  stopIgnoringLabel: (title: string) => `Stop ignoring ${title}`,
  reasons: { reused: "Reused", weak: "Weak", old: "Not changed in over a year" },

  alsoUsedBy: (count: number) => `Also used by ${count} other ${count === 1 ? "login" : "logins"}.`,
  untitled: "Untitled",
} as const;
