import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Check, KeyRound, LifeBuoy, Plus, Printer, Trash2 } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsGroup, SettingsRow } from "../components/Display";
import { ActionRow, DangerRow } from "../components/SettingsKit";
import { Dialog } from "../components/Dialog";
import { PasswordField, TextField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useConfirm } from "../app/confirm";
import { readDismissed, dismissHint } from "../app/recent";
import { useRouteState, useRouter } from "../app/router";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { humanError } from "../lib/errors";
import { kitDate, kitGroups, kitProblem, readKitField, spelled, type KitProblem } from "../lib/recoveryKit";
import { recoveryKitApi as kitApi, type KitStatus, type NewKit } from "../lib/recoveryKitApi";
import { strings } from "../strings";
import { recoveryKitText as text } from "../text/recovery-kit";
import { settingsPagesText as pagesText } from "../text/settings-pages";
import { kitCheckLine } from "../lib/waysBackIn";
import { waysBackInText as waysText } from "../text/ways-back-in";
import "./RecoveryKit.css";

/**
 * Settings > Security > Recovery Kit (recovery_kit_commands.rs, Recovery Kit spec 6 and 7): make a
 * kit, print it and type it back; check it; make a new one; remove it; add one you have. A kit is
 * for this PC only and is never synced. Every change needs the master password; a check needs
 * nothing. While a key or a kit field is on screen, every window is hidden from screen capture.
 */

/** Settings section that opens the kit's page and "Make a new kit" once (after a kit unlock); lib/settingsSections.ts. */
export const RECOVERY_KIT_SECTION = "recovery-kit";
/** The one-time card (spec 7.1) when Drive backup is turned on. */
const DRIVE_CARD = "recoveryKitDrive";

/** Hides every window from screen capture while `on` (spec 7.3), whatever Settings allows. */
export function useKitScreenProtection(on: boolean) {
  useEffect(() => {
    if (!on) return;
    kitApi.protectScreen(true).catch(() => {});
    return () => { kitApi.protectScreen(false).catch(() => {}); };
  }, [on]);
}

function problemText(problem: KitProblem | null): string {
  if (!problem) return "";
  if (problem.kind === "invalid") return text.invalidCharacter(problem.character);
  return problem.kind === "tooShort" ? text.tooShort : text.tooLong;
}

/** Whether `key` can go to the app: 28 characters, each one a kit uses. */
export function kitReady(key: string): boolean {
  return kitProblem(key, true) === null;
}

/**
 * The key field (spec 7.3): plain text, no autocomplete, autocorrect or spell check, capitals,
 * "n of 28 characters" as the person types, and an error once submitted or once 28 are there.
 */
export function KitKeyField({ value, onValue, submitted, error, disabled, label = text.keyLabel, hint, autoFocus }: {
  value: string; onValue: (value: string) => void; submitted: boolean; error?: string; disabled?: boolean; label?: string; hint?: string; autoFocus?: boolean;
}) {
  const field = readKitField(value);
  const message = error || problemText(kitProblem(value, submitted));
  return (
    <TextField label={label} value={value} onValue={onValue} disabled={disabled} error={message || undefined} hint={hint}
      className="mono kit-input" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} data-autofocus autoFocus={autoFocus}
      onDragStart={(event) => event.preventDefault()} onDrop={(event) => event.preventDefault()}
      trailing={<span className="kit-count">{text.count(field.symbols)}</span>} />
  );
}

/** The key in 7 numbered groups of 4, each spelled for a screen reader (spec 1.4 and 7.3). */
function KitKey({ value }: { value: string }) {
  return (
    <ol className="kit-key" aria-label={text.keyLabel}>
      {kitGroups(value).map((group, index) => (
        <li key={index} className="kit-group" aria-label={text.groupLabel(index + 1, spelled(group))}>
          <span className="kit-group-number" aria-hidden="true">{index + 1}</span>
          <span className="kit-group-text mono" aria-hidden="true">{group}</span>
        </li>
      ))}
    </ol>
  );
}

/** The printed page (spec 7.3), only while the key is on screen; the rest of the app isn't printed. */
function PrintableKit({ kit }: { kit: NewKit }) {
  return createPortal(
    <div className="kit-print" aria-hidden="true">
      <h1>{text.printTitle}</h1>
      <dl className="kit-print-facts">
        {kit.deviceName && <><dt>{text.pc}</dt><dd>{kit.deviceName}</dd></>}
        <dt>{text.made}</dt><dd>{kitDate(kit.createdAt)}</dd>
        <dt>{text.kitId}</dt><dd className="mono">{kit.kitId}</dd>
      </dl>
      <h2>{text.keyLabel}</h2>
      <KitKey value={kit.key} />
      <p>{text.explainWarning}</p>
      <h2>{text.printHowTitle}</h2>
      <p>{text.printHow}</p>
      <p>{text.printNever}</p>
    </div>,
    document.body,
  );
}

type MakeStep = "explain" | "password" | "show" | "typeBack";

/** Make a kit, or make a new one (spec 6.2 and 6.4). Nothing is saved until the key is typed back. */
function MakeKitDialog({ open, replacing, onClose, onDone }: { open: boolean; replacing: string; onClose: () => void; onDone: (status: KitStatus) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [step, setStep] = useState<MakeStep>("explain");
  const [password, setPassword] = useState("");
  const [kit, setKit] = useState<NewKit | null>(null);
  const [typed, setTyped] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useKitScreenProtection(open && (step === "show" || step === "typeBack"));

  const reset = useCallback(() => {
    setStep("explain"); setPassword(""); setKit(null); setTyped(""); setSubmitted(false); setError("");
  }, []);
  const close = () => {
    if (busy) return;
    // R is wiped in the app too: nothing was saved.
    if (kit) kitApi.cancel().catch(() => {});
    reset();
    onClose();
  };

  const prepare = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) { setError(text.passwordLead); return; }
    setBusy(true); setError("");
    try {
      setKit(await kitApi.prepare(password));
      setStep("show");
    } catch (failure) {
      setError(humanError(failure, text.failed));
    } finally {
      setPassword("");
      setBusy(false);
    }
  };

  const print = async () => {
    if (!(await confirm({ title: text.printWarningTitle, message: text.printWarning, confirmLabel: text.printAnyway }))) return;
    window.print();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!kitReady(typed)) return;
    setBusy(true); setError("");
    try {
      const status = await kitApi.confirm(typed);
      setTyped("");
      setBusy(false);
      toast.success(replacing ? text.replaced(status.kitId) : text.done(status.kitId));
      reset();
      onDone(status);
    } catch (failure) {
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  const title = step === "show" ? text.showTitle : step === "typeBack" ? text.typeBackTitle : replacing ? text.makeNewTitle : text.makeTitle;
  const footer = step === "explain" ? <>
    <Button variant="ghost" onClick={close}>{strings.cancel}</Button>
    <Button variant="primary" icon={LifeBuoy} onClick={() => setStep("password")}>{replacing ? text.makeNewAction : text.makeAction}</Button>
  </> : step === "password" ? <>
    <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
    <Button variant="primary" type="submit" form="kit-password-form" busy={busy}>{text.continue}</Button>
  </> : step === "show" ? <>
    <Button variant="ghost" onClick={close}>{strings.cancel}</Button>
    <Button icon={Printer} onClick={() => void print()}>{text.print}</Button>
    <Button variant="primary" icon={Check} onClick={() => { setError(""); setStep("typeBack"); }}>{text.written}</Button>
  </> : <>
    <Button variant="ghost" onClick={() => { setTyped(""); setSubmitted(false); setError(""); setStep("show"); }} disabled={busy}>{text.back}</Button>
    <Button variant="primary" type="submit" form="kit-type-back-form" busy={busy}>{text.save}</Button>
  </>;

  return (
    <Dialog open={open} onClose={close} locked={busy} size="md" title={title} footer={footer}>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {step === "explain" && <div className="form-stack">
        <p>{text.explainLead}</p>
        <StatusBanner kind="warning">{text.explainWarning}</StatusBanner>
        <p className="muted">{text.thisPcOnly}</p>
        {replacing && <p>{text.replaces(replacing)} {text.exportedBefore}</p>}
      </div>}
      {step === "password" && <form id="kit-password-form" className="form-stack" onSubmit={(event) => void prepare(event)}>
        <p>{text.passwordLead}</p>
        <PasswordField label={text.masterPassword} value={password} onValue={(value) => { setPassword(value); setError(""); }}
          autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
        {busy && <p className="muted" role="status">{text.preparing}</p>}
      </form>}
      {step === "show" && kit && <div className="form-stack">
        <p>{text.showLead}</p>
        <KitKey value={kit.key} />
        <dl className="kit-facts">
          <div><dt>{text.kitId}</dt><dd className="mono">{kit.kitId}</dd></div>
          <div><dt>{text.made}</dt><dd>{kitDate(kit.createdAt)}</dd></div>
        </dl>
        <p className="muted">{text.thisPcOnly}</p>
        <PrintableKit kit={kit} />
      </div>}
      {step === "typeBack" && <form id="kit-type-back-form" className="form-stack" onSubmit={(event) => void save(event)}>
        <p>{text.typeBackLead}</p>
        <KitKeyField value={typed} onValue={(value) => { setTyped(value); setError(""); }} submitted={submitted} disabled={busy} />
        {busy && <p className="muted" role="status">{text.saving}</p>}
      </form>}
    </Dialog>
  );
}

/** Check my kit (spec 6.3): no password, nothing written. */
function CheckKitDialog({ open, onClose, onChecked }: { open: boolean; onClose: () => void; onChecked?: () => void }) {
  const [key, setKey] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  useKitScreenProtection(open);
  const close = () => { if (busy) return; setKey(""); setSubmitted(false); setError(""); setResult(""); onClose(); };

  const check = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true); setResult("");
    if (!kitReady(key)) return;
    setBusy(true); setError("");
    try {
      const checked = await kitApi.check(key);
      setKey(""); setSubmitted(false);
      setResult(text.checked(checked.kitId, kitDate(checked.createdAt)));
      onChecked?.();
    } catch (failure) {
      setError(humanError(failure, text.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} locked={busy} title={text.checkTitle} description={text.checkLead}
      footer={<>
        <Button variant="ghost" onClick={close} disabled={busy}>{text.close}</Button>
        <Button variant="primary" type="submit" form="kit-check-form" busy={busy}>{text.checkAction}</Button>
      </>}>
      <form id="kit-check-form" className="form-stack" onSubmit={(event) => void check(event)}>
        {result && <StatusBanner kind="success">{result}</StatusBanner>}
        <KitKeyField value={key} onValue={(value) => { setKey(value); setError(""); setResult(""); }} submitted={submitted} error={error} disabled={busy} />
      </form>
    </Dialog>
  );
}

/** Remove (spec 6.5): confirm, then the master password. */
function RemoveKitDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (status: KitStatus) => void }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { if (busy) return; setPassword(""); setError(""); onClose(); };

  const remove = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) { setError(text.passwordLead); return; }
    setBusy(true); setError("");
    try {
      const status = await kitApi.remove(password);
      setPassword(""); setBusy(false);
      toast.success(text.removed);
      onDone(status);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} locked={busy} title={text.removeTitle} description={text.removeBody}
      footer={<>
        <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
        <Button variant="danger" type="submit" form="kit-remove-form" icon={Trash2} busy={busy}>{text.removeAction}</Button>
      </>}>
      <form id="kit-remove-form" className="form-stack" onSubmit={(event) => void remove(event)}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <p className="muted">{text.exportedBefore}</p>
        <PasswordField label={text.masterPassword} value={password} onValue={(value) => { setPassword(value); setError(""); }}
          autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
      </form>
    </Dialog>
  );
}

/** Add a kit you have (spec 6.6): the key and the master password. */
function AddKitDialog({ open, replacing, onClose, onDone }: { open: boolean; replacing: string; onClose: () => void; onDone: (status: KitStatus) => void }) {
  const toast = useToast();
  const [key, setKey] = useState("");
  const [password, setPassword] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useKitScreenProtection(open);
  const close = () => { if (busy) return; setKey(""); setPassword(""); setSubmitted(false); setError(""); onClose(); };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!kitReady(key)) return;
    if (!password) { setError(text.passwordLead); return; }
    setBusy(true); setError("");
    try {
      const status = await kitApi.add(key, password);
      setKey(""); setPassword(""); setSubmitted(false); setBusy(false);
      toast.success(text.added(status.kitId));
      onDone(status);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} locked={busy} size="md" title={text.addTitle} description={text.addLead}
      footer={<>
        <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="kit-add-form" busy={busy}>{text.addAction}</Button>
      </>}>
      <form id="kit-add-form" className="form-stack" onSubmit={(event) => void add(event)}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        {replacing && <p className="muted">{text.addReplaces(replacing)} {text.exportedBefore}</p>}
        <KitKeyField value={key} onValue={(value) => { setKey(value); setError(""); }} submitted={submitted} disabled={busy} />
        <PasswordField label={text.masterPassword} value={password} onValue={(value) => { setPassword(value); setError(""); }}
          autoComplete="current-password" capsLockWarning disabled={busy} />
      </form>
    </Dialog>
  );
}

type Open = "" | "make" | "check" | "remove" | "add";

/** This PC's kit, for the Settings list's row: null while checking, or when Nuvori can't tell. */
export function useKitStatus(): KitStatus | null {
  const [status, setStatus] = useState<KitStatus | null>(null);
  useEffect(() => {
    let live = true;
    kitApi.status().then((next) => { if (live) setStatus(next); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return status;
}

/**
 * Settings > Recovery Kit: the kit's state, with Make a kit as the page's one main action while
 * there is none; then Check, Make a new kit or Add a kit you have; Remove last, in red. `request`
 * opens "Make a new kit" once (after a kit unlock set a new password).
 */
export function RecoveryKitRows({ request = false }: { request?: boolean }) {
  const [status, setStatus] = useState<KitStatus | null>(null);
  const [open, setOpen] = useState<Open>("");
  const [handled, setHandled] = useRouteState("recoveryKitHandled", false);
  useEffect(() => { kitApi.status().then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => {
    if (!request || handled || !status) return;
    setHandled(true);
    if (status.state !== "unsupported") setOpen("make");
  }, [request, handled, setHandled, status]);

  const done = (next: KitStatus) => { setStatus(next); setOpen(""); };
  const on = status?.state === "on";
  const none = status?.state === "none";
  const description = !status ? text.rowChecking
    : status.state === "on" ? pagesText.kitOn(status.kitId, kitDate(status.createdAt))
    : status.state === "unsupported" ? text.rowNewer : pagesText.kitOff;

  // After about a year without a check, one line with Check the kit (Ways back in), as the backup check after 6 months.
  const due = on ? kitCheckLine(status.createdAt, status.checkedAt ?? 0, Date.now()) : null;

  return (
    <>
      {due && <StatusBanner kind="info" action={<Button size="sm" onClick={() => setOpen("check")}>{pagesText.kitCheck}</Button>}>{due}</StatusBanner>}
      <SettingsGroup>
        <SettingsRow icon={KeyRound} title={text.title} description={description} id={`settings-${RECOVERY_KIT_SECTION}`}
          info={{ title: text.title, text: pagesText.kitInfo }}
          control={none ? <Button size="sm" variant="primary" icon={LifeBuoy} onClick={() => setOpen("make")}>{text.make}</Button> : undefined} />
        {on && <ActionRow icon={Check} title={pagesText.kitCheck} onClick={() => setOpen("check")}
          description={status.checkedAt ? waysText.kitLastCheck(kitDate(status.checkedAt)) : waysText.kitNeverChecked} />}
        {on && <ActionRow icon={LifeBuoy} title={text.makeNew} onClick={() => setOpen("make")} />}
        {none && <ActionRow icon={Plus} title={text.addExisting} onClick={() => setOpen("add")} />}
        {on && <DangerRow icon={Trash2} title={pagesText.kitRemove} onClick={() => setOpen("remove")} />}
      </SettingsGroup>
      <MakeKitDialog open={open === "make"} replacing={on ? status.kitId : ""} onClose={() => setOpen("")} onDone={done} />
      <CheckKitDialog open={open === "check"} onClose={() => setOpen("")} onChecked={() => void kitApi.status().then(setStatus).catch(() => {})} />
      <RemoveKitDialog open={open === "remove"} onClose={() => setOpen("")} onDone={done} />
      <AddKitDialog open={open === "add"} replacing={on ? status.kitId : ""} onClose={() => setOpen("")} onDone={done} />
    </>
  );
}

/**
 * After an unlock, once: a kit the unlock check removed (spec 3.5), or, after a new master password
 * was set with the kit, the offer of a new kit, with no pressure. On a paired PC the kit opened,
 * that password arrives later, through the switch to the phone's password, so the notices are read
 * again when a switch ends.
 */
export function RecoveryKitNotice() {
  const router = useRouter();
  const { snapshot } = useVault();
  const switching = Boolean(snapshot.masterPasswordSwitch);
  const [notice, setNotice] = useState<"" | "removed" | "offer">("");
  useEffect(() => {
    // No `live` flag: in development React runs this twice, and only the first answer has notices.
    kitApi.notices().then((notices) => {
      if (notices.offerNewKit) setNotice("offer");
      else if (notices.removed) setNotice("removed");
    }).catch(() => {});
  }, [switching]);
  const makeNew = () => {
    setNotice("");
    void router.root({ page: "settings", section: RECOVERY_KIT_SECTION });
  };
  if (notice === "removed") {
    return (
      <Dialog open onClose={() => setNotice("")} title={text.removedNoticeTitle}
        footer={<Button variant="primary" onClick={() => setNotice("")}>{text.ok}</Button>}>
        <p>{text.removedNotice}</p>
      </Dialog>
    );
  }
  return (
    <Dialog open={notice === "offer"} onClose={() => setNotice("")} title={text.offerTitle}
      footer={<>
        <Button variant="ghost" onClick={() => setNotice("")}>{text.notNow}</Button>
        <Button variant="primary" onClick={makeNew}>{text.makeNew}</Button>
      </>}>
      <p>{text.offerBody}</p>
    </Dialog>
  );
}

/**
 * The Backups page's one card when Google Drive backup is turned on (spec 7.1): shown once, only
 * when this PC has no kit, and never again, whatever the person picks.
 */
export function RecoveryKitDriveCard({ turnedOn }: { turnedOn: boolean }) {
  const router = useRouter();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!turnedOn || readDismissed().includes(DRIVE_CARD)) return;
    let live = true;
    kitApi.status().then((status) => {
      if (!live || status.state !== "none") return;
      dismissHint(DRIVE_CARD);
      setShow(true);
    }).catch(() => {});
    return () => { live = false; };
  }, [turnedOn]);
  if (!show) return null;
  return (
    <StatusBanner kind="info" title={text.driveCardTitle} action={<>
      <Button size="sm" variant="ghost" onClick={() => setShow(false)}>{text.notNow}</Button>
      <Button size="sm" variant="primary" onClick={() => { setShow(false); void router.root({ page: "settings", section: RECOVERY_KIT_SECTION }); }}>{text.make}</Button>
    </>}>{text.driveCardBody}</StatusBanner>
  );
}

/** "Use this Recovery Kit on this PC too?" after a restore with the kit (spec 5.3), once. */
export function AddRestoredKitDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => {
    if (busy) return;
    setPassword(""); setError("");
    kitApi.forgetRestored().catch(() => {});
    onClose();
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) { setError(text.passwordLead); return; }
    setBusy(true); setError("");
    try {
      const status = await kitApi.addRestored(password);
      setPassword(""); setBusy(false);
      toast.success(text.added(status.kitId));
      onClose();
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, text.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} locked={busy} title={text.restoreOfferTitle} description={text.restoreOfferBody}
      footer={<>
        <Button variant="ghost" onClick={close} disabled={busy}>{text.notNow}</Button>
        <Button variant="primary" type="submit" form="kit-restored-form" busy={busy}>{text.addAction}</Button>
      </>}>
      <form id="kit-restored-form" className="form-stack" onSubmit={(event) => void add(event)}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <p className="muted">{text.explainWarning}</p>
        <PasswordField label={text.masterPassword} value={password} onValue={(value) => { setPassword(value); setError(""); }}
          autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
      </form>
    </Dialog>
  );
}
