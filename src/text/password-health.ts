// On-screen text for Password health (PWD-1). Kept out of src/strings.ts to keep merges simple.
// Same wording as the Android page (strings_password_health.xml), with "this PC" for "this phone".

const logins = (count: number) => (count === 1 ? "1 login" : `${count} logins`);

export const passwordHealthText = {
  title: "Password health",
  settingsRowTitle: "Check password health",
  settingsRow: "Find logins that share a password with another site, use a weak one, or haven't changed in over a year. Checked on this PC only.",
  paletteHint: "Reused, weak and old passwords",
  paletteKeywords: "password passwords health reused reuse same shared weak old security check audit report",
  intro: "Nuvori checks your logins on this PC. Nothing is sent anywhere, and no password is shown here.",
  checked: (count: number) => `Checked ${logins(count)} with a password.`,
  checking: "Checking your logins",
  couldntCheck: "Couldn't check your logins.",
  tryAgain: "Try again",
  noLogins: "You have no logins to check yet.",
  allGoodTitle: "No problems found",
  allGoodBody: "None of your logins share a password with another site, use a weak one, or have kept one for over a year.",
  allGoodButIgnored: "Nothing to fix, apart from the logins you ignored.",
  attention: (count: number) => `${logins(count)} ${count === 1 ? "needs" : "need"} attention`,
  attentionBody: "Change these passwords on their websites, then save the new ones here. If you can't change one, ignore it.",

  reusedTitle: "Reused passwords",
  reusedAbout: "These logins share a password with a login on another site. If one site leaks it, the others are at risk. Give each site its own password.",
  reusedGroup: (count: number) => `${logins(count)} ${count === 1 ? "shares" : "share"} a password`,
  reusedGroupIgnored: (count: number) => `${count} of them ${count === 1 ? "is" : "are"} ignored`,
  noneReused: "No password is used on more than one site.",

  weakTitle: "Weak passwords",
  weakAbout: "These passwords are short or simple enough to guess: the strength meter rates them Weak or Fair. The password generator makes strong ones.",
  noneWeak: "No weak passwords.",

  oldTitle: "Not changed in over a year",
  oldAbout: "Nuvori goes by when this PC saw the password change, or else when the login was added.",
  noneOld: "Every password was changed or added in the last year.",
  noneButIgnored: "Nothing to fix here, apart from the logins you ignored.",
  changedOn: (when: string) => `Last changed ${when}`,
  addedOn: (when: string) => `Added ${when}`,

  openLogin: (title: string) => `Open ${title}`,
  changePassword: "Change password",
  changePasswordLabel: (title: string, site: string) => `Change password: opens ${site || title} in your browser`,
  couldntOpen: "Couldn't open the website.",
  ignore: "Ignore",
  ignoreLabel: (title: string) => `Ignore ${title} on this PC`,
  ignoredToast: (title: string) => `Ignoring ${title} on this PC`,
  undo: "Undo",

  ignoredTitle: "Ignored",
  ignoredAbout: "These logins stay out of the lists above. Only this PC remembers them.",
  stopIgnoring: "Stop ignoring",
  stopIgnoringLabel: (title: string) => `Stop ignoring ${title}`,
  reasons: { reused: "Reused", weak: "Weak", old: "Over a year old" },
  noIssues: "Nothing to fix now",

  alsoUsedBy: (count: number) => `Also used by ${count} other ${count === 1 ? "login" : "logins"}`,
  untitled: "Untitled",
} as const;
