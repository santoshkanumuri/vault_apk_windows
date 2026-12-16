// On-screen text for auto-lock in Settings under Security (lib/autoLock.ts, auto_lock.rs). Kept out
// of src/strings.ts to keep merges simple.
import { delayLabel } from "../lib/autoLock";

export const autoLockText = {
  description: "Lock after this long without mouse or keyboard use, and whenever Windows locks or the PC sleeps.",
  descriptionWindows: "Lock whenever Windows locks or the PC sleeps. Leaving Nuvori open doesn't lock it.",
  descriptionNever: "Nuvori stays unlocked, also when Windows locks or the PC sleeps, until you lock it, quit it or restart the PC.",
  choiceDelay: (minutes: number) => delayLabel(minutes),
  choiceWindows: "When Windows locks",
  choiceNever: "Never",
  toastDelay: (minutes: number) => `Auto-lock after ${delayLabel(minutes)}`,
  toastWindows: "Locks when Windows locks or the PC sleeps",
  toastNever: "Auto-lock off. Nuvori stays unlocked until you lock it",
} as const;
