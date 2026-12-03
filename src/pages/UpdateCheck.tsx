import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CalendarClock, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { Toggle } from "../components/Field";
import { useToast } from "../app/toast";
import { call, usingDevMock } from "../lib/api";
import { humanError } from "../lib/errors";
import { relativeTime } from "../lib/format";
import { updateLine, type UpdateCheckStatus } from "../lib/updateCheck";
import { updateCheckText as text } from "../text/update-check";

const updateCheckStatus = () => call<UpdateCheckStatus>("update_check_status");
const checkForUpdates = () => call<UpdateCheckStatus>("check_for_updates");
const setDailyUpdateCheck = (enabled: boolean) => call<UpdateCheckStatus>("set_daily_update_check", { enabled });
const takeUpdateNotice = () => call<string | null>("take_update_notice");
const openReleasePage = () => call<void>("open_release_page");
/** update_check::EVENT: a daily check found a newer version. */
const UPDATE_EVENT = "update-available";

/**
 * WIN-5, first part: Settings > About > Check for updates in the installer build. One check on
 * request, and an opt-in daily check. Nothing is downloaded. The Store build asks the Store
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
  const description = line.kind === "error" ? line.message
    : line.kind === "available" ? text.available(line.version, line.current)
    : line.kind === "upToDate" ? text.upToDate(line.version, relativeTime(line.checkedAt).toLowerCase())
    : text.never;
  return (
    <>
      <SettingsRow icon={RefreshCw} title={text.title} description={<span aria-live="polite">{description}</span>}
        control={<span className="row-inline">
          {line.kind === "available" && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void open()}>{text.releasePage}</Button>}
          <Button size="sm" busy={checking} onClick={() => void check()}>{text.checkNow}</Button>
        </span>} />
      <SettingsRow icon={CalendarClock} title={text.dailyTitle} description={status.daily ? text.dailyOn : text.dailyOff}
        control={<Toggle label={text.dailyTitle} checked={status.daily} disabled={busy} onChange={(value) => void changeDaily(value)} />} />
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
