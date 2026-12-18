import { useEffect, useState } from "react";
import { ScreenShareOff } from "lucide-react";
import { RowWarning, ToggleRow } from "../components/SettingsKit";
import { useConfirm } from "../app/confirm";
import { useToast } from "../app/toast";
import { call } from "../lib/api";
import { screenCaptureText as text } from "../text/screen-capture";
import { settingsPagesText as pagesText } from "../text/settings-pages";

/** `allowed`: capture is allowed now. `thisRunOnly`: only because of the start-up switch (screen_capture.rs). */
type ScreenCaptureStatus = { allowed: boolean; thisRunOnly?: boolean };

const screenCaptureStatus = () => call<ScreenCaptureStatus>("screen_capture_status");
const setScreenCapture = (allowed: boolean) => call<ScreenCaptureStatus>("set_screen_capture", { allowed });

/**
 * SEC-5: every Nuvori window is hidden from screenshots, screen sharing and Windows Recall. This
 * row lets the user allow capture again, for every window at once, after a warning.
 */
export function ScreenCaptureRow() {
  const toast = useToast();
  const confirm = useConfirm();
  const [status, setStatus] = useState<ScreenCaptureStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { screenCaptureStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  if (!status) return null;

  const change = async (allowed: boolean) => {
    if (allowed && !(await confirm({ title: text.confirmTitle, message: text.confirmMessage, confirmLabel: text.confirmLabel, danger: true }))) return;
    setBusy(true);
    try {
      const next = await setScreenCapture(allowed);
      setStatus(next);
      toast.success(next.allowed ? text.allowedToast : text.hiddenToast);
    } catch (failure) {
      toast.error(failure, text.couldntChange);
      // A value that applied but couldn't be saved still holds until Nuvori closes.
      screenCaptureStatus().then(setStatus).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  // Hidden is the default and needs no line; allowed keeps its warning in view.
  const description = status.thisRunOnly ? <RowWarning>{pagesText.screenshotsThisRun}</RowWarning>
    : status.allowed ? <RowWarning>{pagesText.screenshotsAllowed}</RowWarning> : undefined;
  return (
    <ToggleRow icon={ScreenShareOff} title={text.title} description={description} info={{ title: text.title, text: pagesText.screenshotsInfo }}
      checked={status.allowed} disabled={busy} onChange={(value) => void change(value)} />
  );
}
