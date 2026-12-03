import { useEffect, useRef, useState } from "react";
import { Fingerprint, Trash2 } from "lucide-react";
import { IconButton } from "../../components/Button";
import { Avatar, EmptyState } from "../../components/Display";
import { useConfirm } from "../../app/confirm";
import { usePolling } from "../../app/hooks";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { TopbarTools } from "../../app/topbar";
import { revealFromSearch, useSearchTarget } from "../../app/searchTarget";
import { api, type PasskeySummary } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { restoreDeletedPasskey } from "../../lib/passkeyRestore";
import { codeText, strings } from "../../strings";
import { passkeyTrashText } from "../../text/passkey-trash";

/**
 * The passkeys saved in this vault, on their own page as on Android (Codes lists only codes). Sites
 * and user names only: a passkey's key never reaches this page.
 */
export function PasskeysPage() {
  const { unlocked } = useVault();
  const passkeys = usePolling<PasskeySummary[]>(api.listPasskeys, 30000, unlocked);
  const count = passkeys.data?.length;
  return (
    <div className="page">
      <TopbarTools count={count ? `${count}` : undefined} />
      <PasskeyList list={passkeys.data} error={passkeys.error} reload={passkeys.reload} />
    </div>
  );
}

function PasskeyList({ list, error, reload }: { list: PasskeySummary[] | null; error: unknown; reload: () => Promise<void> }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState("");
  // A passkey chosen in search (pages/SearchPalette.tsx): scroll to its row once the list is here.
  const { id: targetId, done: targetDone } = useSearchTarget("passkey");
  const rows = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!targetId || !list) return;
    const row = rows.current?.querySelector<HTMLElement>(`[data-passkey-id="${CSS.escape(targetId)}"]`);
    if (row) revealFromSearch(row);
    targetDone();
  }, [targetId, list, targetDone]);
  const remove = async (passkey: PasskeySummary) => {
    if (!(await confirm({ title: codeText.deletePasskeyFor(passkey.rpId), message: passkeyTrashText.deleteMessage(passkey.rpId, passkey.displayName || passkey.username), confirmLabel: codeText.deletePasskey, danger: true }))) return;
    setBusy(passkey.id);
    try {
      await api.deletePasskey(passkey.id);
      // Recently deleted keeps a copy (passkey_trash.rs): Undo saves the same passkey again.
      const undo = async () => {
        try {
          await restoreDeletedPasskey(passkey.id);
          toast.success(codeText.restored(passkeyTrashText.passkey));
          await reload();
        } catch (failure) {
          toast.error(failure, passkeyTrashText.restoreFailed);
        }
      };
      toast.success(codeText.passkeyDeleted, { action: { label: codeText.undo, run: undo } });
      await reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteThePasskey);
    } finally {
      setBusy("");
    }
  };
  if (error) return <div className="card card-padded muted small">{strings.passkeysAreUnavailableRightNow}</div>;
  if (!list) return null;
  if (list.length === 0) return <div className="card"><EmptyState icon={Fingerprint} title={strings.noPasskeysYet} body={strings.noPasskeysYetPasskeysYouSave} /></div>;
  return (
    <ul className="card list" ref={rows} aria-label={strings.passkeys}>
      {list.map((passkey) => (
        <li key={passkey.id} className="list-row static" data-passkey-id={passkey.id} tabIndex={-1}>
          <div className="list-row-main">
            <Avatar title={passkey.rpId} icon={Fingerprint} site={passkey.rpId} />
            <span className="list-row-text">
              <span className="list-row-title truncate">{passkey.rpId}</span>
              <span className="list-row-subtitle truncate">{[passkey.displayName || passkey.username, passkey.createdAt ? `Added ${formatDateTime(passkey.createdAt)}` : ""].filter(Boolean).join(" · ")}</span>
            </span>
          </div>
          <div className="list-row-actions always">
            <IconButton label={codeText.deletePasskeyFor2(passkey.rpId)} icon={Trash2} size="sm" className="btn-danger-text" busy={busy === passkey.id} onClick={() => void remove(passkey)} />
          </div>
        </li>
      ))}
    </ul>
  );
}
