import { useCallback, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type Ref } from "react";
import { Barcode, Check, Copy, Images, Maximize2, Pencil, Plus, Trash2, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Button, IconButton } from "../../components/Button";
import { SelectField, TextArea, TextField } from "../../components/Field";
import { InfoButton } from "../../components/InfoButton";
import { StatusBanner } from "../../components/Status";
import { useCopy } from "../../app/clipboard";
import { useConfirm } from "../../app/confirm";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type EntryDraft, type EntrySave, type VaultEntry } from "../../lib/api";
import { DEFAULT_CARD_COLOR, css, inkFor, needsOutline, toHex, usedColors } from "../../lib/cardColors";
import { expiryState, formatExpiry, typeExpiry } from "../../lib/cardRules";
import { emptyEntry } from "../../lib/entries";
import { idsToSave } from "../../lib/groups";
import { cx, formatDateTime } from "../../lib/format";
import { BARCODES, MAX_NUMBER, OTHER_CARD_TYPE, barcodeLabel, barcodeModules, barcodeOf, barcodeText, fits, groupedNumber, lastFour, waitingLine, type OtherCardBarcode } from "../../lib/otherCards";
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import { cardsText } from "../../text/cards";
import { otherCardsText as text } from "../../text/other-cards";
import { AddToGroupButton, GroupsField, ItemGroupsField, useItemGroups } from "../groups/ItemGroups";
import "./other-cards.css";

/** Show at the counter closes itself after two minutes without a key or the pointer, as on the phone. */
const SHOW_IDLE_STOP_MS = 2 * 60_000;
const SWATCHES = [0xff315b8c, 0xff08704a, 0xffd10056, 0xfff2765e, 0xffe4b028, 0xff00b7cd, 0xffebede3, 0xff202020];

export const otherCardTitle = (entry: Pick<VaultEntry, "title" | "network">) => entry.title.trim() || entry.network.trim() || cardsText.untitled;

/**
 * Whether this PC may add other cards: null while it asks, otherwise the line saying which paired
 * devices must update first ("" when none must). Asked again whenever the items change, since a sync
 * may have brought a device's news. A failed check keeps adding closed.
 */
export function useOtherCardsWaiting(): string | null {
  const { entries } = useVault();
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.devicesWithoutItemType(OTHER_CARD_TYPE)
      .then((devices) => { if (live) setLine(waitingLine(devices) ?? ""); })
      .catch(() => { if (live) setLine(waitingLine(["your other devices"])); });
    return () => { live = false; };
  }, [entries]);
  return line;
}

function faceStyle(color: number | undefined): CSSProperties {
  const value = color ?? DEFAULT_CARD_COLOR;
  return { "--card": css(value), "--ink": inkFor(value) } as CSSProperties;
}

type FaceProps = {
  entry: Pick<VaultEntry, "title" | "network" | "primaryValue" | "color">;
  size?: "lg" | "md";
  selected?: boolean;
  flash?: boolean;
  label?: string;
  button?: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement>; "data-nav"?: string; "data-card"?: string };
};

/** The front of an other card: its name, who issued it and the last four of its number. */
export function OtherCardFace({ entry, size = "md", selected, flash, label, button }: FaceProps) {
  const color = entry.color ?? DEFAULT_CARD_COLOR;
  const last = lastFour(entry.primaryValue);
  const issuer = entry.network.trim();
  const classes = cx("wf", `wf-${size}`, "oc-face", needsOutline(color) && "is-outlined", button && "is-interactive", selected && "is-selected", flash && "is-flash");
  const body = (
    <span className="wf-body" aria-hidden="true">
      <span className="wf-art" />
      <span className="wf-top">
        <span className="wf-title">{otherCardTitle(entry)}</span>
        <Barcode className="oc-face-icon" />
      </span>
      <span className="oc-face-issuer">{issuer && issuer !== entry.title.trim() ? issuer : " "}</span>
      <span className="wf-bottom">
        <span className="wf-holder">{text.groupTitle}</span>
        <span className="wf-value mono">{last ? `•• ${last}` : ""}</span>
      </span>
    </span>
  );
  if (button) {
    const { className, ...rest } = button;
    return <button type="button" {...rest} className={cx(classes, className)} style={faceStyle(color)} aria-label={label}>{body}</button>;
  }
  return <div className={classes} style={faceStyle(color)} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>{body}</div>;
}

/** A barcode drawn here, offline: 1D formats as bars (lib/otherCards), QR codes by qrcode.react. Black on white, always. */
export function BarcodeView({ format, number, label, large }: { format: OtherCardBarcode; number: string; label: string; large?: boolean }) {
  const value = barcodeText(format, number);
  if (value === null) return null;
  if (format === "QR_CODE") {
    return <span className={cx("oc-code oc-qr", large && "is-large")} role="img" aria-label={label}><QRCodeSVG value={value} level="M" marginSize={2} bgColor="#ffffff" fgColor="#000000" /></span>;
  }
  const modules = barcodeModules(format, number);
  if (!modules) return null;
  const quiet = 10;
  const width = modules.length + quiet * 2;
  const height = Math.max(40, Math.round(width * 0.3));
  const bars: { x: number; w: number }[] = [];
  for (let index = 0; index < modules.length;) {
    if (modules[index] !== "1") { index += 1; continue; }
    let end = index;
    while (modules[end] === "1") end += 1;
    bars.push({ x: index + quiet, w: end - index });
    index = end;
  }
  return (
    <span className={cx("oc-code oc-linear", large && "is-large")} role="img" aria-label={label}>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" shapeRendering="crispEdges" focusable="false" aria-hidden="true">
        <rect width={width} height={height} fill="#ffffff" />
        {bars.map((bar) => <rect key={bar.x} x={bar.x} y={0} width={bar.w} height={height} fill="#000000" />)}
      </svg>
    </span>
  );
}

/** The back: the barcode and the number on a white strip, as a till scanner wants it. */
function OtherCardBack({ entry }: { entry: VaultEntry }) {
  const format = barcodeOf(entry.fourthValue);
  const color = entry.color ?? DEFAULT_CARD_COLOR;
  const title = otherCardTitle(entry);
  const drawn = format && fits(format, entry.primaryValue);
  return (
    <div className={cx("wf", "wf-lg", "wf-back", "oc-back", needsOutline(color) && "is-outlined")} style={faceStyle(color)}>
      <span className="wf-body oc-back-body">
        <span className="oc-strip">
          {drawn ? <BarcodeView format={format} number={entry.primaryValue} label={text.barcodeLabel(barcodeLabel(format) ?? "", title)} />
            : <span className="oc-number-only">{text.numberOnly}</span>}
          <span className="oc-strip-number mono">{groupedNumber(entry.primaryValue)}</span>
        </span>
      </span>
    </div>
  );
}

/** Full screen, white, with the barcode as large as it fits: what a till scanner reads best. Esc closes it. */
function OtherCardShow({ entry, onClose }: { entry: VaultEntry; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    let timer = window.setTimeout(() => closeRef.current(), SHOW_IDLE_STOP_MS);
    const awake = () => { window.clearTimeout(timer); timer = window.setTimeout(() => closeRef.current(), SHOW_IDLE_STOP_MS); };
    // Hidden or minimised, it closes: the barcode never waits on screen for the next person.
    const hidden = () => { if (document.visibilityState === "hidden") closeRef.current(); };
    element.addEventListener("pointermove", awake);
    element.addEventListener("keydown", awake);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener("pointermove", awake);
      element.removeEventListener("keydown", awake);
      document.removeEventListener("visibilitychange", hidden);
      if (element.open) element.close();
    };
  }, []);
  const format = barcodeOf(entry.fourthValue);
  const title = otherCardTitle(entry);
  return (
    <dialog ref={dialog} className="oc-show" aria-label={text.show} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="oc-show-inner">
        <p className="oc-show-title">{title}</p>
        {format && fits(format, entry.primaryValue)
          ? <BarcodeView format={format} number={entry.primaryValue} label={text.barcodeLabel(barcodeLabel(format) ?? "", title)} large />
          : <p className="oc-number-only">{text.numberOnly}</p>}
        <p className="oc-show-number mono">{groupedNumber(entry.primaryValue)}</p>
        {entry.secondaryValue.trim() && <p className="oc-show-member">{entry.secondaryValue.trim()}</p>}
        <p className="oc-show-hint">{text.showHint}</p>
        <button type="button" className="btn btn-secondary oc-show-close" onClick={onClose} autoFocus>{text.close}</button>
      </div>
    </dialog>
  );
}

function Row({ label, value, mono, display, onCopy, copyLabel }: { label: string; value: string; mono?: boolean; display?: string; onCopy?: () => void; copyLabel?: string }) {
  return (
    <div className="detail-field">
      <div className="detail-field-text">
        <span className="detail-label">{label}</span>
        {value ? <span className={cx("detail-value", mono && "mono")}>{display ?? value}</span> : <span className="detail-value is-empty">{text.notSet}</span>}
      </div>
      {value && onCopy && <div className="detail-actions"><IconButton label={copyLabel ?? cardsText.copyField(label)} icon={Copy} onClick={onCopy} /></div>}
    </div>
  );
}

type PanelProps = { entry: VaultEntry; now: number; titleId: string; onClose: () => void; onEdit: () => void; onDeleted: () => void };

/** The selected other card beside the gallery: its face, which turns over to the barcode, Show at the counter, and its fields. */
export function OtherCardPanel({ entry, now, titleId, onClose, onEdit, onDeleted }: PanelProps) {
  const { removeEntry, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const copy = useCopy();
  const { inGroups, openGroups, groupsDialog } = useItemGroups(entry, OTHER_CARD_TYPE);
  const [back, setBack] = useState(false);
  const [showing, setShowing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setBack(false); setShowing(false); }, [entry.id]);
  const title = otherCardTitle(entry);
  const number = entry.primaryValue.trim();
  const expiry = formatExpiry(entry.tertiaryValue);
  const expired = expiryState(entry.tertiaryValue, now) === "expired";

  const remove = async () => {
    const photos = await api.listEntryPhotos(entry.id).then((list) => list.length).catch(() => -1);
    const ok = await confirm({ title: text.deleteTitle(title), message: `${deleteMessage}${photos > 0 ? cardsText.photosToo(photos) : ""}`, confirmLabel: cardsText.delete, danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteEntry(entry.id);
    } catch (failure) {
      toast.error(failure, cardsText.couldntDelete);
      setBusy(false);
      return;
    }
    const id = entry.id;
    removeEntry(id);
    onDeleted();
    toast.success(text.deleted, {
      action: {
        label: cardsText.undo,
        run: async () => {
          try { await restoreDeleted(id); toast.success(cardsText.cardRestored); void refresh(); } catch (failure) { toast.error(failure, cardsText.couldntRestore); }
        },
      },
    });
    void refresh();
  };

  return (
    <div className="cw-panel-inner oc-panel">
      <header className="cw-head">
        <div className="cw-head-title">
          <h2 id={titleId} tabIndex={-1}>{title}</h2>
          <p>{[entry.network.trim() !== entry.title.trim() ? entry.network.trim() : "", text.groupTitle].filter(Boolean)[0]}</p>
        </div>
        <div className="cw-head-tools">
          <IconButton label={text.edit} icon={Pencil} onClick={onEdit} disabled={busy} />
          <IconButton label={text.delete} icon={Trash2} className="btn-danger-text" onClick={() => void remove()} disabled={busy} />
          <IconButton label={text.closeDetails} icon={X} onClick={onClose} />
        </div>
      </header>

      <div className="cw-face">
        <button type="button" className="oc-turn" aria-pressed={back} aria-label={back ? text.turnBack : text.turnOver} onClick={() => setBack((value) => !value)}>
          <span className={cx("wf-flip", back && "is-back")}>
            <OtherCardFace entry={entry} size="lg" />
            <OtherCardBack entry={entry} />
          </span>
        </button>
      </div>
      <p className="cw-moment">{text.turnHint}</p>
      <div className="oc-actions">
        <Button variant="primary" icon={Maximize2} onClick={() => setShowing(true)} disabled={!number}>{text.show}</Button>
      </div>

      <div className="card fields">
        <Row label={text.number} value={number} mono display={groupedNumber(number)} copyLabel={text.copyNumber} onCopy={() => void copy(number, { label: text.number })} />
        <Row label={text.member} value={entry.secondaryValue.trim()} copyLabel={text.copyMember} onCopy={() => void copy(entry.secondaryValue.trim(), { label: text.member })} />
        <Row label={text.issuer} value={entry.network.trim()} />
        <Row label={text.barcode} value={barcodeLabel(entry.fourthValue) ?? text.numberOnlyFormat} />
        {expiry && <Row label={text.expiry} value={expired ? text.expiredOn(expiry) : text.expiresOn(expiry)} />}
      </div>
      {(entry.notes.trim() || inGroups) && (
        <div className="card fields">
          {entry.notes.trim() && <Row label={text.notes} value={entry.notes.trim()} />}
          <ItemGroupsField groupIds={entry.groupIds} onChange={openGroups} />
        </div>
      )}
      <div className="cw-more">
        <Button variant="ghost" size="sm" icon={Images} onClick={() => void router.navigate({ page: "item", id: entry.id })}>{text.photosAndMore}</Button>
        <AddToGroupButton inGroups={inGroups} onClick={openGroups} />
        <InfoButton topic={text.infoTitle} title={text.infoTitle}>{text.info}</InfoButton>
      </div>
      <p className="detail-meta">{cardsText.meta(formatDateTime(entry.updatedAt), formatDateTime(entry.createdAt))}</p>
      {showing && <OtherCardShow entry={entry} onClose={() => setShowing(false)} />}
      {groupsDialog}
    </div>
  );
}

type Draft = { title: string; issuer: string; number: string; format: string; member: string; expiry: string; color: number; notes: string; groupIds: string[] };

function draftFrom(entry: VaultEntry | null, colors: number[]): Draft {
  if (!entry) return { title: "", issuer: "", number: "", format: "CODE_128", member: "", expiry: "", color: SWATCHES[0], notes: "", groupIds: [] };
  return { title: entry.title, issuer: entry.network, number: entry.primaryValue, format: entry.fourthValue.trim(), member: entry.secondaryValue,
    expiry: formatExpiry(entry.tertiaryValue), color: entry.color ?? colors[0] ?? SWATCHES[0], notes: entry.notes, groupIds: entry.groupIds ?? [] };
}

type FormProps = { entry: VaultEntry | null; titleId: string; colors: number[]; onClose: () => void; onSaved: (entry: VaultEntry) => void; onDirty: (dirty: boolean) => void };

/** Adds or edits an other card in the panel. The number is never required; a barcode needs a number that fits it. */
export function OtherCardForm({ entry, titleId, colors, onClose, onSaved, onDirty }: FormProps) {
  const { groups, upsertEntry, refresh } = useVault();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(entry, colors));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const start = useMemo(() => draftFrom(entry, colors), [entry?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onDirty(JSON.stringify(draft) !== JSON.stringify(start)); }, [draft, start, onDirty]);
  const set = useCallback((change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change })), []);

  const format = barcodeOf(draft.format);
  // A format a newer version added keeps its token, and draws nothing here.
  const unknownFormat = draft.format !== "" && !format;
  const nameError = tried && !draft.title.trim() && !draft.issuer.trim() ? text.errorName : undefined;
  const formatError = format && draft.number.trim() && !fits(format, draft.number) ? text.errorFormat(barcodeLabel(format) ?? "") : undefined;
  const options = [
    ...BARCODES.map((item) => ({ value: item.token, label: item.label })),
    ...(unknownFormat ? [{ value: draft.format, label: draft.format }] : []),
    { value: "", label: text.numberOnlyFormat },
  ];
  const quick = useMemo(() => [...new Set([start.color, ...usedColors(colors, 3), ...SWATCHES])].slice(0, 10), [start.color, colors]);
  const swatches = quick.includes(draft.color) ? quick : [draft.color, ...quick.slice(0, 9)];
  const moveSwatch = (event: ReactKeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    set({ color: swatches[(index + step + swatches.length) % swatches.length] });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!draft.title.trim() && !draft.issuer.trim()) return;
    if (formatError) return;
    const base: EntryDraft = entry ?? emptyEntry(OTHER_CARD_TYPE);
    const next: EntrySave = {
      ...base,
      type: OTHER_CARD_TYPE,
      title: draft.title.trim() || draft.issuer.trim(),
      network: draft.issuer.trim(),
      primaryValue: draft.number.trim(),
      secondaryValue: draft.member.trim(),
      tertiaryValue: draft.expiry.trim(),
      fourthValue: draft.format,
      color: draft.color,
      notes: draft.notes,
      groupIds: idsToSave({ start: start.groupIds, draft: draft.groupIds, latest: entry?.groupIds, groups, type: OTHER_CARD_TYPE }),
    };
    setBusy(true);
    try {
      const saved = await api.saveEntry(next);
      upsertEntry(saved);
      onDirty(false);
      toast.success(text.saved);
      onSaved(saved);
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntSave);
    } finally {
      setBusy(false);
    }
  };

  const preview = { title: draft.title, network: draft.issuer, primaryValue: draft.number, color: draft.color };
  return (
    <div className="cw-panel-inner cw-add oc-form">
      <header className="cw-head">
        <div className="cw-head-title">
          <h2 id={titleId} tabIndex={-1}>{entry ? text.editHeading : text.addHeading}</h2>
          <p>{text.addSubtitle}</p>
        </div>
        <div className="cw-head-tools">
          <InfoButton topic={text.infoTitle} title={text.infoTitle}>{text.info}</InfoButton>
          <IconButton label={text.cancel} icon={X} onClick={onClose} />
        </div>
      </header>
      <div className="cw-face"><OtherCardFace entry={preview} size="lg" /></div>
      <form className="cf-form" onSubmit={(event) => void save(event)} noValidate>
        {tried && (nameError || formatError) && <StatusBanner kind="error">{nameError ?? formatError}</StatusBanner>}
        <TextField label={text.name} value={draft.title} onValue={(value) => set({ title: value })} placeholder={text.namePlaceholder} maxLength={300} autoComplete="off" autoFocus error={nameError} />
        <TextField label={text.issuer} value={draft.issuer} onValue={(value) => set({ issuer: value })} placeholder={text.issuerPlaceholder} maxLength={100} autoComplete="off" />
        <TextField label={text.number} value={draft.number} onValue={(value) => set({ number: value.slice(0, MAX_NUMBER) })} className="mono" maxLength={MAX_NUMBER}
          autoComplete="off" spellCheck={false} error={formatError} />
        <SelectField label={text.barcode} value={draft.format} onValue={(value) => set({ format: value })} options={options} />
        {format && draft.number.trim() && !formatError && (
          <div className="oc-form-code"><BarcodeView format={format} number={draft.number} label={text.barcodeLabel(barcodeLabel(format) ?? "", draft.title.trim() || draft.issuer.trim())} /></div>
        )}
        <TextField label={text.member} value={draft.member} onValue={(value) => set({ member: value })} maxLength={100} autoComplete="off" spellCheck={false} />
        <TextField label={text.expiry} value={draft.expiry} onValue={(value) => set({ expiry: typeExpiry(value) })} placeholder={text.expiryPlaceholder} hint={text.expiryHint}
          inputMode="numeric" className="mono" maxLength={5} autoComplete="off" />
        <fieldset className="fieldset cf-colors">
          <legend>{text.color}</legend>
          <div className="cw-swatches cf-swatches" role="radiogroup" aria-label={text.color}>
            {swatches.map((swatch, index) => (
              <button key={swatch} type="button" role="radio" className="cw-swatch cf-swatch" aria-checked={swatch === draft.color} tabIndex={swatch === draft.color ? 0 : -1}
                aria-label={cardsText.colorLabel(toHex(swatch))} onClick={() => set({ color: swatch })} onKeyDown={(event) => moveSwatch(event, index)}>
                <span style={{ background: css(swatch) }} aria-hidden="true">{swatch === draft.color && <Check />}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <TextArea label={text.notes} value={draft.notes} onValue={(value) => set({ notes: value })} rows={3} />
        <GroupsField itemTitle={draft.title} start={start.groupIds} value={draft.groupIds} onChange={(groupIds) => set({ groupIds })} />
        <div className="oc-form-actions">
          <Button variant="ghost" onClick={onClose} disabled={busy}>{text.cancel}</Button>
          <Button variant="primary" type="submit" busy={busy}>{entry ? text.saveChanges : text.save}</Button>
        </div>
      </form>
    </div>
  );
}

type SectionProps = {
  list: VaultEntry[];
  waiting: string | null;
  selectedId: string | null;
  flashId: string | null;
  navProps: (nav: string, cardId?: string) => Record<string, unknown>;
  onOpen: (id: string) => void;
  onAdd: () => void;
};

/** The "Other cards" group after the bank cards: a grid of faces and, once every device reads them, the add slot. */
export function OtherCardsSection({ list, waiting, selectedId, flashId, navProps, onOpen, onAdd }: SectionProps) {
  const open = waiting === "";
  return (
    <section className="cw-group oc-group" aria-labelledby="cw-group-other">
      <header className="cw-group-head">
        <h2 id="cw-group-other">{text.groupTitle}</h2>
        <span className="cw-group-count" aria-label={text.groupCount(list.length)}>{list.length}</span>
        <InfoButton topic={text.infoTitle} title={text.infoTitle}>{text.info}</InfoButton>
      </header>
      <ul className="cw-grid">
        {list.map((entry) => (
          <li key={entry.id} className="cw-grid-item" data-row-id={entry.id}>
            <div className="cw-cell">
              <OtherCardFace entry={entry} selected={selectedId === entry.id} flash={flashId === entry.id} label={text.faceLabel(otherCardTitle(entry), lastFour(entry.primaryValue))}
                button={{ ...navProps(`other:${entry.id}`, entry.id), className: "cw-nav", onClick: () => onOpen(entry.id) }} />
            </div>
          </li>
        ))}
        <li className="cw-grid-item">
          {open ? (
            <button type="button" className="cw-slot cw-nav" {...navProps("other:add")} onClick={onAdd}>
              <Plus aria-hidden="true" /><span>{text.addOther}</span>
            </button>
          ) : (
            <div className="cw-slot oc-slot-waiting" aria-live="polite">
              <Plus aria-hidden="true" /><span>{text.addOther}</span>
              {waiting && <span className="oc-waiting">{waiting} <InfoButton topic={text.addOther} title={text.addOther}>{text.waitInfo}</InfoButton></span>}
            </div>
          )}
        </li>
      </ul>
    </section>
  );
}
