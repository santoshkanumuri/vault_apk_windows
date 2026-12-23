import { ArchiveRestore, Trash2 } from "lucide-react";
import { Button } from "../components/Button";
import { Avatar, EmptyState } from "../components/Display";
import { InfoButton } from "../components/InfoButton";
import { Spinner } from "../components/Spinner";
import { StatusBanner } from "../components/Status";
import { useConfirm } from "../app/confirm";
import { useNow, usePolling } from "../app/hooks";
import { useRouter } from "../app/router";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api, type TrashedItem } from "../lib/api";
import { typeLabel } from "../lib/entries";
import { formatDateTime, relativeTime } from "../lib/format";
import { TRASH_DAYS } from "../lib/trash";
import { isKeptPasskey } from "../lib/passkeyTrash";
import { passkeyTrashText } from "../text/passkey-trash";
import { TrashPasskeyRow } from "./TrashPasskeyRow";
import { codeText, strings } from "../strings";
import { pagesCleanupText as t } from "../text/pages-cleanup";
import "./pages-cleanup.css";
import { p2ScreensText as p2 } from "../text/p2-screens";
import "./p2-screens.css";
import { Lock } from "lucide-react";
import { lockText } from "../text/lock";
import "./lock/lock.css";
import { pinsText } from "../text/pins";
import { NamedPinMark } from "./pins/PinParts";
import { usePins } from "./pins/PinsProvider";

function label(item: TrashedItem): string {
  return item.itemType === "NOTE" ? "Note" : item.itemType === "PIN" ? pinsText.one : item.itemType === "PASSKEY" ? passkeyTrashText.passkey : typeLabel(item.itemType);
}

/** The kind inside a sentence. "PIN" keeps its capitals. */
const word = (item: TrashedItem) => item.itemType === "PIN" ? pinsText.one : label(item).toLowerCase();

function daysLeft(item: TrashedItem, now: number): string {
  const days = Math.max(0, Math.ceil((item.expiresAt - now) / 86_400_000));
  return days <= 1 ? codeText.deletedForGoodTomorrow : codeText.daysLeft(days);
}

/**
 * Items deleted on this PC or on a paired device, kept on this PC for 30 days. A restore makes a
 * new item that syncs to the other devices; the copy here is not synced.
 * Also this PC's versions of items that the phone had in another version when this PC joined
 * (`reason: "join"`). They stay until the person restores or deletes them.
 * And versions from a paired device that had not applied when this PC was removed from the group
 * (`reason: "removal"`, local_recovery.rs). They stay 30 days like a deleted item.
 * A passkey comes back as itself, under its own credential ID (TrashPasskeyRow, passkey_trash.rs).
 */
export function TrashPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const { refresh } = useVault();
  const pins = usePins();
  const now = useNow(60000);
  const trash = usePolling<TrashedItem[]>(() => api.listTrash(), 10000);
  const items = trash.data ?? [];
  const joinCopies = items.filter((item) => item.reason === "join").length;

  const restore = async (item: TrashedItem) => {
    try {
      const restored = await api.restoreTrashed(item.id);
      await refresh();
      await trash.reload();
      if (restored.type === "PIN") await pins.reload();
      const open = restored.type === "PIN" ? () => pins.open(restored.id)
        : restored.kind === "passkey" ? () => void router.navigate({ page: "codes" })
        : restored.kind === "note"
        ? () => void router.navigate({ page: "note", id: restored.id })
        : () => void router.navigate({ page: "item", id: restored.id });
      toast.success(item.reason === "join" ? codeText.thisPcSVersionRestoredAs(word(item))
        : item.reason === "removal" ? codeText.thatVersionRestoredAsANew(word(item))
        : codeText.restored(label(item)), { action: { label: strings.open, run: open } });
    } catch (failure) {
      toast.error(failure, codeText.couldnTRestoreThisItem);
    }
  };

  const forget = async (item: TrashedItem) => {
    const message = item.reason === "join" ? codeText.thisPcForgetsItsVersionYour : codeText.thisPcForgetsItsCopyYou;
    if (!(await confirm({ title: `Delete "${item.title || "Untitled"}" for good?`, message, confirmLabel: codeText.deleteForGood, danger: true }))) return;
    try {
      await api.forgetTrashed(item.id);
      await trash.reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteThisItem);
    }
  };

  const empty = async () => {
    const message = codeText.thisPcForgetsAllDeletedItems(items.length) + (items.some(isKeptPasskey) ? ` ${passkeyTrashText.emptyWarning}` : "");
    if (!(await confirm({ title: codeText.emptyRecentlyDeleted, message, confirmLabel: strings.empty, danger: true }))) return;
    try {
      await api.emptyTrash();
      await trash.reload();
      toast.success(codeText.recentlyDeletedIsEmpty);
    } catch (failure) {
      toast.error(failure, codeText.couldnTEmptyRecentlyDeleted);
    }
  };

  return (
    <div className="page page-narrow">
      <div className="toolbar">
        <p className="toolbar-text page-intro">
          {t.trashLine(TRASH_DAYS)}
          <InfoButton topic={t.trashInfoTitle} title={t.trashInfoTitle}>
            <p>{codeText.itemsDeletedOnThisPcOr(TRASH_DAYS)}</p>
            <p>{p2.trashInfoMore}</p>
          </InfoButton>
        </p>
        <div className="toolbar-group">
          <Button variant="ghost" className="btn-danger-text" icon={Trash2} onClick={() => void empty()} disabled={items.length === 0}>{strings.empty}</Button>
        </div>
      </div>
      {joinCopies > 0 && (
        <StatusBanner kind="info" title={joinCopies === 1 ? codeText.t1ItemNeedsReview : codeText.itemsNeedReview(joinCopies)}>
          {p2.joinBody(joinCopies === 1)}
          <InfoButton topic={p2.joinInfoTitle} title={p2.joinInfoTitle} className="p2-inline-info">{p2.joinInfo(joinCopies === 1)}</InfoButton>
        </StatusBanner>
      )}
      {trash.loading && !trash.data ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : items.length === 0 ? <div className="card"><EmptyState icon={ArchiveRestore} title={strings.nothingDeletedRecently} /></div>
        : (
          <ul className="card list trash-list">
            {items.map((item) => isKeptPasskey(item) ? <TrashPasskeyRow key={item.id} item={item} now={now} onRestore={() => void restore(item)} onForgotten={trash.reload} /> : (
              <li key={item.id} className="trash-row">
                {item.itemType === "PIN" ? <NamedPinMark title={item.title} /> : <Avatar title={item.title || "?"} />}
                <span className="trash-text">
                  <span className="trash-title">{item.title || codeText.untitled}{item.locked && <Lock className="lock-mark" aria-label={lockText.locked} />}</span>
                  <span className="trash-meta">
                    {item.reason === "join" ? <><span className="badge">{strings.needsReview}</span> {label(item)} · this PC's version · set aside </>
                      : item.reason === "removal" ? <><span className="badge badge-removed" title={strings.thisPcWasRemovedFromThe}>{strings.removed}</span> {label(item)} · a paired device's version, not applied · kept </>
                      : <>{label(item)} · deleted {item.deletedElsewhere ? codeText.onAnotherDevice : ""}</>}
                    <time title={formatDateTime(item.deletedAt)}>{relativeTime(item.deletedAt, now).replace(/^Just/, "just").replace(/^Yesterday/, "yesterday")}</time>{item.reason === "join" ? "" : ` · ${daysLeft(item, now)}`}
                  </span>
                </span>
                <span className="trash-actions">
                  <Button size="sm" icon={ArchiveRestore} onClick={() => void restore(item)}>{strings.restore}</Button>
                  <Button size="sm" variant="ghost" className="btn-danger-text" onClick={() => void forget(item)}>{strings.delete}</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      {/* That photos aren't kept is a data-loss notice, so it stays in view; the rest is behind the intro's (i). */}
      <p className="detail-meta">{p2.trashFootnote}</p>
    </div>
  );
}
