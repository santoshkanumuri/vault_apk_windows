import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Archive, Check, CircleCheck, Copy, Eye, EyeOff, Fingerprint, Images, KeyRound, Pencil, ShieldCheck, Star, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { CountdownRing, Kbd } from "../../components/Display";
import { PasswordField, TextField } from "../../components/Field";
import { StatusBanner, StatusChip } from "../../components/Status";
import { useCopy } from "../../app/clipboard";
import { useConfirm } from "../../app/confirm";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { alsoPinsStay } from "../../lib/pins";
import { api, type EntryDraft, type VaultEntry } from "../../lib/api";
import { cardGroup, digitsOf, displayNetwork, expiryEnd, expiryState, formatExpiry, groupDigits, maskedParts, networkKey, parseExpiry, securityCodeLength, typeExpiry, type Renewal } from "../../lib/cardRules";
import { cx, formatDateTime } from "../../lib/format";
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import { cardsText as text } from "../../text/cards";
import { cardTitle, faceLabel, kindWord, lastFour, netWord, renewalReason } from "./labels";
import type { CodeAccess, useCodeMoment } from "./SecurityCodeGate";
import { WalletBack, WalletFace } from "./WalletFace";
import { AddToGroupButton, ItemGroupsField, useItemGroups } from "../groups/ItemGroups";
import { OnYourDevices } from "../items/OnYourDevices";
import { InfoButton } from "../../components/InfoButton";
import { p2ScreensText as p2 } from "../../text/p2-screens";
import { strings } from "../../strings";
import "../p2-screens.css";
import { pinsText } from "../../text/pins";
import { KeypadIcon } from "../pins/PinParts";
import { PinRows } from "../pins/PinRows";
import { usePins } from "../pins/PinsProvider";

type CodeMoment = ReturnType<typeof useCodeMoment>;
/** The renewal form's expiry field, which the gallery's "Got the new card?" focuses. */
export const RENEW_EXPIRY_ID = "cw-renew-expiry";
/** A save with #34's flag: the security code in it is new. Main's backend ignores the flag. */
type CardSave = EntryDraft & { securityCodeChanged?: boolean };

type Props = {
  entry: VaultEntry;
  now: number;
  renewal: Renewal<VaultEntry> | null;
  kept: boolean;
  access: CodeAccess;
  code: CodeMoment;
  helloAvailable: boolean | null;
  titleId: string;
  /** The gallery's "Got the new card?" for this card: opens the renewal form. */
  renewRequest: { id: string; n: number } | null;
  onClose: () => void;
  onOpenCard: (id: string) => void;
  onAddFrom: (entry: VaultEntry) => void;
  onKeep: (entry: VaultEntry, keep: boolean) => void;
  onUnlink: (oldId: string, newId: string) => void;
  onUpdated: (entry: VaultEntry) => void;
  onDeleted: (entry: VaultEntry) => void;
};

/** The selected card beside the gallery: the face that flips for the code, its status, and its fields. */
export function CardPanel({ entry, now, renewal, kept, access, code, helloAvailable, titleId, renewRequest, onClose, onOpenCard, onAddFrom, onKeep, onUnlink, onUpdated, onDeleted }: Props) {
  const { upsertEntry, removeEntry, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const copy = useCopy();
  const { inGroups, openGroups, groupsDialog } = useItemGroups(entry, "CARD");
  const [numberShown, setNumberShown] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setNumberShown(false); setRenewOpen(false); }, [entry.id]);
  useEffect(() => { if (renewRequest?.id === entry.id) setRenewOpen(true); }, [renewRequest, entry.id]);
  const { linkedTo, add: addPin } = usePins();
  const pinCount = linkedTo(entry).length;
  // "Update" opens the renewal form with the cursor in its expiry.
  const focusRenew = useRef(false);
  useEffect(() => {
    if (!focusRenew.current) return;
    focusRenew.current = false;
    document.getElementById(RENEW_EXPIRY_ID)?.focus();
  });

  const state = expiryState(entry.tertiaryValue, now);
  const group = cardGroup(entry.tertiaryValue, now);
  const network = displayNetwork(entry);
  const amex = networkKey(network) === "amex";
  const saved = access.has(entry);
  const { moment } = code;
  const back = moment.step === "waiting" || moment.step === "shown" || moment.step === "copied";
  const dots = "•".repeat(securityCodeLength(network));
  const title = cardTitle(entry);

  const slot: ReactNode = moment.step === "waiting" ? <span className="wf-slot-wait"><Fingerprint aria-hidden="true" /></span>
    : moment.step === "shown" ? <span className="wf-slot-digits">{moment.code}</span>
    : moment.step === "copied" ? <span className="wf-slot-done"><Check aria-hidden="true" /></span>
    : dots;

  const momentText = moment.step === "waiting" ? (access.checked ? (helloAvailable === false ? text.momentWaitingPassword : text.momentWaitingHello) : "")
    : moment.step === "shown" ? (amex ? text.momentShownAmex : text.momentShown)
    : moment.step === "copied" ? text.momentCopied
    : moment.step === "cancelled" ? text.momentCancelled : "";

  const toggleFavorite = async () => {
    setBusy(true);
    try {
      const next = await api.saveEntry({ ...entry, favorite: !entry.favorite });
      upsertEntry(next);
      toast.success(next.favorite ? text.favoriteAdded : text.favoriteRemoved);
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntSave);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    // As the card's page does: Recently deleted keeps the fields and groups, not the photos.
    const photos = await api.listEntryPhotos(entry.id).then((list) => list.length).catch(() => -1);
    const ok = await confirm({ title: text.deleteTitle(title), message: `${deleteMessage}${photos > 0 ? text.photosToo(photos) : ""}${alsoPinsStay(pinCount)}`, confirmLabel: text.delete, danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteEntry(entry.id);
    } catch (failure) {
      toast.error(failure, text.couldntDelete);
      setBusy(false);
      return;
    }
    const gone = { ...entry };
    removeEntry(gone.id);
    onDeleted(gone);
    toast.success(text.cardDeleted, {
      action: {
        label: text.undo,
        run: async () => {
          try {
            await restoreDeleted(gone.id);
            toast.success(text.cardRestored);
            void refresh();
          } catch (failure) {
            toast.error(failure, text.couldntRestore);
          }
        },
      },
    });
    void refresh();
  };

  return (
    <div className="cw-panel-inner">
      <header className="cw-head">
        <div className="cw-head-title">
          <h2 id={titleId} tabIndex={-1}>{title}</h2>
          <p>{text.cardSubtitle(netWord(entry), kindWord(entry), group === "expired")}</p>
        </div>
        <div className="cw-head-tools">
          <IconButton label={entry.favorite ? text.removeFromFavorites : text.addToFavorites} icon={Star} className={entry.favorite ? "is-favorite" : undefined} aria-pressed={entry.favorite} onClick={() => void toggleFavorite()} disabled={busy} />
          <IconButton label={text.editCard} icon={Pencil} onClick={() => void router.navigate({ page: "edit", id: entry.id, category: "cards" })} />
          <IconButton label={text.deleteCard} icon={Trash2} className="btn-danger-text" onClick={() => void remove()} disabled={busy} />
          <IconButton label={text.closeDetails} icon={X} onClick={onClose} />
        </div>
      </header>

      <div className="cw-face">
        <div className={cx("wf-flip", back && !amex && "is-back")}>
          <WalletFace card={entry} size="lg" muted={group === "expired"} label={faceLabel(entry, now, renewal)}
            frontCode={amex && saved ? slot : undefined} frontCodeActive={back} />
          {!amex && <WalletBack card={entry} code={slot} />}
        </div>
      </div>
      <p className="cw-moment" aria-hidden="true">{momentText}</p>

      <StatusBlock entry={entry} now={now} renewal={renewal} kept={kept} renewOpen={renewOpen}
        onRenewOpen={() => { focusRenew.current = true; setRenewOpen(true); }} onOpenCard={onOpenCard} onUnlink={onUnlink} onKeep={onKeep} onDelete={() => void remove()}
        onAddFrom={onAddFrom} onUpdated={onUpdated} />

      <div className="card fields">
        <NumberRow entry={entry} shown={numberShown} onToggle={() => setNumberShown((value) => !value)} />
        <PlainRow label={text.nameOnCard} value={entry.secondaryValue.trim()} onCopy={() => void copy(entry.secondaryValue.trim(), { label: text.nameOnCard })} />
        <PlainRow label={text.expiry} value={formatExpiry(entry.tertiaryValue)} mono onCopy={() => void copy(formatExpiry(entry.tertiaryValue), { label: text.expiry })}
          chip={state === "expired" ? <StatusChip kind="error" label={text.chipExpired} /> : state === "month" ? <StatusChip kind="warning" label={text.chipThisMonth} /> : state === "soon" ? <StatusChip kind="warning" label={text.chipSoon} /> : null} />
        <CodeRow entry={entry} access={access} code={code} saved={saved} dots={dots} helloAvailable={helloAvailable} />
        <PinRows entry={entry} offerAdd />
        <div className="detail-field">
          <div className="detail-field-text">
            <span className="detail-label">{text.type}</span>
            <span className="detail-value">{text.typeValue(entry.cardKind === "DEBIT" ? text.debit : text.credit, network || text.networkNotSet)}</span>
          </div>
        </div>
      </div>

      <NotesCard entry={entry} inGroups={inGroups} onGroups={openGroups} />
      <div className="cw-more">
        {/* With a PIN its row is there; without one the fields offer Add PIN themselves. */}
        {pinCount > 0 && <Button variant="ghost" size="sm" icon={KeypadIcon} onClick={() => addPin(entry.id)}>{pinsText.add}</Button>}
        <Button variant="ghost" size="sm" icon={Images} onClick={() => void router.navigate({ page: "item", id: entry.id })}>{text.photosAndMore}</Button>
        <AddToGroupButton inGroups={inGroups} onClick={openGroups} />
        {/* The copy keys are behind (i), beside the panel's last action. */}
        <InfoButton topic={p2.cardsKeysTitle} title={p2.cardsKeysTitle}>
          <ul className="p2-keys">
            <li><Kbd>Ctrl</Kbd><Kbd>C</Kbd> {text.keysHint}</li>
            {saved && <li><Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>C</Kbd> {access.checked ? text.keysHintCodeChecked : text.keysHintCode}</li>}
          </ul>
        </InfoButton>
      </div>
      <p className="detail-meta">{text.meta(formatDateTime(entry.updatedAt), formatDateTime(entry.createdAt))}</p>
      <OnYourDevices id={entry.id} updatedAt={entry.updatedAt} />
      {groupsDialog}
    </div>
  );
}

function NumberRow({ entry, shown, onToggle }: { entry: VaultEntry; shown: boolean; onToggle: () => void }) {
  const copy = useCopy();
  const digits = digitsOf(entry.primaryValue);
  const masked = maskedParts(entry.primaryValue);
  if (!digits) {
    return <div className="detail-field"><div className="detail-field-text"><span className="detail-label">{text.cardNumber}</span><span className="detail-value is-empty">{text.notSet}</span></div></div>;
  }
  return (
    <div className="detail-field">
      <div className="detail-field-text">
        <span className="detail-label">{text.cardNumber}</span>
        <span className={cx("detail-value mono", !shown && "is-masked")}>{shown ? groupDigits(digits) : masked.dots + masked.last}</span>
      </div>
      <div className="detail-actions">
        <IconButton label={shown ? text.hideNumber : text.showNumber} icon={shown ? EyeOff : Eye} aria-pressed={shown} onClick={onToggle} />
        <IconButton label={text.copyNumber} icon={Copy} onClick={() => void copy(() => digitsOf(entry.primaryValue), { label: text.cardNumber, secret: true })} />
      </div>
    </div>
  );
}

function PlainRow({ label, value, mono, chip, onCopy }: { label: string; value: string; mono?: boolean; chip?: ReactNode; onCopy: () => void }) {
  return (
    <div className="detail-field">
      <div className="detail-field-text">
        <span className="detail-label">{label}</span>
        {value ? <span className="detail-value cw-value-row"><span className={cx(mono && "mono")}>{value}</span>{chip}</span>
          : <span className="detail-value is-empty">{text.notSet}</span>}
      </div>
      {value && <div className="detail-actions"><IconButton label={text.copyField(label)} icon={Copy} onClick={onCopy} /></div>}
    </div>
  );
}

/** The security code row. Focus follows the step, so the keyboard never lands on a button that went away. */
function CodeRow({ entry, access, code, saved, dots, helloAvailable }: { entry: VaultEntry; access: CodeAccess; code: CodeMoment; saved: boolean; dots: string; helloAvailable: boolean | null }) {
  const { moment, secondsLeft, inGrace, request, hide, clipboardSeconds } = code;
  const row = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<"show" | "copy" | null>(null);
  const ask = (copyIt: boolean) => { focusAfter.current = copyIt ? "copy" : "show"; void request(entry, copyIt); };

  // After a check, a dialog may hand focus back to nothing: put it on the step's own button.
  useLayoutEffect(() => {
    const wanted = focusAfter.current;
    if (!wanted || moment.step === "waiting") return;
    focusAfter.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !row.current?.contains(active)) return;
    row.current?.querySelector<HTMLElement>(`[data-code=${moment.step === "shown" ? "hide" : wanted}]`)?.focus();
  }, [moment.step]);

  const label = <span className="detail-label">{text.securityCode}</span>;
  if (!saved) {
    return <div className="detail-field"><div className="detail-field-text">{label}<span className="detail-value is-empty">{text.notSet}</span></div></div>;
  }
  const hint = moment.step === "waiting" ? (access.checked ? <span className="cw-code-wait"><Fingerprint aria-hidden="true" />{helloAvailable === false ? text.waitingPassword : text.waitingHello}</span> : null)
    : moment.step === "shown" ? <span className="cw-code-hint">{text.hidesIn(secondsLeft)}</span>
    : moment.step === "copied" ? <span className="cw-code-hint is-ok"><CircleCheck aria-hidden="true" />{clipboardSeconds > 0 ? text.copiedClears(secondsLeft) : text.copiedOnly}</span>
    : access.checked ? <span className="cw-code-hint"><ShieldCheck aria-hidden="true" />{inGrace ? text.confirmedForAMinute : helloAvailable === false ? text.passwordAsksFirst : text.helloAsksFirst}</span>
    : null;
  return (
    <div className={cx("detail-field cw-code-row", `is-${moment.step}`)} ref={row}>
      <div className="detail-field-text">
        {label}
        {moment.step === "shown" ? <span className="detail-value mono cw-code-value">{moment.code}</span> : <span className="detail-value is-masked">{dots}</span>}
        {hint}
      </div>
      <div className="detail-actions">
        {moment.step === "shown" && <CountdownRing seconds={secondsLeft} period={30} />}
        {moment.step === "shown"
          ? <IconButton label={text.hideCode} icon={EyeOff} data-code="hide" onClick={() => { focusAfter.current = "show"; hide(); }} />
          : <IconButton label={access.checked ? text.showCodeChecked : text.showCode} icon={Eye} data-code="show" onClick={() => ask(false)} />}
        <IconButton label={access.checked ? text.copyCodeChecked : text.copyCode} icon={moment.step === "copied" ? Check : access.checked ? Fingerprint : KeyRound}
          className={cx(moment.step === "copied" && "is-done")} data-code="copy" onClick={() => ask(true)} />
      </div>
    </div>
  );
}

function NotesCard({ entry, inGroups, onGroups }: { entry: VaultEntry; inGroups: boolean; onGroups: () => void }) {
  const tags = entry.tags.split(",").map((tag) => tag.trim()).filter(Boolean);
  if (!entry.notes.trim() && !tags.length && !inGroups) return null;
  return (
    <div className="card fields">
      {entry.notes.trim() && (
        <div className="detail-field"><div className="detail-field-text"><span className="detail-label">{text.notes}</span><span className="detail-value multiline">{entry.notes}</span></div></div>
      )}
      {tags.length > 0 && (
        <div className="detail-field"><div className="detail-field-text"><span className="detail-label">{strings.tags}</span>
          <span className="tag-list">{tags.map((tag) => <span key={tag} className="tag">{tag}</span>)}</span>
        </div></div>
      )}
      <ItemGroupsField groupIds={entry.groupIds} onChange={onGroups} />
    </div>
  );
}

type StatusProps = {
  entry: VaultEntry; now: number; renewal: Renewal<VaultEntry> | null; kept: boolean; renewOpen: boolean;
  onRenewOpen: () => void; onOpenCard: (id: string) => void; onUnlink: (oldId: string, newId: string) => void;
  onKeep: (entry: VaultEntry, keep: boolean) => void; onDelete: () => void; onAddFrom: (entry: VaultEntry) => void; onUpdated: (entry: VaultEntry) => void;
};

/** What the card needs, if anything: its replacement, or a nudge to update the expiry. */
function StatusBlock({ entry, now, renewal, kept, renewOpen, onRenewOpen, onOpenCard, onUnlink, onKeep, onDelete, onAddFrom, onUpdated }: StatusProps) {
  const state = expiryState(entry.tertiaryValue, now);
  const expiry = parseExpiry(entry.tertiaryValue);
  if (!expiry?.valid || state === "ok" || state === "unknown") return null;
  const keepRow = (withRenewal: boolean) => (
    <div className="cw-keep">
      {kept ? (
        <p className="cw-kept"><Archive aria-hidden="true" /><span>{text.keptNote}</span>
          <button type="button" className="link-button" onClick={() => onKeep(entry, false)}>{text.stopKeeping}</button></p>
      ) : <>
        <p>{p2.keepOrDelete}<InfoButton topic={p2.keepInfoTitle} title={p2.keepInfoTitle} className="p2-inline-info">{p2.keepInfo}</InfoButton></p>
        <div className="button-row">
          <Button size="sm" icon={Archive} onClick={() => onKeep(entry, true)}>{text.keepForRecords}</Button>
          <Button size="sm" variant="ghost" icon={Trash2} className="btn-danger-text" onClick={onDelete}>{withRenewal ? text.deleteOldCard : text.deleteCard}</Button>
        </div>
      </>}
    </div>
  );

  if (state === "expired" && renewal) {
    return (
      <section className="card cw-handoff-card" aria-labelledby="cw-handoff-title">
        <div className="cw-handoff-row">
          <WalletFace card={renewal.card} size="sm" />
          <div>
            <strong id="cw-handoff-title">{text.replacedByTitle(cardTitle(renewal.card), lastFour(renewal.card))}</strong>
            <span>{renewalReason(renewal)}</span>
          </div>
          <div className="button-row">
            <Button size="sm" onClick={() => onOpenCard(renewal.card.id)}>{text.openNewCard}</Button>
            <Button size="sm" variant="ghost" onClick={() => onUnlink(entry.id, renewal.card.id)}>{text.notTheReplacement}</Button>
          </div>
        </div>
        {keepRow(true)}
      </section>
    );
  }
  if (state === "expired") {
    return <>
      {/* The renew form below says what to do, so the banner keeps only its title. */}
      <StatusBanner kind="error" title={text.expiredAtEnd(expiry.month, expiry.year)} />
      <RenewForm entry={entry} now={now} onAddFrom={onAddFrom} onUpdated={onUpdated} />
      {keepRow(false)}
    </>;
  }
  if (renewal) return null;
  return <>
    <StatusBanner kind="warning" title={text.expiresAtEnd(expiry.month, expiry.year, state === "soon")}
      action={renewOpen ? undefined : <Button size="sm" onClick={onRenewOpen}>{text.update}</Button>} />
    {renewOpen && <RenewForm entry={entry} now={now} onAddFrom={onAddFrom} onUpdated={onUpdated} />}
  </>;
}

/** Most renewals keep the number: change the expiry and the code, and the card is back in use. */
function RenewForm({ entry, now, onAddFrom, onUpdated }: { entry: VaultEntry; now: number; onAddFrom: (entry: VaultEntry) => void; onUpdated: (entry: VaultEntry) => void }) {
  const { upsertEntry, refresh } = useVault();
  const toast = useToast();
  const [expiry, setExpiry] = useState("");
  const [securityCode, setSecurityCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const expiryRef = useRef<HTMLInputElement>(null);
  const length = securityCodeLength(displayNetwork(entry));
  useEffect(() => { setExpiry(""); setSecurityCode(""); setError(""); }, [entry.id]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseExpiry(expiry);
    const problem = !parsed?.valid ? text.renewExpiryFormat : expiryEnd(parsed) < now ? text.renewExpiryPassed : "";
    if (problem) { setError(problem); expiryRef.current?.focus(); return; }
    setBusy(true);
    try {
      const update: CardSave = { ...entry, tertiaryValue: formatExpiry(expiry) };
      // A new code replaces the saved one; left empty, the saved code stays.
      if (securityCode) { update.fourthValue = securityCode; update.securityCodeChanged = true; }
      const saved = await api.saveEntry(update);
      setSecurityCode("");
      upsertEntry(saved);
      toast.success(cardGroup(saved.tertiaryValue, Date.now()) === "use" ? text.cardUpdated : text.cardUpdatedStillSoon);
      onUpdated(saved);
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntSave);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card card-padded cw-renew" onSubmit={(event) => void submit(event)} noValidate>
      <div className="cw-renew-head"><strong>{text.renewHeading}</strong><p>{text.renewBody}</p></div>
      <div className="field-row">
        <TextField ref={expiryRef} id={RENEW_EXPIRY_ID} label={text.newExpiry} value={expiry} placeholder="MM/YY" inputMode="numeric" autoComplete="off" className="mono"
          onValue={(value) => { setExpiry(typeExpiry(value)); if (error) setError(""); }} error={error || undefined} />
        <PasswordField label={text.newSecurityCode} value={securityCode} placeholder={"•".repeat(length)} inputMode="numeric" autoComplete="off" maxLength={4}
          onValue={(value) => setSecurityCode(digitsOf(value).slice(0, 4))} hint={text.renewKeepsCode} />
      </div>
      <div className="button-row">
        <Button type="submit" variant="primary" icon={Check} busy={busy}>{text.updateCard}</Button>
        <Button variant="ghost" onClick={() => onAddFrom(entry)} disabled={busy}>{text.numberChanged}</Button>
      </div>
    </form>
  );
}
