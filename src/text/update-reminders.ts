/**
 * Update reminders (store_update.rs, and update_check.rs for the installer build): the screen
 * after unlock, the card at the top of Settings, and Settings > About > Check for updates.
 */
export const updateRemindersText = {
  // The screen after unlock, before Home.
  screenTitle: "Update available",
  ready: "A new version of Nuvori is ready",
  readyVersion: (version: string) => `Nuvori ${version} is ready`,
  storeBody: (current: string) => `The Microsoft Store has an update for Nuvori. You have version ${current}.`,
  storeBodyVersion: (version: string, current: string) => `The Microsoft Store has version ${version} for you. You have ${current}.`,
  storeHow: "Update opens Nuvori in the Microsoft Store app, where you can install it.",
  githubBody: (version: string, current: string) => current ? `Version ${version} is out. You have ${current}.` : `Version ${version} is out.`,
  githubHow: "Update opens the release page on GitHub. Download the installer there and run it over this one.",
  update: "Update",
  notNow: "Not now",
  later: "You can find it later in Settings > About > Check for updates.",

  // The card at the top of Settings.
  skip: "Skip this version",
  cardStore: "The Microsoft Store has it ready to install.",
  cardGithub: (version: string, current: string) => `Version ${version} is out on GitHub. You have ${current}.`,
  skippedToast: "Skipped. Check for updates in Settings > About still shows it.",
  couldntSkip: "Couldn't skip this version.",
  couldntOpenStore: "Couldn't open the Microsoft Store.",
  couldntOpenRelease: "Couldn't open the release page.",

  // Settings > About, and the Check for updates page.
  rowTitle: "Check for updates",
  rowStore: "See whether the Microsoft Store has a newer version of Nuvori.",
  rowGithub: "See whether GitHub has a newer installer version.",
  pageTitle: "Check for updates",
  groupTitle: "Nuvori for Windows",
  installed: "Installed version",
  installedLine: (version: string, storeBuild: boolean) => `${version} · ${storeBuild ? "Microsoft Store build" : "Installer build"}`,
  latest: "Latest version",
  latestWaitingVersion: (version: string) => `${version} is waiting in the Microsoft Store.`,
  latestWaiting: "A newer version is waiting in the Microsoft Store.",
  latestThis: "You have the latest version.",
  latestNever: "Not checked yet.",
  skippedNote: "You skipped it on the Settings card. You can still update here.",
  lastChecked: "Last checked",
  checkedAgo: (ago: string) => `Checked ${ago}.`,
  checkNow: "Check now",
  couldntCheck: "Couldn't check for updates.",
  autoTitle: "Check automatically",
  autoOn: "On. Once a day while Nuvori runs, it asks the Microsoft Store whether an update is waiting. Nothing from your vault is sent.",
  autoOff: "Off. Nuvori asks the Microsoft Store only when you select Check now. The Store can still update Nuvori on its own.",
  autoOnToast: "Nuvori checks for updates automatically",
  autoOffToast: "Automatic update check off",
  couldntChange: "Couldn't change the update check.",
  storeNote: "The Microsoft Store installs Nuvori's updates. When app updates are automatic in the Store, it may update Nuvori before you see a reminder.",
} as const;
