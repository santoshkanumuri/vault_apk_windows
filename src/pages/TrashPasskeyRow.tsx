import { ArchiveRestore, Fingerprint } from "lucide-react";
import { Button } from "../components/Button";
import { Avatar } from "../components/Display";
import { useConfirm } from "../app/confirm";
import { useToast } from "../app/toast";
import { api, type TrashedItem } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { daysLeftText, deletedWhen, keptPasskeyMeta } from "../lib/passkeyTrash";
import { codeText, strings } from "../strings";
import { passkeyTrashText as text } from "../text/passkey-trash";

/**
 * A passkey in Recently deleted: its site, its account and when it was deleted. Restore saves the
 * same passkey again (TrashPage's restore). Delete forgets this PC's copy for good, after a warning
 * that it may be the only way to sign in to that account.
 */
export function TrashPasskeyRow({ item, now, onRestore, onForgotten }: {
  item: TrashedItem;
  now: number;
  onRestore: () => void;
  onForgotten: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const site = item.title;

  const forget = async () => {
    if (!(await confirm({ title: text.forgetTitle(site), message: text.forgetMessage(site, item.account ?? ""), confirmLabel: codeText.deleteForGood, danger: true }))) return;
    try {
      await api.forgetTrashed(item.id);
      await onForgotten();
    } catch (failure) {
      toast.error(failure, text.forgetFailed);
    }
  };

  return (
    <li className="trash-row">
      <Avatar title={site || "?"} icon={Fingerprint} site={site} />
      <span className="trash-text">
        <span className="trash-title">{site}</span>
        <span className="trash-meta">
          {keptPasskeyMeta(item)}
          <time title={formatDateTime(item.deletedAt)}>{deletedWhen(item.deletedAt, now)}</time> · {daysLeftText(item.expiresAt, now)}
        </span>
      </span>
      <span className="trash-actions">
        <Button size="sm" icon={ArchiveRestore} aria-label={text.restoreLabel(site)} onClick={onRestore}>{strings.restore}</Button>
        <Button size="sm" variant="ghost" className="btn-danger-text" aria-label={text.forgetLabel(site)} onClick={() => void forget()}>{strings.delete}</Button>
      </span>
    </li>
  );
}
