import { Activity, ArchiveRestore, CircleHelp, FileText, Fingerprint, Layers, LogIn, MonitorSmartphone, LockKeyhole, Settings, UserRound } from "lucide-react";
import { SettingsGroup, SettingsRow } from "../components/Display";
import { useLock } from "../app/hooks";
import { useRouter } from "../app/router";
import { useVault } from "../app/vault";
import { helpText } from "../lib/help";
import { plural } from "../lib/format";
import { isGroup } from "../lib/groups";
import { groupsText } from "../text/groups";
import { codeText, strings } from "../strings";
import { pinsText } from "../text/pins";
import { KeypadIcon } from "./pins/PinParts";
import { usePins } from "./pins/PinsProvider";

export function MorePage() {
  const router = useRouter();
  const { snapshot, groups } = useVault();
  const lock = useLock();
  const { pins } = usePins();
  return (
    <div className="page page-narrow">
      <SettingsGroup title={strings.yourVault}>
        <SettingsRow icon={KeypadIcon} title={pinsText.title} description={plural(pins.length, "saved PIN")} onClick={() => void router.navigate({ page: "pins" })} />
        <SettingsRow icon={FileText} title={strings.notes} description={plural(snapshot.counts.notes, "private note")} onClick={() => void router.navigate({ page: "notes" })} />
        <SettingsRow icon={CircleHelp} title={strings.securityQuestions} description={plural(snapshot.counts.questions, "saved question")} onClick={() => void router.navigate({ page: "list", category: "questions" })} />
        <SettingsRow icon={UserRound} title={strings.autofillDetails} description={plural(snapshot.counts.autofill, "saved profile")} onClick={() => void router.navigate({ page: "list", category: "autofill" })} />
        <SettingsRow icon={LogIn} title={strings.signIns} onClick={() => void router.navigate({ page: "signins" })} />
        <SettingsRow icon={Fingerprint} title={strings.passkeys} onClick={() => void router.navigate({ page: "passkeys" })} />
        <SettingsRow icon={Layers} title={groupsText.title} description={groupsText.count(groups.filter(isGroup).length)} onClick={() => void router.navigate({ page: "groups" })} />
      </SettingsGroup>
      <SettingsGroup title={strings.manageNuvori}>
        <SettingsRow icon={MonitorSmartphone} title={codeText.devicesSync} description={snapshot.enrolled ? undefined : strings.pairWithYourPhone} onClick={() => void router.navigate({ page: "sync" })} />
        <SettingsRow icon={Activity} title={strings.activity} onClick={() => void router.navigate({ page: "activity" })} />
        <SettingsRow icon={ArchiveRestore} title={strings.recentlyDeleted} onClick={() => void router.navigate({ page: "trash" })} />
        <SettingsRow icon={Settings} title={strings.settings} onClick={() => void router.navigate({ page: "settings" })} />
        <SettingsRow icon={CircleHelp} title={helpText.title} onClick={() => void router.navigate({ page: "help" })} />
        <SettingsRow icon={LockKeyhole} title={strings.lockVault} value={strings.ctrlL} trailing="none" onClick={() => void lock()} />
      </SettingsGroup>
    </div>
  );
}
