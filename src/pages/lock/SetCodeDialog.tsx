import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Dialog } from "../../components/Dialog";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { cx } from "../../lib/format";
import { isEasyCode, type LockView } from "../../lib/lock";
import { lockApi, onLockedItemsClosed } from "../../lib/lockApi";
import { lockText as text } from "../../text/lock";
import { CodePad } from "./CodePad";
import { LockTile } from "./LockMark";
import { PasswordForm } from "./PasswordForm";
import { useLockScreen } from "./useLockScreen";
import "./lock.css";

type Step = "password" | "length" | "first" | "second";

/**
 * Turns the lock code on or changes it: the master password first, every time, then how long the code is, then the code
 * twice. The first entry stays here until the second one, no longer. The backend takes a new code only right after the master
 * password (lock_commands.rs `set_lock_code`), and never while the window is out of sight in between.
 */
export function SetCodeDialog({ view, onClose, onDone }: { view: LockView; onClose: () => void; onDone: () => void }) {
  useLockScreen();
  const toast = useToast();
  const { refresh } = useVault();
  const changing = view.state === "on";
  const [step, setStep] = useState<Step>("password");
  const [length, setLength] = useState(4);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  const [easy, setEasy] = useState(false);
  const [round, setRound] = useState(0);
  const first = useRef("");
  const token = useRef(0);

  const go = useCallback((next: Step, message = "") => { setBusy(false); setBad(message); setStep(next); setRound((value) => value + 1); if (next !== "second") { first.current = ""; setEasy(false); } }, []);
  const forget = () => { lockApi.forgetChange().catch(() => {}); };
  // Left without a new code: nobody after this one may set it without the master password.
  useEffect(() => () => { token.current++; first.current = ""; forget(); }, []);
  // The master password allows no change any more: from the start.
  useEffect(() => onLockedItemsClosed(() => { token.current++; go("password"); }), [go]);

  const confirm = async (password: string) => {
    const mine = ++token.current;
    setBusy(true);
    setBad("");
    try {
      const answer = await lockApi.confirmChange(password);
      if (mine !== token.current) { forget(); return; }
      if (answer.status === "done") go("length");
      else if (answer.status === "vaultLocked") { onClose(); void refresh(); }
      else { setBusy(false); setBad(answer.status === "wrongPassword" ? text.wrongPassword(answer.left) : ""); }
    } catch (failure) {
      if (mine !== token.current) return;
      setBusy(false);
      toast.error(failure, text.couldntSave);
    }
  };

  const take = async (code: string) => {
    if (step === "first") {
      go("second");
      first.current = code;
      setEasy(isEasyCode(code));
      return;
    }
    if (code !== first.current) { go("first", text.mismatch); return; }
    const mine = ++token.current;
    first.current = "";
    setBusy(true);
    setBad("");
    try {
      await lockApi.setCode(code);
      if (mine !== token.current) return;
      toast.success(changing ? view.shared ? text.changed : text.changedHere : view.shared ? text.turnedOn : text.turnedOnHere);
      onDone();
    } catch (failure) {
      if (mine !== token.current) return;
      go("password");
      toast.error(failure, text.couldntSave);
    }
  };

  const title = step === "password" ? text.confirmTitle : step === "length" ? text.lengthTitle : step === "first" ? text.choose : text.again;
  const line = step === "password" ? (changing ? text.confirmChange : text.confirmOn) : step === "length" ? text.lengthText : bad || (busy ? text.saving : step === "first" ? text.digits(length) : text.againText);
  return (
    <Dialog open title={title} className="lock-dialog" onClose={onClose} locked={busy && step === "second"} initialFocus=".lock-password input">
      <div className="lock-ask">
        <LockTile />
        <p className="lock-title" aria-hidden="true">{title}</p>
        <p className={cx("lock-line", bad && step !== "password" && "is-error")} role="status">{line}</p>
        {step === "password" ? <PasswordForm busy={busy} error={bad} onPassword={(password) => void confirm(password)} onCancel={onClose} />
          : step === "length" ? <LengthChoice onChoose={(digits) => { setLength(digits); go("first"); }} />
          : <CodePad key={round} length={length} scramble={view.scramble} busy={busy} wrong={bad !== ""} onCode={(code) => void take(code)}
              note={step === "second" && easy ? <span>{text.easy}</span> : undefined}
              corner={step === "second" && <button type="button" className="lock-side" onClick={() => { if (!busy) go("first"); }}>{text.startOver}</button>} />}
      </div>
    </Dialog>
  );
}

function LengthChoice({ onChoose }: { onChoose: (digits: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector("button")?.focus(); }, []);
  return (
    <div className="card lock-lengths" ref={list}>
      {([[4, text.four, text.fourText], [6, text.six, text.sixText]] as const).map(([digits, name, hint]) => (
        <button key={digits} type="button" className="settings-row is-link" onClick={() => onChoose(digits)}>
          <span className="row-text"><span className="row-title-line"><span className="row-title">{name}</span></span><span className="row-description">{hint}</span></span>
          <ChevronRight aria-hidden="true" className="row-chevron" />
        </button>
      ))}
    </div>
  );
}

/** Turning it off: what that means, and the master password. */
export function TurnOffDialog({ view, onClose, onDone }: { view: LockView; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { refresh } = useVault();
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const turnOff = async (password: string) => {
    setBusy(true);
    setBad("");
    try {
      const answer = await lockApi.turnOff(password);
      if (!live.current) return;
      setBusy(false);
      if (answer.status === "done") { toast.success(text.turnedOff); onDone(); }
      else if (answer.status === "vaultLocked") { onClose(); void refresh(); }
      else if (answer.status === "wrongPassword") setBad(text.wrongPassword(answer.left));
    } catch (failure) {
      if (!live.current) return;
      setBusy(false);
      toast.error(failure, text.couldntSave);
    }
  };
  return (
    <Dialog open title={text.offQuestion} description={view.lockedItems ? text.offText(view.lockedItems, view.shared) : text.offNone} onClose={onClose} initialFocus=".lock-password input">
      <p className="muted lock-off-line">{text.confirmOff}</p>
      <PasswordForm danger label={text.turnOff} busy={busy} error={bad} onPassword={(password) => void turnOff(password)} onCancel={onClose} />
    </Dialog>
  );
}
