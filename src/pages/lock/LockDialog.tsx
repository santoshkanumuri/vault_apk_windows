import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "../../components/Dialog";
import { cx } from "../../lib/format";
import { asksFor, type LockView } from "../../lib/lock";
import { onLockedItemsClosed, type LockAnswer, type LockKey } from "../../lib/lockApi";
import { lockText as text } from "../../text/lock";
import { CodePad } from "./CodePad";
import { LockTile } from "./LockMark";
import { PasswordForm } from "./PasswordForm";
import { useLockScreen } from "./useLockScreen";
import "./lock.css";

type Props = {
  title: string;
  view: LockView | null;
  /** Asks the backend with the code or the master password. */
  run: (key: LockKey) => Promise<LockAnswer>;
  /** It passed. */
  onPassed: (answer: LockAnswer) => void;
  onCancel: () => void;
  /** Five wrong master passwords locked the vault. */
  onVaultLocked: () => void;
};

/**
 * Asks for the lock code, or for the master password in its place: chosen, after five wrong codes, or while this PC doesn't
 * know the code. The backend counts and decides; a code is sent once it is whole and isn't kept here.
 */
export function LockDialog({ title, view, run, onPassed, onCancel, onVaultLocked }: Props) {
  useLockScreen();
  const [asks, setAsks] = useState(() => asksFor(true, view));
  const [chosen, setChosen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  /** Each round has new places for the digits. */
  const [round, setRound] = useState(0);
  const [wrong, setWrong] = useState(false);
  const token = useRef(0);
  const byPassword = chosen || asks === "password";

  const restart = useCallback((message = "", isWrong = false) => { setBusy(false); setBad(message); setWrong(isWrong); setRound((value) => value + 1); }, []);
  useEffect(() => () => { token.current++; }, []);
  // The window went out of sight: what was typed is gone, and an answer still on its way opens nothing (lock_gate.rs).
  useEffect(() => onLockedItemsClosed(() => { token.current++; restart(); }), [restart]);

  const ask = async (key: LockKey) => {
    const mine = ++token.current;
    setBusy(true);
    setBad("");
    setWrong(false);
    try {
      const answer = await run(key);
      if (mine !== token.current) return;
      switch (answer.status) {
        case "open": case "done": onPassed(answer); break;
        case "wrongCode": restart(text.wrongCode(answer.left), true); break;
        case "passwordOnly": setAsks("password"); setChosen(false); setBusy(false); break;
        case "wrongPassword": setBusy(false); setBad(text.wrongPassword(answer.left)); break;
        case "vaultLocked": onVaultLocked(); break;
        case "closed": restart(); break;
      }
    } catch {
      // Without the reason: whatever went wrong, no detail of a check goes on screen.
      if (mine === token.current) restart(text.notChecked);
    }
  };

  const line = !byPassword ? bad || (busy ? text.checking : text.enter)
    : chosen && asks === "code" ? text.passwordChosen : view?.state === "unknown" || !view ? text.passwordUnknown : text.passwordFive;
  return (
    <Dialog open title={title} className="lock-dialog" onClose={onCancel} initialFocus="[data-lock-keys], .lock-password input">
      <div className="lock-ask">
        <LockTile />
        {/* The dialog's own heading, which is read, is this one. */}
        <p className="lock-title" aria-hidden="true">{title}</p>
        <p className={cx("lock-line", !byPassword && bad && "is-error")} role="status">{line}</p>
        {byPassword
          ? <PasswordForm busy={busy} error={bad} onPassword={(password) => void ask({ password })} onCancel={onCancel}
              aside={asks === "code" && <button type="button" className="link-button push-start" disabled={busy} onClick={() => { setChosen(false); restart(); }}>{text.useCode}</button>} />
          : <CodePad key={round} length={view?.digits ?? 4} scramble={view?.scramble !== false} busy={busy} wrong={wrong} onCode={(code) => void ask({ code })}
              corner={<button type="button" className="lock-side" aria-label={text.usePassword} onClick={() => { if (!busy) { setBad(""); setChosen(true); } }}>{text.usePasswordShort[0]}<br />{text.usePasswordShort[1]}</button>} />}
      </div>
    </Dialog>
  );
}
