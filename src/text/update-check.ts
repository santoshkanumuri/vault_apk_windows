/** "Check for updates" in Settings under About, installer build only (update_check.rs). */
export const updateCheckText = {
  title: "Updates",
  checkNow: "Check for updates",
  never: "Asks GitHub whether a newer installer version is out. GitHub sees your PC's IP address. Nothing is downloaded.",
  upToDate: (version: string, checked: string) => `You're up to date with version ${version}. Checked ${checked}.`,
  available: (version: string, current: string) => `Version ${version} is available. You have ${current}. Download it from the release page and run it over this one.`,
  releasePage: "Release page",
  couldntOpen: "Couldn't open the release page.",
  couldntCheck: "Couldn't check for updates.",
  dailyTitle: "Check for updates once a day",
  dailyOff: "Off. Nuvori asks GitHub only when you select Check for updates.",
  dailyOn: "On. While Nuvori runs, it asks GitHub once a day and tells you here when a new version is out. GitHub sees your PC's IP address.",
  dailyOnToast: "Nuvori checks for updates once a day",
  dailyOffToast: "Daily update check off",
  couldntChange: "Couldn't change the update check.",
  notice: (version: string) => `Nuvori ${version} is available. See Settings > About.`,
} as const;
