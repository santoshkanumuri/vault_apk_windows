// The auto-lock choices in Settings and how they map to the backend's setting (auto_lock.rs).
// "Never" means never: no idle timer, and Windows locking or sleep leave the vault unlocked too.

/** Minutes of no mouse or keyboard use before the vault locks. The first four match Android. */
export const AUTO_LOCK_MINUTES = [1, 5, 15, 30, 60, 120, 240, 480] as const;

/** One value per choice in the Settings list, in the order shown. */
export type AutoLockChoice = "never" | "windows" | `${number}`;

export type AutoLockSetting = { minutes: number; withWindows: boolean };

export const AUTO_LOCK_CHOICES: readonly AutoLockChoice[] = [
  ...AUTO_LOCK_MINUTES.map((minutes) => String(minutes) as AutoLockChoice),
  "windows",
  "never",
];

/** Every minutes value this window keeps: the delays, and 0 for both "windows" and "never". */
export const AUTO_LOCK_ALLOWED_MINUTES: readonly number[] = [0, ...AUTO_LOCK_MINUTES];

/** A delay always also locks with Windows; only 0 minutes can leave Windows locks out. */
export function normalizeAutoLock(minutes: number, withWindows?: boolean): AutoLockSetting {
  return { minutes, withWindows: minutes > 0 || withWindows === true };
}

export function choiceFor(setting: AutoLockSetting): AutoLockChoice {
  if (setting.minutes > 0) return String(setting.minutes) as AutoLockChoice;
  return setting.withWindows ? "windows" : "never";
}

/** The setting a Settings choice stands for; null for anything not in the list. */
export function settingFor(choice: string): AutoLockSetting | null {
  if (choice === "never") return { minutes: 0, withWindows: false };
  if (choice === "windows") return { minutes: 0, withWindows: true };
  const minutes = Number(choice);
  return (AUTO_LOCK_MINUTES as readonly number[]).includes(minutes) ? { minutes, withWindows: true } : null;
}

/** "1 min", "30 min", "1 hour", "8 hours". */
export function delayLabel(minutes: number): string {
  if (minutes < 60 || minutes % 60 !== 0) return `${minutes} min`;
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}
