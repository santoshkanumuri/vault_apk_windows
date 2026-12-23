import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { PasswordField } from "../../components/Field";
import { lockText as text } from "../../text/lock";

type Props = {
  label?: string;
  danger?: boolean;
  busy: boolean;
  /** Why the last one opened nothing. */
  error: string;
  onPassword: (password: string) => void;
  onCancel: () => void;
  /** Left of the buttons. */
  aside?: ReactNode;
};

/** The master password at a locked item, or before the lock code changes. It leaves this component as it is sent. */
export function PasswordForm({ label = text.go, danger, busy, error, onPassword, onCancel, aside }: Props) {
  const [password, setPassword] = useState("");
  const [empty, setEmpty] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  // A disabled field loses the focus; a wrong password gives it back.
  useEffect(() => { if (!busy && error) input.current?.focus(); }, [busy, error]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!password) { setEmpty(true); input.current?.focus(); return; }
    setPassword("");
    onPassword(password);
  };
  return (
    <form className="lock-password" onSubmit={submit} noValidate>
      <PasswordField ref={input} label={text.masterPassword} name="masterPassword" value={password} autoComplete="current-password" disabled={busy} capsLockWarning
        error={empty ? text.enterPassword : password ? undefined : error || undefined} onValue={(value) => { setPassword(value); setEmpty(false); }} />
      <div className="lock-password-actions">
        {aside}
        <Button variant="ghost" onClick={onCancel}>{text.cancel}</Button>
        <Button type="submit" variant={danger ? "danger" : "primary"} busy={busy}>{label}</Button>
      </div>
    </form>
  );
}
