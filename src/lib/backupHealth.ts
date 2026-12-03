// When Home and the Backups page warn that Google Drive backup has fallen behind (SYNC-1), so a PC
// that is lost or reset isn't found to have a backup weeks old. The same rule as Android's
// BackupHealthRules: a warning after 3 failed backups in a row, or when the last good one is older
// than twice the interval and at least 7 days. The backup itself runs in the backend
// (drive_backup.rs), which also counts the failures (backup_health.rs). Kept apart from the pages so
// the rule can be tested without a browser.
import type { DriveBackupStatus } from "./api";
import { backupHealthText as words } from "../text/backup-health.ts";

export const DAY = 86_400_000;
/** A backup is overdue after twice its interval, and never before this. */
export const MIN_STALE_MS = 7 * DAY;
export const FAILURES_BEFORE_WARNING = 3;
/**
 * An overdue backup that this PC hasn't tried after this long unlocked warns anyway: the backup
 * that is due normally starts within seconds of an unlock, so the backup itself isn't running.
 */
export const NO_TRY_WARNING_MS = 5 * 60_000;

/** What `drive_backup_health` returns. Times are Unix milliseconds. */
export type BackupHealth = {
  /** Backups that failed one after another since the last good one, not counting no network. */
  failuresInARow: number;
  /** When the last backup was tried, whatever came of it; 0 before the first. */
  lastAttemptAt: number;
  /** When the vault was last unlocked; 0 or missing when unknown. */
  unlockedAt?: number;
};

export type BackupWarning =
  | { kind: "failing"; attempts: number }
  /** No good backup for `days` whole days; `never` when none was made since backups were turned on. */
  | { kind: "stale"; days: number; never: boolean };

/** How old the last good backup may be before it is overdue. An unknown interval counts as none. */
export function staleAfter(intervalMs: number): number {
  return Math.max(Number.isFinite(intervalMs) ? 2 * intervalMs : 0, MIN_STALE_MS);
}

/**
 * The warning to show, or null while backup is off, unavailable in this build, or healthy.
 *
 * An overdue backup is only news once this PC has tried since it became overdue, or when it can't
 * try at all (Google Drive isn't connected, or the backups wait for a new master password). Right
 * after an unlock the backup that is due starts within seconds, and a warning that comes and goes
 * in that time isn't calm. If it still hasn't tried after `NO_TRY_WARNING_MS` unlocked and overdue,
 * the backup isn't running at all, and that warns too. A clock that moved backwards warns of nothing.
 */
export function backupWarning(
  status: DriveBackupStatus | null | undefined,
  health: BackupHealth | null | undefined,
  now = Date.now(),
): BackupWarning | null {
  if (!status || !status.available || !status.enabled) return null;
  const failures = health?.failuresInARow ?? 0;
  if (failures >= FAILURES_BEFORE_WARNING) return { kind: "failing", attempts: failures };
  if (status.running) return null;
  const since = status.lastBackupAt > 0 ? status.lastBackupAt : status.passwordSetAt;
  if (!(since > 0) || now < since) return null;
  const overdueAt = since + staleAfter(status.intervalMs);
  if (now <= overdueAt) return null;
  const blocked = !status.connected || status.needsPassword;
  const tried = (health?.lastAttemptAt ?? 0) >= overdueAt;
  const unlockedAt = health?.unlockedAt ?? 0;
  const neverTried = unlockedAt > 0 && now - Math.max(unlockedAt, overdueAt) >= NO_TRY_WARNING_MS;
  if (!blocked && !tried && !neverTried) return null;
  return { kind: "stale", days: Math.floor((now - since) / DAY), never: status.lastBackupAt <= 0 };
}

/**
 * The banner's title and the sentence under it, which names the fix where it is known. On the
 * Backups page the card below already shows the error and its button, so only the fact is said.
 */
export function backupWarningWords(
  warning: BackupWarning,
  status: DriveBackupStatus,
  onBackupsPage = false,
): { title: string; detail?: string } {
  // What stops the next backup comes first: an error from an earlier try can be out of date.
  const fix = (otherwise: string) => status.needsPassword ? words.passwordDetail
    : !status.connected ? words.notConnectedDetail
    : status.lastError || otherwise;
  if (warning.kind === "failing") {
    const title = words.failingTitle(warning.attempts);
    return onBackupsPage ? { title } : { title, detail: fix(words.failingDetail) };
  }
  const title = warning.never ? words.neverTitle : words.staleTitle(warning.days);
  if (onBackupsPage) return { title, detail: words.staleDetail };
  return { title, detail: fix(words.staleDetail) };
}
