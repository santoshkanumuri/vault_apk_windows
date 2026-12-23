import { useEffect, useState } from "react";
import { CloudUpload, DatabaseBackup, Fingerprint, LifeBuoy, MonitorSmartphone, Smartphone } from "lucide-react";
import { SettingsGroup, SettingsRow } from "../components/Display";
import { StatusChip } from "../components/Status";
import { useMembership, useNow } from "../app/hooks";
import { useRouter } from "../app/router";
import { useVault } from "../app/vault";
import { lastBackupFileAt } from "../app/backupFileDate";
import { api, call, type DriveBackupStatus } from "../lib/api";
import { backupWarning, type BackupHealth } from "../lib/backupHealth";
import type { BackupCheckStatus } from "../lib/backupCheck";
import { relativeTime } from "../lib/format";
import { forgotRoute } from "../lib/forgotPassword";
import { recoveryKitApi as kitApi, type KitStatus } from "../lib/recoveryKitApi";
import type { SettingsPage } from "../lib/settingsSections";
import { driveRow, forgotRow } from "../lib/waysBackIn";
import { waysBackInText as text } from "../text/ways-back-in";
import { useHelloAvailable } from "./ForgotPassword";

/** "20 Dec", with the year when it isn't this year. */
function shortDate(at: number, now: number): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

/** "Just now" and "Yesterday" read in lower case inside a sentence; "5 min ago" and dates stay as they are. */
function inSentence(when: string): string {
  return /^(Just now|Yesterday)/.test(when) ? when.charAt(0).toLowerCase() + when.slice(1) : when;
}

/**
 * Settings > Security > Ways back in (CARE-1): a read-only page in two short groups. Each row is a fact, the
 * proof behind it, and a chevron to the page that changes it (lib/waysBackIn.ts). A missing safety net is a
 * neutral row with an action; only the existing backup warning keeps its warning tone. Nothing is sent.
 */
export function WaysBackIn() {
  const router = useRouter();
  const { snapshot } = useVault();
  const membership = useMembership(15_000);
  const now = useNow(30_000);
  const available = useHelloAvailable(snapshot.helloEnabled);
  const [drive, setDrive] = useState<DriveBackupStatus | null>(null);
  const [health, setHealth] = useState<BackupHealth | null>(null);
  const [check, setCheck] = useState<BackupCheckStatus | null>(null);
  const [kit, setKit] = useState<KitStatus | null>(null);
  const [fileAt] = useState(lastBackupFileAt);
  useEffect(() => {
    let live = true;
    api.driveBackupStatus().then((next) => { if (live) setDrive(next); }).catch(() => {});
    call<BackupHealth>("drive_backup_health").then((next) => { if (live) setHealth(next); }).catch(() => {});
    call<BackupCheckStatus>("drive_backup_check_status").then((next) => { if (live) setCheck(next); }).catch(() => {});
    kitApi.status().then((next) => { if (live) setKit(next); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const open = (section: SettingsPage) => void router.navigate({ page: "settings", section });
  const devices = (membership.data?.devices ?? []).filter((device) => device.status === "active" && !device.isThisDevice)
    .sort((left, right) => left.name.toLowerCase() < right.name.toLowerCase() ? -1 : 1);
  const warning = backupWarning(drive, health, now) !== null;
  const driveState = drive && drive.available ? driveRow(drive.enabled, drive.lastBackupAt, warning, drive.needsSignIn) : null;
  const forgot = forgotRow(forgotRoute(snapshot, available), membership.data?.managerName, membership.data?.managerLost);

  return (
    <div className="page page-narrow settings">
      <p className="group-description">{text.note}</p>

      <SettingsGroup title={text.loseGroup} id="settings-ways-lose" info={{ title: text.loseGroup, text: text.loseInfo }}>
        {snapshot.enrolled && devices.length > 0
          ? devices.map((device) => (
            <SettingsRow key={device.deviceId} icon={MonitorSmartphone} title={text.deviceOn(device.name || text.unnamed)}
              description={device.lastSeen ? text.deviceSynced(inSentence(relativeTime(device.lastSeen, now))) : text.deviceNotChecked}
              onClick={() => void router.navigate({ page: "sync" })} />
          ))
          : <SettingsRow icon={MonitorSmartphone} title={text.noDevices} value={text.addDevice} onClick={() => void router.navigate({ page: "sync" })} />}
        {driveState === "off" && <SettingsRow icon={CloudUpload} title={text.noDrive} value={text.turnOn} onClick={() => void router.navigate({ page: "backups" })} />}
        {driveState === "noBackupYet" && <SettingsRow icon={CloudUpload} title={text.drive} description={text.driveNoneYet} onClick={() => void router.navigate({ page: "backups" })} />}
        {drive && (driveState === "backedUp" || driveState === "needsAttention") && (
          <SettingsRow icon={CloudUpload} title={text.drive}
            description={drive.lastBackupAt <= 0 ? text.driveNoneYet
              : check?.checkedAt ? text.driveChecked(inSentence(relativeTime(drive.lastBackupAt, now)), shortDate(check.checkedAt, now))
              : text.driveUnchecked(inSentence(relativeTime(drive.lastBackupAt, now)))}
            value={driveState === "needsAttention" ? <StatusChip kind="warning" label={text.driveAttention} /> : undefined}
            onClick={() => void router.navigate({ page: "backups" })} />
        )}
        {fileAt > 0
          ? <SettingsRow icon={DatabaseBackup} title={text.file} description={text.fileExported(shortDate(fileAt, now))} onClick={() => open("backup")} />
          : <SettingsRow icon={DatabaseBackup} title={text.noFile} value={text.exportFile} onClick={() => open("backup")} />}
      </SettingsGroup>

      <SettingsGroup title={text.forgetGroup} id="settings-ways-forget" info={{ title: text.forgetGroup, text: text.forgetInfo }}>
        {forgot.managing
          ? <SettingsRow icon={Smartphone} title={text.managing} description={forgot.description}
            onClick={() => void router.navigate(membership.data?.managerLost ? { page: "sync", lost: Date.now() } : { page: "sync" })} />
          : <SettingsRow icon={Fingerprint} title={text.hello} description={forgot.description} onClick={() => open("lock")} />}
        {kit?.state === "on" && <SettingsRow icon={LifeBuoy} title={text.kit(kit.kitId)} onClick={() => open("kit")}
          description={kit.checkedAt ? text.kitChecked(shortDate(kit.createdAt, now), shortDate(kit.checkedAt, now)) : text.kitUnchecked(shortDate(kit.createdAt, now))} />}
        {kit?.state === "unsupported" && <SettingsRow icon={LifeBuoy} title={text.kitTitle} description={text.kitNewer} onClick={() => open("kit")} />}
        {kit?.state === "none" && <SettingsRow icon={LifeBuoy} title={text.noKit} value={text.makeKit} onClick={() => open("kit")} />}
      </SettingsGroup>
    </div>
  );
}
