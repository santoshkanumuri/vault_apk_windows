import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Check, Copy, Eye, EyeOff, Fingerprint } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { DetailField } from "../../components/DetailField";
import { Dialog } from "../../components/Dialog";
import { PasswordField } from "../../components/Field";
import { StatusBanner } from "../../components/Status";
import { usePreferences } from "../../app/settings";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { call, type EntryDraft, type VaultEntry } from "../../lib/api";
import { humanError } from "../../lib/errors";
import { cx } from "../../lib/format";
import { strings } from "../../strings";
import { cardCodeText as text } from "../../text/card-code";
import { p2EntryText } from "../../text/p2-entry";

// CARD-1: a card's security code is shown or copied only after Windows Hello or the master
// password, with a one-minute grace that the backend keeps (card_code.rs). The item list carries
// `hasSecurityCode`, never the code; these commands refuse with "needsCheck" until a check is fresh.

type CodeAccess = { status: "needsCheck" } | { status: "shown"; code: string } | { status: "copied" } | { status: "noCode" };

const revealCode = (id: string) => call<CodeAccess>("reveal_card_security_code", { id });
const copyCode = (id: string, clearAfterSeconds: number) => call<CodeAccess>("copy_card_security_code", { id, clearAfterSeconds });
/** Windows Hello without a password; the master password with one. Starts a new grace minute. */
const checkForCode = (password?: string) => call<void>("check_for_card_code", { password: password ?? null });
const helloAvailable = () => call<boolean>("hello_available");

type CheckFn = () => Promise<boolean>;
const CheckContext = createContext<CheckFn | null>(null);

/** Hosts the "Confirm it's you" dialog for the whole app, as ConfirmProvider does for questions. */
export function CardCodeCheckProvider({ children }: { children: ReactNode }) {
  const { unlocked } = useVault();
  const [open, setOpen] = useState(false);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);
  const check = useCallback<CheckFn>(() => new Promise<boolean>((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    setOpen(true);
  }), []);
  const finish = useCallback((confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOpen(false);
  }, []);
  // A lock (auto-lock, Ctrl+L, the tray) cancels the check: the backend would refuse it anyway.
  useEffect(() => { if (!unlocked) finish(false); }, [unlocked, finish]);
  return (
    <CheckContext.Provider value={check}>
      {children}
      {open && unlocked && <CheckDialog onDone={finish} />}
    </CheckContext.Provider>
  );
}

/** Windows Hello starts on its own when this PC has it; the master password always works. */
function CheckDialog({ onDone }: { onDone: (confirmed: boolean) => void }) {
  const [hello, setHello] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"" | "hello" | "password">("");
  const [error, setError] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  const startHello = async () => {
    setBusy("hello"); setError("");
    try {
      await checkForCode();
      onDone(true);
    } catch {
      setBusy("");
      setError(text.helloFailed);
      window.setTimeout(() => passwordRef.current?.focus(), 0);
    }
  };

  useEffect(() => {
    let cancelled = false;
    helloAvailable().then((available) => {
      if (cancelled || !available) return;
      setHello(true);
      if (!started.current) { started.current = true; void startHello(); }
    }).catch(() => { /* The master password still works. */ });
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!password) { setError(text.enterPassword); passwordRef.current?.focus(); return; }
    setBusy("password"); setError("");
    try {
      await checkForCode(password);
      setPassword("");
      onDone(true);
    } catch (failure) {
      setPassword("");
      setBusy("");
      setError(humanError(failure, text.wrongPassword));
      window.setTimeout(() => passwordRef.current?.focus(), 0);
    }
  };

  return (
    <Dialog open title={text.checkTitle} description={text.checkDescription} onClose={() => onDone(false)} locked={busy !== ""}
      footer={<>
        <Button variant="ghost" onClick={() => onDone(false)} disabled={busy !== ""}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="card-code-check-form" busy={busy === "password"} disabled={busy !== ""}>{text.confirm}</Button>
      </>}>
      <form id="card-code-check-form" className="form-stack" onSubmit={(event) => void submit(event)} noValidate>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        {busy === "hello" && <StatusBanner kind="info">{text.checking}</StatusBanner>}
        {hello && <Button variant="secondary" block icon={Fingerprint} busy={busy === "hello"} disabled={busy !== ""} onClick={() => void startHello()}>{text.useHello}</Button>}
        <PasswordField ref={passwordRef} label={strings.masterPassword} name="masterPassword" value={password} autoComplete="current-password"
          onValue={(value) => { setPassword(value); if (error) setError(""); }} disabled={busy !== ""} capsLockWarning data-autofocus />
      </form>
    </Dialog>
  );
}

/** Shows or copies a card's security code, asking for a check first when the backend wants one. */
export function useCardSecurityCode() {
  const check = useContext(CheckContext);
  const toast = useToast();
  const { clipboardSeconds } = usePreferences();
  return useMemo(() => {
    /** The result, or null when the user cancelled the check. */
    const withCheck = async (attempt: () => Promise<CodeAccess>): Promise<CodeAccess | null> => {
      const first = await attempt();
      if (first.status !== "needsCheck") return first;
      if (!check || !(await check())) return null;
      const second = await attempt();
      if (second.status === "needsCheck") throw new Error(text.notConfirmed);
      return second;
    };
    return {
      /** The code, or null (cancelled, none saved, or failed: a toast says which). */
      reveal: async (id: string): Promise<string | null> => {
        try {
          const result = await withCheck(() => revealCode(id));
          if (result?.status === "shown") return result.code;
          if (result?.status === "noCode") toast.warning(text.noCode);
        } catch (failure) {
          toast.error(failure, text.couldntShow);
        }
        return null;
      },
      /** The backend copies it, kept out of clipboard history and cleared as set in Settings. */
      copy: async (id: string): Promise<boolean> => {
        try {
          const result = await withCheck(() => copyCode(id, clipboardSeconds));
          if (result?.status === "copied") { toast.success(text.copied); return true; }
          if (result?.status === "noCode") toast.warning(text.noCode);
        } catch (failure) {
          toast.error(failure, text.couldntCopy);
        }
        return false;
      },
    };
  }, [check, toast, clipboardSeconds]);
}

/** The card page's security code row: hidden until shown, and both Show and Copy ask first. */
export function CardSecurityCodeField({ entry }: { entry: VaultEntry }) {
  const access = useCardSecurityCode();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "show" | "copy">("");
  const [copied, setCopied] = useState(false);
  // Hidden again when another card opens or this one changes.
  useEffect(() => { setCode(null); }, [entry.id, entry.updatedAt]);
  if (!entry.hasSecurityCode) return <DetailField label={strings.securityCode} value="" secret mono />;

  const toggle = async () => {
    if (code !== null) { setCode(null); return; }
    setBusy("show");
    const shown = await access.reveal(entry.id);
    setBusy("");
    if (shown !== null) setCode(shown);
  };
  const copy = async () => {
    setBusy("copy");
    const done = await access.copy(entry.id);
    setBusy("");
    if (done) { setCopied(true); window.setTimeout(() => setCopied(false), 1400); }
  };

  return (
    <div className="detail-field">
      <div className="detail-field-text">
        <span className="detail-label">{strings.securityCode}</span>
        <span className={cx("detail-value", "mono", code === null && "is-masked")}>{code ?? "•••"}</span>
      </div>
      <div className="detail-actions">
        <IconButton label={code === null ? text.show : text.hide} icon={code === null ? Eye : EyeOff} aria-pressed={code !== null} busy={busy === "show"} disabled={busy !== ""} onClick={() => void toggle()} />
        <IconButton label={text.copyAction} icon={copied ? Check : Copy} className={cx(copied && "is-done")} busy={busy === "copy"} disabled={busy !== ""}
          onClick={(event) => { event.stopPropagation(); void copy(); }} />
      </div>
    </div>
  );
}

type SetDraft = <K extends keyof EntryDraft>(key: K, value: EntryDraft[K]) => void;

/**
 * The editor's security code. A saved code isn't in the draft: typing replaces it, and "Show saved
 * code" (after a check) puts it in the draft to change or clear. Untouched, the saved code stays.
 */
export function CardSecurityCodeInput({ id, saved, draft, set }: { id?: string; saved: boolean; draft: EntryDraft; set: SetDraft }) {
  const access = useCardSecurityCode();
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const keeping = saved && !draft.securityCodeChanged;

  const change = (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, 4);
    set("fourthValue", digits);
    // Emptying a code that was never shown means "keep the saved one"; after showing it, it removes it.
    set("securityCodeChanged", saved && !shown && digits === "" ? undefined : true);
  };

  const showSaved = async () => {
    if (!id) return;
    setBusy(true);
    const code = await access.reveal(id);
    setBusy(false);
    if (code === null) return;
    setShown(true);
    set("fourthValue", code);
    set("securityCodeChanged", true);
  };

  return (
    <PasswordField label={strings.securityCode} value={keeping ? "" : draft.fourthValue} onValue={change} inputMode="numeric" autoComplete="off"
      placeholder={keeping ? "•••" : undefined} hint={keeping ? p2EntryText.savedCodeHint : undefined}
      trailing={keeping && id ? <button type="button" className="link-button" disabled={busy} onClick={() => void showSaved()}>{text.showSaved}</button> : undefined} />
  );
}
