import { useState } from "react";
import { CircleCheck, FileText, Fingerprint, Folder, Image, KeyRound, Laptop, Layers, Smartphone, type LucideIcon } from "lucide-react";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/Display";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useConflicts } from "../../app/hooks";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type AppSnapshot, type SyncConflict } from "../../lib/api";
import { isItemLocked } from "../../lib/lock";
import { useLockCode } from "../lock/LockProvider";
import { formatDateTime, plural, relativeTime, toMillis } from "../../lib/format";
import { isGroup } from "../../lib/groups";
import { groupsText } from "../../text/groups";
import { codeText, strings } from "../../strings";

const typeInfo: Record<SyncConflict["entityType"], { label: string; icon: LucideIcon }> = {
  entry: { label: codeText.item, icon: KeyRound },
  note: { label: strings.note, icon: FileText },
  folder: { label: strings.folder, icon: Folder },
  passkey: { label: codeText.passkey, icon: Fingerprint },
  photo: { label: strings.photo, icon: Image }
};

export function ConflictsPage() {
  const conflicts = useConflicts(8000);
  const { groups, setSnapshot, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { withOpen } = useLockCode();
  const [busy, setBusy] = useState("");
  const [resolved, setResolved] = useState<string[]>([]);
  // Folders and groups travel as one type.
  const infoOf = ({ entityType, entityId }: SyncConflict) => entityType === "folder" && groups.some((group) => group.id === entityId && isGroup(group)) ? { label: groupsText.group, icon: Layers } : typeInfo[entityType] ?? typeInfo.entry;
  const list = (conflicts.data ?? []).filter((conflict) => !resolved.includes(conflict.id));

  const resolve = async (conflict: SyncConflict, keep: "local" | "remote") => {
    const device = conflict.remoteDevice || "your phone";
    const ok = await confirm({
      title: keep === "local" ? codeText.keepThisPcSVersion : codeText.keepTheVersionFrom(device),
      message: `"${conflict.title || infoOf(conflict).label}" will match this choice on every device after the next sync.`,
      confirmLabel: keep === "local" ? strings.keepThisPcSVersion : strings.keepPhoneVersion
    });
    if (!ok) return;
    setBusy(conflict.id);
    try {
      let next: AppSnapshot | undefined;
      try {
        next = await api.resolveConflict(conflict.id, keep);
      } catch (failure) {
        // A choice changes what the item holds, so a locked one asks for its code first.
        if (!isItemLocked(failure) || conflict.entityType === "photo") throw failure;
        next = await withOpen({ id: conflict.entityId, title: conflict.title }, true, () => api.resolveConflict(conflict.id, keep));
        if (!next) return;
      }
      setSnapshot(next);
      setResolved((current) => [...current, conflict.id]);
      toast.success(keep === "local" ? codeText.keptThisPcSVersion : codeText.keptTheVersionFrom(device));
      void refresh();
      await conflicts.reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTResolveThisConflict);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="page page-narrow">
      {conflicts.loading && !conflicts.data ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : conflicts.error && !conflicts.data ? (
          <StatusBanner kind="warning" title={strings.conflictReviewIsnTAvailable}>{strings.thisVersionOfNuvoriCanT}</StatusBanner>
        ) : list.length === 0 ? (
          <div className="card"><EmptyState icon={CircleCheck} title={strings.nothingToReview} body={codeText.changesMadeOnBothDevicesWill} action={<Button onClick={() => void router.back()}>{strings.back}</Button>} /></div>
        ) : (
          <>
            <StatusBanner kind="warning" title={`${plural(list.length, "change")} edited on both devices`}>{strings.bothVersionsAreKeptUntilYou}</StatusBanner>
            <ul className="conflict-list">
              {list.map((conflict) => {
                const info = infoOf(conflict);
                const Icon = info.icon;
                const localNewer = toMillis(conflict.localUpdatedAt) >= toMillis(conflict.remoteUpdatedAt);
                return (
                  <li key={conflict.id} className="card card-padded conflict">
                    <div className="conflict-head">
                      <span className="row-icon" aria-hidden="true"><Icon /></span>
                      <div className="conflict-title">
                        <strong>{conflict.title || info.label}</strong>
                        <span className="muted small">{info.label}{conflict.summary ? ` · ${conflict.summary}` : ""}</span>
                      </div>
                    </div>
                    {conflict.photoNote && <p className="muted small">{conflict.photoNote}</p>}
                    <div className="conflict-sides">
                      <div className="conflict-side">
                        <span className="conflict-side-label"><Laptop aria-hidden="true" />This PC{localNewer && <span className="newer">{strings.newer}</span>}</span>
                        <span title={formatDateTime(conflict.localUpdatedAt)}>{codeText.updated(relativeTime(conflict.localUpdatedAt).toLowerCase())}</span>
                        <Button variant={localNewer ? "primary" : "secondary"} block busy={busy === conflict.id} disabled={busy !== ""} onClick={() => void resolve(conflict, "local")}>{strings.keepThisPcSVersion}</Button>
                      </div>
                      <div className="conflict-side">
                        <span className="conflict-side-label"><Smartphone aria-hidden="true" />{conflict.remoteDevice || codeText.phone}{!localNewer && <span className="newer">{strings.newer}</span>}</span>
                        <span title={formatDateTime(conflict.remoteUpdatedAt)}>{codeText.updated(relativeTime(conflict.remoteUpdatedAt).toLowerCase())}</span>
                        <Button variant={!localNewer ? "primary" : "secondary"} block busy={busy === conflict.id} disabled={busy !== ""} onClick={() => void resolve(conflict, "remote")}>{strings.keepPhoneVersion}</Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
    </div>
  );
}
