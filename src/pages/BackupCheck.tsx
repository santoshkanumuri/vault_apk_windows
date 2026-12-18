import { type FormEvent, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { ActionRow } from "../components/SettingsKit";
import { PasswordField } from "../components/Field";
import { Spinner } from "../components/Spinner";
import { StatusBanner } from "../components/Status";
import { useNow, usePolling } from "../app/hooks";
import { call, type DriveBackupStatus } from "../lib/api";
import { type BackupCheckOutcome, type BackupCheckStatus, checkSuggestion } from "../lib/backupCheck";
import { humanError } from "../lib/errors";
import { formatDateTime, relativeTime } from "../lib/format";
import { backupCheckText as words } from "../text/backup-check";
import { strings } from "../strings";
import { pagesCleanupText } from "../text/pages-cleanup";
import { p2ScreensText as p2 } from "../text/p2-screens";

const loadCheck = () => call<BackupCheckStatus>("drive_backup_check_status");

/**
 * Asks for the password of the backup and checks this PC's newest Google Drive backup with it
 * (backup_check.rs). Cancel while it runs stops the download; nothing of the backup is kept.
 */
function CheckDialog({ open, onClose, onChecked }: { open: boolean; onClose: () => void; onChecked: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wrong, setWrong] = useState(0);
  const [opened, setOpened] = useState<BackupCheckOutcome | null>(null);
  const canceling = useRef(false);

  const close = () => {
    setPassword("");
    setError("");
    setWrong(0);
    setOpened(null);
    onClose();
  };

  const cancel = () => {
    if (!busy) return close();
    canceling.current = true;
    void call<void>("cancel_drive_backup_check");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!password) {
      setError(words.enterPassword);
      return;
    }
    canceling.current = false;
    setBusy(true);
    setError("");
    setWrong(0);
    try {
      const outcome = await call<BackupCheckOutcome>("check_drive_backup", { password });
      setPassword("");
      if (outcome.opened) setOpened(outcome);
      else setWrong(outcome.madeAt);
    } catch (failure) {
      setPassword("");
      if (canceling.current) close();
      else setError(humanError(failure, words.couldntCheck));
    } finally {
      canceling.current = false;
      setBusy(false);
      onChecked();
    }
  };

  if (opened) {
    return (
      <Dialog open={open} onClose={close} title={words.dialogTitle}
        footer={<Button variant="primary" onClick={close}>{words.done}</Button>}>
        <StatusBanner kind="success" title={words.openedTitle}>
          {p2.checkOpened(opened.items, opened.photos, formatDateTime(opened.madeAt))}
        </StatusBanner>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={close} locked={busy} title={words.dialogTitle} description={p2.checkLead}
      footer={<>
        <Button variant="ghost" onClick={cancel}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="backup-check-form" icon={ShieldCheck} busy={busy}>
          {error || wrong ? words.tryAgain : words.check}
        </Button>
      </>}>
      <form id="backup-check-form" className="form-stack" onSubmit={(event) => void submit(event)}>
        {error && <StatusBanner kind="error" title={words.notCheckedTitle}>{error}</StatusBanner>}
        {wrong > 0 && <StatusBanner kind="warning" title={words.wrongPasswordTitle}>{words.wrongPassword(formatDateTime(wrong))}</StatusBanner>}
        <PasswordField label={words.password} hint={p2.checkPasswordHint} value={password} onValue={setPassword}
          autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
        {busy && <p className="muted small"><Spinner size={14} /> {words.checking}</p>}
      </form>
    </Dialog>
  );
}

/**
 * "Check a backup" on the Backups page, a row under the Google Drive backup schedule, with a gentle
 * suggestion above it after a master password change or when the last check is over 6 months old
 * (lib/backupCheck.ts). It shows nothing on Home.
 */
export function BackupCheckRow({ status }: { status: DriveBackupStatus }) {
  const check = usePolling<BackupCheckStatus>(loadCheck, 15_000);
  const now = useNow(60_000);
  const [open, setOpen] = useState(false);
  const suggestion = checkSuggestion(status, check.data, now);
  const checkedAt = check.data?.checkedAt ?? 0;
  const start = () => setOpen(true);

  return (
    <>
      {suggestion && !open && (
        <div className="group-banner">
          <StatusBanner kind="info" title={suggestion === "newPassword" ? words.afterPasswordTitle : words.dueTitle}
            action={<Button size="sm" onClick={start}>{words.check}</Button>}>
            {suggestion === "newPassword" ? words.afterPassword : words.due}
          </StatusBanner>
        </div>
      )}
      <ActionRow icon={ShieldCheck} title={words.rowTitle}
        description={checkedAt ? words.lastChecked(relativeTime(checkedAt, now)) : words.neverChecked}
        info={{ title: words.rowTitle, text: pagesCleanupText.checkInfo }} disabled={status.running} onClick={start} />
      <CheckDialog open={open} onClose={() => setOpen(false)} onChecked={() => void check.reload()} />
    </>
  );
}
