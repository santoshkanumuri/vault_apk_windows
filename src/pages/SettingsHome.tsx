import { ArchiveRestore, CircleHelp, Database, FileDown, FileUp, Fingerprint, Info, LifeBuoy, Lock, LockKeyhole, LogIn, MonitorSmartphone, Palette, Puzzle, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { SettingsGroup, SettingsRow } from "../components/Display";
import { StatusChip } from "../components/Status";
import { useBrowserStatus, useBuildStatus, useCloudStatus, useLastSync, useSyncStatus } from "../app/hooks";
import { useRouter } from "../app/router";
import { useVault } from "../app/vault";
import type { PasskeyProviderState } from "../lib/api";
import { relativeTime } from "../lib/format";
import type { SettingsPage } from "../lib/settingsSections";
import { browserIndicator, syncIndicator } from "../lib/syncState";
import { codeText } from "../strings";
import { settingsPagesText as t } from "../text/settings-pages";
import { waysBackInText as waysText } from "../text/ways-back-in";
import { lockText } from "../text/lock";
import { useLockCode } from "./lock/LockProvider";
import { useKitStatus } from "./RecoveryKit";
import { UpdateSettingsCard } from "./UpdateReminders";

/** The Passkeys row's value: whether Windows offers Nuvori's passkeys. */
const PASSKEY_VALUE: Record<PasskeyProviderState, string> = {
  on: t.on,
  off: t.off,
  notRegistered: codeText.notAvailable,
  unsupported: codeText.notAvailable,
  installerBuild: codeText.storeBuildOnly,
};

/**
 * Settings: one row per page, in five groups (Security, Autofill & passkeys, Devices, Data, App),
 * each with its live state where it has one. A page opens on top of the list, so Back comes here.
 * Devices & sync, Recently deleted and Help are pages of their own and open directly.
 */
export function SettingsHome() {
  const router = useRouter();
  const { snapshot } = useVault();
  const build = useBuildStatus(4000).data;
  const sync = useSyncStatus(10000);
  const lastSync = useLastSync(sync.data);
  const cloud = useCloudStatus();
  const phone = syncIndicator(snapshot, sync.data, Boolean(sync.error), lastSync, cloud.data);
  const browser = useBrowserStatus(4000);
  const extension = browserIndicator(snapshot, browser.data, Boolean(browser.error));
  const kit = useKitStatus();
  const { view: lockCode } = useLockCode();
  const open = (section: SettingsPage) => void router.navigate({ page: "settings", section });

  return (
    <div className="page page-narrow settings settings-home">
      {build && <UpdateSettingsCard storeBuild={build.storeBuild} />}

      <SettingsGroup title={t.groupSecurity} id="settings-group-security">
        <SettingsRow icon={LogIn} title={waysText.title} description={waysText.row} onClick={() => open("ways")} />
        <SettingsRow icon={LockKeyhole} title={t.lockTitle} description={t.lockRow} onClick={() => open("lock")} />
        <SettingsRow icon={Lock} title={lockText.title} description={lockText.row} value={lockCode?.state === "on" ? t.on : lockCode?.state === "off" ? t.off : undefined} onClick={() => open("lock-code")} />
        <SettingsRow icon={LifeBuoy} title={t.kitTitle} value={kit?.state === "on" ? t.on : kit?.state === "none" ? t.off : undefined} onClick={() => open("kit")} />
      </SettingsGroup>

      <SettingsGroup title={t.groupAutofill} id="settings-group-autofill">
        <SettingsRow icon={Puzzle} title={t.autofillTitle} description={t.autofillRow} value={<StatusChip kind={extension.kind} label={extension.label} />} onClick={() => open("autofill")} />
        <SettingsRow icon={Fingerprint} title={t.passkeysTitle} description={t.passkeysRow} value={build ? PASSKEY_VALUE[build.passkeyProvider] : undefined} onClick={() => open("passkeys")} />
      </SettingsGroup>

      <SettingsGroup title={t.groupDevices} id="settings-devices">
        <SettingsRow icon={MonitorSmartphone} title={t.devicesTitle} description={lastSync ? codeText.lastSync(relativeTime(lastSync).toLowerCase()) : undefined}
          value={<StatusChip kind={phone.kind} label={phone.label} />} onClick={() => void router.navigate({ page: "sync" })} />
      </SettingsGroup>

      <SettingsGroup title={t.groupData} id="settings-data">
        <SettingsRow icon={Database} title={t.backupTitle} description={t.backupRow} onClick={() => open("backup")} />
        <SettingsRow icon={FileUp} title={t.importTitle} description={t.importRow} onClick={() => open("import")} />
        <SettingsRow icon={FileDown} title={t.exportTitle} description={t.exportRow} onClick={() => open("export")} />
        <SettingsRow icon={ShieldCheck} title={t.toolsTitle} description={t.toolsRow} onClick={() => open("tools")} />
        <SettingsRow icon={ArchiveRestore} title={t.trashTitle} description={t.trashRow} onClick={() => void router.navigate({ page: "trash" })} />
      </SettingsGroup>

      <SettingsGroup title={t.groupApp} id="settings-group-app">
        <SettingsRow icon={Palette} title={t.appearanceTitle} description={t.appearanceRow} onClick={() => open("appearance")} />
        <SettingsRow icon={SlidersHorizontal} title={t.generalTitle} description={t.generalRow} onClick={() => open("general")} />
        <SettingsRow icon={CircleHelp} title={t.helpTitle} onClick={() => void router.navigate({ page: "help" })} />
        <SettingsRow icon={Info} title={t.aboutTitle} value={build ? t.version(build.version) : undefined} onClick={() => open("about")} />
      </SettingsGroup>
    </div>
  );
}
