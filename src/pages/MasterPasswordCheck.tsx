import { useEffect, useState } from "react";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { useRouteState, useRouter } from "../app/router";
import { call } from "../lib/api";
import { cx } from "../lib/format";
import { CHANGE_PASSWORD_SECTION, meterView, refusalText, type MasterPasswordVerdict } from "../lib/masterPasswordCheck";
import { masterPasswordCheckText as text } from "../text/master-password-check";
import { p2ScreensText as p2 } from "../text/p2-screens";
import { InfoButton } from "../components/InfoButton";
import "./p2-screens.css";

/**
 * SEC-4 (master_password_check.rs): every new master password must pass the master password rule,
 * on the create-vault form, Change master password and "Don't remember it?". The screens show the
 * verdict as the person types and check again before saving; the backend refuses a password that
 * fails it in any case. After unlocking with a master password that fails the rule, one prompt
 * offers to change it.
 */

/** The rule's verdict, or null when the check couldn't run (the backend still checks on save). */
export async function checkMasterPassword(password: string): Promise<MasterPasswordVerdict | null> {
  try {
    return await call<MasterPasswordVerdict>("check_master_password", { password });
  } catch {
    return null;
  }
}

/** Why the rule refuses a new master password, or "" when it passes or the check couldn't run. */
export async function masterPasswordRefusal(password: string): Promise<string> {
  const verdict = await checkMasterPassword(password);
  return verdict ? refusalText(verdict) : "";
}

/**
 * The rule's verdict on a new master password, after a short pause in typing. `shown` is the last
 * one, for the strength bar (null while the field is empty); `current` is set only while it is for
 * the password as typed now, for a Save button.
 */
export function useMasterPasswordVerdict(password: string): { shown: MasterPasswordVerdict | null; current: MasterPasswordVerdict | null } {
  const [checked, setChecked] = useState<{ password: string; verdict: MasterPasswordVerdict } | null>(null);
  useEffect(() => {
    if (!password) { setChecked(null); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      void checkMasterPassword(password).then((verdict) => { if (live) setChecked(verdict ? { password, verdict } : null); });
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [password]);
  const shown = password && checked ? checked.verdict : null;
  return { shown, current: checked && checked.password === password ? checked.verdict : null };
}

/** The strength bar under a new master password, in the rule's terms. */
export function MasterPasswordMeter({ verdict }: { verdict: MasterPasswordVerdict | null }) {
  if (!verdict) return null;
  const view = meterView(verdict);
  return (
    <div className="strength" aria-live="polite">
      <div className={cx("strength-bar", `tone-${view.tone}`)} data-score={view.score}>
        {[0, 1, 2, 3].map((index) => <span key={index} className={cx(index < Math.max(1, view.score) && "is-on")} />)}
      </div>
      <span className="strength-label">{view.label}{view.hint ? ` · ${view.hint}` : ""}</span>
    </div>
  );
}

/**
 * Settings > Change master password opens its dialog once when the prompt's Change password led
 * there (`section` CHANGE_PASSWORD_SECTION). Once per unlock: the router forgets on lock.
 */
export function useChangePasswordRequest(requested: boolean, open: (value: boolean) => void) {
  const [handled, setHandled] = useRouteState("masterPasswordChangeHandled", false);
  useEffect(() => {
    if (!requested || handled) return;
    setHandled(true);
    open(true);
  }, [requested, handled, setHandled, open]);
}

/**
 * After a password unlock (Shell mounts only while the vault is unlocked): one prompt when that
 * password fails the rule. The backend decides (`master_password_prompt`): never on a paired PC,
 * whose master password changes only on the managing phone, and at most once every 30 days.
 * Nothing is added to Home.
 */
export function WeakMasterPasswordPrompt() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // No `live` flag: in development React runs this twice, and only the first answer can be true.
    call<boolean>("master_password_prompt").then((show) => { if (show) setOpen(true); }).catch(() => {});
  }, []);
  const change = () => {
    setOpen(false);
    void router.root({ page: "settings", section: CHANGE_PASSWORD_SECTION });
  };
  return (
    <Dialog open={open} onClose={() => setOpen(false)} title={text.promptTitle}
      footer={<>
        <Button variant="ghost" onClick={() => setOpen(false)}>{text.notNow}</Button>
        <Button variant="primary" onClick={change}>{text.changePassword}</Button>
      </>}>
      {/* The risk stays in view; how the check works is behind (i). */}
      <p>
        {p2.weakBody}
        <InfoButton topic={p2.weakInfoTitle} title={p2.weakInfoTitle} className="p2-inline-info">{text.promptNote}</InfoButton>
      </p>
    </Dialog>
  );
}
