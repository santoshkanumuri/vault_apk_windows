// "Check a backup" (SYNC-3b): when the Backups page suggests one. The check itself runs in the
// backend (backup_check.rs): it downloads this PC's newest Google Drive backup, opens it with a
// password and reads all of it in memory, then keeps only the time. The same rule as Android's
// BackupCheckRules: a suggestion once a backup made with a new master password exists and none that
// new has opened in a check, or when the last check is over about 6 months old. Kept apart from the
// page so the rule can be tested without a browser.
import type { DriveBackupStatus } from "./api";

export const DAY = 86_400_000;
/** About six months. */
export const CHECK_EVERY_MS = 182 * DAY;

/** What `drive_backup_check_status` returns. Times are Unix milliseconds; 0 for none. */
export type BackupCheckStatus = {
  /** When a backup last opened in a check. */
  checkedAt: number;
  /**
   * When the password the backups open with was entered, as of the last check that opened a backup
   * made with it, or as first seen before any check.
   */
  passwordSetAt: number;
  /** A check is running (the dialog may have been closed and opened again). */
  checking: boolean;
};

/** What `check_drive_backup` returns for a check that reached the backup. */
export type BackupCheckOutcome = {
  /** False: the password doesn't open the backup. */
  opened: boolean;
  items: number;
  photos: number;
  /** When the backup was made. */
  madeAt: number;
  checkedAt: number;
};

export type BackupCheckSuggestion = "newPassword" | "due";

/**
 * The gentle suggestion on the Backups page, or null. Nothing while backup is off, can't run, waits
 * for a password or has an error to fix (the card shows that first), and nothing before a backup made
 * with the current password exists, so the check tests that one. A clock that moved backwards
 * suggests nothing.
 */
export function checkSuggestion(
  status: DriveBackupStatus | null | undefined,
  check: BackupCheckStatus | null | undefined,
  now = Date.now(),
): BackupCheckSuggestion | null {
  if (!status || !check || !status.available || !status.enabled || !status.connected) return null;
  if (status.needsPassword || status.lastError || status.running || check.checking) return null;
  if (!(status.passwordSetAt > 0) || !(status.lastBackupAt >= status.passwordSetAt)) return null;
  if (check.passwordSetAt > 0 && status.passwordSetAt > check.passwordSetAt) return "newPassword";
  const since = check.checkedAt > 0 ? check.checkedAt : check.passwordSetAt;
  if (!(since > 0) || now < since) return null;
  return now - since > CHECK_EVERY_MS ? "due" : null;
}
