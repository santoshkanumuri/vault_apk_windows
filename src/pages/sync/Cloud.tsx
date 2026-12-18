import { useState, type ReactNode } from "react";
import { Cloud, History, LogIn, LogOut, Timer } from "lucide-react";
import { Button } from "../../components/Button";
import { SettingsGroup, SettingsRow } from "../../components/Display";
import { ActionRow, DangerRow, SelectRow } from "../../components/SettingsKit";
import { StatusBanner, StatusChip, type StatusKind } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useCloudStatus, usePolling } from "../../app/hooks";
import { useToast } from "../../app/toast";
import { api, type CloudStatus } from "../../lib/api";
import { connectedToast, driveAccountCard, driveAccountNote } from "../../lib/driveAccount";
import { formatDateTime, relativeTime } from "../../lib/format";
import { codeText, driveBackupText, strings, syncStatusText } from "../../strings";
import { driveAccountText } from "../../text/drive-account";
import { pagesCleanupText as t } from "../../text/pages-cleanup";

const DRIVE_CHECK_LABELS: Record<string, string> = { "15": "15 seconds", "60": "minute", "300": "5 minutes" };
const DRIVE_CHECK_OPTIONS = [{ value: "15", label: "15 s" }, { value: "60", label: codeText.t1Min }, { value: "300", label: codeText.t5Min }, { value: "0", label: codeText.syncNowOnly }];

/** What the chip in the card's corner says. */
export function cloudIndicator(status: CloudStatus): { kind: StatusKind; label: string } {
  if (status.connecting) return { kind: "progress", label: codeText.waitingForSignIn };
  if (!status.connected) return { kind: "neutral", label: driveBackupText.chipOff };
  if (status.driveAccount?.state === "differs") return { kind: "warning", label: driveAccountText.chipDifferent };
  if (status.needsSignIn) return { kind: "warning", label: codeText.signInAgain };
  if (status.lastError) return { kind: "warning", label: strings.needsAttention };
  return { kind: "success", label: status.lastSync ? driveBackupText.chipOn : codeText.starting };
}

/**
 * Sync through the user's own Google Drive, for devices that are not on the same Wi-Fi: a group of
 * rows on the Sync page once this PC is paired. What it is sits behind the group's (i); sign-in
 * problems and a different account stay in view as notices inside the group.
 */
export function CloudCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const cloud = usePolling<CloudStatus>(api.cloudStatus, 2500);
  const status = cloud.data;
  if (!status) return null;
  const indicator = cloudIndicator(status);
  const waiting = busy || status.connecting;
  // One Google account for Drive sync: the group's account, when it has one.
  const account = driveAccountCard(status);
  const peersBanner = account.peers && <StatusBanner kind="warning" title={account.peers.title}>{account.peers.body}</StatusBanner>;

  const connect = async () => {
    setBusy(true);
    try {
      const next = await api.cloudConnect();
      if (next.connected) toast.success(connectedToast(status, next.account, codeText.googleDriveConnectedAsNowConnect(next.account)));
      else toast.info(driveBackupText.connectCancelled);
    } catch (failure) {
      toast.error(failure, driveBackupText.couldntConnect);
    } finally {
      setBusy(false);
      await cloud.reload();
    }
  };

  const changeInterval = async (value: string) => {
    setBusy(true);
    try {
      await api.setSyncSchedule({ driveSeconds: Number(value) });
      toast.success(value === "0" ? codeText.googleDriveIsCheckedOnlyWhen : codeText.checksGoogleDriveEvery(DRIVE_CHECK_LABELS[value] ?? value));
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeTheCheckInterval);
    } finally {
      setBusy(false);
      await cloud.reload();
    }
  };

  const cancel = async () => {
    await api.cloudCancelConnect().catch(() => {});
    await cloud.reload();
  };

  const disconnect = async () => {
    const agreed = await confirm({
      title: codeText.disconnectGoogleDriveOnThisPc,
      message: codeText.thisPcStopsSyncingThroughGoogle,
      confirmLabel: strings.disconnect,
      danger: true,
    });
    if (!agreed) return;
    setBusy(true);
    try {
      await api.cloudDisconnect();
      toast.success(codeText.googleDriveDisconnectedOnThisPc);
    } catch (failure) {
      toast.error(failure, codeText.couldnTDisconnectGoogleDrive);
    } finally {
      setBusy(false);
      await cloud.reload();
    }
  };

  const info = (
    <>
      <p><strong>{strings.worksAnywhere}</strong> {t.driveWorksAnywhere}</p>
      <p><strong>{strings.googleCanTReadIt}</strong> {t.driveEncrypted}</p>
      <p><strong>{strings.onlyAHiddenNuvoriFolder}</strong> {t.driveFolder}</p>
      <p><strong>{strings.oneAccountForAllDevices}</strong> {account.offer ? account.offer.point : t.driveSameAccount}</p>
      <p>{t.drivePhone}</p>
    </>
  );
  const banner = (content: ReactNode) => content ? <div className="group-banner">{content}</div> : null;

  return (
    <SettingsGroup title={t.groupDrive} id="sync-drive" info={{ title: t.driveInfoTitle, text: info }}>
      <SettingsRow icon={Cloud} title={syncStatusText.factDrive}
        description={status.connected ? status.account
          : !status.available ? strings.googleDriveSyncIsNotSet
          : account.offer?.sub ?? t.driveOff}
        control={<StatusChip kind={indicator.kind} label={indicator.label} />} />

      {status.available && !status.connected && !waiting && (
        <>
          {banner(peersBanner)}
          <ActionRow icon={LogIn} title={account.offer?.connect ?? strings.connectGoogleDrive} onClick={() => void connect()} />
        </>
      )}

      {waiting && !status.connected && banner(
        <StatusBanner kind="info" title={strings.finishSigningInInYourBrowser}
          action={<Button size="sm" variant="ghost" onClick={() => void cancel()}>{strings.cancel}</Button>}>
          {account.offer?.waiting ?? strings.chooseYourGoogleAccountAndAllow}
        </StatusBanner>
      )}

      {status.connected && (
        <>
          {account.differs ? banner(
            // Switching to the group's account also fixes a sign-in that is needed.
            <>
              <StatusBanner kind="warning" title={account.differs.title}
                action={<Button size="sm" busy={waiting} onClick={() => void connect()}>{account.differs.action}</Button>}>{account.differs.body}</StatusBanner>
              <p className="muted small">{account.differs.hint}</p>
            </>
          ) : status.needsSignIn ? banner(
            <StatusBanner kind="warning" title={strings.googleNeedsYouToSignIn}
              action={<Button size="sm" busy={waiting} onClick={() => void connect()}>{strings.signIn}</Button>}>{strings.accessWasRemovedOrExpiredNothing}</StatusBanner>
          ) : null}
          {!status.needsSignIn && status.lastError ? banner(
            <StatusBanner kind="warning" title={strings.lastDriveSyncDidnTFinish}>{status.lastError}</StatusBanner>
          ) : null}
          {banner(peersBanner)}
          <SettingsRow icon={History} title={strings.lastDriveSync}
            value={<span title={status.lastSync ? formatDateTime(status.lastSync) : undefined}>{status.lastSync ? relativeTime(status.lastSync) : driveBackupText.notYet}</span>} />
          {status.checkSeconds !== undefined && (
            // "Sync now only" changes when other devices' changes arrive, so that one stays in view.
            <SelectRow icon={Timer} title={strings.checkGoogleDriveEvery} value={String(status.checkSeconds)} options={DRIVE_CHECK_OPTIONS}
              description={status.checkSeconds === 0 ? codeText.onlyWhenThisPcUnlocksAnd : undefined}
              info={{ title: strings.checkGoogleDriveEvery, text: codeText.whileThisPcIsUnlockedShorter }}
              onChange={(value) => void changeInterval(value)} />
          )}
          <DangerRow icon={LogOut} title={strings.disconnect} busy={busy} onClick={() => void disconnect()} />
        </>
      )}
    </SettingsGroup>
  );
}

/** The quiet line about the group's Google account on the Devices & sync status card. */
export function DriveAccountNote() {
  const cloud = useCloudStatus(5000);
  const note = driveAccountNote(cloud.data);
  return note ? <p className="muted small">{note}</p> : null;
}
