// The words of the backup warning on Home and the Backups page (lib/backupHealth.ts,
// pages/BackupHealth.tsx). Where Android's Home says the same thing (strings_backup_health.xml), the
// words match.
export const backupHealthText = {
  staleTitle: (days: number) => (days === 1 ? "Your last backup was 1 day ago" : `Your last backup was ${days} days ago`),
  neverTitle: "Your vault hasn't been backed up yet",
  failingTitle: (attempts: number) => (attempts === 1 ? "Your last backup didn't finish" : `Your last ${attempts} backups didn't finish`),
  staleDetail: "A fresh backup keeps your recent changes safe if this PC is lost or reset.",
  failingDetail: "Open Backups to see what needs fixing.",
  passwordDetail: "Backups wait for your new master password. Enter it once and they run again.",
  notConnectedDetail: "Google Drive isn't connected on this PC, so backups can't run. Connect it again to back up.",
  openBackups: "Open Backups",
} as const;
