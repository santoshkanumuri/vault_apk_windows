import { useEffect, useState, type FormEvent } from "react";
import { ChevronRight, KeyRound, LifeBuoy, LockKeyhole, RotateCcw } from "lucide-react";
import { Button } from "../components/Button";
import { PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import type { AppSnapshot } from "../lib/api";
import { managerLabel } from "../lib/deviceList";
import { humanError } from "../lib/errors";
import { recoveryKitApi as kitApi, type KitSession } from "../lib/recoveryKitApi";
import { recoveryKitText as text } from "../text/recovery-kit";
import { MasterPasswordMeter, masterPasswordRefusal, useMasterPasswordVerdict } from "./MasterPasswordCheck";
import { KitKeyField, kitReady, useKitScreenProtection } from "./RecoveryKit";

/**
 * "Use your Recovery Kit" behind the lock screen's "Forgot the password or starting over?" (Recovery
 * Kit spec 5.1 and 5.2). The kit opens the vault to one screen only: set a new master password, or,
 * on a paired PC, wait for the phone's. Until then the app holds the vault key apart from the
 * unlocked vault, so nothing else opens. Cancel or Lock wipes it, and the kit works again.
 */
export function useRecoveryKitOnLockScreen(active: boolean) {
  const [available, setAvailable] = useState(false);
  const [view, setView] = useState<"" | "key" | "session">("");
  const [session, setSession] = useState<KitSession | null>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    kitApi.onLockScreen().then((value) => { if (live) setAvailable(value); }).catch(() => {});
    // The window reloaded while the one screen was open: show it again.
    kitApi.session().then((open) => { if (live && open) { setSession(open); setView("session"); } }).catch(() => {});
    return () => { live = false; };
  }, [active]);

  const ended = () => { setSession(null); setView(""); };
  const screen = !active ? null
    : view === "key" ? <KitKeyEntry onBack={() => setView("")} onOpened={(open) => { setSession(open); setView("session"); }} />
    : view === "session" && session ? <KitSessionScreen session={session} onSession={setSession} onEnded={ended} />
    : null;
  return {
    /** The choice, while this PC has a kit (spec 5.1). */
    choice: (disabled: boolean) => available ? (
      <button type="button" className="locked-choice" disabled={disabled} onClick={() => setView("key")}>
        <span className="row-icon"><LifeBuoy aria-hidden="true" /></span>
        <span className="row-text"><span className="row-title">{text.lockChoice}</span><span className="row-description">{text.lockChoiceDetail}</span></span>
        <ChevronRight aria-hidden="true" className="row-chevron" />
      </button>
    ) : null,
    /** In place of the choices, while the kit is being typed or its one screen is open. */
    screen,
  };
}

function KitKeyEntry({ onBack, onOpened }: { onBack: () => void; onOpened: (session: KitSession) => void }) {
  const [key, setKey] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useKitScreenProtection(true);

  const open = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!kitReady(key)) return;
    setBusy(true); setError("");
    try {
      const session = await kitApi.unlock(key);
      setKey("");
      onOpened(session);
    } catch (failure) {
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="auth-heading">
        <h1 id="auth-title">{text.lockTitle}</h1>
        <p>{text.lockLead}</p>
      </div>
      <form className="auth-form" onSubmit={(event) => void open(event)} noValidate>
        <KitKeyField value={key} onValue={(value) => { setKey(value); setError(""); }} submitted={submitted} error={error} disabled={busy} autoFocus />
        <Button type="submit" variant="primary" size="lg" block icon={KeyRound} busy={busy}>{text.open}</Button>
      </form>
      <button type="button" className="link-button auth-link" disabled={busy} onClick={() => { setKey(""); onBack(); }}>{text.backToChoices}</button>
      <p className="auth-footnote">{text.printNever}</p>
    </>
  );
}

/** The one screen after a kit unlock (spec 5.2). */
function KitSessionScreen({ session, onSession, onEnded }: { session: KitSession; onSession: (session: KitSession) => void; onEnded: () => void }) {
  const { setSnapshot } = useVault();
  const toast = useToast();
  const [replacement, setReplacement] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const verdict = useMasterPasswordVerdict(session.role === "alone" ? replacement : "");
  const mismatch = confirmation !== "" && confirmation !== replacement && confirmation.length >= replacement.length;
  const phone = managerLabel(session.managerName);

  const end = () => {
    setReplacement(""); setConfirmation("");
    kitApi.endSession().catch(() => {});
    onEnded();
  };

  const unlocked = (next: AppSnapshot) => {
    setReplacement(""); setConfirmation("");
    toast.success(text.unlocked);
    setSnapshot(next);
  };

  const setPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (replacement !== confirmation) { setError(text.passwordsDontMatch); return; }
    setBusy(true); setError("");
    try {
      const refusal = await masterPasswordRefusal(replacement);
      if (refusal) { setError(refusal); setBusy(false); return; }
      unlocked(await kitApi.setPassword(replacement));
    } catch (failure) {
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  const switchPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!replacement) return;
    setBusy(true); setError("");
    try {
      unlocked(await kitApi.switchPassword(replacement));
    } catch (failure) {
      setReplacement("");
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  const tryAgain = async () => {
    setBusy(true); setError(""); setNote("");
    try {
      const next = await kitApi.session();
      if (!next) { toast.info(text.sessionEnded); onEnded(); return; }
      onSession(next);
      if (next.role === "paired") setNote(text.stillWaiting);
    } catch (failure) {
      setError(humanError(failure, text.failed));
    } finally {
      setBusy(false);
    }
  };

  if (session.role === "paired") {
    return (
      <>
        <div className="auth-heading">
          <h1 id="auth-title">{text.pairedTitle}</h1>
          <p>{text.paired(phone)}</p>
        </div>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        {note && <StatusBanner kind="info">{note}</StatusBanner>}
        <Button variant="primary" size="lg" block icon={RotateCcw} busy={busy} onClick={() => void tryAgain()}>{text.tryAgain}</Button>
        <Button variant="secondary" size="lg" block icon={LockKeyhole} disabled={busy} onClick={end}>{text.lock}</Button>
        <p className="auth-footnote">{text.pairedNote}</p>
      </>
    );
  }

  if (session.role === "switch") {
    return (
      <>
        <div className="auth-heading">
          <h1 id="auth-title">{text.switchTitle}</h1>
          <p>{text.switchLead(phone)}</p>
        </div>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <form className="auth-form" onSubmit={(event) => void switchPassword(event)} noValidate>
          <PasswordField label={text.phonePassword} value={replacement} onValue={(value) => { setReplacement(value); setError(""); }}
            autoComplete="off" capsLockWarning disabled={busy} autoFocus />
          <Button type="submit" variant="primary" size="lg" block icon={LockKeyhole} busy={busy} disabled={!replacement}>{text.switchAction}</Button>
        </form>
        <button type="button" className="link-button auth-link" disabled={busy} onClick={end}>{text.lock}</button>
      </>
    );
  }

  return (
    <>
      <div className="auth-heading">
        <h1 id="auth-title">{text.newPasswordTitle}</h1>
        <p>{text.newPasswordLead}</p>
      </div>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      <form className="auth-form" onSubmit={(event) => void setPassword(event)} noValidate>
        <PasswordField label={text.newPassword} value={replacement} onValue={(value) => { setReplacement(value); setError(""); }}
          autoComplete="new-password" capsLockWarning disabled={busy} autoFocus />
        <MasterPasswordMeter verdict={verdict.shown} />
        <PasswordField label={text.confirmPassword} value={confirmation} onValue={(value) => { setConfirmation(value); setError(""); }}
          autoComplete="new-password" disabled={busy} error={mismatch ? text.passwordsDontMatch : undefined} />
        {busy && <p className="muted" role="status">{text.settingPassword}</p>}
        <Button type="submit" variant="primary" size="lg" block icon={LockKeyhole} busy={busy}
          disabled={replacement.length < 12 || replacement !== confirmation || verdict.current?.acceptable === false}>{text.setPassword}</Button>
      </form>
      <button type="button" className="link-button auth-link" disabled={busy} onClick={end}>{text.cancel}</button>
      <p className="auth-footnote">{text.newPasswordKeepKit}</p>
    </>
  );
}
