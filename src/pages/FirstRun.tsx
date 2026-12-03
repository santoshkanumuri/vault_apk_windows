import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, LockKeyhole, ShieldPlus, Smartphone } from "lucide-react";
import { Button } from "../components/Button";
import { PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useRouter } from "../app/router";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api, type AppSnapshot } from "../lib/api";
import { humanError } from "../lib/errors";
import { holdPairingPassword, phonePasswordProblem, type FirstRunPath } from "../lib/firstRun";
import { firstRunText } from "../text/first-run";

/**
 * The first screens on a PC with no vault (lib/firstRun.ts): "I use Nuvori on my phone" or "I'm new
 * to Nuvori", and the phone path's one password. The new path is the create form in Unlock.tsx.
 */
export function FirstRunSetup({ view, onPick }: { view: "choose" | "phone"; onPick: (path: FirstRunPath) => void }) {
  return view === "phone" ? <PhoneSetup onBack={() => onPick("")} /> : <SetupChoice onPick={onPick} />;
}

function SetupChoice({ onPick }: { onPick: (path: FirstRunPath) => void }) {
  const firstRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { firstRef.current?.focus(); }, []);
  return (
    <>
      <div className="auth-heading">
        <h1 id="auth-title">{firstRunText.title}</h1>
        <p>{firstRunText.intro}</p>
      </div>
      <div className="locked-choices" role="group" aria-label={firstRunText.choicesLabel}>
        <button ref={firstRef} type="button" className="locked-choice" onClick={() => onPick("phone")}>
          <span className="row-icon"><Smartphone aria-hidden="true" /></span>
          <span className="row-text"><span className="row-title">{firstRunText.phoneTitle}</span><span className="row-description">{firstRunText.phoneDescription}</span></span>
          <ChevronRight aria-hidden="true" className="row-chevron" />
        </button>
        <button type="button" className="locked-choice" onClick={() => onPick("new")}>
          <span className="row-icon"><ShieldPlus aria-hidden="true" /></span>
          <span className="row-text"><span className="row-title">{firstRunText.newTitle}</span><span className="row-description">{firstRunText.newDescription}</span></span>
          <ChevronRight aria-hidden="true" className="row-chevron" />
        </button>
      </div>
    </>
  );
}

/**
 * Creates this PC's vault with the phone's master password and opens pairing, which is filled in
 * with it. Pairing then checks it with the phone; a mistyped one fails there ("The master
 * passwords do not match") and the phone's right one, typed in the pairing form, replaces it.
 */
function PhoneSetup({ onBack }: { onBack: () => void }) {
  const { setSnapshot } = useVault();
  const router = useRouter();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  useEffect(() => { passwordRef.current?.focus(); }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = phonePasswordProblem(password);
    if (problem) {
      setError(problem === "empty" ? firstRunText.enterPhonePassword : firstRunText.phonePasswordTooShort);
      passwordRef.current?.focus();
      return;
    }
    setBusy(true); setError("");
    let next: AppSnapshot;
    try {
      // The phone's existing master password, not a new one (`phonePassword`).
      next = await api.createVault(password, true);
    } catch (failure) {
      setBusy(false);
      setError(humanError(failure, firstRunText.couldntCreate));
      // A vault made meanwhile (another Nuvori window) shows the unlock screen instead.
      api.snapshot().then(setSnapshot).catch(() => {});
      window.setTimeout(() => passwordRef.current?.focus(), 0);
      return;
    }
    holdPairingPassword(password);
    setPassword("");
    toast.success(firstRunText.pairNext);
    // Devices & sync opens unlocked, on the pairing form.
    await router.root({ page: "sync" });
    setSnapshot(next);
  };

  return (
    <>
      <div className="auth-heading">
        <h1 id="auth-title">{firstRunText.phoneHeading}</h1>
        <p>{firstRunText.phoneIntro}</p>
      </div>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <PasswordField
          ref={passwordRef}
          label={firstRunText.phonePasswordLabel}
          name="masterPassword"
          autoComplete="current-password"
          hint={firstRunText.phonePasswordHint}
          value={password}
          onValue={(value) => { setPassword(value); if (error) setError(""); }}
          disabled={busy}
          capsLockWarning
          required
        />
        <Button type="submit" variant="primary" size="lg" block icon={LockKeyhole} busy={busy}>{firstRunText.continue}</Button>
      </form>
      <BackToSetupChoice disabled={busy} onBack={onBack} />
      <p className="auth-footnote">{firstRunText.phoneFootnote}</p>
    </>
  );
}

/** Back from either path to the first screen. */
export function BackToSetupChoice({ disabled, onBack }: { disabled?: boolean; onBack: () => void }) {
  return (
    <button type="button" className="link-button auth-link" disabled={disabled} onClick={onBack}>
      <ArrowLeft aria-hidden="true" />{firstRunText.back}
    </button>
  );
}
