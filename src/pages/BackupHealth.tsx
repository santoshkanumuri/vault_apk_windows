import { Button } from "../components/Button";
import { StatusBanner } from "../components/Status";
import { useNow, usePolling } from "../app/hooks";
import { useRouter } from "../app/router";
import { api, call, type DriveBackupStatus } from "../lib/api";
import { backupWarning, backupWarningWords, type BackupHealth } from "../lib/backupHealth";
import { backupHealthText as words } from "../text/backup-health";

/** How often Home and the Backups page read the backup's state. A backup takes seconds to minutes. */
const POLL_MS = 15_000;

const loadHealth = () => call<BackupHealth>("drive_backup_health");

/**
 * A calm banner when Google Drive backup has fallen behind or keeps failing (lib/backupHealth.ts).
 * On Home it opens the Backups page; on that page the card below has the fix, so it only says what
 * is wrong. Nothing shows while backup is off or healthy.
 */
export function BackupHealthBanner({ onBackupsPage = false }: { onBackupsPage?: boolean }) {
  const router = useRouter();
  const status = usePolling<DriveBackupStatus>(api.driveBackupStatus, POLL_MS);
  const health = usePolling<BackupHealth>(loadHealth, POLL_MS);
  const now = useNow(60_000);
  const warning = status.data ? backupWarning(status.data, health.data, now) : null;
  if (!warning || !status.data) return null;
  const { title, detail } = backupWarningWords(warning, status.data, onBackupsPage);
  return (
    <StatusBanner kind="warning" title={title}
      action={onBackupsPage ? undefined : <Button size="sm" onClick={() => void router.navigate({ page: "backups" })}>{words.openBackups}</Button>}>
      {detail}
    </StatusBanner>
  );
}
