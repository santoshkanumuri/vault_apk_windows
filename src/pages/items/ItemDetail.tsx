import { useEffect, useRef, useState } from "react";
import { CopyPlus, Ellipsis, History, Pencil, Star, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { TagChips } from "../../components/TagChips";
import { Avatar, CountdownRing, EmptyState } from "../../components/Display";
import { CardFace } from "../../components/CardFace";
import { CopyButton, DetailField } from "../../components/DetailField";
import { CardSecurityCodeField } from "./CardSecurityCode";
import { Menu, type MenuItem } from "../../components/Menu";
import { Spinner } from "../../components/Spinner";
import { useConfirm } from "../../app/confirm";
import { useNow } from "../../app/hooks";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type PreviousPassword, type VaultEntry } from "../../lib/api";
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import { birthDateLabel, categoryForType, profileFields, profileFrom, typeLabel } from "../../lib/entries";
import { codeLabel, linkedCode } from "../../lib/linkedCode";
import { iconHints } from "../../lib/siteIcons";
import { coverHint } from "../../lib/covers";
import { LoginWebsites } from "../../components/LinkedWebsites";
import { formatDateTime, groupCardNumber, groupCode, hostFromUrl, maskCard, relativeTime } from "../../lib/format";
import { totpAt } from "../../lib/totp";
import { useTotpCodes } from "../codes/useTotp";
import { markUsed } from "../../app/recent";
import { recordLoginUse, useShowUseCounts, useUseCounts } from "../../app/mostUsed";
import { mostUsedText } from "../../text/most-used";
import { LoginSignIns } from "../signins/SignInsPage";
import { OnYourDevices } from "./OnYourDevices";
import { codeText, strings } from "../../strings";
import { StatusBanner } from "../../components/Status";
import { cardExpiryKind } from "../../lib/cardExpiry";
import { p2EntryText } from "../../text/p2-entry";
import { otherCardsText } from "../../text/other-cards";
import { alsoPinsStay } from "../../lib/pins";
import { pinsText } from "../../text/pins";
import { KeypadIcon } from "../pins/PinParts";
import { PinRows } from "../pins/PinRows";
import { usePins } from "../pins/PinsProvider";
import { barcodeLabel, groupedNumber } from "../../lib/otherCards";
import "./p2-entry.css";
import { Photos } from "../photos/Photos";
import { MentionedIn } from "../notes/NoteMentions";
import { useEntry } from "../lock/LockGate";
import { LocksAgain } from "../lock/LockMark";
import { useLockCode } from "../lock/LockProvider";
import { isLockedEntry } from "../../lib/lock";
import { lockApi } from "../../lib/lockApi";
import { groupsButton, ItemFolderField, ItemGroupsField, useItemGroups } from "../groups/ItemGroups";

export function ItemDetailPage({ id }: { id: string }) {
  const { entries, loaded, upsertEntry, removeEntry, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { linkedTo, add: addPin } = usePins();
  const { view: lockView, menuItem } = useLockCode();
  const entry = useEntry(id);
  const { inGroups, folder, openGroups, groupsAction, groupsDialog } = useItemGroups(entry, entry?.type ?? "");
  const [busy, setBusy] = useState(false);
  // The More actions button: an action picked in its menu starts from it, so a dialog closed with Cancel gives focus back to it.
  const moreButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (entry) markUsed(entry.id); }, [entry?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!entry) {
    return <div className="page page-narrow">{loaded ? <div className="card"><EmptyState icon={X} title={strings.thisItemIsnTHereAnymore} action={<Button onClick={() => void router.back()}>{strings.goBack}</Button>} /></div> : <div className="card card-padded center"><Spinner label={strings.loading} /></div>}</div>;
  }

  const category = categoryForType(entry.type);
  const locked = isLockedEntry(entry);
  /** Its lock counts now, so this page is behind the lock code. */
  const guarded = locked && lockView?.state !== "off";

  const toggleFavorite = async () => {
    setBusy(true);
    try {
      // A locked question's star goes on the stored item alone: the lists have it without its answer.
      if (locked) await lockApi.setFavorite(entry.id, !entry.favorite);
      else upsertEntry(await api.saveEntry({ ...entry, favorite: !entry.favorite }));
      toast.success(!entry.favorite ? codeText.addedToFavorites : codeText.removedFromFavorites);
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTUpdateFavorites);
    } finally {
      setBusy(false);
    }
  };

  // As on Android: a new item with the same details and folders, without this item's password, card
  // number, cardholder, security code or answer. Opens the copy so those can be filled in.
  const duplicate = async () => {
    setBusy(true);
    try {
      const copy = await api.duplicateEntry(entry.id);
      upsertEntry(copy);
      toast.success(strings.copyCreated);
      void refresh();
      await router.navigate({ page: "item", id: copy.id });
    } catch (failure) {
      toast.error(failure, strings.couldnTCreateACopy);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    // Recently deleted keeps the item's fields, folders and previous passwords, not its photos.
    const photoCount = await api.listEntryPhotos(entry.id).then((list) => list.length).catch(() => -1);
    const ok = await confirm({
      title: codeText.delete2(entry.title),
      message: `${deleteMessage}${photoCount > 0 ? ` Its ${photoCount === 1 ? "photo is" : `${photoCount} photos are`} deleted for good.` : ""}${alsoPinsStay(linkedTo(entry).length)}`,
      confirmLabel: strings.delete, danger: true
    });
    if (!ok) return;
    setBusy(true);
    const copy = { ...entry };
    try {
      await api.deleteEntry(entry.id);
      removeEntry(entry.id);
      const undo = {
        label: codeText.undo,
        run: async () => {
          try {
            await restoreDeleted(copy.id);
            toast.success(codeText.restored2(typeLabel(copy.type)));
            void refresh();
          } catch (failure) {
            toast.error(failure, codeText.couldnTRestoreTheItemOpen);
          }
        }
      };
      toast.success(codeText.deleted(typeLabel(entry.type)), { action: undo });
      await router.back();
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteThisItem);
      setBusy(false);
    }
  };

  // Edit stays a button; the rarer actions sit in one menu beside it, Delete last and red.
  const moreItems: MenuItem[] = [
    groupsAction,
    ...(entry.type !== "AUTHENTICATOR" ? [{ key: "duplicate", label: strings.duplicate, icon: CopyPlus, onSelect: () => { moreButton.current?.focus(); void duplicate(); } }] : []),
    ...(entry.type === "CARD" || entry.type === "PASSWORD" ? [{ key: "add-pin", label: pinsText.add, icon: KeypadIcon, onSelect: () => { moreButton.current?.focus(); addPin(entry.id); } }] : []),
    ...(entry.type === "QUESTION" ? [menuItem({ id: entry.id, type: "QUESTION", title: entry.title, locked }, () => moreButton.current?.focus())] : []),
    { key: "delete", label: strings.delete, icon: Trash2, danger: true, onSelect: () => { moreButton.current?.focus(); void remove(); } }
  ];

  return (
    <div className="page page-narrow">
      {entry.type === "CARD" && <div className="detail-card"><CardFace entry={entry} size="lg" /></div>}
      {entry.type === "CARD" && <CardExpiryBanner expiry={entry.tertiaryValue} />}
      <section className="detail-hero">
        {entry.type !== "CARD" && <Avatar title={entry.title} size="lg" {...iconHints(entry, entries)} {...coverHint(entry)} />}
        <div className="detail-hero-text">
          <h2>{entry.title || codeText.untitled}</h2>
          <p>{typeLabel(entry.type)}{entry.type === "CARD" && entry.network ? ` · ${entry.network}` : ""}{entry.type === "PASSWORD" && entry.tertiaryValue ? ` · ${hostFromUrl(entry.tertiaryValue)}` : ""}</p>
        </div>
        <div className="detail-hero-actions">
          <IconButton label={entry.favorite ? codeText.removeFromFavorites : codeText.addToFavorites} icon={Star} className={entry.favorite ? "is-favorite" : undefined} aria-pressed={entry.favorite} onClick={() => void toggleFavorite()} disabled={busy} />
          {/* An other card is edited in the wallet, beside its face. */}
          <Button icon={Pencil} onClick={() => void router.navigate(entry.type === "PASS" ? { page: "list", category: "cards", card: entry.id } : { page: "edit", id: entry.id, category })}>{strings.edit}</Button>
          <Menu label={p2EntryText.moreActions} items={moreItems}
            trigger={(props) => <IconButton {...props} ref={(element) => { props.ref(element); moreButton.current = element; }}
              label={p2EntryText.moreActions} icon={Ellipsis} disabled={busy} {...groupsButton} />} />
        </div>
      </section>

      {guarded && <LocksAgain />}
      <div className="card fields">
        <EntryFields entry={entry} entries={entries} />
      </div>

      {(entry.notes || entry.tags || folder || inGroups) && (
        <div className="card fields">
          {entry.notes && <DetailField label={strings.notes} value={entry.notes} multiline copySecret={guarded} />}
          {entry.tags && (
            <div className="detail-field">
              <div className="detail-field-text"><span className="detail-label">{strings.tags}</span>
                <TagChips tags={entry.tags} />
              </div>
            </div>
          )}
          <ItemFolderField name={folder} />
          <ItemGroupsField groupIds={entry.groupIds} onChange={openGroups} />
        </div>
      )}

      {entry.type === "PASSWORD" && <LoginSignIns loginId={entry.id} />}
      {entry.type === "PASSWORD" && <PreviousPasswords entryId={entry.id} updatedAt={entry.updatedAt} />}

      <Photos entryId={entry.id} />
      <MentionedIn id={entry.id} />

      {entry.type === "PASSWORD" && <UseCountLine id={entry.id} />}
      <p className="detail-meta">{codeText.updatedCreated(formatDateTime(entry.updatedAt), formatDateTime(entry.createdAt))}</p>
      <OnYourDevices id={entry.id} updatedAt={entry.updatedAt} />
      {groupsDialog}
    </div>
  );
}

/** "Used 12 times · 4 on this PC, 8 on your other devices": every device's uses, then the split. */
function UseCountLine({ id }: { id: string }) {
  const show = useShowUseCounts();
  const count = useUseCounts(show).get(id);
  if (!show || !count?.total) return null;
  const others = count.total - count.here;
  return <p className="detail-meta">{others > 0 ? `${mostUsedText.usedTimes(count.total)} · ${mostUsedText.split(count.here, others)}` : mostUsedText.usedTimes(count.total)}</p>;
}

/**
 * Earlier passwords of a login, newest first (up to 10). This PC keeps them when the password
 * changes here or on a paired device, and they sync with the group (`password_history_sync.rs`).
 */
function PreviousPasswords({ entryId, updatedAt }: { entryId: string; updatedAt: number }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [list, setList] = useState<PreviousPassword[]>([]);
  const [open, setOpen] = useState(false);
  const now = useNow(60000);
  useEffect(() => {
    let live = true;
    api.previousPasswords(entryId).then((items) => { if (live) setList(items); }, () => { if (live) setList([]); });
    return () => { live = false; };
  }, [entryId, updatedAt]);
  if (list.length === 0) return null;

  const clear = async () => {
    if (!(await confirm({ title: codeText.clearPreviousPasswords, message: <>
      <span style={{ display: "block" }}>{codeText.forgetPreviousPasswordsMessage}</span>
      <span className="field-hint" style={{ display: "block", marginTop: "var(--s2)" }}>{codeText.previousPasswordsCopiesNote}</span>
    </>, confirmLabel: strings.clear, danger: true }))) return;
    try {
      await api.clearPreviousPasswords(entryId);
      setList([]);
      toast.success(codeText.previousPasswordsCleared);
    } catch (failure) {
      toast.error(failure, codeText.couldnTClearThePreviousPasswords);
    }
  };

  return (
    <div className="card fields previous-passwords">
      <button type="button" className="previous-passwords-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <History aria-hidden="true" />
        <span>{strings.previousPasswords}</span>
        <span className="previous-passwords-count">{list.length}</span>
      </button>
      {open && <>
        {list.map((item, index) => (
          <DetailField key={`${item.replacedAt}-${index}`} label={codeText.replaced(relativeTime(item.replacedAt, now))} value={item.password} secret mono />
        ))}
        <div className="previous-passwords-footer">
          <span className="detail-meta">{strings.previousPasswordsNote}</span>
          <Button variant="ghost" size="sm" icon={Trash2} className="btn-danger-text" onClick={() => void clear()}>{strings.clear}</Button>
        </div>
      </>}
    </div>
  );
}

/** Android's card details show "Expired" or "Expires soon" under the card face. */
function CardExpiryBanner({ expiry }: { expiry: string }) {
  const now = useNow(60000);
  const kind = cardExpiryKind(expiry, now);
  if (!kind) return null;
  return <StatusBanner kind={kind} className="detail-expiry">{kind === "error" ? strings.expired : strings.expiresSoon}</StatusBanner>;
}

function EntryFields({ entry, entries }: { entry: VaultEntry; entries: VaultEntry[] }) {
  const code = linkedCode(entry, entries);
  switch (entry.type) {
    case "PASSWORD": return <>
      <DetailField label={strings.username} value={entry.primaryValue} />
      <DetailField label={strings.password} value={entry.secondaryValue} secret mono onCopied={() => recordLoginUse(entry.id)} />
      <LoginWebsites entry={entry} />
      {code && <LiveCodeField entry={code} label={strings.linkedCode} note={codeLabel(code)} />}
      <PinRows entry={entry} />
    </>;
    case "CARD": return <>
      <DetailField label={strings.cardNumber} value={entry.primaryValue} secret mono masked={maskCard(entry.primaryValue) || "••••"} display={groupCardNumber(entry.primaryValue)} copyValue={entry.primaryValue.replace(/\D/g, "")} />
      <DetailField label={strings.nameOnCard} value={entry.secondaryValue} />
      <DetailField label={strings.expiry} value={entry.tertiaryValue} mono />
      <CardSecurityCodeField entry={entry} />
      <PinRows entry={entry} offerAdd />
      <DetailField label={strings.type} value={`${entry.cardKind === "DEBIT" ? "Debit" : "Credit"}${entry.network ? ` · ${entry.network}` : ""}`} copy={false} />
    </>;
    case "AUTHENTICATOR": return <>
      <LiveCodeField entry={entry} />
      <DetailField label={strings.account} value={entry.primaryValue} />
      <DetailField label={strings.setupKey} value={entry.secondaryValue} secret mono />
      <DetailField label={strings.settings} value={`${entry.totpAlgorithm} · ${entry.totpDigits} digits · every ${entry.totpPeriod}s`} copy={false} />
    </>;
    case "QUESTION": return <>
      <DetailField label={strings.question} value={entry.primaryValue} copySecret={isLockedEntry(entry)} />
      <DetailField label={strings.answer} value={entry.secondaryValue} secret />
    </>;
    case "AUTOFILL": {
      const profile = profileFrom(entry.primaryValue);
      const filled = profileFields.filter(([key]) => profile[key].trim());
      return filled.length ? <>{filled.map(([key, label]) => <DetailField key={key} label={label} value={key === "birthDate" ? birthDateLabel(profile[key]) : profile[key]} />)}</> : <DetailField label={strings.details} value="" copy={false} />;
    }
    case "PASS": return <>
      <DetailField label={otherCardsText.number} value={entry.primaryValue.trim()} mono display={groupedNumber(entry.primaryValue)} />
      <DetailField label={otherCardsText.member} value={entry.secondaryValue} />
      <DetailField label={otherCardsText.issuer} value={entry.network} copy={false} />
      <DetailField label={otherCardsText.barcode} value={barcodeLabel(entry.fourthValue) ?? otherCardsText.numberOnlyFormat} copy={false} />
    </>;
  }
}

/** The live one-time code of an authenticator item: its own "Code" row, or a login's linked code. */
function LiveCodeField({ entry, label, note }: { entry: VaultEntry; label?: string; note?: string }) {
  const now = useNow(1000);
  const code = useTotpCodes([entry], now).get(entry.id);
  return (
    <div className="detail-field detail-code">
      <div className="detail-field-text">
        <span className="detail-label">{label ?? strings.code}{note ? ` · ${note}` : ""}</span>
        <span className="code-value">{code?.value ? groupCode(code.value) : "••• •••"}</span>
        {code?.next && code.seconds <= 5 && <span className="code-next">{codeText.next(groupCode(code.next))}</span>}
      </div>
      <div className="detail-actions">
        {code && <CountdownRing seconds={code.seconds} period={code.period} />}
        <CopyButton label={strings.code} message={strings.codeCopied} secret value={async () => (await totpAt(entry))?.value ?? null} />
      </div>
    </div>
  );
}
