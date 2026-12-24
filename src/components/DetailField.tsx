import { useState, type ReactNode } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useCopy, type CopyValue } from "../app/clipboard";
import { cx } from "../lib/format";
import { IconButton } from "./Button";
import { codeText } from "../strings";

export function CopyButton({ value, label, secret, message, size = "md", variant = "ghost", onCopied }: { value: string | (() => Promise<CopyValue> | CopyValue); label: string; secret?: boolean; message?: string; size?: "sm" | "md"; variant?: "ghost" | "secondary"; onCopied?: () => void }) {
  const copy = useCopy();
  const [done, setDone] = useState(false);
  return (
    <IconButton label={codeText.copy(label.toLowerCase())} icon={done ? Check : Copy} size={size} variant={variant} className={cx(done && "is-done")}
      onClick={async (event) => {
        event.stopPropagation();
        if (await copy(value, { label, secret, message })) {
          setDone(true);
          onCopied?.();
          window.setTimeout(() => setDone(false), 1400);
        }
      }} />
  );
}

type DetailFieldProps = {
  label: string;
  value: string;
  /** Hidden until revealed. Reveal state resets when the view closes. */
  secret?: boolean;
  /** What the masked value looks like, e.g. "•••• 4242". */
  masked?: string;
  /** Text shown when revealed, if different from the copied value (e.g. grouped card number). */
  display?: string;
  copy?: boolean;
  /** Shown, but copied as a secret: a locked item's text. */
  copySecret?: boolean;
  copyValue?: string;
  mono?: boolean;
  multiline?: boolean;
  extra?: ReactNode;
  /** After a copy that worked, e.g. to count a use of the login ("Most used"). */
  onCopied?: () => void;
};

export function DetailField({ label, value, secret, masked, display, copy = true, copySecret, copyValue, mono, multiline, extra, onCopied }: DetailFieldProps) {
  const [revealed, setRevealed] = useState(false);
  const empty = !value;
  const shown = empty ? codeText.notSet : secret && !revealed ? (masked ?? "••••••••••") : (display ?? value);
  return (
    <div className="detail-field">
      <div className="detail-field-text">
        <span className="detail-label">{label}</span>
        <span className={cx("detail-value", mono && "mono", multiline && "multiline", empty && "is-empty", secret && !revealed && !empty && "is-masked")}>{shown}</span>
      </div>
      <div className="detail-actions">
        {extra}
        {secret && !empty && <IconButton label={revealed ? codeText.hide(label.toLowerCase()) : codeText.show(label.toLowerCase())} icon={revealed ? EyeOff : Eye} aria-pressed={revealed} onClick={() => setRevealed((current) => !current)} />}
        {copy && !empty && <CopyButton value={copyValue ?? value} label={label} secret={secret || copySecret} onCopied={onCopied} />}
      </div>
    </div>
  );
}
