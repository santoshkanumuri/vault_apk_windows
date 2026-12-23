import { useCallback, useRef, useState, type FormEvent } from "react";
import { CircleHelp, Crown, LogOut, Monitor, MonitorSmartphone, Pencil, ShieldAlert, Smartphone, type LucideIcon } from "lucide-react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { MoreDetails } from "../../components/FormParts";
import { SettingsGroup, SettingsRow } from "../../components/Display";
import { TextField } from "../../components/Field";
import { InfoButton } from "../../components/InfoButton";
import { ActionRow, DangerRow } from "../../components/SettingsKit";
import { StatusBanner, StatusChip } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useMembership } from "../../app/hooks";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type MemberDevice, type MembershipStatus } from "../../lib/api";
import { humanError, isUnavailable } from "../../lib/errors";
import { cx, formatDateTime, plural, relativeTime } from "../../lib/format";
import { deviceNameProblem, isStale, managerLabel, managerLabelStart, removeHelp, splitDevices, staleHint } from "../../lib/deviceList";
import { accountText, codeText, strings } from "../../strings";
import { pagesCleanupText as t } from "../../text/pages-cleanup";
import { deviceCleanupText } from "../../text/device-cleanup";
import { p2SyncText as p2 } from "../../text/p2-sync";
import { lostText } from "../../text/lost";
import { LostManagerDialog, useLostDialog } from "./LostManager";
import "../p2-sync.css";
import { peerAckText } from "../../lib/syncOverview";
import type { SyncOverviewState } from "../../app/useSyncOverview";

const platformIcon: Record<MemberDevice["platform"], LucideIcon> = { android: Smartphone, windows: Monitor, unknown: CircleHelp };

type LeaveChoice = "keep" | "empty";

/**
 * Leave the sync group. The user chooses to keep this PC's items or start with an empty vault (ready to join
 * another group). A signed leave request goes to the managing phone at the saved address.
 * With `lost`, from "Lost <phone>?", the phone is marked as lost first: nothing waits for it then.
 * Falls back to the older stop_sharing command when leave_group isn't available. Render `dialog`.
 */
export function useLeaveGroup(managerName?: string) {
  const { setSnapshot } = useVault();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<LeaveChoice>("keep");
  const [phoneAddress, setPhoneAddress] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const [photosWaiting, setPhotosWaiting] = useState(0);
  const markFirst = useRef(false);
  const after = useRef<(() => void | Promise<void>) | undefined>(undefined);
  const phone = managerName && !/^this device$/i.test(managerName) ? managerName : "your phone";

  const run = useCallback(async (then?: () => void | Promise<void>, phoneLost = false) => {
    after.current = then;
    markFirst.current = phoneLost;
    setChoice("keep");
    setPhoneAddress(null);
    setLost(phoneLost);
    setPhotosWaiting(0);
    setOpen(true);
    api.photoSyncStatus().then((photos) => setPhotosWaiting(photos.waiting), () => { /* An older backend: nothing to say. */ });
    try {
      const [membership, sync] = await Promise.all([api.membershipStatus(), api.syncStatus()]);
      if (membership.managerLost) { setLost(true); markFirst.current = false; }
      setPhoneAddress(membership.leaveAddress || sync.phoneAddress);
    } catch { setPhoneAddress(""); }
  }, []);

  const leave = useCallback(async () => {
    if (choice === "empty") {
      const sure = await confirm({
        title: codeText.removeEveryItemFromThisPc,
        message: lost ? lostText.emptyWarning : codeText.passwordsCardsCodesNotesPasskeysAnd,
        confirmLabel: codeText.leaveAndEmptyThisPc,
        danger: true
      });
      if (!sure) return;
    }
    setOpen(false);
    setBusy(true);
    const progress = toast.progress(codeText.leavingTheSyncGroup);
    try {
      let next;
      try {
        if (markFirst.current) await api.markManagerLost(true);
        next = await api.leaveGroup(choice === "keep");
      } catch (failure) {
        if (!isUnavailable(failure) || choice === "empty") throw failure;
        next = await api.stopSharing();
      }
      setSnapshot(next);
      progress.success(choice === "keep" ? (lost ? lostText.inCharge : codeText.leftTheSyncGroupThisPc) : codeText.leftTheSyncGroupThisPc2);
      await after.current?.();
    } catch (failure) {
      progress.error(failure, codeText.couldnTLeaveTheSyncGroup);
    } finally {
      setBusy(false);
    }
  }, [choice, confirm, lost, setSnapshot, toast]);

  const told = lost ? lostText.leaveTold(managerLabelStart(managerName))
    : phoneAddress === null ? null
    : phoneAddress
      ? `${phone === "your phone" ? "Your phone" : phone} is told at ${phoneAddress}, now or the next time this PC reaches it.`
      : codeText.thisPcHasNoSavedRoute(phone);

  const dialog = (
    <Dialog open={open} title={strings.leaveTheSyncGroup} onClose={() => setOpen(false)} size="md"
      description={lost ? lostText.leaveLead : strings.thisPcStopsSyncingYourPhone}
      footer={<>
        <Button variant="ghost" onClick={() => setOpen(false)} data-confirm-default="">{strings.cancel}</Button>
        <Button variant="danger" onClick={() => void leave()}>{choice === "keep" ? strings.leaveGroup : codeText.leaveAndEmptyThisPc}</Button>
      </>}>
      <div className="leave-choices" role="radiogroup" aria-label={strings.whatHappensToThisPcS}>
        <label className={cx("leave-choice", choice === "keep" && "is-selected")}>
          <input type="radio" name="leave-choice" checked={choice === "keep"} onChange={() => setChoice("keep")} />
          <span><strong>{strings.keepThisPcSItems}</strong><small>{strings.everythingStaysHereAsASeparate}</small></span>
        </label>
        <label className={cx("leave-choice", choice === "empty" && "is-selected")}>
          <input type="radio" name="leave-choice" checked={choice === "empty"} onChange={() => setChoice("empty")} />
          <span><strong>{strings.startWithAnEmptyVault}</strong><small>{strings.removeEveryItemFromThisPc}</small></span>
        </label>
      </div>
      {told && <StatusBanner kind={lost || phoneAddress ? "info" : "warning"}>{told}</StatusBanner>}
      {photosWaiting > 0 && <StatusBanner kind="warning">{lostText.photosNeverCame(photosWaiting)}</StatusBanner>}
    </Dialog>
  );
  return { busy, run, dialog };
}

/** Persistent notice after this PC was removed from the group. Shown until dismissed. */
export function RemovedNoticeBanner({ membership, reload }: { membership: MembershipStatus | null; reload: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const notice = membership?.removedNotice;
  if (!notice) return null;
  const dismiss = async () => {
    setBusy(true);
    try {
      await api.dismissRemovedNotice();
      toast.info(codeText.noticeDismissed);
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDismissTheNotice);
    } finally {
      setBusy(false);
    }
  };
  return (
    <StatusBanner kind="warning" title={strings.thisPcWasRemovedFromThe2}
      action={<Button size="sm" onClick={() => void dismiss()} busy={busy}>{strings.dismiss}</Button>}>
      <span className="p2-line">
        {p2.removedBy(notice.by || codeText.theManagingDevice, notice.at ? codeText.on2(formatDateTime(notice.at)) : "")}
        <InfoButton topic={strings.thisPcWasRemovedFromThe2} title={p2.removedInfoTitle}>{p2.removedInfo}</InfoButton>
      </span>
      {/* Items that hadn't synced went to Recently deleted, which empties itself: kept in view. */}
      {notice.kept ? <span>{p2.removedKept(plural(notice.kept, "item"), notice.kept === 1)}</span> : null}
    </StatusBanner>
  );
}

export function PendingLeaveChip({ membership }: { membership: MembershipStatus | null }) {
  if (!membership?.pendingLeave) return null;
  return <StatusChip kind="progress" label={strings.leaveRequestPending} title={strings.yourPhoneIsToldTheNext} />;
}

const changes = (count: number) => plural(count, "change");

/** This device's state by its verified progress over Wi-Fi and Google Drive; null without one. */
function deviceAck(device: MemberDevice, overview: SyncOverviewState | null | undefined) {
  if (!overview || device.isThisDevice || device.status === "removed") return null;
  const peer = overview.facts.peers.find((item) => item.deviceId === device.deviceId);
  const ack = overview.overview.peers[device.deviceId];
  return peer && ack ? peerAckText(peer, ack, overview.facts.now) : null;
}

/** The same states and words as the phone's device card. */
function deviceChip(device: MemberDevice, membership: MembershipStatus, overview?: SyncOverviewState | null) {
  if (device.status === "removed") return <StatusChip kind="neutral" label={strings.removed} />;
  if (membership.pendingTransferTo === device.deviceId) {
    return membership.transferAccepted ? <StatusChip kind="progress" label={strings.acceptedManagingRole} title={strings.acceptedManagingRole} /> : <StatusChip kind="info" label={strings.waitingToAcceptManagingRole} title={strings.waitingToAcceptManagingRole} />;
  }
  if (device.isThisDevice) return <StatusChip kind="success" label={strings.active} />;
  const counts = device.counts;
  // Up to date when its applied progress covers this PC's changes, whichever transport carried them.
  const ack = deviceAck(device, overview);
  // M12: a refused session (or a device silent for days) shows before changes waiting here.
  if (ack?.kind === "error") return <StatusChip kind={ack.kind} label={ack.label} title={ack.detail} />;
  if (counts?.toApplyHere) return <StatusChip kind="warning" label={strings.waitingToApply} />;
  if (ack && ack.kind !== "success") return <StatusChip kind={ack.kind} label={ack.label} />;
  if (isStale(device)) return <StatusChip kind="warning" label={strings.notSeenRecently} />;
  if (ack) return <StatusChip kind={ack.kind} label={ack.label} />;
  if (counts && (counts.toSend || counts.toReceiveHere || counts.receivedThere)) return <StatusChip kind="warning" label={strings.changesWaiting} />;
  if (device.lastSeen) return <StatusChip kind="success" label={strings.active} />;
  return <StatusChip kind="neutral" label={strings.notCheckedYet} />;
}

/** One line about what still has to move, as on the phone. */
function deviceDetail(device: MemberDevice, managerName?: string, overview?: SyncOverviewState | null): string {
  const platform = device.platform === "android" ? "Android" : device.platform === "windows" ? "Windows" : codeText.unknownDevice;
  if (device.status === "removed") return codeText.canTSyncWithYourDevices(platform);
  if (device.isThisDevice) return platform;
  const ack = deviceAck(device, overview);
  if (isStale(device) && (!ack || ack.kind === "success")) return `${platform} · ${staleHint(device, managerName)}`;
  const counts = device.counts;
  const seen = device.lastSeen ? codeText.lastSeen(relativeTime(device.lastSeen)) : codeText.notSeenYet;
  const detail = ack?.kind === "error" ? ack.detail
    : counts?.toApplyHere ? codeText.receivedFromItStillNeedTo(changes(counts.toApplyHere))
    : ack ? ack.detail
    : !counts?.checked ? codeText.waitingForTheFirstCheck
    : counts.toSend ? codeText.fromThisPcStillNeedTo(changes(counts.toSend))
    : counts.toReceiveHere ? codeText.changesFromThisDeviceAreWaiting
    : counts.receivedThere ? codeText.itReceivedChangesAndStillNeeds
    : codeText.theLastCheckFinishedWithNo;
  return `${platform} · ${seen}. ${detail}`;
}

/**
 * "Mark as lost" for a managing phone that is gone. This PC keeps the group as it is, takes no new
 * changes from that phone, and may pair with a new managing phone, keeping its items. Local only.
 */
export function useMarkLost(membership: MembershipStatus, reload?: () => Promise<void>) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const phone = managerLabel(membership.managerName);
  /** True once it is done; false when the person said no or it failed. */
  const run = async (lost: boolean): Promise<boolean> => {
    if (lost && !(await confirm({
      title: codeText.markAsLost(phone),
      message: codeText.thisPcStopsTakingChangesFrom(phone),
      confirmLabel: strings.markAsLost,
      danger: true,
    }))) return false;
    setBusy(true);
    try {
      await api.markManagerLost(lost);
      if (lost) toast.success(codeText.markedAsLostPairThisPc);
      else toast.info(codeText.theManagingPhoneIsTrustedAgain);
      await reload?.();
      return true;
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeThat);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/**
 * Rename this PC (Android: Devices & sync > This device > Rename). Sends a signed `device_name` change,
 * so the new name shows on every paired device after the next sync. Render `dialog`.
 */
export function useRenameThisPc(current: string, reload?: () => Promise<void>) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trimmed = name.trim();
  const problem = deviceNameProblem(name);

  const start = () => { setName(current); setError(""); setOpen(true); };
  const close = () => { if (!busy) setOpen(false); };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || trimmed === current) return;
    setBusy(true); setError("");
    try {
      await api.renameThisDevice(trimmed);
      await reload?.();
      setOpen(false);
      toast.success(accountText.renamed);
    } catch (failure) {
      setError(humanError(failure, accountText.renameFailed));
    } finally {
      setBusy(false);
    }
  };

  const dialog = (
    <Dialog open={open} onClose={close} title={accountText.nameThisDevice} locked={busy} size="sm"
      footer={<>
        <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="rename-device-form" busy={busy} disabled={!!problem || trimmed === current}>{accountText.saveName}</Button>
      </>}>
      <form id="rename-device-form" className="form-stack" onSubmit={(event) => void save(event)}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <TextField label={accountText.deviceName} value={name} onValue={(value) => { setName(value); setError(""); }}
          maxLength={40} autoComplete="off" spellCheck={false} disabled={busy} data-autofocus
          error={name && problem ? problem : undefined} hint={accountText.nameAppearsOnPairedDevices} />
      </form>
    </Dialog>
  );
  return { start, dialog };
}

/**
 * Devices in the group as reported by the signed membership chain. Read-only: Windows can't manage
 * devices, so "Add or remove a device" says where that is done.
 */
export function DevicesGroup({ membership, reload, overview }: { membership: MembershipStatus; reload?: () => Promise<void>; overview?: SyncOverviewState | null }) {
  const self = membership.devices.find((device) => device.isThisDevice);
  const selfName = self?.name && !/^this pc$/i.test(self.name) ? self.name : "";
  const rename = useRenameThisPc(selfName, reload);
  const { active, removed } = splitDevices(membership.devices);
  const [showRemoved, setShowRemoved] = useState(false);
  const row = (device: MemberDevice) => {
    const Icon = platformIcon[device.platform] ?? CircleHelp;
    return (
      <SettingsRow key={device.deviceId} icon={Icon}
        title={<span className="device-name">{device.isThisDevice ? (!device.name || /^this pc$/i.test(device.name) ? strings.thisPc : codeText.thisPc(device.name)) : device.name || codeText.unnamedDevice}{device.isManager && <span className="badge"><Crown aria-hidden="true" />Managing device</span>}</span>}
        description={deviceDetail(device, membership.managerName, overview)}
        control={device.isThisDevice && device.status === "active"
          ? <>{deviceChip(device, membership, overview)}<Button size="sm" variant="ghost" icon={Pencil} aria-label={accountText.renameThisPc(device.name || "this PC")} onClick={rename.start}>{accountText.rename}</Button></>
          : deviceChip(device, membership, overview)} />
    );
  };

  return (
    <>
      <SettingsGroup title={strings.devices}>
        {membership.cleanupHint && (
          <div className="group-banner">
            <StatusBanner kind="info" title={strings.oldSyncHistoryIsKept}>
              <span className="p2-line">
                <span>{membership.cleanupHint[1]}</span>
                <InfoButton topic={strings.oldSyncHistoryIsKept} title={p2.cleanupInfoTitle}>{removeHelp(membership.managerName)} {lostText.infoHere(managerLabel(membership.managerName))}</InfoButton>
              </span>
            </StatusBanner>
          </div>
        )}
        {active.map(row)}
        {!self?.isManager && (
          <SettingsRow icon={MonitorSmartphone} title={t.addDeviceTitle} value={t.addDeviceValue(managerLabel(membership.managerName))}
            info={{ title: t.addDeviceTitle, text: `${t.addDeviceInfo} ${removeHelp(membership.managerName)} ${lostText.infoHere(managerLabel(membership.managerName))}` }} />
        )}
      </SettingsGroup>
      {/* Removed devices are rarely needed: one closed row under the active list. */}
      {removed.length > 0 && (
        <MoreDetails open={showRemoved} onOpen={setShowRemoved} title={deviceCleanupText.removedDevices(removed.length)}>
          {/* SettingsGroup shows (i) only beside a title, so the explanation sits on its own short line. */}
          <div className="p2-line is-muted">
            <span>{deviceCleanupText.removedLine}</span>
            <InfoButton topic={strings.removedDevices} title={strings.removedDevices}>{strings.theseDevicesWereRemovedFromThe}</InfoButton>
          </div>
          <SettingsGroup>
            {removed.map(row)}
          </SettingsGroup>
        </MoreDetails>
      )}
      {rename.dialog}
    </>
  );
}

/**
 * The managing device: a move of the managing role under way, and "Lost <phone>?" for a managing phone that is
 * gone: its two ways on (LostManager.tsx), then the banner with "It's back" and "Leave the group" once it is
 * marked. `lostAsked` opens the dialog. Nothing when none of these applies.
 */
export function ManagingGroup({ membership, reload, lostAsked, conflicts = 0 }: { membership: MembershipStatus; reload?: () => Promise<void>; lostAsked?: number; conflicts?: number }) {
  const lost = useMarkLost(membership, reload);
  const leave = useLeaveGroup(membership.managerName);
  const ways = useLostDialog(lostAsked);
  const phone = managerLabel(membership.managerName);
  const self = membership.devices.find((device) => device.isThisDevice);
  const target = membership.devices.find((device) => device.deviceId === membership.pendingTransferTo);
  const canMarkLost = !self?.isManager && !membership.managerLost;
  if (!target && !membership.managerLost && !canMarkLost) return null;
  const leaveGroup = () => { ways.close(); void leave.run(reload, true); };

  return (
    <SettingsGroup title={t.groupManaging}>
      {membership.managerLost && (
        <div className="group-banner">
          <StatusBanner kind="warning" title={codeText.isMarkedAsLost(managerLabelStart(membership.managerName))}
            action={<div className="button-row">
              <Button size="sm" busy={leave.busy} disabled={lost.busy} onClick={leaveGroup}>{lostText.leave}</Button>
              <Button size="sm" variant="ghost" busy={lost.busy} disabled={leave.busy} onClick={() => void lost.run(false)}>{strings.itSBack}</Button>
            </div>}>
            <span className="lost-line">{strings.thisPcNoLongerTakesChanges} {lostText.markedAnother}</span>
            {conflicts > 0 && <span className="lost-line">{lostText.markedConflicts}</span>}
            <span className="lost-line">{lostText.markedOnlyPc}</span>
          </StatusBanner>
        </div>
      )}
      {target && (
        <div className="group-banner">
          <StatusBanner kind="info" title={codeText.managingRoleIsMovingTo(target.name)}>
            {membership.transferAccepted
              ? `${target.name} accepted. Waiting for ${membership.managerName || "the managing device"} to complete the transfer.`
              : `Waiting for ${target.name} to accept on that device. ${membership.managerName || "The managing device"} can cancel at any time.`}
          </StatusBanner>
        </div>
      )}
      {canMarkLost && (
        <ActionRow icon={ShieldAlert} title={lostText.title(phone)} description={lostText.row} busy={lost.busy || leave.busy} onClick={ways.show} />
      )}
      {(canMarkLost || membership.managerLost) && (
        <LostManagerDialog open={ways.open} onClose={ways.close} phone={phone} marked={membership.managerLost === true} busy={lost.busy}
          onMarkLost={() => void lost.run(true).then((done) => { if (done) ways.close(); })} onLeave={leaveGroup} />
      )}
      {leave.dialog}
    </SettingsGroup>
  );
}

/**
 * Leave the sync group: the red row last on Devices & sync, with the leave dialog (keep this PC's
 * items or start with an empty vault). A managing device can't leave; the row says why.
 */
export function LeaveGroupSection({ managerName, isManager, reload }: { managerName?: string; isManager?: boolean; reload?: () => Promise<void> }) {
  const leave = useLeaveGroup(managerName);
  return (
    <SettingsGroup>
      <DangerRow icon={LogOut} title={strings.leaveGroup}
        description={isManager ? codeText.thisDeviceManagesTheGroupTransfer : t.leaveRow}
        disabled={isManager} busy={leave.busy} onClick={() => void leave.run(reload)} />
      {leave.dialog}
    </SettingsGroup>
  );
}

/** Convenience wrapper used by Home and Sync. */
export function useMembershipStatus() {
  const membership = useMembership();
  const available = membership.data !== null && !membership.error;
  return { ...membership, available };
}
