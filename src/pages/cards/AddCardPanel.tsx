import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { Check, TriangleAlert, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { CardColorPicker } from "../../components/CardColorPicker";
import { Kbd } from "../../components/Display";
import { Checkbox, PasswordField, SelectField, TextArea, TextField } from "../../components/Field";
import { StatusBanner } from "../../components/Status";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type EntryDraft, type VaultEntry } from "../../lib/api";
import { DEFAULT_CARD_COLOR, css, defaultCardColor, toHex, usedColors } from "../../lib/cardColors";
import { detectNetwork, expiryEnd, expiryState, groupDigits, luhnValid, networkWord, parseExpiry, securityCodeLength, typeExpiry } from "../../lib/cardRules";
import { emptyEntry, foldersFor } from "../../lib/entries";
import { cx } from "../../lib/format";
import { strings } from "../../strings";
import { cardsText as text } from "../../text/cards";
import { WalletFace } from "./WalletFace";

/** What "The number changed" carries over from the old card. */
export type AddPrefill = Pick<EntryDraft, "title" | "secondaryValue" | "cardKind" | "color" | "groupIds" | "notes" | "tags">;
/** #34's flag on a new card's code; main's backend ignores it. */
type CardSave = EntryDraft & { securityCodeChanged?: boolean };

/**
 * The Add form's state. The page keeps it, so the form survives the switch between the panel
 * beside the cards and the overlay (a window resize, or 200% text).
 */
export type AddDraft = {
  title: string; number: string; kind: EntryDraft["cardKind"]; typedNetwork: string | null; holder: string; expiry: string; code: string;
  color: number; notes: string; tags: string; groupIds: string[]; favorite: boolean;
  moreColors: boolean; attempted: boolean; acked: string | null;
  /** The starting values, for "has anything been typed". */
  start: { title: string; holder: string; kind: EntryDraft["cardKind"]; color: number; notes: string; tags: string; groupIds: string[] };
};

export function newAddDraft(prefill: AddPrefill | null, otherColors: number[]): AddDraft {
  const start = {
    title: prefill?.title ?? "", holder: prefill?.secondaryValue ?? "", kind: prefill?.cardKind ?? "CREDIT", color: prefill?.color ?? defaultCardColor(otherColors),
    notes: prefill?.notes ?? "", tags: prefill?.tags ?? "", groupIds: [...(prefill?.groupIds ?? [])],
  } satisfies AddDraft["start"];
  return {
    title: start.title, number: "", kind: start.kind, typedNetwork: null, holder: start.holder, expiry: "", code: "", color: start.color,
    notes: start.notes, tags: start.tags, groupIds: start.groupIds, favorite: false, moreColors: false, attempted: false, acked: null, start,
  };
}

export function isAddDirty(draft: AddDraft): boolean {
  const { start } = draft;
  return draft.title !== start.title || draft.number !== "" || draft.typedNetwork !== null || draft.holder !== start.holder || draft.expiry !== ""
    || draft.code !== "" || draft.kind !== start.kind || draft.color !== start.color || draft.notes !== start.notes || draft.tags !== start.tags
    || draft.groupIds.join() !== start.groupIds.join() || draft.favorite;
}

// The mock's quick colors; the least-used suggestion and the user's own colors come first.
const SWATCHES = [0xffe4b028, 0xff00b7cd, 0xff8db355, 0xffd10056, 0xff315b8c, 0xfff2765e, 0xffebede3, 0xff202020];
const MIN_DIGITS = 12;

type Props = {
  draft: AddDraft;
  onDraft: (change: Partial<AddDraft> | ((draft: AddDraft) => Partial<AddDraft>)) => void;
  titleId: string;
  now: number;
  onClose: () => void;
  onSaved: (entry: VaultEntry) => void;
};

/** Add card beside the gallery: a live preview, the network as you type, and checks that warn but never block. */
export function AddCardPanel({ draft, onDraft, titleId, now, onClose, onSaved }: Props) {
  const { entries, groups, upsertEntry, refresh } = useVault();
  const toast = useToast();
  const otherColors = useMemo(() => entries.filter((entry) => entry.type === "CARD").map((entry) => entry.color ?? DEFAULT_CARD_COLOR), [entries]);
  const { title, number, kind, typedNetwork, holder, expiry, code, color, notes, tags, groupIds, favorite, moreColors, attempted, acked } = draft;
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const folders = foldersFor(groups, "CARD");

  const detected = detectNetwork(number);
  const network = typedNetwork ?? detected;
  const codeLength = securityCodeLength(network);
  const parsed = parseExpiry(expiry);
  const month = expiry.length >= 2 ? Number(expiry.slice(0, 2)) : null;
  const errors = {
    title: attempted && !title.trim() ? text.addName : "",
    number: attempted && number.length < MIN_DIGITS ? text.fullNumber : "",
    expiry: month !== null && (month < 1 || month > 12) ? text.monthRange : attempted && expiry !== "" && !parsed?.valid ? text.expiryFormat : "",
  };
  const warnings = [
    number.length >= MIN_DIGITS && !luhnValid(number) ? "number" : "",
    parsed?.valid && expiryEnd(parsed) < now ? "expiry" : "",
  ].filter(Boolean);
  const warningKey = warnings.join();
  const hasErrors = Boolean(errors.title || errors.number || errors.expiry);

  // Ctrl+S saves, as in the editor.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      if ([...document.querySelectorAll("dialog[open]")].some((dialog) => !dialog.contains(form.current))) return;
      event.preventDefault();
      form.current?.requestSubmit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The number shows in its printed groups; the cursor stays after the same digit while typing.
  const numberRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const onNumber = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const next = input.value.replace(/\D/g, "").slice(0, 19);
    caret.current = Math.min(input.value.slice(0, input.selectionStart ?? input.value.length).replace(/\D/g, "").length, next.length);
    onDraft({ number: next });
  };
  useLayoutEffect(() => {
    const input = numberRef.current;
    const wanted = caret.current;
    caret.current = null;
    if (!input || wanted === null || document.activeElement !== input) return;
    let position = 0;
    for (let seen = 0; position < input.value.length && seen < wanted; position++) if (/\d/.test(input.value[position])) seen++;
    input.setSelectionRange(position, position);
  }, [number]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    onDraft({ attempted: true });
    if (!title.trim() || number.length < MIN_DIGITS || errors.expiry || (expiry !== "" && !parsed?.valid)) {
      window.setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
      return;
    }
    // Warnings never block: the first Save names them, the second keeps the card as typed.
    if (warnings.length && acked !== warningKey) { onDraft({ acked: warningKey }); return; }
    setBusy(true);
    try {
      const draft: CardSave = {
        ...emptyEntry("CARD"), title: title.trim(), primaryValue: number, secondaryValue: holder, tertiaryValue: expiry,
        fourthValue: code, cardKind: kind, network: network.trim(), color, notes, tags, groupIds, favorite,
      };
      if (code) draft.securityCodeChanged = true;
      const saved = await api.saveEntry(draft);
      upsertEntry(saved);
      toast.success(text.cardSaved);
      onSaved(saved);
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntSave);
      setBusy(false);
    }
  };

  // A steady row of quick colors; a color picked under More colors joins the front of it.
  const quick = useMemo(() => [...new Set([draft.start.color, ...usedColors(otherColors, 3), ...SWATCHES])].slice(0, 10), [draft.start.color, otherColors]);
  const swatches = quick.includes(color) ? quick : [color, ...quick.slice(0, 9)];
  const moveSwatch = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    onDraft({ color: swatches[(index + step + swatches.length) % swatches.length] });
    const group = event.currentTarget.parentElement;
    window.setTimeout(() => group?.querySelector<HTMLButtonElement>("[aria-checked=true]")?.focus(), 0);
  };

  const warn = (message: string) => <span className="cw-warn"><TriangleAlert aria-hidden="true" />{message}</span>;
  const preview = { title: title.trim() || text.newCard, primaryValue: number, secondaryValue: holder, tertiaryValue: expiry, network, cardKind: kind, favorite, color };
  const expiryNote = parsed?.valid && expiryEnd(parsed) < now ? warn(text.pastWarning) : parsed?.valid && expiryState(expiry, now) === "month" ? text.thisMonthHint : undefined;

  return (
    <div className="cw-panel-inner cw-add">
      <header className="cw-head">
        <div className="cw-head-title">
          <h2 id={titleId} tabIndex={-1}>{text.addHeading}</h2>
          <p>{text.addSubtitle}</p>
        </div>
        <div className="cw-head-tools">
          <IconButton label={text.closeWithoutSaving} icon={X} onClick={onClose} />
        </div>
      </header>
      <div className="cw-face"><WalletFace card={preview} size="lg" label={text.previewLabel} /></div>

      <form ref={form} className="form-stack" onSubmit={(event) => void save(event)} noValidate>
        {attempted && hasErrors && <StatusBanner kind="error">{text.checkFields}</StatusBanner>}
        {!hasErrors && warnings.length > 0 && acked === warningKey && (
          <StatusBanner kind="warning" title={text.detailsLookOff(warnings.length)}>{text.fixOrSave(warnings.length)}</StatusBanner>
        )}
        <TextField label={text.cardName} value={title} onValue={(value) => onDraft({ title: value })} error={errors.title || undefined} placeholder={text.cardNamePlaceholder} autoComplete="off" maxLength={300} required />
        <TextField ref={numberRef} label={text.cardNumber} value={groupDigits(number, detected === "American Express")} onChange={onNumber} inputMode="numeric" autoComplete="off" className="mono" required
          error={errors.number || undefined} hint={number.length >= MIN_DIGITS && !luhnValid(number) ? warn(text.luhnWarning) : undefined}
          trailing={<span className="cw-detect" aria-live="polite">
            {detected ? <span className="tag cw-net-tag"><span className="cw-net-swatch" style={{ background: css(color) }} aria-hidden="true" />{text.networkDetected(networkWord(detected))}</span>
              : number.length >= 2 ? <span className="field-hint">{text.networkAfterDigits}</span> : null}
          </span>} />
        <div className="field-row">
          <SelectField label={text.type} value={kind} onValue={(value) => onDraft({ kind: value as EntryDraft["cardKind"] })} options={[{ value: "CREDIT", label: text.credit }, { value: "DEBIT", label: text.debit }]} />
          <TextField label={text.network} value={network} onValue={(value) => onDraft({ typedNetwork: value.trim() ? value : null })} placeholder={text.networkPlaceholder} autoComplete="off"
            hint={typedNetwork !== null ? text.networkTyped : detected ? text.networkFilled : undefined} />
        </div>
        <TextField label={text.nameOnCard} value={holder} onValue={(value) => onDraft({ holder: value })} autoComplete="off" />
        <div className="field-row">
          <TextField label={text.expiry} value={expiry} onValue={(value) => onDraft({ expiry: typeExpiry(value) })} placeholder="MM/YY" inputMode="numeric" autoComplete="off" className="mono"
            error={errors.expiry || undefined} hint={expiryNote} />
          <PasswordField label={text.securityCode} value={code} onValue={(value) => onDraft({ code: value.replace(/\D/g, "").slice(0, 4) })} inputMode="numeric" autoComplete="off" maxLength={4}
            hint={code && code.length !== codeLength ? warn(text.codeLengthWarning(networkWord(network), codeLength)) : codeLength === 4 ? text.codeHint4 : text.codeHint3} />
        </div>
        <fieldset className="fieldset">
          <legend>{text.cardColor}</legend>
          <div className="cw-swatches" role="radiogroup" aria-label={text.cardColor}>
            {swatches.map((swatch, index) => (
              <button key={swatch} type="button" role="radio" className="cw-swatch" style={{ background: css(swatch) }} aria-checked={swatch === color} tabIndex={swatch === color ? 0 : -1}
                aria-label={text.colorLabel(toHex(swatch))} onClick={() => onDraft({ color: swatch })} onKeyDown={(event) => moveSwatch(event, index)} />
            ))}
          </div>
          <button type="button" className="link-button cw-more-colors" aria-expanded={moreColors} onClick={() => onDraft({ moreColors: !moreColors })}>{moreColors ? text.fewerColors : text.moreColors}</button>
          {moreColors && <CardColorPicker value={color} onChange={(value) => onDraft({ color: value })} used={usedColors(otherColors)} title={title} lastDigits={number.slice(-4)} />}
        </fieldset>
        <details className="advanced">
          <summary>{text.notesTagsFolders}</summary>
          <div className="form-stack">
            <TextArea label={strings.notes} value={notes} onValue={(value) => onDraft({ notes: value })} rows={3} />
            <TextField label={strings.tags} value={tags} onValue={(value) => onDraft({ tags: value })} placeholder={strings.workTravel} hint={strings.separateWithCommas} />
            {folders.length > 0 && (
              <fieldset className="fieldset">
                <legend>{strings.folders}</legend>
                <div className="check-grid">
                  {folders.map((folder) => <Checkbox key={folder.id} label={folder.name} checked={groupIds.includes(folder.id)}
                    onChange={(checked) => onDraft((current) => ({ groupIds: checked ? [...current.groupIds, folder.id] : current.groupIds.filter((id) => id !== folder.id) }))} />)}
                </div>
              </fieldset>
            )}
            <Checkbox label={strings.favorite} checked={favorite} onChange={(value) => onDraft({ favorite: value })} />
          </div>
        </details>
        <div className={cx("form-actions", "cw-add-actions")}>
          <span className="push-start cw-save-keys"><Kbd>Ctrl</Kbd><Kbd>S</Kbd> {text.savesWith}</span>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{text.cancel}</Button>
          <Button variant="primary" type="submit" icon={Check} busy={busy}>{text.saveCard}</Button>
        </div>
      </form>
    </div>
  );
}
