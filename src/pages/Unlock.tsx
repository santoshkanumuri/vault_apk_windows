import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ChevronRight, Clock, Fingerprint, LockKeyhole, Moon, RotateCcw, ShieldCheck, Sun } from "lucide-react";
import { Button, IconButton } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { PasswordField, TextField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useTheme } from "../app/theme";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { useForgotOnLockScreen } from "./ForgotPassword";
import { useRecoveryKitOnLockScreen } from "./RecoveryKitUnlock";
import { api, usingDevMock, type AppSnapshot } from "../lib/api";
import { humanError } from "../lib/errors";
import { cx } from "../lib/format";
import { helloLockScreen } from "../lib/helloWindow";
import { lockText } from "../text/lock";
import { lastUsedText, lockedView, startFreshConfirmed, type LockedChoice } from "../lib/startFresh";
import { firstRunView, type FirstRunPath } from "../lib/firstRun";
import { BackToSetupChoice, FirstRunSetup } from "./FirstRun";
import { MasterPasswordMeter, masterPasswordRefusal, useMasterPasswordVerdict } from "./MasterPasswordCheck";
import { authenticatorImportText, codeText, driveBackupText, strings } from "../strings";
import { p2ScreensText as p2 } from "../text/p2-screens";

export function BrandMark({ size = "md" }: { size?: "md" | "lg" }) {
  return <span className={cx("brand-mark", size === "lg" && "brand-mark-lg")} aria-hidden="true"><ShieldCheck /></span>;
}

export function UnlockPage() {
  const { snapshot, setSnapshot, lockedByTries } = useVault();
  // "Welcome back" for a vault from an earlier install; the same choices behind the
  // "Forgot the password or starting over?" link (lib/startFresh.ts).
  const [chosen, setChosen] = useState<LockedChoice>("");
  const [freshOpen, setFreshOpen] = useState(false);
  const view = lockedView(snapshot, chosen);
  // No vault yet: "I use Nuvori on my phone" or "I'm new to Nuvori" first (FirstRun.tsx).
  const [path, setPath] = useState<FirstRunPath>("");
  const setup = firstRunView(snapshot, path);
  const configured = snapshot.vaultState === "locked";
  const toast = useToast();
  const { resolved, toggle } = useTheme();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState<"" | "password" | "hello">("");
  const [error, setError] = useState("");
  const [helloAvailable, setHelloAvailable] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const helloRef = useRef<HTMLButtonElement>(null);
  // SEC-4: the master password rule on the create form only, never on the unlock password.
  const verdict = useMasterPasswordVerdict(configured ? "" : password);
  // Windows Hello shows only inside the master password window (lib/helloWindow.ts).
  const hello = helloLockScreen(snapshot, configured && helloAvailable);
  const helloReady = hello.button;

  useEffect(() => {
    if (!configured || !snapshot.helloEnabled) { setHelloAvailable(false); return; }
    api.helloAvailable().then(setHelloAvailable).catch(() => setHelloAvailable(false));
  }, [configured, snapshot.helloEnabled]);

  useEffect(() => {
    if (view !== "unlock" && view !== "create") return;
    if (!helloReady) { passwordRef.current?.focus(); return; }
    // Windows Hello is the default way in and comes first on screen, so it also comes first for
    // the keyboard: Tab then reaches the password. Not when typing has already started.
    // Also when focus was lost because the choices screen closed.
    const field = passwordRef.current;
    const active = document.activeElement;
    if (field && ((active === field && !field.value) || !active || active === document.body)) helloRef.current?.focus();
  }, [helloReady, configured, view, path]); // path: the create form opens after "I'm new to Nuvori".

  // Typing while Windows Hello has the focus goes to the password field, so no keystroke is lost.
  const typeIntoPassword = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) passwordRef.current?.focus();
  };

  const finish = (message: string) => {
    setPassword(""); setConfirm("");
    toast.success(message);
  };

  const unlockHello = async () => {
    setBusy("hello"); setError("");
    try {
      const next = await api.unlockHello();
      finish(codeText.vaultUnlocked);
      setSnapshot(next);
    } catch (failure) {
      setError(humanError(failure, codeText.windowsHelloDidnTUnlockThe));
      // Past the master password window the button goes away (hello_window.rs).
      api.snapshot().then(setSnapshot).catch(() => {});
    } finally {
      setBusy("");
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password) { setError(driveBackupText.enterPassword); passwordRef.current?.focus(); return; }
    if (!configured) {
      if (password.length < 12) { setError(codeText.useAtLeast12Characters); passwordRef.current?.focus(); return; }
      if (password !== confirm) { setError(codeText.thePasswordsDonTMatch); confirmRef.current?.focus(); return; }
    }
    setBusy("password"); setError("");
    try {
      if (!configured) {
        const refusal = await masterPasswordRefusal(password);
        if (refusal) { setError(refusal); window.setTimeout(() => passwordRef.current?.focus(), 0); return; }
      }
      const next = configured ? await api.unlockVault(password) : await api.createVault(password);
      finish(configured ? codeText.vaultUnlocked : codeText.vaultCreated);
      // After "Start fresh" the next step is pairing with the phone.
      // That is first run's "I use Nuvori on my phone" now (FirstRun.tsx); "I'm new" opens Home.
      setSnapshot(next);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, configured ? codeText.thatPasswordDidnTWork : codeText.couldnTCreateTheVault));
      window.setTimeout(() => passwordRef.current?.focus(), 0);
    } finally {
      setBusy("");
    }
  };

  const freshDone = (next: AppSnapshot) => {
    setFreshOpen(false);
    setChosen("");
    setPath("");
    setPassword(""); setConfirm(""); setError("");
    toast.success(strings.thisPcSVaultWasDeleted);
    setSnapshot(next);
  };

  return (
    <div className="auth-screen">
      <div className="auth-corner">
        <IconButton label={resolved === "dark" ? codeText.switchToLightTheme : codeText.switchToDarkTheme} icon={resolved === "dark" ? Sun : Moon} onClick={() => toggle()} />
      </div>
      <main className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand">
          <BrandMark size="lg" />
          <div>
            <strong>{strings.nuvori}</strong>
            <span>{strings.yoursByDesign}</span>
          </div>
        </div>
        {setup === "choose" || setup === "phone" ? (
          <FirstRunSetup view={setup} onPick={setPath} />
        ) : (view === "welcome" || view === "choices") ? (
          <LockedChoices welcome={view === "welcome"} lastUsedAt={snapshot.lastUsedAt} onUnlock={() => setChosen("unlock")} onStartFresh={() => setFreshOpen(true)} />
        ) : <>
        <div className="auth-heading">
          <h1 id="auth-title">{configured ? strings.welcomeBack : codeText.createYourVault}</h1>
          {!configured && <p>{p2.createLead}</p>}
        </div>

        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        {!error && lockedByTries && configured && <StatusBanner kind="warning">{lockText.lockedByTries}</StatusBanner>}
        {!error && !lockedByTries && hello.notice && <StatusBanner kind="info">{hello.notice === "password" ? strings.enterYourMasterPasswordWindowsHello : strings.nuvoriAsksForYourMasterPassword}</StatusBanner>}

        {helloReady && (
          <>
            <Button ref={helloRef} onKeyDown={typeIntoPassword} variant="primary" size="lg" block icon={Fingerprint} busy={busy === "hello"} disabled={busy !== ""} onClick={() => void unlockHello()}>{strings.unlockWithWindowsHello}</Button>
            <div className="auth-divider"><span>{strings.orUseYourMasterPassword}</span></div>
          </>
        )}

        <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
          <PasswordField
            ref={passwordRef}
            label={strings.masterPassword}
            name="masterPassword"
            autoComplete={configured ? "current-password" : "new-password"}
            value={password}
            onValue={(value) => { setPassword(value); if (error) setError(""); }}
            disabled={busy !== ""}
            capsLockWarning
            required
          />
          {!configured && <MasterPasswordMeter verdict={verdict.shown} />}
          {!configured && (
            <PasswordField
              ref={confirmRef}
              label={strings.confirmMasterPassword}
              name="confirmPassword"
              autoComplete="new-password"
              value={confirm}
              onValue={(value) => { setConfirm(value); if (error) setError(""); }}
              disabled={busy !== ""}
              error={confirm && confirm !== password && confirm.length >= password.length ? codeText.doesnTMatchYet : undefined}
              hint={confirm && confirm === password ? codeText.passwordsMatch : undefined}
              required
            />
          )}
          <Button type="submit" variant={helloReady ? "secondary" : "primary"} size="lg" block icon={LockKeyhole} busy={busy === "password"} disabled={busy !== ""}>
            {configured ? authenticatorImportText.unlock : codeText.createVault}
          </Button>
        </form>
        {configured && <button type="button" className="link-button auth-link" disabled={busy !== ""} onClick={() => { setError(""); setPassword(""); setChosen("choices"); }}>{strings.forgotThePasswordOrStartingOver}</button>}
        {!configured && <BackToSetupChoice disabled={busy !== ""} onBack={() => { setPassword(""); setConfirm(""); setError(""); setPath(""); }} />}
        {/* No recovery is a data-loss notice, so it stays in view where the password is made. */}
        {!configured && <p className="auth-footnote">{codeText.thereSNoPasswordRecoveryIf}</p>}
        </>}
        {usingDevMock && <p className="auth-footnote">{strings.previewModeWithSampleDataAny}</p>}
      </main>
      <StartFreshDialog open={freshOpen} onClose={() => setFreshOpen(false)} onDone={freshDone} />
    </div>
  );
}

/** "Welcome back" (a vault from an earlier install) or the choices behind the unlock screen's link. */
function LockedChoices({ welcome, lastUsedAt, onUnlock, onStartFresh }: { welcome: boolean; lastUsedAt?: number; onUnlock: () => void; onStartFresh: () => void }) {
  const lastUsed = lastUsedText(lastUsedAt);
  const firstRef = useRef<HTMLButtonElement>(null);
  // Behind the link: whether Windows Hello still opens the vault, to set a new password (ForgotPassword.tsx).
  const forgot = useForgotOnLockScreen(!welcome);
  // "Use your Recovery Kit", when this PC has one (RecoveryKitUnlock.tsx).
  const kit = useRecoveryKitOnLockScreen(!welcome);
  const helloChoice = !welcome && forgot.choice !== null;
  // The first choice takes the focus. The Windows Hello choice appears once Windows answers, so it
  // takes over only from the focus given here, never from where the person has moved it.
  useEffect(() => {
    const active = document.activeElement;
    const untouched = !active || active === document.body || active === firstRef.current;
    if (helloChoice && untouched) forgot.choiceRef.current?.focus();
    else if (!helloChoice) firstRef.current?.focus();
  }, [welcome, helloChoice, forgot.choiceRef]);
  const waiting = !welcome && forgot.busy;
  if (kit.screen) return kit.screen;
  return (
    <>
      <div className="auth-heading">
        <h1 id="auth-title">{welcome ? strings.welcomeBack : strings.forgotThePassword}</h1>
        <p>{welcome ? strings.nuvoriFoundAVaultFromAnEarlierInstall : forgot.intro}</p>
        {lastUsed && <p className="auth-meta"><Clock aria-hidden="true" />{lastUsed}</p>}
      </div>
      {!welcome && forgot.error && <StatusBanner kind="error">{forgot.error}</StatusBanner>}
      <div className="locked-choices" role="group" aria-label={strings.whatToDoWithThisVault}>
        {!welcome && forgot.choice}
        {!welcome && kit.choice(waiting)}
        <button ref={firstRef} type="button" className="locked-choice" disabled={waiting} onClick={onUnlock}>
          <span className="row-icon"><LockKeyhole aria-hidden="true" /></span>
          <span className="row-text"><span className="row-title">{strings.unlockIt}</span><span className="row-description">{strings.useItsMasterPasswordEverythingIsKept}</span></span>
          <ChevronRight aria-hidden="true" className="row-chevron" />
        </button>
        <button type="button" className="locked-choice" disabled={waiting} onClick={onStartFresh}>
          <span className="row-icon is-danger"><RotateCcw aria-hidden="true" /></span>
          <span className="row-text"><span className="row-title">{strings.startFreshOnThisPc}</span><span className="row-description">{strings.deleteThisPcSVaultAndSetUpANewOne}</span></span>
          <ChevronRight aria-hidden="true" className="row-chevron" />
        </button>
      </div>
      <p className="auth-footnote">{(!welcome && forgot.footnote) || strings.neitherChoiceChangesYourPhone}</p>
    </>
  );
}

/** Deletes this PC's locked vault without its password, after the person types RESET. */
function StartFreshDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (next: AppSnapshot) => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { if (busy) return; setTyped(""); setError(""); onClose(); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!startFreshConfirmed(typed)) { setError(codeText.typeResetExactlyToConfirm); return; }
    setBusy(true); setError("");
    try {
      const next = await api.startFresh(typed);
      setTyped("");
      onDone(next);
    } catch (failure) {
      setError(humanError(failure, codeText.couldnTDeleteThisPcS));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} title={strings.startFreshOnThisPc2} locked={busy} size="sm"
      description={strings.thisDeletesThisPcSVaultWithoutItsPassword}
      footer={<>
        <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
        <Button variant="danger" type="submit" form="start-fresh-form" icon={RotateCcw} busy={busy} disabled={!startFreshConfirmed(typed)}>{strings.deleteAndStartFresh}</Button>
      </>}>
      <form id="start-fresh-form" className="form-stack" onSubmit={(event) => void submit(event)}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <ul className="fresh-facts">
          <li><strong>{strings.itemsOnlyOnThisPcAreLost}</strong></li>
          <li>{strings.itsDeviceIdentityHelloAndPhotosAreDeleted}</li>
          <li>{strings.yourPhoneAndOtherDevicesAreNotTouched}</li>
          <li>{strings.yourPhoneMayStillListThisPc}</li>
        </ul>
        <TextField label={strings.typeResetToConfirm} value={typed} onValue={(value) => { setTyped(value); if (error) setError(""); }} autoComplete="off" spellCheck={false} disabled={busy} data-autofocus />
      </form>
    </Dialog>
  );
}

export function SplashScreen() {
  return <div className="auth-screen"><div className="splash"><BrandMark size="lg" /></div></div>;
}
