import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Check, ChevronRight, Eye, EyeOff, Link2, Unlink, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { TextField } from "../../components/Field";
import { useConfirm } from "../../app/confirm";
import { useToast } from "../../app/toast";
import type { VaultEntry } from "../../lib/api";
import { cardLast4, cx } from "../../lib/format";
import { fold, tokenize } from "../../lib/text";
import { PIN_LIMITS, linkedItem, nameTooLong, normalizePin, startingName, typePin, type PinItem } from "../../lib/pins";
import { onPinsHidden, pinsApi } from "../../lib/pinsApi";
import { pinsText as text } from "../../text/pins";
import { LinkedMark } from "./PinParts";
import { TypedSlots, keepOffClipboard } from "./PinSlots";
import { usePinScreen } from "./usePinScreen";
import "./pins.css";

/** How long a character just typed shows before it turns into a dot. */
const PEEK_MS = 700;
/** More logins than this and the picker asks to search. */
const MOST_LINKS = 80;

type Props = {
  /** The PIN to change; none adds one. */
  pin: PinItem | null;
  /** The card or login that "Add PIN" was pressed on. */
  linkedId: string;
  entries: VaultEntry[];
  onClose: () => void;
  onSaved: (pin: PinItem) => void;
  /** A locked PIN whose code has to be entered again: nothing of the editor shows, and what was typed stays. */
  concealed?: boolean;
};

/** Adds or changes a PIN. A saved PIN is never loaded here; what is typed lives in this component only. */
export function PinEditor({ pin, linkedId, entries, onClose, onSaved, concealed = false }: Props) {
  usePinScreen();
  const confirm = useConfirm();
  const toast = useToast();
  const first = useRef({ title: pin?.title ?? startingName(entries.find((entry) => entry.id === linkedId)?.title ?? ""), linkedId: pin?.linkedId ?? linkedId });
  const [title, setTitle] = useState(first.current.title);
  const [link, setLink] = useState(first.current.linkedId);
  const [typed, setTyped] = useState("");
  const [shown, setShown] = useState(false);
  const [peek, setPeek] = useState<number | null>(null);
  const [allSelected, setAllSelected] = useState(false);
  const [nameError, setNameError] = useState("");
  const [pinError, setPinError] = useState("");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const pinInput = useRef<HTMLInputElement>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  /** The name this editor wrote itself: another link may replace it, a name someone typed stays. */
  const ownName = useRef(pin ? "" : first.current.title);

  const linked = linkedItem({ linkedId: link }, entries);

  useEffect(() => {
    if (peek === null) return;
    const timer = window.setTimeout(() => setPeek(null), PEEK_MS);
    return () => window.clearTimeout(timer);
  }, [peek, typed]);

  // Out of sight, or a lock: what was typed is dots again when the window comes back.
  useEffect(() => {
    const cover = () => { setShown(false); setPeek(null); };
    const onVisibility = () => { if (document.visibilityState === "hidden") cover(); };
    document.addEventListener("visibilitychange", onVisibility);
    const off = onPinsHidden(cover);
    return () => { document.removeEventListener("visibilitychange", onVisibility); off(); };
  }, []);

  const type = (next: string) => {
    const { value, problem } = typePin(typed, next);
    setPinError(problem ? text.problem[problem] : "");
    setAllSelected(false);
    if (value === typed) return;
    setPeek(value.length === typed.length + 1 && value.startsWith(typed) ? value.length - 1 : null);
    setTyped(value);
  };

  // The field over the slots draws no caret, so typing always goes on at the end, unless all of it is selected.
  const keepCaretAtEnd = () => {
    const input = pinInput.current;
    if (!input) return;
    const { selectionStart: start, selectionEnd: end, value } = input;
    const whole = value.length > 0 && start === 0 && end === value.length;
    setAllSelected(whole);
    if (!whole && (start !== value.length || end !== value.length)) input.setSelectionRange(value.length, value.length);
  };

  const choose = (id: string) => {
    setPicking(false);
    setLink(id);
    const item = entries.find((entry) => entry.id === id);
    if (item && (!title.trim() || title === ownName.current)) {
      ownName.current = startingName(item.title);
      setTitle(ownName.current);
      setNameError("");
    }
    window.setTimeout(() => linkButton.current?.focus(), 0);
  };

  const close = async () => {
    if (busy) return;
    const changed = typed !== "" || title !== first.current.title || link !== first.current.linkedId;
    if (changed && !(await confirm({ title: text.discardTitle, message: text.discardMessage, confirmLabel: text.discard, cancelLabel: text.keepEditing, danger: true }))) return;
    onClose();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // A longer name from another device may stay as it is.
    const nameProblem = !title.trim() ? text.enterName : title !== first.current.title && nameTooLong(title) ? text.nameLong : "";
    const result = normalizePin(typed);
    const keepsSaved = pin !== null && typed === "";
    const pinProblem = !keepsSaved && result.pin === null ? text.problem[result.reason] : "";
    setNameError(nameProblem);
    setPinError(pinProblem);
    if (nameProblem) { nameInput.current?.focus(); return; }
    if (pinProblem) { pinInput.current?.focus(); return; }
    setBusy(true);
    try {
      const saved = await pinsApi.save({ id: pin?.id, title: title.trim(), linkedId: link, pin: keepsSaved || result.pin === null ? undefined : result.pin });
      setTyped("");
      toast.success(text.saved);
      onSaved(saved);
    } catch (failure) {
      setBusy(false);
      toast.error(failure, text.couldntSave);
    }
  };

  const keepsSaved = pin !== null && typed === "";
  return (
    <>
      <Dialog open={!concealed} title={pin ? text.edit : text.add} className="pin-dialog" onClose={() => void close()} locked={busy} initialFocus={first.current.title ? "[data-pin-input]" : undefined}
        footer={<>
          <Button variant="ghost" onClick={() => void close()} disabled={busy}>{text.cancel}</Button>
          <Button variant="primary" type="submit" form="pin-editor" icon={Check} busy={busy}>{text.save}</Button>
        </>}>
        <form id="pin-editor" className="pin-editor" onSubmit={(event) => void save(event)} noValidate autoComplete="off">
          <TextField ref={nameInput} label={text.name} value={title} placeholder={text.namePlaceholder} autoComplete="off" spellCheck={false} error={nameError || undefined} disabled={busy}
            onValue={(value) => { setTitle(value); if (nameError) setNameError(""); }} />
          <div className="pin-entry">
            <div className="pin-entry-label">
              <label htmlFor="pin-value">{text.pin}</label>
              {typed !== "" && <IconButton label={shown ? text.hideTyped : text.showTyped} icon={shown ? EyeOff : Eye} size="sm" aria-pressed={shown} onClick={() => { setShown((value) => !value); pinInput.current?.focus(); }} />}
            </div>
            <div className={cx("pin-entry-slots", pinError && "has-error")}>
              <input ref={pinInput} id="pin-value" data-pin-input className="pin-input" type={shown ? "text" : "password"} value={typed} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} disabled={busy}
                aria-invalid={pinError ? true : undefined} aria-describedby="pin-value-note"
                onCopy={keepOffClipboard} onCut={keepOffClipboard} onDragStart={keepOffClipboard}
                onChange={(event) => type(event.target.value)} onSelect={keepCaretAtEnd} onBlur={() => { setAllSelected(false); setPeek(null); }} />
              <TypedSlots value={typed} shown={shown} peek={peek} saved={keepsSaved} selected={allSelected} />
            </div>
            <p id="pin-value-note" className={cx("pin-entry-note", pinError && "is-error")} role={pinError ? "alert" : undefined}>{pinError || (keepsSaved ? text.savedHint : text.pinHint)}</p>
          </div>
          <div className="card pin-link">
            <button ref={linkButton} type="button" className="pin-link-main" onClick={() => setPicking(true)} disabled={busy}>
              {linked ? <LinkedMark entry={linked} entries={entries} /> : <span className="pin-link-icon" aria-hidden="true"><Link2 /></span>}
              <span className="pin-link-text">
                {linked ? <><span className="pin-link-caption">{text.linkedTo}</span><span className="truncate">{linked.title || text.untitledItem}</span></> : <span>{text.link}</span>}
              </span>
              {!linked && <ChevronRight aria-hidden="true" className="row-chevron" />}
            </button>
            {linked && <IconButton label={text.unlink} icon={X} onClick={() => choose("")} disabled={busy} />}
          </div>
        </form>
      </Dialog>
      {picking && !concealed && <LinkPicker entries={entries} value={linked?.id ?? ""} onChoose={choose} onClose={() => setPicking(false)} />}
    </>
  );
}

const byTitle = (a: VaultEntry, b: VaultEntry) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });

/** One card or login, or none. Finds by title, username and a card's last four. */
function LinkPicker({ entries, value, onChoose, onClose }: { entries: VaultEntry[]; value: string; onChoose: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const { cards, logins } = useMemo(() => {
    const words = tokenize(query);
    const matches = (entry: VaultEntry) => {
      const found = fold(`${entry.title} ${entry.type === "CARD" ? cardLast4(entry.primaryValue) : entry.primaryValue}`);
      return words.every((word) => found.includes(word));
    };
    const of = (type: string) => entries.filter((entry) => entry.type === type && matches(entry)).sort(byTitle);
    return { cards: of("CARD"), logins: of("PASSWORD") };
  }, [entries, query]);

  // Down from the search field goes into the list, and the arrows move along it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = Array.from(list.current?.querySelectorAll<HTMLElement>("[role=radio]") ?? []);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    if (at === 0 && event.key === "ArrowUp") { event.currentTarget.querySelector("input")?.focus(); return; }
    rows[event.key === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1)]?.focus();
  };

  const row = (entry: VaultEntry) => {
    const last4 = entry.type === "CARD" ? cardLast4(entry.primaryValue) : "";
    const hint = entry.type === "CARD" ? text.cardHint(entry.cardKind === "DEBIT", last4) : entry.primaryValue.trim();
    return (
      <button key={entry.id} type="button" role="radio" aria-checked={value === entry.id} className="pin-pick" onClick={() => onChoose(entry.id)}>
        <LinkedMark entry={entry} entries={entries} />
        <span className="pin-link-text"><strong className="truncate">{entry.title || text.untitledItem}</strong>{hint && <span className="pin-link-caption truncate">{hint}</span>}</span>
        {value === entry.id && <Check aria-hidden="true" className="pin-pick-check" />}
      </button>
    );
  };

  return (
    <Dialog open title={text.link} className="pin-dialog pin-picker" onClose={onClose}>
      <div className="pin-picker-body" onKeyDown={onKeyDown}>
        <TextField label={text.linkSearch} value={query} onValue={setQuery} autoComplete="off" spellCheck={false} fieldClassName="pin-picker-search" />
        <div ref={list} className="pin-picker-list" role="radiogroup" aria-label={text.link}>
          {!query.trim() && (
            <div className="card">
              <button type="button" role="radio" aria-checked={value === ""} className="pin-pick" onClick={() => onChoose("")}>
                <span className="pin-link-icon" aria-hidden="true"><Unlink /></span>
                <span className="pin-link-text"><strong>{text.notLinked}</strong><span className="pin-link-caption">{text.notLinkedHint}</span></span>
                {value === "" && <Check aria-hidden="true" className="pin-pick-check" />}
              </button>
            </div>
          )}
          {cards.length > 0 && <><h3 className="group-caption">{text.cards}</h3><div className="card">{cards.map(row)}</div></>}
          {logins.length > 0 && <><h3 className="group-caption">{text.logins}</h3><div className="card">{logins.slice(0, MOST_LINKS).map(row)}</div></>}
          {logins.length > MOST_LINKS && <p className="pin-picker-more">{text.linkMore(MOST_LINKS, logins.length)}</p>}
          {query.trim() !== "" && cards.length + logins.length === 0 && <p className="pin-picker-more">{text.linkNone}</p>}
        </div>
      </div>
    </Dialog>
  );
}
