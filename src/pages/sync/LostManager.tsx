import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { SettingsRow } from "../../components/Display";
import { useRouter, useRouteState } from "../../app/router";
import { managerLabel } from "../../lib/deviceList";
import { useLockCode } from "../lock/LockProvider";
import { lostText as text } from "../../text/lost";
import "./LostManager.css";

/**
 * "Lost <phone>?": the two ways on without the managing phone. Another phone or tablet takes over and this PC
 * pairs with it, or this PC leaves the group and is in charge of itself.
 */
export function LostManagerDialog({ open, onClose, phone, marked, busy, onMarkLost, onLeave }: {
  open: boolean; onClose: () => void; phone: string; marked: boolean; busy: boolean; onMarkLost: () => void; onLeave: () => void;
}) {
  const { view } = useLockCode();
  return (
    <Dialog open={open} onClose={onClose} title={text.title(phone)} locked={busy} size="md" initialFocus="[data-lost-dismiss]"
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy} data-lost-dismiss="">{text.notNow}</Button>
        <Button variant="primary" onClick={onLeave} disabled={busy}>{text.leave}</Button>
      </>}>
      <div className="lost-manager">
        <p>{marked ? text.leadMarked : text.lead}{view && view.state === "on" && view.lockedItems > 0 && ` ${text.lockCode}`}</p>
        <section>
          <h3>{text.another}</h3>
          <ol>{text.anotherSteps(phone).map(([where, what]) => <li key={where}><span><b>{where}</b> {what}</span></li>)}</ol>
          {!marked && <Button size="sm" onClick={onMarkLost} busy={busy}>{text.markAsLost}</Button>}
        </section>
        <section>
          <h3>{text.onlyThisPc}</h3>
          <p>{text.onlyThisPcBody}</p>
        </section>
      </div>
    </Dialog>
  );
}

/** Opens Devices & sync with the dialog. */
export function useOpenLostManager() {
  const router = useRouter();
  return () => void router.navigate({ page: "sync", lost: Date.now() });
}

/** A row under a setting that only the managing phone changes: "Lost <phone>?". */
export function LostManagerRow({ managerName, description }: { managerName?: string; description: string }) {
  const open = useOpenLostManager();
  return <SettingsRow icon={ShieldAlert} title={text.title(managerLabel(managerName))} description={description} onClick={open} />;
}

/** The same in a line of text or a dialog. `before` runs first (closes the dialog it is in). */
export function LostManagerLink({ managerName, label, before }: { managerName?: string; label?: string; before?: () => void }) {
  const open = useOpenLostManager();
  return <button type="button" className="link-button" onClick={() => { before?.(); open(); }}>{label ?? text.title(managerLabel(managerName))}</button>;
}

/** Whether the dialog is open. Each `asked` (the route's `lost`) opens it once, so Back doesn't open it again. */
export function useLostDialog(asked?: number) {
  const [open, setOpen] = useState(false);
  const [handled, setHandled] = useRouteState("lostManagerAsked", 0);
  useEffect(() => {
    if (!asked || asked === handled) return;
    setHandled(asked);
    setOpen(true);
  }, [asked, handled, setHandled]);
  return { open, show: () => setOpen(true), close: () => setOpen(false) };
}
