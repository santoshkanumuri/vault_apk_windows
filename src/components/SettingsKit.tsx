import { useId, type ReactNode } from "react";
import { TriangleAlert, type LucideIcon } from "lucide-react";
import { SettingsRow } from "./Display";
import { Toggle } from "./Field";
import { Spinner } from "./Spinner";
import type { InfoContent } from "./InfoButton";
import "./SettingsKit.css";

/*
 * The rows Settings is built from, on top of Display.tsx's SettingsRow: a switch row that toggles
 * from anywhere on it, a row with a dropdown, a red row for a destructive action, and the short
 * warning a row may keep visible. One look for every setting, so pages differ only in what they hold.
 */

type CommonRow = { icon?: LucideIcon; title: string; description?: ReactNode; info?: InfoContent; id?: string; children?: ReactNode };

/**
 * A setting that is on or off. The switch is the keyboard's way in (Tab, then Space); a click
 * anywhere else on the row toggles it too. `extra` goes before the switch (a shortcut's dropdown).
 */
export function ToggleRow({ icon, title, description, info, id, children, checked, onChange, disabled, label, extra }: CommonRow & {
  checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label?: string; extra?: ReactNode;
}) {
  const describedBy = useId();
  return (
    <SettingsRow icon={icon} title={title} description={description} info={info} id={id} descriptionId={description ? describedBy : undefined}
      disabled={disabled} onRowClick={() => onChange(!checked)}
      control={<span className="row-inline">{extra}<Toggle label={label ?? title} checked={checked} disabled={disabled} describedBy={description ? describedBy : undefined} onChange={onChange} /></span>}>
      {children}
    </SettingsRow>
  );
}

export type SelectOption<T extends string | number> = { value: T; label: string };

/** A setting with one choice from a short list, as a dropdown at the row's end. */
export function SelectRow<T extends string | number>({ icon, title, description, info, id, children, value, options, onChange, disabled, label }: CommonRow & {
  value: T; options: ReadonlyArray<SelectOption<T>>; onChange: (value: T) => void; disabled?: boolean; label?: string;
}) {
  const describedBy = useId();
  return (
    <SettingsRow icon={icon} title={title} description={description} info={info} id={id} descriptionId={description ? describedBy : undefined}
      control={<ChoiceSelect label={label ?? title} value={value} options={options} onChange={onChange} disabled={disabled} describedBy={description ? describedBy : undefined} />}>
      {children}
    </SettingsRow>
  );
}

/** The dropdown itself, for a row that has another control too (a shortcut's switch). */
export function ChoiceSelect<T extends string | number>({ label, value, options, onChange, disabled, describedBy }: {
  label: string; value: T; options: ReadonlyArray<SelectOption<T>>; onChange: (value: T) => void; disabled?: boolean; describedBy?: string;
}) {
  const numeric = typeof value === "number";
  return (
    <select className="input select select-compact" aria-label={label} aria-describedby={describedBy} value={value} disabled={disabled}
      onChange={(event) => {
        const raw = event.target.value;
        const picked = options.find((option) => String(option.value) === raw);
        if (picked) onChange(picked.value);
        else if (numeric) onChange(Number(raw) as T);
      }}>
      {options.map((option) => <option key={String(option.value)} value={option.value}>{option.label}</option>)}
    </select>
  );
}

/**
 * A destructive action: red, the whole row one button, last on its page. `onClick` asks first (the
 * app's confirm dialog, or the action's own dialog) and says what is lost.
 */
export function DangerRow({ icon, title, description, id, children, onClick, busy, disabled }: Omit<CommonRow, "info"> & {
  onClick: () => void; busy?: boolean; disabled?: boolean;
}) {
  return (
    <SettingsRow icon={icon} title={title} description={description} id={id} danger trailing="none"
      value={busy ? <Spinner size={16} /> : undefined} disabled={disabled || busy} onClick={onClick}>
      {children}
    </SettingsRow>
  );
}

/** A row that runs an action or opens a dialog: the whole row is the button, with no chevron. */
export function ActionRow({ icon, title, description, info, id, children, onClick, busy, disabled, value }: CommonRow & {
  onClick: () => void; busy?: boolean; disabled?: boolean; value?: ReactNode;
}) {
  return (
    <SettingsRow icon={icon} title={title} description={description} info={info} id={id} trailing="none"
      value={busy ? <Spinner size={16} /> : value} disabled={disabled || busy} onClick={onClick}>
      {children}
    </SettingsRow>
  );
}

/** A short warning kept visible in a row's supporting line. */
export function RowWarning({ children }: { children: ReactNode }) {
  return <span className="row-warning"><TriangleAlert aria-hidden="true" /><span>{children}</span></span>;
}
