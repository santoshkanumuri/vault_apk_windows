import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronRight, Fingerprint } from "lucide-react";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useRouteState, useRouter } from "../app/router";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api } from "../lib/api";
import { managerLabel } from "../lib/deviceList";
import { humanError } from "../lib/errors";
import { cx } from "../lib/format";
import { FORGOT_SECTION, forgotHelloError, forgotRoute, helloCanceled, newPasswordProblem, type ForgotHelloError, type ForgotRoute } from "../lib/forgotPassword";
import { passwordStrength } from "../lib/strength";
import { accountText, strings } from "../strings";
import { forgotPasswordText as text } from "../text/forgot-password";

/**
 * "Forgot it? Set a new one" (forgot_password.rs). Windows Hello stands in for a forgotten master
 * password while it could still open the vault: unlock with it, then set a new password in
 * Settings > Change master password, after a new Windows Hello prompt. A paired PC follows Change
 * master password: only the phone changes the group's password.
 */

/** Whether Windows Hello works on this PC now; `null` while asking, and `false` when it's off. */
function useHelloAvailable(helloEnabled: boolean, when = true): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    if (!when) return;
    if (!helloEnabled) { setAvailable(false); return; }
    let live = true;
    setAvailable(null);
    api.helloAvailable().then((value) => { if (live) setAvailable(value); }).catch(() => { if (live) setAvailable(false); });
    return () => { live = false; };
  }, [helloEnabled, when]);
  return available;
}

const lockScreenReason: Record<ForgotRoute, string> = {
  hello: text.lockHello,
  paired: text.lockHello,
  closed: text.lockClosed,
  everyUnlock: text.lockEveryUnlock,
  unavailable: text.lockUnavailable,
  off: text.lockOff,
  checking: text.lockChecking,
};

const lockScreenError: Record<Exclude<ForgotHelloError, "">, string> = {
  canceled: text.helloCanceled,
  lockedOut: text.helloLockedOut,
  savedUnlock: text.helloSavedUnlock,
  closed: text.lockClosed,
  everyUnlock: text.lockEveryUnlock,
  off: text.lockOff,
  notConfirmed: text.helloNotConfirmed,
};

/**
 * The lock screen's "Forgot the password?" choices: what Windows Hello can do now, and the choice
 * to unlock with it and go straight to setting a new master password.
 */
export function useForgotOnLockScreen(active: boolean) {
  const { snapshot, setSnapshot } = useVault();
  const router = useRouter();
  const toast = useToast();
  const available = useHelloAvailable(snapshot.helloEnabled, active);
  // While locked the snapshot can't tell a paired PC, so Settings says it after unlocking.
  const route = forgotRoute(snapshot, available);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choiceRef = useRef<HTMLButtonElement>(null);

  const unlock = async () => {
    setBusy(true); setError("");
    try {
      const next = await api.unlockHello();
      toast.success(text.unlocked);
      await router.root({ page: "settings", section: FORGOT_SECTION });
      setSnapshot(next);
    } catch (failure) {
      const kind = forgotHelloError(failure);
      setError(kind ? lockScreenError[kind] : humanError(failure, text.helloFailed));
      // Past the master password window Windows Hello can't help any more (hello_window.rs).
      api.snapshot().then(setSnapshot).catch(() => {});
      setBusy(false);
      // The button was disabled while Windows Hello was open, which took the focus away.
      window.setTimeout(() => choiceRef.current?.focus(), 0);
    }
  };

  const reason = lockScreenReason[route];
  const helloReady = route === "hello";
  return {
    /** Under the heading: what Windows Hello can do, and what's left when it can't. */
    intro: helloReady ? reason : route === "checking" ? reason : `${reason} ${text.lockNoRecovery}`,
    error,
    /** While Windows Hello is open: the other choices wait. */
    busy,
    /** The first choice, while Windows Hello can open the vault. */
    choiceRef,
    choice: helloReady ? (
      <button ref={choiceRef} type="button" className="locked-choice" disabled={busy} aria-busy={busy || undefined} onClick={() => void unlock()}>
        <span className="row-icon"><Fingerprint aria-hidden="true" /></span>
        <span className="row-text"><span className="row-title">{text.helloChoice}</span><span className="row-description">{text.helloChoiceDetail}</span></span>
        <ChevronRight aria-hidden="true" className="row-chevron" />
      </button>
    ) : null,
    /** The footnote, when the choices include Windows Hello. */
    footnote: helloReady ? `${text.noneChangesYourPhone} ${text.pairedNote}` : "",
  };
}

/**
 * After the lock screen's Windows Hello choice, Settings opens on Change master password: the
 * dialog opens on its own, or a paired PC hears that only the phone changes it.
 */
export function useForgotPasswordDialog(requested: boolean, membership: { data: { managerName?: string } | null; error: unknown }) {
  const { snapshot } = useVault();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // Once per unlock: going back to Settings later doesn't open it again (the router forgets on lock).
  const [handled, setHandled] = useRouteState("forgotPasswordHandled", false);
  useEffect(() => {
    if (!requested || handled) return;
    if (snapshot.enrolled && !membership.data && !membership.error) return; // wait for the phone's name
    setHandled(true);
    if (snapshot.enrolled) toast.info(text.pairedAfterUnlock(managerLabel(membership.data?.managerName)));
    else setOpen(true);
  }, [requested, handled, setHandled, snapshot.enrolled, membership.data, membership.error, toast]);
  return [open, setOpen] as const;
}

const settingsReason: Record<Exclude<ForgotRoute, "hello" | "paired">, string> = {
  closed: text.closed,
  everyUnlock: text.everyUnlock,
  unavailable: text.unavailable,
  off: text.off,
  checking: text.checking,
};

/** Settings > Change master password > Don't remember it? */
export function ForgotPasswordDialog({ open, onClose, managerName }: { open: boolean; onClose: () => void; managerName?: string }) {
  const { snapshot, setSnapshot } = useVault();
  const toast = useToast();
  const available = useHelloAvailable(snapshot.helloEnabled, open);
  const route = forgotRoute(snapshot, available);
  const [replacement, setReplacement] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const strength = passwordStrength(replacement);
  const strengthTone = ["error", "warning", "info", "success", "success"][strength.score];
  const problem = newPasswordProblem(replacement, confirmation);
  const mismatch = confirmation !== "" && confirmation !== replacement && confirmation.length >= replacement.length;

  const close = () => { if (busy) return; setReplacement(""); setConfirmation(""); setError(""); onClose(); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (route !== "hello") return;
    if (problem) { setError(problem === "tooShort" ? accountText.tooShort : accountText.passwordsDontMatch); return; }
    setBusy(true); setError("");
    try {
      // The backend asks for Windows Hello again here, and checks everything again.
      await api.setMasterPasswordWithHello(replacement);
      setReplacement(""); setConfirmation("");
      setBusy(false);
      onClose();
      toast.success(accountText.changed);
    } catch (failure) {
      setBusy(false);
      if (helloCanceled(failure)) { setError(text.canceled); return; }
      setError(humanError(failure, text.failed));
      // The Windows Hello window may have closed meanwhile.
      api.snapshot().then(setSnapshot).catch(() => {});
    }
  };

  const ready = route === "hello";
  return (
    <Dialog open={open} onClose={close} title={text.title} locked={busy}
      description={ready ? text.description : undefined}
      footer={ready ? <>
        <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="forgot-password-form" icon={Fingerprint} busy={busy} disabled={problem !== ""}>{text.setPassword}</Button>
      </> : <Button variant="ghost" onClick={close}>{text.close}</Button>}>
      {ready ? (
        <form id="forgot-password-form" className="form-stack" onSubmit={(event) => void submit(event)}>
          {error && <StatusBanner kind="error">{error}</StatusBanner>}
          {busy && <StatusBanner kind="info">{text.setting}</StatusBanner>}
          <PasswordField label={accountText.newPassword} value={replacement} onValue={(value) => { setReplacement(value); setError(""); }}
            autoComplete="new-password" capsLockWarning disabled={busy} data-autofocus />
          {replacement && (
            <div className="strength" aria-live="polite">
              <div className={cx("strength-bar", `tone-${strengthTone}`)} data-score={strength.score}>
                {[0, 1, 2, 3].map((index) => <span key={index} className={cx(index < Math.max(1, strength.score) && "is-on")} />)}
              </div>
              <span className="strength-label">{strength.label}{strength.hint ? ` · ${strength.hint}` : ""}</span>
            </div>
          )}
          <PasswordField label={accountText.confirmNewPassword} value={confirmation} onValue={(value) => { setConfirmation(value); setError(""); }}
            autoComplete="new-password" disabled={busy} error={mismatch ? accountText.passwordsDontMatch : undefined} />
          <StatusBanner kind="warning">{text.keepItSafe}</StatusBanner>
          <p className="muted">{accountText.hello}</p>
        </form>
      ) : (
        <div className="form-stack">
          {route === "paired"
            ? <StatusBanner kind="info">{text.paired(managerLabel(managerName))}</StatusBanner>
            : <StatusBanner kind={route === "checking" ? "info" : "warning"}>{settingsReason[route]}</StatusBanner>}
          {route !== "checking" && route !== "paired" && <p className="muted">{text.needsHello}</p>}
        </div>
      )}
    </Dialog>
  );
}
