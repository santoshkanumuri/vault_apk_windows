import { useEffect, useState, type FormEvent } from "react";
import { ChevronRight, KeyRound, LifeBuoy, LockKeyhole } from "lucide-react";
import { Button } from "../components/Button";
import { PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { humanError } from "../lib/errors";
import { recoveryKitApi as kitApi } from "../lib/recoveryKitApi";
import { recoveryKitText as text } from "../text/recovery-kit";
import { p2ScreensText as p2 } from "../text/p2-screens";
import { MasterPasswordMeter, masterPasswordRefusal, useMasterPasswordVerdict } from "./MasterPasswordCheck";
import { KitKeyField, kitReady, useKitScreenProtection } from "./RecoveryKit";

/**
 * "Use your Recovery Kit" behind the lock screen's "Forgot the password or starting over?" (Recovery
 * Kit spec 5.1 and 5.2). On a PC that doesn't share its vault, the kit opens one screen only: set a
 * new master password. Until then the app holds the vault key apart from the unlocked vault, so
 * nothing else opens; Cancel wipes it, and the kit works again. A paired PC keeps the phone's
 * master password, so there the kit opens the vault as the password does, and the phone's next
 * new password reaches this PC's switch prompt (MasterPasswordSwitch.tsx).
 */
export function useRecoveryKitOnLockScreen(active: boolean) {
  const [available, setAvailable] = useState(false);
  const [view, setView] = useState<"" | "key" | "session">("");
  useEffect(() => {
    if (!active) return;
    let live = true;
    kitApi.onLockScreen().then((value) => { if (live) setAvailable(value); }).catch(() => {});
    // The window reloaded while the one screen was open: show it again.
    kitApi.session().then((open) => { if (live && open) setView("session"); }).catch(() => {});
    return () => { live = false; };
  }, [active]);

  const screen = !active ? null
    : view === "key" ? <KitKeyEntry onBack={() => setView("")} onScreen={() => setView("session")} />
    : view === "session" ? <KitSessionScreen onEnded={() => setView("")} />
    : null;
  return {
    /** The choice, while this PC has a kit (spec 5.1). */
    choice: (disabled: boolean) => available ? (
      <button type="button" className="locked-choice" disabled={disabled} onClick={() => setView("key")}>
        <span className="row-icon"><LifeBuoy aria-hidden="true" /></span>
        <span className="row-text"><span className="row-title">{text.lockChoice}</span><span className="row-description">{p2.kitChoiceDetail}</span></span>
        <ChevronRight aria-hidden="true" className="row-chevron" />
      </button>
    ) : null,
    /** In place of the choices, while the kit is being typed or its one screen is open. */
    screen,
  };
}

function KitKeyEntry({ onBack, onScreen }: { onBack: () => void; onScreen: () => void }) {
  const { setSnapshot } = useVault();
  const toast = useToast();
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
      const opened = await kitApi.unlock(key);
      setKey("");
      if (opened.snapshot) {
        toast.success(text.openedPaired);
        setSnapshot(opened.snapshot);
      } else {
        onScreen();
      }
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

/** The one screen after a kit unlock on a PC that doesn't share its vault (spec 5.2). */
function KitSessionScreen({ onEnded }: { onEnded: () => void }) {
  const { setSnapshot } = useVault();
  const toast = useToast();
  const [replacement, setReplacement] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const verdict = useMasterPasswordVerdict(replacement);
  const mismatch = confirmation !== "" && confirmation !== replacement && confirmation.length >= replacement.length;

  const end = () => {
    setReplacement(""); setConfirmation("");
    kitApi.endSession().catch(() => {});
    onEnded();
  };

  const setPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (replacement !== confirmation) { setError(text.passwordsDontMatch); return; }
    setBusy(true); setError("");
    try {
      const refusal = await masterPasswordRefusal(replacement);
      if (refusal) { setError(refusal); setBusy(false); return; }
      const next = await kitApi.setPassword(replacement);
      setReplacement(""); setConfirmation("");
      toast.success(text.unlocked);
      setSnapshot(next);
    } catch (failure) {
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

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
