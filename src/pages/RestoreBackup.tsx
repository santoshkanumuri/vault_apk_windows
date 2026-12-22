import { useState, type FormEvent } from "react";
import { ArchiveRestore, DatabaseBackup, FolderInput, FolderOpen } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { Dialog } from "../components/Dialog";
import { PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api } from "../lib/api";
import { backupContents, localDate, restoredMessage, type BackupReview } from "../lib/backupFile";
import { humanError } from "../lib/errors";
import { restoreText, strings } from "../strings";
import { recoveryKitApi as kitApi } from "../lib/recoveryKitApi";
import { recoveryKitText as kitText } from "../text/recovery-kit";
import { AddRestoredKitDialog, KitKeyField, kitReady, useKitScreenProtection } from "./RecoveryKit";
import { settingsPagesText } from "../text/settings-pages";
import { rememberBackupFile } from "../app/backupFileDate";

/**
 * Restore from backup (backup_restore.rs), as Nuvori for Android restores: choose a .pvault file,
 * open it with its password and see what it holds, then replace this vault. Nothing changes until
 * "Replace vault", which the current master password confirms. "Save this vault first" exports the
 * vault as it is now. A PC in a sync group leaves it first, so the old items can't sync back.
 * "Use Recovery Kit instead" opens a backup made while a kit was on with that kit (Recovery Kit
 * spec 5.3); after the restore, the kit is offered once for this PC too.
 */
export function RestoreBackupRow() {
  const toast = useToast();
  const { setSnapshot, refresh } = useVault();
  const [fileName, setFileName] = useState<string | null>(null);
  const [review, setReview] = useState<BackupReview | null>(null);
  const [backupPassword, setBackupPassword] = useState("");
  const [password, setPassword] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState<"" | "choose" | "open" | "save" | "replace">("");
  const [error, setError] = useState("");
  const [withKit, setWithKit] = useState(false);
  const [kitKey, setKitKey] = useState("");
  const [kitSubmitted, setKitSubmitted] = useState(false);
  const [openedWithKit, setOpenedWithKit] = useState(false);
  const [offerKit, setOfferKit] = useState(false);
  useKitScreenProtection(fileName !== null && withKit && !review);

  const forgetKitField = () => { setWithKit(false); setKitKey(""); setKitSubmitted(false); };
  /** `keepKit`: the kit that opened the backup waits for the one offer to add it to this PC. */
  const reset = (keepKit = false) => {
    setFileName(null); setReview(null); setBackupPassword(""); setPassword(""); setSaved(""); setError("");
    forgetKitField(); setOpenedWithKit(false);
    // The opened backup goes from memory too, and the kit that opened it.
    void api.restoreCancel().catch(() => { /* Locking the vault forgets it as well. */ });
    if (!keepKit) void kitApi.forgetRestored().catch(() => { /* Locking forgets it as well. */ });
  };
  const close = () => { if (!busy) reset(); };

  const choose = async () => {
    if (busy) return;
    setBusy("choose");
    try {
      const name = await api.restoreChooseFile();
      if (name) { setReview(null); setBackupPassword(""); setPassword(""); setSaved(""); setError(""); forgetKitField(); setFileName(name); }
    } catch (failure) {
      toast.error(failure, restoreText.couldntOpenTheFile);
    } finally {
      setBusy("");
    }
  };

  const openWithKit = async () => {
    setKitSubmitted(true);
    if (!kitReady(kitKey)) return;
    setBusy("open"); setError("");
    try {
      setReview(await kitApi.restoreOpen(kitKey));
      setOpenedWithKit(true);
      forgetKitField();
    } catch (failure) {
      setError(humanError(failure, restoreText.couldntOpenTheBackup));
    } finally {
      setBusy("");
    }
  };

  const open = async (event: FormEvent) => {
    event.preventDefault();
    if (withKit) { await openWithKit(); return; }
    if (!backupPassword) { setError(restoreText.enterTheBackupPassword); return; }
    setBusy("open"); setError("");
    try {
      setReview(await api.restoreOpenBackup(backupPassword));
      setOpenedWithKit(false);
      void kitApi.forgetRestored().catch(() => {});
    } catch (failure) {
      setError(humanError(failure, restoreText.couldntOpenTheBackup));
    } finally {
      setBackupPassword("");
      setBusy("");
    }
  };

  const saveFirst = async () => {
    if (!password) { setError(restoreText.enterToSave); return; }
    setBusy("save"); setError("");
    try {
      const done = await api.exportBackup(password, localDate());
      if (done) { rememberBackupFile(); setSaved(done.fileName); }
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, restoreText.couldntSave));
    } finally {
      setBusy("");
    }
  };

  const replace = async (event: FormEvent) => {
    event.preventDefault();
    if (!review || review.sync === "manager") return;
    if (!password) { setError(restoreText.enterToReplace); return; }
    setBusy("replace"); setError("");
    try {
      const next = await api.restoreReplaceVault(password);
      setSnapshot(next);
      const unlocked = next.vaultState === "unlocked";
      if (unlocked) await refresh();
      toast.success(restoredMessage(review, unlocked));
      setBusy("");
      // A restore that locked the vault to finish has already forgotten the kit.
      const offer = openedWithKit && unlocked;
      reset(offer);
      if (offer) setOfferKit(true);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, restoreText.couldntRestore));
      setBusy("");
    }
  };

  const working = busy !== "";
  return (
    <>
      <SettingsRow icon={FolderInput} title={strings.restoreFromBackup} description={settingsPagesText.restoreRow} trailing="none" onClick={() => void choose()} />
      <Dialog open={fileName !== null} onClose={close} locked={working} size="md"
        title={review ? strings.replaceThisVaultWithTheBackup : strings.restoreFromBackup}
        description={fileName}
        footer={review ? <>
          <Button variant="ghost" onClick={close} disabled={working}>{strings.cancel}</Button>
          <Button variant="danger" type="submit" form="restore-replace-form" icon={ArchiveRestore} busy={busy === "replace"}
            disabled={review.sync === "manager" || busy === "save"}>{strings.replaceVault}</Button>
        </> : <>
          <Button variant="ghost" onClick={close} disabled={working}>{strings.cancel}</Button>
          <Button variant="primary" type="submit" form="restore-open-form" icon={FolderOpen} busy={busy === "open"}>{strings.openBackup}</Button>
        </>}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        {!review ? (
          <form id="restore-open-form" className="form-stack" onSubmit={(event) => void open(event)} noValidate>
            {withKit ? (
              <KitKeyField value={kitKey} onValue={(value) => { setKitKey(value); setError(""); }} submitted={kitSubmitted}
                hint={kitText.restoreKeyHint} disabled={working} autoFocus />
            ) : (
              <PasswordField label={strings.backupPassword} value={backupPassword} onValue={setBackupPassword} autoComplete="off"
                hint={strings.theMasterPasswordTheVaultHadWhen} capsLockWarning disabled={working} data-autofocus />
            )}
            <button type="button" className="link-button" disabled={working}
              onClick={() => { setError(""); setBackupPassword(""); if (withKit) forgetKitField(); else setWithKit(true); }}>
              {withKit ? kitText.usePasswordInstead : kitText.useKitInstead}
            </button>
          </form>
        ) : (
          <form id="restore-replace-form" className="form-stack" onSubmit={(event) => void replace(event)}>
            <p>{backupContents(review)}</p>
            {review.sync === "member" && (
              <StatusBanner kind="warning"><strong>{strings.thisPcWillLeaveItsSyncGroup}</strong> {strings.nuvoriTellsTheManagingPhoneWhichRemoves}</StatusBanner>
            )}
            {review.sync === "manager" && <StatusBanner kind="error">{strings.thisPcManagesItsSyncGroupSo}</StatusBanner>}
            <StatusBanner kind="warning">{strings.everythingInThisVaultNowIsReplaced}</StatusBanner>
            <PasswordField label={strings.currentMasterPassword} value={password} onValue={setPassword} autoComplete="current-password"
              hint={strings.afterwardUnlockWithYourCurrentMaster} capsLockWarning disabled={working} data-autofocus />
            <div className="restore-save-first">
              <Button icon={DatabaseBackup} onClick={() => void saveFirst()} busy={busy === "save"} disabled={busy === "replace"}>{strings.saveThisVaultFirst}</Button>
              {saved && <span className="field-hint" role="status">{restoreText.savedAs(saved)}</span>}
            </div>
          </form>
        )}
      </Dialog>
      <AddRestoredKitDialog open={offerKit} onClose={() => setOfferKit(false)} />
    </>
  );
}
