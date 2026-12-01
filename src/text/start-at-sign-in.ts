/** "Start Nuvori when you sign in to Windows" in Settings under App (start_at_sign_in.rs). */
export const startAtSignInText = {
  title: "Start Nuvori when you sign in to Windows",
  off: "Off. Nuvori starts when you open it, or when the browser extension needs it.",
  on: "On. Nuvori waits in the tray with your vault locked, so the shortcuts and the browser extension work right away. Sync and backups run once you unlock.",
  disabledByUser: "Turned off in Windows, so Windows doesn't start Nuvori. To use this, turn Nuvori on in Windows Settings under Apps > Startup.",
  disabledByPolicy: "Your organization doesn't let Nuvori start when you sign in to Windows.",
  enabledByPolicy: "Your organization starts Nuvori when you sign in to Windows. It waits in the tray with your vault locked.",
  startupApps: "Startup apps",
  onToast: "Nuvori starts when you sign in to Windows",
  offToast: "Nuvori won't start when you sign in",
  turnedOffInWindows: "Windows has Nuvori turned off in its startup apps",
  couldntChange: "Couldn't change the startup setting.",
  couldntOpen: "Couldn't open Windows Settings.",
} as const;
