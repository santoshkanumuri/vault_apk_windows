import { useEffect, useRef, useState, type FormEvent } from "react";
import type { IScannerControls } from "@zxing/browser";
import { QRCodeSVG } from "qrcode.react";
import { Camera, CameraOff, Check, ImageUp, QrCode, ScanLine, X } from "lucide-react";
import { Button } from "../../components/Button";
import { PasswordField, Segmented } from "../../components/Field";
import { ProgressBar, Spinner } from "../../components/Spinner";
import { InfoButton } from "../../components/InfoButton";
import { StepList } from "../../components/StepList";
import { StatusBanner } from "../../components/Status";
import { useToast } from "../../app/toast";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import { api, type PairingStatus } from "../../lib/api";
import type { LockAnswer } from "../../lib/lockApi";
import { forgetPairingPassword, heldPairingPassword, keepPairingPassword, releasePairingPassword } from "../../lib/firstRun";
import { firstRunText } from "../../text/first-run";
import { PairingNetworkHint } from "./PairingNetworkHint";
import { humanError } from "../../lib/errors";
import { cx } from "../../lib/format";
import { authenticatorImportText, codeText, strings } from "../../strings";
import { pagesCleanupText } from "../../text/pages-cleanup";
import { lockText } from "../../text/lock";
import { useLockCode } from "../lock/LockProvider";
import { p2SyncText as p2 } from "../../text/p2-sync";
import "../pages-cleanup.css";

const idle: PairingStatus = { stage: "", confirmation: "", message: "", invitation: "" };

export function usePairingStatus(enabled: boolean) {
  const { setSnapshot } = useVault();
  const toast = useToast();
  const router = useRouter();
  const [pairing, setPairing] = useState<PairingStatus>(idle);
  const [error, setError] = useState("");
  const lastStage = useRef("");

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let first = true;
    const refresh = async () => {
      try {
        const status = await api.pairingStatus();
        if (!active) return;
        setPairing(status);
        setError("");
        if (first) {
          // The first reading may describe an older attempt; don't announce it.
          first = false;
          lastStage.current = status.stage;
          if (status.stage === "paired") setSnapshot(await api.snapshot());
        } else if (status.stage !== lastStage.current) {
          if (status.stage === "paired") {
            toast.success(strings.pairedWithYourPhone, status.conflicts ? { action: { label: strings.review, run: () => void router.navigate({ page: "conflicts" }) } }
              : status.needsReview ? { action: { label: strings.review, run: () => void router.navigate({ page: "trash" }) } } : undefined);
            setSnapshot(await api.snapshot());
          } else if (status.stage === "failed") {
            toast.error(status.message || codeText.pairingDidnTFinish);
          } else if (status.stage === "confirm") {
            toast.info(codeText.compareTheCodeOnBothDevices);
          }
          lastStage.current = status.stage;
        }
      } catch (failure) {
        if (active) setError(humanError(failure, codeText.pairingStatusIsUnavailable));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 500);
    return () => { active = false; window.clearInterval(timer); };
  }, [enabled, setSnapshot, toast, router]);

  return { pairing, error, reset: () => setPairing(idle) };
}

const pairedNoticeKey = "nuvori.pairedNoticeHidden";

/**
 * After this PC paired in this app session: what happened to the items it already had
 * (join_match.rs), with a way to review the ones that differ from the phone's. The sync page
 * replaces the pairing card once paired, so this notice keeps the result in view.
 */
export function PairedNotice() {
  const router = useRouter();
  const [status, setStatus] = useState<PairingStatus | null>(null);
  const [hidden, setHidden] = useState<string | null>(() => { try { return sessionStorage.getItem(pairedNoticeKey); } catch { return null; } });
  useEffect(() => {
    let live = true;
    api.pairingStatus().then((next) => { if (live) setStatus(next); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (status?.stage !== "paired" || !status.message || hidden === status.message) return null;
  const dismiss = () => {
    try { sessionStorage.setItem(pairedNoticeKey, status.message); } catch { /* The notice comes back next visit; harmless. */ }
    setHidden(status.message);
  };
  const review = status.needsReview ?? 0;
  return (
    <StatusBanner kind={review ? "info" : "success"} title={strings.pairedWithYourPhone}
      action={<div className="button-row">
        {review > 0 && <Button size="sm" variant="primary" onClick={() => void router.navigate({ page: "trash" })}>Review {review === 1 ? codeText.t1Item : codeText.items(review)}</Button>}
        <Button size="sm" variant="ghost" onClick={dismiss}>{strings.dismiss}</Button>
      </div>}>
      {status.message}
    </StatusBanner>
  );
}

function stepFor(stage: string): number {
  if (stage === "confirm") return 2;
  if (stage === "transferring" || stage === "canceling") return 3;
  if (stage === "paired") return 4;
  return 1;
}

function Stepper({ step }: { step: number }) {
  const steps = ["Connect", codeText.confirmCode, codeText.importVault];
  return (
    <ol className="stepper" aria-label={strings.pairingSteps}>
      {steps.map((label, index) => {
        const number = index + 1;
        const state = number < step ? "done" : number === step ? "active" : "todo";
        return (
          <li key={label} className={cx("step", `is-${state}`)} aria-current={state === "active" ? "step" : undefined}>
            <span className="step-dot" aria-hidden="true">{state === "done" ? <Check /> : number}</span>
            <span className="step-label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function PairingCard() {
  const toast = useToast();
  const { pairing, error: statusError } = usePairingStatus(true);
  const [mode, setMode] = useState<"scan" | "show">("scan");
  const [setupLink, setSetupLink] = useState("");
  // Filled in after first run's "I use Nuvori on my phone" (lib/firstRun.ts), so it is typed once.
  const [masterPassword, setMasterPassword] = useState(heldPairingPassword);
  const [prefilled, setPrefilled] = useState(() => masterPassword !== "");
  const [error, setError] = useState("");
  /** Validation next to the field it is about (P4 of the UI checkup), like the item editors. */
  const [fieldError, setFieldError] = useState<{ link?: string; password?: string; own?: string }>({});
  // With anything locked, this PC's own master password too: after pairing, the phone's opens every locked item.
  const { view: lock } = useLockCode();
  const { refresh } = useVault();
  const [ownPassword, setOwnPassword] = useState("");
  const ownInput = useRef<HTMLInputElement>(null);
  const ownMissing = () => {
    if (!lock?.guardsItems || ownPassword) return false;
    setFieldError({ own: lockText.pairPasswordEmpty });
    ownInput.current?.focus();
    return true;
  };
  /** False, with the reason shown, when pairing didn't begin. */
  const began = (answer: LockAnswer) => {
    setOwnPassword("");
    if (answer.status === "done") return true;
    if (answer.status === "vaultLocked") void refresh();
    else setFieldError({ own: answer.status === "wrongPassword" ? lockText.wrongPassword(answer.left) : lockText.pairPasswordEmpty });
    return false;
  };
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState("");
  const camera = useRef<HTMLVideoElement>(null);
  const scanner = useRef<IScannerControls | null>(null);
  const qrImageInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const stage = pairing.stage;
  const step = stepFor(stage);
  // First run's copy stays while this form is open (also across React's remount in dev) and goes
  // when the form closes, when pairing starts, or after 60 seconds (lib/firstRun.ts).
  useEffect(() => { keepPairingPassword(); return releasePairingPassword; }, []);

  const acceptQr = (link: string): boolean => {
    if (!link.startsWith("nuvori-pair://v3/") || link.length > 2048) {
      setScanNotice("");
      setError(codeText.thisQrIsnTANuvori);
      return false;
    }
    setError("");
    setFieldError({});
    setSetupLink(link);
    setScanNotice(codeText.qrReadEnterYourPhoneS);
    setScanning(false);
    toast.success(codeText.pairingQrRead);
    window.setTimeout(() => passwordInput.current?.focus(), 0);
    // Already filled in (first run, or typed before scanning): only Continue is left.
    if (passwordInput.current?.value) setScanNotice(firstRunText.qrReadContinue);
    return true;
  };

  const readQrImage = async (file?: File) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setError(authenticatorImportText.imageTooLarge);
      if (qrImageInput.current) qrImageInput.current.value = "";
      return;
    }
    setScanning(false);
    setError("");
    setScanNotice(codeText.readingQrImage);
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const { BrowserQRCodeReader } = await import("@zxing/browser");
      acceptQr((await new BrowserQRCodeReader().decodeFromImageUrl(url)).getText());
    } catch {
      setScanNotice("");
      setError(codeText.couldnTReadAQrFrom);
    } finally {
      if (qrImageInput.current) qrImageInput.current.value = "";
    }
  };

  useEffect(() => {
    if (!scanning) return;
    let closed = false;
    let completed = false;
    setError("");
    setScanNotice(authenticatorImportText.openingCamera);
    import("@zxing/browser").then(async ({ BrowserQRCodeReader }) => {
      if (!camera.current) return;
      const reader = new BrowserQRCodeReader();
      const controls = await reader.decodeFromVideoDevice(undefined, camera.current, (result, _error, liveControls) => {
        if (closed || !result) return;
        if (!acceptQr(result.getText())) return;
        completed = true;
        liveControls.stop();
      });
      if (closed || completed) controls.stop();
      else { scanner.current = controls; setScanNotice(codeText.pointTheCameraAtTheQr); }
    }).catch((failure: unknown) => {
      if (closed) return;
      const name = failure instanceof Error ? failure.name : "";
      const reason = name === "NotAllowedError" ? codeText.cameraAccessWasDenied
        : name === "NotFoundError" ? codeText.noCameraWasFound
        : name === "NotReadableError" ? codeText.theCameraIsBusyOrUnavailable
        : codeText.theCameraCouldnTStart;
      setError(codeText.pasteTheSetupLinkFromYour(reason));
      setScanNotice("");
      setScanning(false);
    });
    return () => { closed = true; scanner.current?.stop(); scanner.current = null; };
  }, [scanning]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (!setupLink.trim()) { setFieldError({ link: codeText.scanTheQrOrPasteThe }); linkInput.current?.focus(); return; }
    if (masterPassword.length < 12) { setFieldError({ password: codeText.enterYourPhoneVaultSMaster }); passwordInput.current?.focus(); return; }
    if (ownMissing()) return;
    setScanning(false);
    setBusy(true);
    setError("");
    setFieldError({});
    try {
      if (!began(await api.startPairing(setupLink.trim(), masterPassword, ownPassword || null))) return;
      toast.info(codeText.connectingToYourPhone);
      setSetupLink("");
      setMasterPassword("");
      forgetPairingPassword();
    } catch (failure) {
      setError(humanError(failure, codeText.pairingCouldnTStart));
    } finally {
      setBusy(false);
    }
  };

  const startReverse = async (event: FormEvent) => {
    event.preventDefault();
    if (masterPassword.length < 12) {
      setFieldError({ password: codeText.enterYourPhoneVaultSMaster2 });
      passwordInput.current?.focus();
      return;
    }
    if (ownMissing()) return;
    setFieldError({});
    setScanning(false);
    setBusy(true);
    setError("");
    try {
      if (!began(await api.startReversePairing(masterPassword, ownPassword || null))) return;
      toast.info(codeText.scanTheQrWithYourPhone);
      setMasterPassword("");
      setSetupLink("");
      forgetPairingPassword();
    } catch (failure) {
      setError(humanError(failure, codeText.couldnTCreateAPairingQr));
    } finally {
      setBusy(false);
    }
  };

  const action = async (command: "approve" | "cancel") => {
    try {
      setError("");
      if (command === "approve") { await api.approvePairing(); toast.info(codeText.codeConfirmedWaitingForYourPhone); }
      else { await api.cancelPairing(); toast.info(codeText.pairingCanceled); }
    } catch (failure) {
      toast.error(failure);
    }
  };

  const ownField = lock?.guardsItems && (
    <PasswordField ref={ownInput} label={lockText.pairPassword} hint={lockText.pairPasswordHint} value={ownPassword} onValue={(value) => { setOwnPassword(value); setFieldError((current) => ({ ...current, own: undefined })); }} autoComplete="off" capsLockWarning error={fieldError.own} />
  );

  return (
    <section className="card card-padded pairing" aria-labelledby="pairing-title">
      <header className="card-header compact">
        <div className="card-heading">
          <div className="connection-title-line">
            <h2 id="pairing-title">{strings.pairWithYourPhone}</h2>
            <InfoButton topic={strings.pairWithYourPhone} title={pagesCleanupText.pairingInfoTitle}>
              <p><strong>{strings.connect}</strong> {pagesCleanupText.pairingConnect}</p>
              <p><strong>{strings.confirmTheCode}</strong> {pagesCleanupText.pairingConfirm}</p>
              <p><strong>{strings.import2}</strong> {pagesCleanupText.pairingImport}</p>
            </InfoButton>
          </div>
          {/* Why pairing is safe: kept in view. */}
          <p>{strings.bothDevicesConfirmTheSameCode}</p>
        </div>
      </header>
      <Stepper step={step} />

      {statusError && <StatusBanner kind="warning">{statusError}</StatusBanner>}
      {stage === "failed" && <StatusBanner kind="error" title={strings.pairingDidnTFinish}>{pairing.message || codeText.startAgainFromYourPhone}</StatusBanner>}
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      <PairingNetworkHint status={pairing} />

      {stage === "confirm" ? (
        <div className="pairing-confirm">
          <p>{pairing.message || codeText.compareThisCodeWithTheOne}</p>
          <output className="pairing-code" aria-label={`Pairing code ${pairing.confirmation.split("").join(" ")}`}>{pairing.confirmation}</output>
          <div className="button-row">
            <Button variant="primary" size="lg" icon={Check} onClick={() => void action("approve")}>{strings.codesMatch}</Button>
            <Button size="lg" onClick={() => void action("cancel")}>{strings.theyDonTMatch}</Button>
          </div>
        </div>
      ) : stage === "offering" ? (
        <div className="pairing-offer">
          <div className="qr-frame"><QRCodeSVG value={pairing.invitation} size={240} marginSize={2} role="img" aria-label={strings.pairingQrForYourPhoneTo} /></div>
          <div className="pairing-offer-text">
            <p>{p2.offering(strings.scanWindowsQr)}</p>
            <p className="muted small">{pairing.message}</p>
            <Button onClick={() => void action("cancel")} icon={X}>{strings.cancel}</Button>
          </div>
        </div>
      ) : stage === "connecting" || stage === "transferring" || stage === "canceling" ? (
        <div className="pairing-progress">
          <div className="pairing-progress-row"><Spinner /><span>{pairing.message || (stage === "transferring" ? codeText.receivingTheEncryptedVaultCopy : codeText.connecting)}</span></div>
          <ProgressBar label={strings.pairingProgress} indeterminate />
          <Button disabled={stage === "canceling"} onClick={() => void action("cancel")} icon={X}>{strings.cancel}</Button>
        </div>
      ) : stage === "paired" ? (
        <StatusBanner kind="success" title={strings.paired}
          action={pairing.conflicts ? <Button size="sm" onClick={() => void router.navigate({ page: "conflicts" })}>Review {pairing.conflicts === 1 ? codeText.t1Conflict : codeText.conflicts(pairing.conflicts)}</Button>
            : pairing.needsReview ? <Button size="sm" onClick={() => void router.navigate({ page: "trash" })}>Review {pairing.needsReview === 1 ? codeText.t1Item : codeText.items2(pairing.needsReview)}</Button> : undefined}>
          {pairing.message || codeText.thisPcAndYourPhoneNow}
        </StatusBanner>
      ) : (
        <>
          <Segmented label={strings.pairingMethod} value={mode} onChange={(value) => { setMode(value); setError(""); setFieldError({}); setScanning(false); }}
            options={[{ value: "scan", label: codeText.scanPhoneSQr, icon: ScanLine }, { value: "show", label: codeText.showQrToPhone, icon: QrCode }]} />
          {mode === "scan" ? (
            <form className="form-stack" onSubmit={(event) => void start(event)} noValidate>
              <StepList steps={p2.scanSteps(strings.createQr)} info={{ title: p2.scanInfoTitle, text: p2.scanInfo }} />
              <div className="button-row">
                <Button icon={scanning ? CameraOff : Camera} onClick={() => { setScanNotice(""); setScanning((value) => !value); }}>{scanning ? authenticatorImportText.stopCamera : authenticatorImportText.useCamera}</Button>
                <Button icon={ImageUp} onClick={() => qrImageInput.current?.click()}>{strings.readQrImage}</Button>
                <input ref={qrImageInput} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label={strings.choosePairingQrImage} onChange={(event) => void readQrImage(event.target.files?.[0])} />
              </div>
              {scanning && <video ref={camera} className="pairing-camera" autoPlay muted playsInline aria-label={strings.cameraPreviewForThePhoneS} />}
              {scanNotice && <p className="muted small" role="status">{scanNotice}</p>}
              <PasswordField ref={linkInput} label={strings.setupLink} value={setupLink} onValue={(value) => { setSetupLink(value); setFieldError((current) => ({ ...current, link: undefined })); }} autoComplete="off" hint={strings.startsWithNuvoriPairV3It} error={fieldError.link} />
              <PasswordField ref={passwordInput} label={strings.phoneSMasterPassword} hint={prefilled && masterPassword ? firstRunText.pairingPasswordFilled : p2.phonePasswordHint} value={masterPassword} onValue={(value) => { setMasterPassword(value); setPrefilled(false); setFieldError((current) => ({ ...current, password: undefined })); }} autoComplete="current-password" capsLockWarning error={fieldError.password} />
              {ownField}
              <div className="form-actions start">
                <Button variant="primary" type="submit" busy={busy}>{strings.continue}</Button>
              </div>
            </form>
          ) : (
            <form className="form-stack" onSubmit={(event) => void startReverse(event)} noValidate>
              <StepList steps={p2.showSteps(strings.showQr, strings.scanWindowsQr)} info={{ title: p2.showInfoTitle, text: p2.showInfo(strings.scanWindowsQr) }} />
              <PasswordField ref={passwordInput} label={strings.phoneSMasterPassword} hint={prefilled && masterPassword ? firstRunText.pairingPasswordFilled : p2.phonePasswordHint} value={masterPassword} onValue={(value) => { setMasterPassword(value); setPrefilled(false); setFieldError({}); }} autoComplete="current-password" capsLockWarning error={fieldError.password} />
              {ownField}
              <div className="form-actions start">
                <Button variant="primary" type="submit" icon={QrCode} busy={busy}>{strings.showQr}</Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
