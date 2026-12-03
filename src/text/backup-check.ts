// The words of "Check a backup" on the Backups page (lib/backupCheck.ts, pages/BackupCheck.tsx).
// Where Android's Drive backup card says the same thing (strings_check_backup.xml), the words match.
// The backend's sentences for a check that couldn't finish are in backup_check.rs.
import { plural } from "../lib/format.ts";

export const backupCheckText = {
  rowTitle: "Check a backup",
  lastChecked: (when: string) => `Last check: ${when}`,
  neverChecked: "Last check: not yet",
  check: "Check",
  dialogTitle: "Check a backup",
  dialogDescription: "Nuvori downloads this PC's newest Google Drive backup, opens it with the password you enter and counts what it holds. Nothing in your vault changes, and nothing of the backup is saved on this PC.",
  password: "Master password of the backup",
  passwordHint: "Usually your current master password. A backup made before a password change opens with the password from then.",
  enterPassword: "Enter the master password of the backup.",
  checking: "Downloading and opening the backup…",
  openedTitle: "Opens with your password",
  opened: (items: number, photos: number, made: string) =>
    `Opens with your password: ${plural(items, "item")}, ${plural(photos, "photo")}, made ${made}.`,
  wrongPasswordTitle: "That password doesn't open this backup",
  wrongPassword: (made: string) => `This backup was made ${made}. Try the master password this PC had then.`,
  notCheckedTitle: "Couldn't check a backup",
  couldntCheck: "Couldn't check the backup. Try again.",
  tryAgain: "Try again",
  done: "Done",
  afterPasswordTitle: "Check your backup after the password change",
  afterPassword: "New backups open with your new master password. A quick check shows that the newest one does.",
  dueTitle: "Time to check a backup",
  due: "It's been over 6 months. A check takes a minute and reminds you which password your backup uses.",
} as const;
