import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Delete } from "lucide-react";
import { cx } from "../../lib/format";
import { keypadKey, keypadOrder, withDigit } from "../../lib/lock";
import { lockText as text } from "../../text/lock";
import "./lock.css";

type Props = {
  length: number;
  scramble: boolean;
  /** The whole code, once. This component has forgotten it by then. */
  onCode: (code: string) => void;
  /** A code is being checked: its slots stay full and the keys do nothing. */
  busy: boolean;
  /** The last code was wrong. */
  wrong: boolean;
  /** Under the slots. */
  note?: ReactNode;
  /** The key left of the last digit. */
  corner?: ReactNode;
};

/**
 * The slots and the ten keys. The digits' places come from the system's random source when it opens and stay while
 * someone types; a new `key` from its dialog, after every wrong try, deals them again. The PC's own digit keys work
 * too, and nothing on the screen answers to which one was pressed: no key lights up, sinks or takes the focus.
 */
export function CodePad({ length, scramble, onCode, busy, wrong, note, corner }: Props) {
  const [keys] = useState(() => keypadOrder(scramble));
  const [typed, setTyped] = useState("");
  const [sent, setSent] = useState(false);
  // What is typed, for keys that come faster than the page draws.
  const latest = useRef("");
  const filled = sent ? length : typed.length;

  const press = (key: string) => {
    if (busy || sent) return;
    const next = key === "delete" ? latest.current.slice(0, -1) : withDigit(latest.current, key, length);
    if (next.length < length) { latest.current = next; setTyped(next); return; }
    latest.current = "";
    setTyped("");
    setSent(true);
    onCode(next);
  };
  const pressRef = useRef(press);
  pressRef.current = press;
  const pad = useRef<HTMLDivElement>(null);
  // Dealt again after a wrong try, or back from the password: the focus stays on the keys as a whole.
  useEffect(() => { pad.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = keypadKey(event);
      if (key === null) return;
      event.preventDefault();
      if (!event.repeat || key === "delete") pressRef.current(key);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); latest.current = ""; };
  }, []);

  return (
    <div className="lock-code">
      <div className={cx("lock-slots", wrong && filled === 0 && "is-wrong")} aria-hidden="true">
        {Array.from({ length }, (_, index) => <span key={index} className={cx("lock-slot", index < filled && "is-full", index === filled && "is-next")} />)}
      </div>
      <p className="sr-only" role="status">{text.entered(filled, length)}</p>
      {note && <div className="lock-slot-note">{note}</div>}
      {/* A pressed mouse button never moves the focus, so the PC's own keys go on working. */}
      <div className="lock-keys" role="group" aria-label={text.keypad} aria-busy={busy || undefined} data-lock-keys ref={pad} tabIndex={-1} onMouseDown={(event) => event.preventDefault()}>
        {keys.map((digit, index) => [
          index === 9 && <span key="corner" className="lock-corner">{corner}</span>,
          <button key={digit} type="button" className="lock-key" aria-label={String(digit)} onClick={() => press(String(digit))}><span style={{ "--i": index } as CSSProperties}>{digit}</span></button>,
        ])}
        <span className="lock-corner"><button type="button" className="lock-side" aria-label={text.deleteLast} title={text.deleteLast} onClick={() => press("delete")}><Delete aria-hidden="true" /></button></span>
      </div>
      <p className="lock-hint">{text.typeThem}</p>
    </div>
  );
}
