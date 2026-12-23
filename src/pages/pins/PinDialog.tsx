import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Copy, Ellipsis, Eye, EyeOff, Fingerprint, Pencil } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { CountdownRing } from "../../components/Display";
import { Dialog } from "../../components/Dialog";
import { PasswordField } from "../../components/Field";
import { Menu, type MenuItem } from "../../components/Menu";
import { useHelloAvailable } from "../../app/hooks";
import { usePreferences } from "../../app/settings";
import { useToast } from "../../app/toast";
import type { VaultEntry } from "../../lib/api";
import { humanError } from "../../lib/errors";
import { cx } from "../../lib/format";
import { PIN_LIMITS, momentNow, pinLabel, shownSecondsLeft, type Moment, type PinItem } from "../../lib/pins";
import { onPinsHidden, pinsApi, type PinAccess } from "../../lib/pinsApi";
import { pinsText as text } from "../../text/pins";
import { WalletFace } from "../cards/WalletFace";
import { HiddenSlots, ShownSlots, keepOffClipboard } from "./PinSlots";
import { PinCardBack, PinMark, pinMenuItems } from "./PinParts";
import { usePinScreen } from "./usePinScreen";
import "./pins.css";

type Purpose = "show" | "copy";
type Shown = { characters: string[]; at: Moment };
type Note = { text: string; tone?: "error" };

type Props = {
  pin: PinItem;
  linked: VaultEntry | null;
  entries: VaultEntry[];
  /** A Copy button elsewhere opened it: it asks, copies and closes, without showing the PIN. */
  copyFirst: boolean;
  onClose: () => void;
  onEdit: () => void;
  onOpenLinked: () => void;
  onDelete: () => void;
  /** "Lock this PIN" or "Remove lock". */
  lockAction: MenuItem;
  /** The backend locked the vault after five wrong passwords. */
  onLocked: () => void;
};

/**
 * The one place that shows a PIN. It asks at once (Windows Hello, else the master password), shows the PIN
 * for 15 seconds and hides it on Hide, on closing, when the window goes out of sight and on a lock. The PIN
 * is in this component's state only while it is on screen. The backend decides: nothing here can show or
 * copy a PIN without its check (src-tauri/src/pins.rs).
 */
export function PinDialog({ pin, linked, entries, copyFirst, onClose, onEdit, onOpenLinked, onDelete, lockAction, onLocked }: Props) {
  usePinScreen();
  const toast = useToast();
  const { clipboardSeconds } = usePreferences();
  const hello = useHelloAvailable();
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState<"" | "hello" | "password">("");
  const [asking, setAsking] = useState<Purpose>(copyFirst ? "copy" : "show");
  const [form, setForm] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [note, setNote] = useState<Note | null>(null);
  /** The check passed and there was nothing to show or copy. */
  const [empty, setEmpty] = useState(false);
  const [said, setSaid] = useState("");
  const [, setTick] = useState(0);
  // Every hide and every new check makes an answer still on its way stale.
  const token = useRef(0);
  const started = useRef(false);
  const mainButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const isShown = useRef(false);
  isShown.current = shown !== null;

  const conceal = useCallback(() => {
    token.current++;
    // Whatever was asked is void now, also a check whose answer isn't here yet.
    void pinsApi.hide().catch(() => undefined);
    setBusy("");
    setPassword("");
    if (!isShown.current) return;
    setShown(null);
    setNote(null);
    setSaid(text.announceHidden);
  }, []);

  const openForm = useCallback((purpose: Purpose) => {
    setAsking(purpose);
    setForm(true);
    setNote(null);
    setPasswordError("");
    window.setTimeout(() => passwordInput.current?.focus(), 0);
  }, []);

  const settle = useCallback((answer: PinAccess, byPassword: boolean) => {
    const wrong = (message: string) => { setPasswordError(message); window.setTimeout(() => passwordInput.current?.focus(), 0); };
    switch (answer.status) {
      case "shown":
        setForm(false);
        setNote(null);
        setShown({ characters: [...answer.pin], at: momentNow() });
        setSaid(text.announceShown(PIN_LIMITS.shownSeconds));
        window.setTimeout(() => mainButton.current?.focus(), 0);
        break;
      case "copied":
        setForm(false);
        toast.success(text.copied(answer.seconds));
        if (copyFirst) onClose(); else setNote(null);
        break;
      case "empty":
        setForm(false);
        setEmpty(true);
        setNote({ text: text.emptyPin });
        setSaid(text.emptyPin);
        window.setTimeout(() => mainButton.current?.focus(), 0);
        break;
      case "wrongPassword": wrong(text.wrongPassword(answer.left)); break;
      case "locked": onLocked(); break;
      case "notConfirmed":
        if (answer.canceled || byPassword) {
          setNote(null);
        } else {
          setNote({ text: text.notConfirmed, tone: "error" });
          setSaid(text.notConfirmed);
        }
        if (!byPassword) window.setTimeout(() => mainButton.current?.focus(), 0);
        break;
    }
  }, [copyFirst, onClose, onLocked, toast]);

  const ask = useCallback(async (purpose: Purpose, typed?: string) => {
    const mine = ++token.current;
    setBusy(typed === undefined ? "hello" : "password");
    setNote(null);
    setPasswordError("");
    if (typed === undefined) { setForm(false); setSaid(text.waitingHello); }
    try {
      const answer = purpose === "copy" ? await pinsApi.copy(pin.id, clipboardSeconds, typed) : await pinsApi.reveal(pin.id, typed);
      const stale = mine !== token.current;
      if (answer.status === "shown" && (stale || document.visibilityState === "hidden")) {
        // Closed, hidden or out of sight while it asked: the PIN goes no further, and neither does its grant.
        void pinsApi.hide().catch(() => undefined);
        if (!stale) setBusy("");
        return;
      }
      if (stale) return;
      setBusy("");
      setPassword("");
      settle(answer, typed !== undefined);
    } catch (failure) {
      if (mine !== token.current) return;
      setBusy("");
      setPassword("");
      const message = humanError(failure, purpose === "copy" ? text.couldntCopy : text.couldntShow);
      setNote({ text: message, tone: "error" });
      setSaid(message);
    }
  }, [clipboardSeconds, pin.id, settle]);

  // Opening it is the request: the check starts at once.
  useEffect(() => {
    if (hello === null || started.current) return;
    started.current = true;
    const purpose = copyFirst ? "copy" : "show";
    if (hello) void ask(purpose); else openForm(purpose);
  }, [hello, copyFirst, ask, openForm]);

  // Closing it, or a lock, which takes this component away.
  useEffect(() => () => { token.current++; void pinsApi.hide().catch(() => undefined); }, []);

  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === "hidden") conceal(); };
    document.addEventListener("visibilitychange", onVisibility);
    const off = onPinsHidden(conceal);
    return () => { document.removeEventListener("visibilitychange", onVisibility); off(); };
  }, [conceal]);

  const shownAt = shown?.at ?? null;
  useEffect(() => {
    if (shownAt === null) return;
    const timer = window.setInterval(() => { if (shownSecondsLeft(shownAt, momentNow()) === 0) conceal(); else setTick((value) => value + 1); }, 250);
    // No clock at all, should a tick go missing.
    const end = window.setTimeout(conceal, PIN_LIMITS.shownSeconds * 1000);
    return () => { window.clearInterval(timer); window.clearTimeout(end); };
  }, [shownAt, conceal]);

  /** The PIN on screen: no new check, and it stays as it is. */
  const copyShown = async () => {
    try {
      const answer = await pinsApi.copy(pin.id, clipboardSeconds);
      if (answer.status === "copied") toast.success(text.copied(answer.seconds));
      else if (answer.status === "locked") onLocked();
    } catch (failure) {
      toast.error(failure, text.couldntCopy);
    }
  };

  const request = (purpose: Purpose) => { if (busy) return; setAsking(purpose); if (hello) void ask(purpose); else openForm(purpose); };
  const submitFor = (purpose: Purpose) => {
    if (busy) return;
    setAsking(purpose);
    if (!password) { setPasswordError(text.enterPassword); passwordInput.current?.focus(); return; }
    void ask(purpose, password);
  };
  const submit = (event: FormEvent) => { event.preventDefault(); submitFor(asking); };
  /** Show stays left and Copy right; the green, and Enter, are the one that was asked for. */
  const formButton = (purpose: Purpose) => {
    const wanted = asking === purpose;
    return (
      <Button type={wanted ? "submit" : "button"} variant={wanted ? "primary" : "secondary"} icon={purpose === "copy" ? Copy : Eye} busy={wanted && busy === "password"} disabled={!wanted && busy !== ""}
        // It becomes the submit button as it is pressed: only this press counts, not the form's own too.
        onClick={wanted ? undefined : (event) => { event.preventDefault(); submitFor(purpose); }}>{purpose === "copy" ? text.copy : text.show}</Button>
    );
  };

  const card = linked?.type === "CARD" ? linked : null;
  const secondsLeft = shown ? shownSecondsLeft(shown.at, momentNow()) : 0;
  const name = pin.title.trim() || text.untitled;
  const waiting = busy === "hello";
  /** The other way to confirm. The four dots already say that the PIN is hidden, so it takes that line. */
  const other = !hello ? null
    : form ? <button type="button" className="link-button" disabled={busy !== ""} onClick={() => { setPassword(""); void ask(asking); }}>{text.useHello}</button>
    : <button type="button" className="link-button" onClick={() => openForm(asking)}>{text.useMasterPassword}</button>;
  // The dialog's name already says it when the PIN is named after its item.
  const under = linked && linked.title.trim() && pinLabel(pin.title, linked.title) === name && name !== linked.title.trim() ? linked.title.trim() : undefined;

  const items = pinMenuItems(linked, { edit: onEdit, openLinked: onOpenLinked, remove: () => { moreButton.current?.focus(); conceal(); onDelete(); } }, { ...lockAction, onSelect: () => { moreButton.current?.focus(); lockAction.onSelect(); } });

  return (
    <Dialog open title={name} description={under} className="pin-dialog" onClose={onClose} initialFocus="[data-pin-stage]">
      {/* Beside Close, in the header (pins.css). */}
      <div className="pin-dialog-menu">
        <Menu label={text.more} items={items}
          trigger={(props) => <IconButton {...props} ref={(element) => { props.ref(element); moreButton.current = element; }} label={text.more} icon={Ellipsis} size="sm" />} />
      </div>
      <div className="pin-stage" data-pin-stage tabIndex={-1} onCopy={keepOffClipboard} onCut={keepOffClipboard}>
        {card ? (
          <div className="pin-card">
            <div className={cx("wf-flip", shown && "is-back")}>
              <WalletFace card={card} size="lg" />
              <PinCardBack card={card}>{shown && <ShownSlots characters={shown.characters} onCard />}</PinCardBack>
            </div>
          </div>
        ) : <span className="pin-mark"><PinMark pin={pin} linked={linked} entries={entries} size="lg" /></span>}
        {shown ? !card && <ShownSlots characters={shown.characters} /> : <HiddenSlots />}
      </div>
      <p className={cx("pin-note", note?.tone === "error" && !shown && "is-error")}>
        {shown ? <><CountdownRing seconds={secondsLeft} period={PIN_LIMITS.shownSeconds} /><span>{text.hidesIn(secondsLeft)}</span></>
          : waiting ? <><Fingerprint aria-hidden="true" className="pin-waiting" /><span>{text.waitingHello}</span></>
          : note ? <span>{note.text}</span>
          : other ?? <span>{form ? (asking === "copy" ? text.confirmCopy : text.confirmFirst) : text.hiddenLine}</span>}
      </p>
      {/* A line of its own only when there is something to say above it, so the dialog keeps its height. */}
      {note && !shown && !waiting && !empty && other && <p className="pin-note is-other">{other}</p>}
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
      {form ? (
        <form className="pin-password" onSubmit={submit} noValidate>
          <PasswordField ref={passwordInput} label={text.masterPassword} name="masterPassword" value={password} autoComplete="current-password" error={passwordError || undefined}
            onValue={(value) => { setPassword(value); if (passwordError) setPasswordError(""); }} disabled={busy !== ""} capsLockWarning />
          <div className="pin-actions">{formButton("show")}{formButton("copy")}</div>
        </form>
      ) : (
        <div className={cx("pin-actions", empty && "is-one")}>
          {/* One button that stays in place, so the keyboard keeps its focus through a check. */}
          {empty ? <Button ref={mainButton} variant="primary" icon={Pencil} onClick={onEdit}>{text.edit}</Button>
            : <Button ref={mainButton} variant={shown ? "secondary" : "primary"} icon={shown ? EyeOff : Eye} aria-disabled={waiting || undefined}
              onClick={() => { if (shown) conceal(); else request("show"); }}>{shown ? text.hide : text.show}</Button>}
          {!empty && <Button variant={shown ? "primary" : "secondary"} icon={Copy} aria-disabled={waiting || undefined}
            onClick={() => { if (shown) void copyShown(); else request("copy"); }}>{text.copy}</Button>}
        </div>
      )}
    </Dialog>
  );
}
