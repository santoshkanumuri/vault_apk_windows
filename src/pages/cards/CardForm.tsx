import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { Check, ChevronRight, TriangleAlert } from "lucide-react";
import { Button } from "../../components/Button";
import { CardColorPicker } from "../../components/CardColorPicker";
import { Kbd } from "../../components/Display";
import { Checkbox, PasswordField, Segmented, TextArea, TextField } from "../../components/Field";
import { StatusBanner } from "../../components/Status";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { DEFAULT_CARD_COLOR, css, toHex, usedColors } from "../../lib/cardColors";
import { networkMark } from "../../lib/cardFace";
import { checkCard, draftNetwork, hasProblems, networkFieldOpen, suggestedName, typeCode, type CardDraft } from "../../lib/cardForm";
import { detectNetwork, expiryEnd, expiryState, groupDigits, networkKey, networkWord, parseExpiry, securityCodeLength, typeExpiry } from "../../lib/cardRules";
import { foldersFor } from "../../lib/entries";
import { cx } from "../../lib/format";
import { strings } from "../../strings";
import { cardCodeText } from "../../text/card-code";
import { cardFormText as f } from "../../text/card-form";
import { cardsText as text } from "../../text/cards";
import { useCardSecurityCode } from "../items/CardSecurityCode";
import { WalletBack, WalletFace } from "./WalletFace";
import "./cards.css";
import "./card-form.css";

export type DraftChange = Partial<CardDraft> | ((draft: CardDraft) => Partial<CardDraft>);

type Props = {
  draft: CardDraft;
  onDraft: (change: DraftChange) => void;
  /** panel: beside the cards, one column. page: the full editor, with the preview beside the form. */
  layout: "panel" | "page";
  now: number;
  /** Saves the card with this title. Throws to show "Couldn't save". */
  persist: (title: string) => Promise<void>;
  onCancel: () => void;
  previewLabel: string;
  autoFocusNumber?: boolean;
};

// The quick colors after the user's own; the least-used suggestion comes first.
const SWATCHES = [0xffe4b028, 0xff00b7cd, 0xff8db355, 0xffd10056, 0xff315b8c, 0xfff2765e, 0xffebede3, 0xff202020];
const ERROR_TEXT = { empty: text.fullNumber, short: text.fullNumber, month: text.monthRange, format: text.expiryFormat } as const;

/** A network's mark on a small white plate, as printed on a card; its word for a network without a mark. */
function MarkPlate({ network }: { network: string }) {
  const mark = networkMark(network, false);
  if (mark) return <span className="cf-plate" aria-hidden="true"><svg viewBox={mark.viewBox} focusable="false" dangerouslySetInnerHTML={{ __html: mark.body }} /></span>;
  const word = networkWord(network);
  return word ? <span className="cf-plate is-word" aria-hidden="true">{word}</span> : null;
}

/**
 * Add or edit a card: the preview first, then the card's own details in the order they're printed, then its name
 * and look, then the rest. Problems are named beside the field; a typo-looking number or a past date only asks
 * for a second Save. The security code stays dots in the preview, which turns over while the code is typed.
 */
export function CardForm({ draft, onDraft, layout, now, persist, onCancel, previewLabel, autoFocusNumber }: Props) {
  const { entries, groups } = useVault();
  const toast = useToast();
  const access = useCardSecurityCode();
  const ids = useId();
  const form = useRef<HTMLFormElement>(null);
  const numberRef = useRef<HTMLInputElement>(null);
  const networkRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [codeFocused, setCodeFocused] = useState(false);
  const [revealing, setRevealing] = useState(false);

  const otherColors = useMemo(() => entries.filter((entry) => entry.type === "CARD" && entry.id !== draft.id).map((entry) => entry.color ?? DEFAULT_CARD_COLOR), [entries, draft.id]);
  const folders = foldersFor(groups, "CARD");
  const detected = detectNetwork(draft.number);
  const network = draftNetwork(draft);
  const word = networkWord(network);
  const amex = networkKey(network) === "amex";
  const codeLength = securityCodeLength(network);
  const checks = checkCard(draft, now);
  const problems = hasProblems(checks);
  const warningKey = checks.warnings.join();
  const suggestion = suggestedName(network, draft.number, { withNetwork: f.nameWithNetwork, plain: f.nameWithoutNetwork });
  const keepingCode = draft.hasSavedCode && !draft.codeChanged;
  const parsed = parseExpiry(draft.expiry);
  const showNetworkField = networkFieldOpen(draft);

  // Ctrl+S saves, as in every editor; not while a dialog above the form is open.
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
  }, [draft.number]);

  // "Change" opens the Network field and moves there.
  const openNetwork = () => {
    onDraft({ changingNetwork: true });
    window.setTimeout(() => networkRef.current?.focus(), 0);
  };

  const showSavedCode = async () => {
    if (!draft.id) return;
    setRevealing(true);
    const code = await access.reveal(draft.id);
    setRevealing(false);
    if (code !== null) onDraft({ code, codeShown: true, codeChanged: true });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const final = checkCard({ ...draft, attempted: true }, now);
    onDraft({ attempted: true });
    if (hasProblems(final)) {
      window.setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
      return;
    }
    // Warnings never block: the first Save names them, the second keeps the card as typed.
    const key = final.warnings.join();
    if (final.warnings.length && draft.acked !== key) { onDraft({ acked: key }); return; }
    setBusy(true);
    try {
      await persist(draft.title.trim() || suggestion || text.untitled);
    } catch (failure) {
      toast.error(failure, text.couldntSave);
      setBusy(false);
    }
  };

  // A steady row of quick colors; a color picked under More colors joins the front of it.
  const quick = useMemo(() => [...new Set([draft.start.color, ...usedColors(otherColors, 3), ...SWATCHES])].slice(0, 10), [draft.start.color, otherColors]);
  const swatches = quick.includes(draft.color) ? quick : [draft.color, ...quick.slice(0, 9)];
  const moveSwatch = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    onDraft({ color: swatches[(index + step + swatches.length) % swatches.length] });
    const group = event.currentTarget.parentElement;
    window.setTimeout(() => group?.querySelector<HTMLButtonElement>("[aria-checked=true]")?.focus(), 0);
  };

  const warn = (message: string) => <span className="cw-warn"><TriangleAlert aria-hidden="true" />{message}</span>;
  const numberError = checks.number ? ERROR_TEXT[checks.number] : "";
  const numberNote = numberError || (checks.warnings.includes("number") ? warn(text.luhnWarning) : f.numberHint);
  const expiryNote = checks.warnings.includes("expiry") ? warn(text.pastWarning)
    : parsed?.valid && expiryState(draft.expiry, now) === "month" ? text.thisMonthHint : f.expiryHint;
  const codeNote = draft.code && draft.code.length !== codeLength ? warn(text.codeLengthWarning(word, codeLength))
    : keepingCode ? cardCodeText.savedHint : codeLength === 4 ? f.codeWhere4 : f.codeWhere3;

  // The preview: dots only, never the code.
  const codeDots = <span className="cf-code-dots">{"•".repeat(draft.code ? draft.code.length : codeLength)}</span>;
  const face = {
    title: draft.title.trim() || networkWord(network) || text.newCard, primaryValue: draft.number, secondaryValue: draft.holder, tertiaryValue: draft.expiry,
    network, cardKind: draft.kind, favorite: draft.favorite, color: draft.color,
  };
  const preview = (
    <div className="cf-preview">
      <div className="cw-face cf-face">
        <div className={cx("wf-flip", codeFocused && !amex && "is-back")}>
          <WalletFace card={face} size="lg" label={previewLabel} frontCode={amex ? codeDots : undefined} frontCodeActive={amex && codeFocused} />
          {!amex && <WalletBack card={face} code={codeDots} />}
        </div>
      </div>
      <p className="cf-face-note" aria-hidden="true">{codeFocused ? (amex ? f.codeWhereFront : f.codeWhereBack) : " "}</p>
    </div>
  );

  const numberId = `${ids}-number`;
  const typeLabelId = `${ids}-type`;
  return (
    <div className={cx("cf", `cf-${layout}`)}>
      {preview}
      <form ref={form} className="cf-form" onSubmit={(event) => void save(event)} noValidate>
        {draft.attempted && problems && <StatusBanner kind="error">{text.checkFields}</StatusBanner>}
        {!problems && checks.warnings.length > 0 && draft.acked === warningKey && (
          <StatusBanner kind="warning" title={text.detailsLookOff(checks.warnings.length)}>{text.fixOrSave(checks.warnings.length)}</StatusBanner>
        )}

        <fieldset className="cf-section">
          <legend className="cf-section-title">{f.detailsSection}</legend>
          <div className={cx("field", numberError && "has-error")}>
            <div className="field-label-row"><label htmlFor={numberId}>{text.cardNumber}</label></div>
            <div className="cf-number">
              <input ref={numberRef} id={numberId} className="input mono" value={groupDigits(draft.number, networkKey(detected) === "amex")} onChange={onNumber}
                inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={23} autoFocus={autoFocusNumber} placeholder="0000 0000 0000 0000"
                aria-invalid={numberError ? true : undefined} aria-describedby={`${numberId}-note`} />
              <span className={cx("cf-number-mark", detected && "is-on")}>{detected && <MarkPlate network={detected} />}</span>
            </div>
            <p className={numberError ? "field-error" : "field-hint"} id={`${numberId}-note`}>{numberNote}</p>
            <span className="sr-only" aria-live="polite">{detected ? f.networkFound(networkWord(detected)) : ""}</span>
          </div>
          <div className="field-row cf-expiry-row">
            <TextField label={text.expiry} value={draft.expiry} onValue={(value) => onDraft({ expiry: typeExpiry(value) })} placeholder={f.expiryPlaceholder}
              inputMode="numeric" autoComplete="off" className="mono" maxLength={5} error={checks.expiry ? ERROR_TEXT[checks.expiry] : undefined} hint={expiryNote} />
            <PasswordField label={text.securityCode} value={keepingCode ? "" : draft.code} onValue={(value) => onDraft(typeCode(draft, value))}
              placeholder={"•".repeat(codeLength)} inputMode="numeric" autoComplete="off" maxLength={4} className="mono" hint={codeNote}
              onFocus={() => setCodeFocused(true)} onBlur={() => setCodeFocused(false)}
              trailing={keepingCode && draft.id ? <button type="button" className="link-button" disabled={revealing} onClick={() => void showSavedCode()}>{cardCodeText.showSaved}</button> : undefined} />
          </div>
          <TextField label={text.nameOnCard} value={draft.holder} onValue={(value) => onDraft({ holder: value })} autoComplete="off" spellCheck={false} autoCapitalize="words" maxLength={100} />
        </fieldset>

        <fieldset className="cf-section">
          <legend className="cf-section-title">{f.lookSection}</legend>
          <TextField label={text.cardName} value={draft.title} onValue={(value) => onDraft({ title: value })} placeholder={suggestion ?? text.cardNamePlaceholder}
            hint={suggestion ? f.cardNameHint(suggestion) : f.cardNameHintPlain} autoComplete="off" maxLength={300} />
          <div className="field">
            <div className="field-label-row"><span className="cf-label" id={typeLabelId}>{text.type}</span></div>
            <Segmented label={text.type} value={draft.kind} onChange={(kind) => onDraft({ kind })} options={[{ value: "CREDIT", label: text.credit }, { value: "DEBIT", label: text.debit }]} />
          </div>
          {showNetworkField ? (
            <TextField ref={networkRef} label={text.network} value={network} onValue={(value) => onDraft({ typedNetwork: value.trim() ? value : null })}
              placeholder={text.networkPlaceholder} autoComplete="off" maxLength={40}
              hint={draft.typedNetwork !== null ? text.networkTyped : detected ? text.networkFilled : f.networkNone}
              trailing={draft.typedNetwork !== null && detected ? (
                <button type="button" className="link-button" onClick={() => onDraft({ typedNetwork: null, changingNetwork: false })}>{f.useDetected(networkWord(detected))}</button>
              ) : undefined} />
          ) : (
            <div className="field">
              <div className="field-label-row"><span className="cf-label">{text.network}</span></div>
              <div className="cf-network">
                {word ? <>
                  <MarkPlate network={network} />
                  <span className="cf-network-text"><strong>{word}</strong><span>{f.networkFromNumber}</span></span>
                </> : <span className="cf-network-text"><span>{text.networkAfterDigits}</span></span>}
                <button type="button" className="link-button" aria-label={word ? f.changeNetworkLabel(word) : f.typeNetworkLabel} onClick={openNetwork}>{word ? f.changeNetwork : f.typeNetwork}</button>
              </div>
            </div>
          )}
          <fieldset className="fieldset cf-colors">
            <legend>{text.cardColor}</legend>
            <div className="cw-swatches cf-swatches" role="radiogroup" aria-label={text.cardColor}>
              {swatches.map((swatch, index) => (
                <button key={swatch} type="button" role="radio" className="cw-swatch cf-swatch" aria-checked={swatch === draft.color} tabIndex={swatch === draft.color ? 0 : -1}
                  aria-label={text.colorLabel(toHex(swatch))} onClick={() => onDraft({ color: swatch })} onKeyDown={(event) => moveSwatch(event, index)}>
                  <span style={{ background: css(swatch) }} aria-hidden="true">{swatch === draft.color && <Check />}</span>
                </button>
              ))}
            </div>
            <button type="button" className="link-button cw-more-colors" aria-expanded={draft.moreColors} onClick={() => onDraft({ moreColors: !draft.moreColors })}>{draft.moreColors ? text.fewerColors : text.moreColors}</button>
            {draft.moreColors && <CardColorPicker value={draft.color} onChange={(value) => onDraft({ color: value })} used={usedColors(otherColors)} title={face.title} lastDigits={draft.number.slice(-4)} />}
          </fieldset>
        </fieldset>

        <details className="cf-more" open={draft.moreOpen} onToggle={(event) => { const open = event.currentTarget.open; if (open !== draft.moreOpen) onDraft({ moreOpen: open }); }}>
          <summary>
            <ChevronRight className="cf-more-chevron" aria-hidden="true" />
            <span className="cf-more-text"><strong>{f.moreDetails}</strong><span>{f.moreDetailsHint}</span></span>
          </summary>
          <div className="cf-more-body">
            <TextArea label={strings.notes} value={draft.notes} onValue={(value) => onDraft({ notes: value })} rows={3} />
            <TextField label={strings.tags} value={draft.tags} onValue={(value) => onDraft({ tags: value })} placeholder={strings.workTravel} hint={strings.separateWithCommas} />
            {folders.length > 0 && (
              <fieldset className="fieldset">
                <legend>{strings.folders}</legend>
                <div className="check-grid">
                  {folders.map((folder) => <Checkbox key={folder.id} label={folder.name} checked={draft.groupIds.includes(folder.id)}
                    onChange={(checked) => onDraft((current) => ({ groupIds: checked ? [...current.groupIds, folder.id] : current.groupIds.filter((id) => id !== folder.id) }))} />)}
                </div>
              </fieldset>
            )}
            <Checkbox label={strings.favorite} checked={draft.favorite} onChange={(value) => onDraft({ favorite: value })} />
          </div>
        </details>

        <div className="form-actions cf-actions">
          <span className="push-start cw-save-keys"><Kbd>Ctrl</Kbd><Kbd>S</Kbd> {text.savesWith}</span>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>{text.cancel}</Button>
          <Button variant="primary" type="submit" icon={Check} busy={busy}>{draft.id ? f.saveChanges : text.saveCard}</Button>
        </div>
      </form>
    </div>
  );
}
