import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CalendarClock, ExternalLink, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { ActionRow, ToggleRow } from "../components/SettingsKit";
import { useToast } from "../app/toast";
import { call, usingDevMock } from "../lib/api";
import { humanError } from "../lib/errors";
import { relativeTime } from "../lib/format";
import { updateLine, type UpdateCheckStatus } from "../lib/updateCheck";
import { updateCheckText as text } from "../text/update-check";
import { updateRemindersText } from "../text/update-reminders";
import { pagesCleanupText as t } from "../text/pages-cleanup";

const updateCheckStatus = () => call<UpdateCheckStatus>("update_check_status");
const checkForUpdates = () => call<UpdateCheckStatus>("check_for_updates");
const setDailyUpdateCheck = (enabled: boolean) => call<UpdateCheckStatus>("set_daily_update_check", { enabled });
const takeUpdateNotice = () => call<string | null>("take_update_notice");
const openReleasePage = () => call<void>("open_release_page");
/** update_check::EVENT: a daily check found a newer version. */
const UPDATE_EVENT = "update-available";

/**
 * WIN-5, first part: Settings > About > Check for updates in the installer build. The latest
 * version (with the release page when there is a newer one), one check on request, and an opt-in
 * daily check. Nothing is downloaded. The Store build asks the Store
 * instead (store_update.rs), so this backend refuses there and these rows don't show.
 */
export function UpdateCheckRows() {
  const toast = useToast();
  const [status, setStatus] = useState<UpdateCheckStatus | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { updateCheckStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  if (!status) return null;

  const check = async () => {
    setChecking(true);
    try {
      setStatus(await checkForUpdates());
      setError("");
    } catch (failure) {
      setError(humanError(failure) || text.couldntCheck);
    } finally {
      setChecking(false);
    }
  };

  const open = async () => {
    try {
      await openReleasePage();
    } catch (failure) {
      toast.error(failure, text.couldntOpen);
    }
  };

  const changeDaily = async (enabled: boolean) => {
    setBusy(true);
    try {
      const next = await setDailyUpdateCheck(enabled);
      setStatus(next);
      toast.success(next.daily ? text.dailyOnToast : text.dailyOffToast);
    } catch (failure) {
      toast.error(failure, text.couldntChange);
    } finally {
      setBusy(false);
    }
  };

  const line = updateLine(status, error);
  const latest = line.kind === "error" ? line.message
    : line.kind === "available" ? t.githubAvailable(line.version, line.current)
    : line.kind === "upToDate" ? updateRemindersText.latestThis
    : updateRemindersText.latestNever;
  return (
    <>
      {/* The newest version and, when there is one, the way to it: the page's main action. */}
      <SettingsRow icon={Sparkles} title={updateRemindersText.latest} description={<span aria-live="polite">{latest}</span>}
        info={line.kind === "available" ? { title: text.releasePage, text: t.githubReleaseInfo } : undefined}
        control={line.kind === "available" && <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => void open()}>{text.releasePage}</Button>} />
      <ActionRow icon={RefreshCw} title={updateRemindersText.checkNow} busy={checking} onClick={() => void check()}
        description={status.checkedAt > 0 ? <span aria-live="polite">{t.checked(relativeTime(status.checkedAt).toLowerCase())}</span> : undefined}
        info={{ title: updateRemindersText.checkNow, text: text.never }} />
      <ToggleRow icon={CalendarClock} title={text.dailyTitle} description={t.githubDailyRow} info={{ title: text.dailyTitle, text: t.githubDailyInfo }}
        checked={status.daily} disabled={busy} onChange={(value) => void changeDaily(value)} />
    </>
  );
}

/**
 * Mounted while the vault is unlocked: a short notice, once per version, when the daily check
 * found a newer version while Nuvori is open. Only inside Nuvori's window, never a popup over
 * other apps. One found while locked shows as the reminder screen after unlock instead
 * (UpdateReminders.tsx), which takes the notice first.
 */
export function UpdateNotice() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  useEffect(() => {
    // The backend answers a version once, so the notice shows even if this unmounts meanwhile.
    const take = () => {
      takeUpdateNotice().then((version) => { if (version) toastRef.current.info(text.notice(version)); }).catch(() => {});
    };
    if (usingDevMock) return;
    const pending = listen(UPDATE_EVENT, take);
    return () => { void pending.then((unlisten) => unlisten()).catch(() => {}); };
  }, []);
  return null;
}
