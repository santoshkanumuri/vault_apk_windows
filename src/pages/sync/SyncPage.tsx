import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { History, Image, Laptop, LockKeyhole, Pencil, RefreshCw, Smartphone, Timer, Wifi, Zap } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { SettingsGroup, SettingsRow } from "../../components/Display";
import { TextField } from "../../components/Field";
import { InfoButton } from "../../components/InfoButton";
import { RowWarning, SelectRow, ToggleRow } from "../../components/SettingsKit";
import { ProgressBar } from "../../components/Spinner";
import { StatusBanner, StatusChip } from "../../components/Status";
import { useConflicts, useMembership, usePhotoSyncStatus, usePolling, useSyncStatus } from "../../app/hooks";
import { useSyncOverview, type SyncOverviewState } from "../../app/useSyncOverview";
import { DevicesGroup, LeaveGroupSection, ManagingGroup, PendingLeaveChip, RemovedNoticeBanner } from "./Membership";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type ActivityEvent, type MemberDevice, type SyncStatus, type SyncWindowStatus, type VaultSyncSchedule } from "../../lib/api";
import { formatDateTime, plural, relativeTime } from "../../lib/format";
import { isSyncing, phaseLabel } from "../../lib/syncState";
import { waitingToApplyHere } from "../../lib/syncOverview";
import { ActivityList } from "../ActivityPage";
import { useSyncNow } from "../Home";
import { PairedNotice, PairingCard } from "./Pairing";
import { CloudCard, DriveAccountNote } from "./Cloud";
import { managerLabel } from "../../lib/deviceList";
import { lostText } from "../../text/lost";
import { settingsPagesText } from "../../text/settings-pages";
import { pagesCleanupText as t } from "../../text/pages-cleanup";
import { p2SyncText as p2 } from "../../text/p2-sync";
import "../pages-cleanup.css";
import { MasterPasswordSwitchBanner } from "./MasterPasswordSwitch";
import { localDayAndTime, localTime, pairedPhones, syncWindowLines } from "../../lib/syncWindowStatus";
import { codeText, driveBackupText, strings, syncStatusText, syncWindowText, vaultSyncScheduleText } from "../../strings";

/**
 * Devices & sync, in the order of the phone's page: the status with Sync now, what needs a look,
 * the devices, the sync options, Google Drive sync, the managing device, recent activity, and the
 * red Leave group last. Before pairing: the pairing card.
 */
export function SyncPage({ lost }: { lost?: number }) {
  const { snapshot } = useVault();
  const router = useRouter();
  const sync = useSyncStatus(snapshot.enrolled ? 1500 : 10000);
  const activity = usePolling<ActivityEvent[]>(() => api.activityLog(200), 5000);
  const conflicts = useConflicts();
  const membership = useMembership();
  const membershipShown = Boolean(membership.data && !membership.error && membership.data.devices.length > 0);
  const conflictCount = conflicts.data ? conflicts.data.length : sync.data?.conflicts ?? 0;
  // M4: changes of a kind only a newer Nuvori applies. The device's own name, as the overview uses.
  const updateFrom = (sync.data?.needsUpdate ?? []).map((device) => ({
    ...device, name: membership.data?.devices.find((known) => known.deviceId === device.deviceId)?.name || device.name }));
  const updateCount = updateFrom.reduce((sum, device) => sum + device.count, 0);
  const setAside = sync.data?.setAside ?? 0;
  const waitingHere = sync.data ? waitingToApplyHere(sync.data) : 0;
  const recent = (activity.data ?? []).filter((event) => event.category === "sync" || event.category === "pairing").slice(0, 6);
  // One status over Wi-Fi and Google Drive: a success on either counts.
  const overview = useSyncOverview(sync.data, membershipShown ? membership.data : null, conflictCount);
  const self = membershipShown ? membership.data!.devices.find((device) => device.isThisDevice) : undefined;

  return (
    <div className="page page-narrow settings">
      <RemovedNoticeBanner membership={membership.data} reload={membership.reload} />
      {snapshot.enrolled && <MasterPasswordSwitchBanner />}
      {snapshot.enrolled && <PairedNotice />}
      {!snapshot.enrolled && membership.data?.pendingLeave && (
        <StatusBanner kind="info" title={strings.youLeftTheSyncGroup} action={<PendingLeaveChip membership={membership.data} />}>{strings.thisPcKeepsItsItemsYour}</StatusBanner>
      )}
      {snapshot.enrolled ? <ConnectionCard status={sync.data} error={sync.error} reload={sync.reload} overview={overview} /> : <PairingCard />}

      {/* What needs a look, right under the status. */}
      {snapshot.enrolled && conflictCount > 0 && (
        <StatusBanner kind="warning" title={`${plural(conflictCount, "change")} need${conflictCount === 1 ? "s" : ""} review`}
          action={conflicts.data ? <Button size="sm" onClick={() => void router.navigate({ page: "conflicts" })}>{strings.review}</Button> : undefined}>
          {conflicts.data ? codeText.theSameItemChangedOnBoth : codeText.theSameItemChangedOnBoth2}
        </StatusBanner>
      )}
      {snapshot.enrolled && sync.data?.waitingForKeys && (
        <StatusBanner kind="info" title={strings.waitingForNewSyncKeysFrom}>
          <span className="row-inline">{t.waitingForKeysLine}<InfoButton topic={strings.waitingForNewSyncKeysFrom} title={strings.waitingForNewSyncKeysFrom}>{strings.aDeviceWasRemovedSoThe} {lostText.infoHere(managerLabel(membership.data?.managerName))}</InfoButton></span>
        </StatusBanner>
      )}
      {snapshot.enrolled && sync.data?.lockedChangesKept && (
        <StatusBanner kind="info">{strings.lockedChangesKept}</StatusBanner>
      )}
      {snapshot.enrolled && waitingHere > 0 && (
        <StatusBanner kind="info" title={`${plural(waitingHere, "change")} waiting to apply`}>{strings.theyLlBeAppliedOnA}</StatusBanner>
      )}
      {snapshot.enrolled && updateCount > 0 && (
        <StatusBanner kind="warning" title={t.needsUpdateTitle(plural(updateCount, "change"), updateFrom.length === 1 ? updateFrom[0].name : t.needsUpdateDevices(updateFrom.length), updateCount === 1)}>
          {t.needsUpdateBody(updateCount === 1)}
        </StatusBanner>
      )}
      {snapshot.enrolled && setAside > 0 && (
        <StatusBanner kind="warning" title={t.setAsideTitle(plural(setAside, "change"))}>
          <span className="row-inline">{t.setAsideBody}<InfoButton topic={t.setAsideTitle(plural(setAside, "change"))} title={t.setAsideTitle(plural(setAside, "change"))}>{t.setAsideInfo(setAside === 1)}</InfoButton></span>
        </StatusBanner>
      )}
      {snapshot.enrolled && <PhotoTransfer />}

      {snapshot.enrolled && membershipShown && <DevicesGroup membership={membership.data!} reload={membership.reload} overview={overview} />}
      {snapshot.enrolled && !membershipShown && (
        <SettingsGroup title={strings.devices}>
          <SettingsRow icon={Laptop} title={strings.thisPc} control={<StatusChip kind="success" label={strings.paired} />} />
          <SettingsRow icon={Smartphone} title={strings.pairedDevices} control={<span className="row-value">{snapshot.pairedDevices}</span>} />
          <SettingsRow icon={History} title={strings.localChangesRecorded} control={<span className="row-value">{snapshot.pendingChanges}</span>} />
        </SettingsGroup>
      )}

      {snapshot.enrolled && sync.data && <PhoneConnection status={sync.data} reload={sync.reload} devices={membershipShown ? membership.data!.devices : []} managerLost={membership.data?.managerLost === true} />}
      {snapshot.enrolled && <CloudCard />}
      {snapshot.enrolled && membershipShown && <ManagingGroup membership={membership.data!} reload={membership.reload} lostAsked={lost} conflicts={conflictCount} />}
      {snapshot.enrolled && membership.data?.managerLost && <PairingCard />}

      <section className="settings-group" aria-labelledby="sync-activity-title">
        <div className="group-caption-line has-action">
          <h2 className="group-caption" id="sync-activity-title">{strings.recentSyncActivity}</h2>
          <Button variant="ghost" size="sm" onClick={() => void router.navigate({ page: "activity" })}>{strings.viewAll}</Button>
        </div>
        {activity.error ? <div className="card card-padded muted small">{strings.activityLogUnavailable2}</div>
          : recent.length === 0 ? <div className="card card-padded muted small">{strings.noSyncActivityYet}</div>
          : <ActivityList events={recent} />}
      </section>

      {snapshot.enrolled && <LeaveGroupSection managerName={membership.data?.managerName} isManager={self?.isManager} reload={membership.reload} />}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return codeText.kb2((bytes / 1024).toFixed(0));
  return codeText.mb((bytes / (1024 * 1024)).toFixed(1));
}

/** Photo transfer progress, shown only when the backend reports it and something is moving. */
function PhotoTransfer() {
  const photos = usePhotoSyncStatus(3000);
  const data = photos.data;
  if (!data || (data.waiting === 0 && (data.totalBytes === 0 || data.transferredBytes >= data.totalBytes))) return null;
  const known = data.totalBytes > 0;
  return (
    <div className="card card-padded photo-transfer" aria-live="polite">
      <div className="photo-transfer-head">
        <span className="row-icon" aria-hidden="true"><Image /></span>
        <span className="row-text">
          <span className="row-title">{data.waiting > 0 ? `${plural(data.waiting, "photo")} to transfer` : codeText.finishingPhotoTransfer}</span>
          <span className="row-description">{known ? codeText.of2(formatBytes(data.transferredBytes), formatBytes(data.totalBytes)) : codeText.photosMoveDuringTheNextSync}</span>
        </span>
      </div>
      {known && <ProgressBar label={strings.photoTransfer} value={data.transferredBytes} max={data.totalBytes} />}
    </div>
  );
}

function ConnectionCard({ status, error, reload, overview }: { status: SyncStatus | null; error: unknown; reload: () => Promise<void>; overview: SyncOverviewState | null }) {
  const syncNow = useSyncNow(status?.phoneAddress ?? "", reload);
  const running = isSyncing(status) || syncNow.busy;
  const total = status?.progressTotal ?? 0;
  const done = status?.progressDone ?? 0;
  const retry = status?.nextRetrySeconds ?? 0;
  const failures = status?.consecutiveFailures ?? 0;
  const text = overview?.text;
  const facts = overview?.facts;
  // Conflicts, set-aside changes, changes waiting here and missing keys have their own banners on this page.
  const shownBelow = overview?.overview.state === "conflicts" || overview?.overview.state === "waitingHere"
    || overview?.overview.cause === "rejected";
  const problem = text && (text.kind === "error" || text.kind === "warning") && !shownBelow;
  const wifiFact = facts?.wifi === "failed" ? syncStatusText.factCouldntReach : status?.lastSync ? relativeTime(status.lastSync) : syncStatusText.factNotYet;
  const driveFact = !facts || facts.drive === "off" ? syncStatusText.factOff : facts.drive === "failed" ? syncStatusText.factDidntFinish
    : facts.lastDriveSync ? relativeTime(facts.lastDriveSync) : syncStatusText.factNotYet;

  return (
    <section className="card card-padded connection" aria-labelledby="connection-title">
      <div className="connection-head">
        <span className="connection-icon" aria-hidden="true"><Smartphone /></span>
        <div className="connection-text">
          <h2 id="connection-title">{strings.yourDevices}</h2>
          <p className="muted small">{text?.lastSynced ?? (status?.phoneAddress ? status.phoneAddress : codeText.findPairedDevicesAutomaticallyOnThis)}</p>
        </div>
        {text ? <StatusChip kind={text.kind} label={text.title} /> : <StatusChip kind="neutral" label={strings.syncStatusIsUnavailableRightNow} />}
      </div>

      {running && status && (
        <div className="connection-progress" aria-live="polite">
          <div className="connection-progress-label"><span>{phaseLabel(status)}</span>{total > 0 && <span className="muted">{codeText.of3(done, total)}</span>}</div>
          <ProgressBar label={strings.syncProgress} value={done} max={total} indeterminate={total === 0} />
        </div>
      )}

      {!running && text && problem && (
        <StatusBanner kind={text.kind} title={text.title}>
          {text.detail}
          {overview?.overview.cause === "localProblem" && failures > 1 && codeText.failedTimesInARow(failures)}
          {overview?.overview.cause === "localProblem" && retry > 0 && status?.automatic && ` Retrying in ${retry < 60 ? `${retry}s` : `${Math.round(retry / 60)} min`}.`}
        </StatusBanner>
      )}
      {!running && text && !problem && text.detail && <p className="small" aria-live="polite">{text.detail}</p>}
      {/* A transport that failed while the other one carried the changes: a quiet line, not the headline. */}
      {text?.note && <p className="muted small">{text.note}</p>}
      <DriveAccountNote />
      {error ? <StatusBanner kind="warning">{strings.syncStatusIsUnavailableRightNow}</StatusBanner> : null}

      <dl className="connection-facts">
        <div><dt>{syncStatusText.factLastSynced}</dt><dd title={overview?.overview.lastSynced ? formatDateTime(overview.overview.lastSynced) : undefined}>{relativeTime(overview?.overview.lastSynced || status?.lastSync)}</dd></div>
        <div><dt>{syncStatusText.factWifi}</dt><dd title={status?.lastSync ? formatDateTime(status.lastSync) : undefined}>{wifiFact}</dd></div>
        <div><dt>{syncStatusText.factDrive}</dt><dd title={facts?.lastDriveSync ? formatDateTime(facts.lastDriveSync) : undefined}>{driveFact}</dd></div>
        <div><dt>{strings.autoSync}</dt><dd>{status?.automatic ? driveBackupText.chipOn : driveBackupText.chipOff}</dd></div>
      </dl>

      <div className="button-row">
        <Button variant="primary" icon={RefreshCw} busy={running} disabled={!status} onClick={() => void syncNow.run()}>{running ? syncStatusText.syncing : codeText.syncNow}</Button>
      </div>
    </section>
  );
}

const WIFI_CHECK_LABELS: Record<string, string> = { "30": "30 seconds", "60": "minute", "300": "5 minutes", "900": "15 minutes" };
const WIFI_CHECK_OPTIONS = [{ value: "30", label: "30 s" }, { value: "60", label: codeText.t1Min }, { value: "300", label: codeText.t5Min }, { value: "900", label: codeText.t15Min }];

function PhoneConnection({ status, reload, devices, managerLost }: { status: SyncStatus; reload: () => Promise<void>; devices: MemberDevice[]; managerLost: boolean }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState(status.phoneAddress);
  const [busy, setBusy] = useState(false);
  const running = isSyncing(status);
  const syncNow = useSyncNow(address, reload);
  // `sync-schedule-v1`: how often phones check in, for the whole vault. A new choice arrives with a sync.
  const schedule = usePolling<VaultSyncSchedule>(() => api.vaultSyncSchedule(), 15000);

  useEffect(() => { if (!editing) setAddress(status.phoneAddress); }, [status.phoneAddress, editing]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const value = address.trim();
    setBusy(true);
    try {
      await api.configureSync(value, status.automatic);
      toast.success(codeText.connectionSaved);
      setEditing(false);
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveTheAddress);
    } finally {
      setBusy(false);
    }
  };

  const saveAndSync = async () => {
    const value = address.trim();
    if (await syncNow.run({ address: value, automatic: status.automatic })) setEditing(false);
  };

  const changeInterval = async (value: string) => {
    setBusy(true);
    try {
      await api.setSyncSchedule({ wifiSeconds: Number(value) });
      toast.success(codeText.checksDevicesOnThisWiFi(WIFI_CHECK_LABELS[value] ?? value));
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeTheCheckInterval);
    } finally {
      setBusy(false);
    }
  };

  const changePhoneInterval = async (value: string) => {
    const everyWindows = Number(value) as VaultSyncSchedule["everyWindows"];
    setBusy(true);
    try {
      await api.setVaultSyncSchedule(everyWindows);
      toast.success(vaultSyncScheduleText.changed(everyWindows));
    } catch (failure) {
      toast.error(failure, vaultSyncScheduleText.failed);
    } finally {
      await schedule.reload();
      setBusy(false);
    }
  };

  const toggleOnOpen = async (enabled: boolean) => {
    setBusy(true);
    try {
      await api.setSyncOnOpen(enabled);
      toast.success(enabled ? codeText.nuvoriSyncsEachTimeYouOpen : codeText.openingNuvoriNoLongerStartsA);
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeThisSetting);
    } finally {
      setBusy(false);
    }
  };

  const toggleLocked = async (enabled: boolean) => {
    setBusy(true);
    try {
      await api.setKeepSyncingLocked(enabled);
      toast.success(enabled ? codeText.syncsWhileLocked : codeText.stopsSyncingWhileLocked);
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeThisSetting);
    } finally {
      setBusy(false);
    }
  };

  const toggleAuto = async (automatic: boolean) => {
    setBusy(true);
    try {
      await api.configureSync(status.phoneAddress, automatic);
      toast.success(automatic ? codeText.autoSyncOn : codeText.autoSyncOff);
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeAutoSync);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup title={t.groupOptions}>
      <SettingsRow icon={Wifi} title={strings.optionalDeviceAddress} description={editing ? p2.addressBlank : status.phoneAddress || codeText.findPairedDevicesAutomatically}
        info={{ title: strings.optionalDeviceAddress, text: codeText.leaveBlankForDiscoveryIfNeeded }}
        control={!editing && <IconButton label={strings.editOptionalDeviceAddress} icon={Pencil} onClick={() => setEditing(true)} disabled={running} />}>
        {editing && (
          <form className="inline-form" onSubmit={(event) => void save(event)}>
            <TextField label={strings.optionalDeviceAddress} value={address} onValue={setAddress} placeholder="192.168.1.24" autoComplete="off" spellCheck={false} disabled={busy || running} autoFocus />
            <div className="button-row">
              <Button variant="primary" type="submit" busy={busy}>{strings.save}</Button>
              <Button onClick={() => void saveAndSync()} busy={syncNow.busy} disabled={busy}>{strings.saveAndSync}</Button>
              <Button variant="ghost" onClick={() => { setEditing(false); setAddress(status.phoneAddress); }}>{strings.cancel}</Button>
            </div>
          </form>
        )}
      </SettingsRow>
      <ToggleRow icon={RefreshCw} title={strings.syncAutomatically} info={{ title: strings.syncAutomatically, text: strings.findsPairedPhonesAndPcsOn }}
        checked={status.automatic} disabled={busy || running} onChange={(value) => void toggleAuto(value)} />
      {status.syncOnOpen !== undefined && (
        <ToggleRow icon={Zap} title={strings.syncWhenNuvoriOpens} info={{ title: strings.syncWhenNuvoriOpens, text: strings.eachTimeYouOpenNuvoriIt }}
          checked={status.syncOnOpen} disabled={busy || running} onChange={(value) => void toggleOnOpen(value)} />
      )}
      {status.keepSyncingLocked !== undefined && (
        // A security trade-off: its warning stays in view while it's on, as on Settings > Lock & unlock.
        <ToggleRow icon={LockKeyhole} title={strings.keepSyncingWhileLocked}
          description={status.keepSyncingLocked ? <RowWarning>{settingsPagesText.keepSyncingWarning}</RowWarning> : undefined}
          info={{ title: strings.keepSyncingWhileLocked, text: strings.keepSyncingWhileLockedDescription }}
          checked={status.keepSyncingLocked} disabled={busy} onChange={(value) => void toggleLocked(value)} />
      )}
      {status.automatic && status.wifiCheckSeconds !== undefined && (
        <SelectRow icon={Timer} title={strings.checkDevicesEvery} value={String(status.wifiCheckSeconds)} options={WIFI_CHECK_OPTIONS}
          info={{ title: strings.checkDevicesEvery, text: strings.howOftenThisPcLooksFor }} onChange={(value) => void changeInterval(value)} />
      )}
      {schedule.data?.shared && <PhoneInterval schedule={schedule.data} busy={busy} syncsWhileLocked={status.keepSyncingLocked === true} lost={managerLost} onChange={(value) => void changePhoneInterval(value)}>
        <SyncWindowNote everyWindows={schedule.data.everyWindows} devices={devices} automatic={status.automatic} syncsWhileLocked={status.keepSyncingLocked === true} />
      </PhoneInterval>}
    </SettingsGroup>
  );
}

/**
 * The managing PC chooses how often phones check in; every other PC shows the choice. The note
 * that a locked PC doesn't sync is left out while "Keep syncing while Nuvori is locked" is on.
 */
function PhoneInterval({ schedule, busy, syncsWhileLocked, lost, onChange, children }: { schedule: VaultSyncSchedule; busy: boolean; syncsWhileLocked: boolean; lost: boolean; onChange: (value: string) => void; children?: ReactNode }) {
  const text = vaultSyncScheduleText;
  // That a locked PC doesn't sync limits what the choice does, so it stays in view.
  const locked = syncsWhileLocked ? undefined : text.lockedNote;
  if (schedule.canChange) {
    return (
      <SelectRow icon={Smartphone} title={text.title} description={locked} info={{ title: text.title, text: text.chooseHere }}
        value={String(schedule.everyWindows)} options={text.options} onChange={(value) => { if (!busy) onChange(value); }}>{children}</SelectRow>
    );
  }
  // Why it can't be changed here stays in view.
  const note = !schedule.isManager ? (lost ? lostText.scheduleLost(managerLabel(schedule.managerName ?? undefined)) : `${text.managedElsewhere(schedule.managerName)} ${lostText.onThisPage}`)
    : schedule.devicesNeedingUpdate.length > 0 ? text.needsUpdate(schedule.devicesNeedingUpdate) : text.pairFirst;
  return <SettingsRow icon={Smartphone} title={text.title} description={locked ? `${note} ${locked}` : note} value={text.every(schedule.everyWindows)}>{children}</SettingsRow>;
}

/**
 * Under the phones' interval, while this PC syncs automatically and is paired with a phone: when
 * phones next check in, how the last window this PC dialed in went, and a note when Windows
 * doesn't set its clock automatically. Read again every 30 seconds and just after each window.
 */
function SyncWindowNote({ everyWindows, devices, automatic, syncsWhileLocked }: { everyWindows: number; devices: MemberDevice[]; automatic: boolean; syncsWhileLocked: boolean }) {
  const toast = useToast();
  const shown = automatic && pairedPhones(devices).length > 0;
  const status = usePolling<SyncWindowStatus>(() => api.syncWindowStatus(everyWindows), 30000, shown);
  const [now, setNow] = useState(() => Date.now());
  const { reload } = status;
  const next = status.data?.nextPhoneWindowMs ?? null;
  useEffect(() => { if (shown) void reload(); }, [everyWindows, shown, reload]);
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 30000);
    const after = next === null ? undefined : window.setTimeout(() => { setNow(Date.now()); void reload(); }, Math.max(1000, next - Date.now() + 2000));
    return () => { window.clearInterval(tick); if (after !== undefined) window.clearTimeout(after); };
  }, [next, reload]);
  if (!shown) return null;
  const lines = syncWindowLines(status.data, devices, automatic, now, localTime, localDayAndTime, syncsWhileLocked);
  const openClock = async () => {
    try {
      await api.openWindowsSettings("dateandtime");
    } catch (failure) {
      toast.error(failure, syncWindowText.clockFailed);
    }
  };
  if (!lines.next && !lines.last && !lines.clockWarning) return null;
  return (
    <div className="small muted sync-window-note">
      {lines.next && <p>{lines.next}</p>}
      {lines.last && <p>{lines.last}</p>}
      {lines.clockWarning && <p>{lines.clockWarning} <Button variant="ghost" size="sm" onClick={() => void openClock()}>{syncWindowText.clockAction}</Button></p>}
    </div>
  );
}
