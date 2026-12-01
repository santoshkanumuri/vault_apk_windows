import { useEffect, useState } from "react";
import { ExternalLink, Power } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { Toggle } from "../components/Field";
import { useToast } from "../app/toast";
import { call } from "../lib/api";
import { startAtSignInView, type StartAtSignInStatus } from "../lib/startAtSignIn";
import { startAtSignInText as text } from "../text/start-at-sign-in";

const startAtSignInStatus = () => call<StartAtSignInStatus>("start_at_sign_in_status");
const setStartAtSignIn = (enabled: boolean) => call<StartAtSignInStatus>("set_start_at_sign_in", { enabled });

/**
 * WIN-3: start Nuvori in the tray, with the vault locked, when the user signs in to Windows. Off
 * by default. Hidden where the backend can't offer it (an older backend).
 */
export function StartAtSignInRow() {
  const toast = useToast();
  const [status, setStatus] = useState<StartAtSignInStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { startAtSignInStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  const view = status && startAtSignInView(status.state);
  if (!status || !view) return null;

  const change = async (enabled: boolean) => {
    setBusy(true);
    try {
      const next = await setStartAtSignIn(enabled);
      setStatus(next);
      if (next.state === "disabledByUser") toast.warning(text.turnedOffInWindows);
      else toast.success(startAtSignInView(next.state)?.checked ? text.onToast : text.offToast);
    } catch (failure) {
      toast.error(failure, text.couldntChange);
      startAtSignInStatus().then(setStatus).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const openStartupApps = async () => {
    try {
      await call<void>("open_windows_settings", { page: "startup" });
    } catch (failure) {
      toast.error(failure, text.couldntOpen);
    }
  };

  return (
    <SettingsRow icon={Power} title={text.title} description={text[status.state]}
      control={<span className="row-inline">
        {view.startupApps && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openStartupApps()}>{text.startupApps}</Button>}
        <Toggle label={text.title} checked={view.checked} disabled={busy || !view.canChange} onChange={(value) => void change(value)} />
      </span>} />
  );
}
