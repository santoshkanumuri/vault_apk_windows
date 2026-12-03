/**
 * "Start Nuvori when you sign in to Windows" (start_at_sign_in.rs). The backend reads the real
 * state back from Windows each time, so the switch never shows on while Windows won't start Nuvori.
 */
export type StartAtSignInState = "off" | "on" | "disabledByUser" | "disabledByPolicy" | "enabledByPolicy";
export type StartAtSignInStatus = { state: StartAtSignInState };

/**
 * How the row shows a state: whether the switch is on, whether Nuvori can change it, and whether
 * to offer Windows' Startup apps page. `null` for a state this build doesn't know: no row.
 */
export function startAtSignInView(state: string): { checked: boolean; canChange: boolean; startupApps: boolean } | null {
  switch (state) {
    case "off": return { checked: false, canChange: true, startupApps: false };
    case "on": return { checked: true, canChange: true, startupApps: false };
    // The user turned Nuvori off in Windows; only Windows can turn it on again.
    case "disabledByUser": return { checked: false, canChange: false, startupApps: true };
    // Store build: an organization's policy decides either way.
    case "disabledByPolicy": return { checked: false, canChange: false, startupApps: false };
    case "enabledByPolicy": return { checked: true, canChange: false, startupApps: false };
    default: return null;
  }
}
