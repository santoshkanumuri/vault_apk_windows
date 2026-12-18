import { useEffect, useId, useRef, useState, type ComponentPropsWithRef, type ComponentType, type KeyboardEvent, type ReactNode } from "react";
import { Eye, EyeOff, TriangleAlert } from "lucide-react";
import { cx } from "../lib/format";
import { codeText, passwordImportText } from "../strings";
import { InfoButton, type InfoContent } from "./InfoButton";
import "../pages/items/p2-entry.css";

type FieldShellProps = { label: string; hint?: ReactNode; error?: string; id: string; children: ReactNode; className?: string; trailing?: ReactNode; info?: InfoContent };

/** `info` puts an (i) button beside the label, for the longer explanation a hint line would otherwise hold. */
function FieldShell({ label, hint, error, id, children, className, trailing, info }: FieldShellProps) {
  return (
    <div className={cx("field", error && "has-error", className)}>
      <div className="field-label-row">
        {info
          ? <span className="field-label-info"><label htmlFor={id}>{label}</label><InfoButton topic={info.topic ?? label} title={info.title}>{info.text}</InfoButton></span>
          : <label htmlFor={id}>{label}</label>}
        {trailing}
      </div>
      {children}
      {error ? <p className="field-error" id={`${id}-error`}>{error}</p> : hint ? <p className="field-hint" id={`${id}-hint`}>{hint}</p> : null}
    </div>
  );
}

type TextFieldProps = Omit<ComponentPropsWithRef<"input">, "onChange"> & { label: string; hint?: ReactNode; error?: string; onValue?: (value: string) => void; onChange?: ComponentPropsWithRef<"input">["onChange"]; trailing?: ReactNode; fieldClassName?: string; info?: InfoContent };

export function TextField({ label, hint, error, id, onValue, onChange, trailing, fieldClassName, info, ...rest }: TextFieldProps) {
  const auto = useId();
  const fieldId = id ?? auto;
  return (
    <FieldShell label={label} hint={hint} error={error} id={fieldId} trailing={trailing} className={fieldClassName} info={info}>
      <input {...rest} id={fieldId} className={cx("input", rest.className)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined}
        onChange={(event) => { onChange?.(event); onValue?.(event.target.value); }} />
    </FieldShell>
  );
}

type TextAreaProps = Omit<ComponentPropsWithRef<"textarea">, "onChange"> & { label: string; hint?: ReactNode; error?: string; onValue: (value: string) => void; fieldClassName?: string };

export function TextArea({ label, hint, error, id, onValue, fieldClassName, rows = 4, ...rest }: TextAreaProps) {
  const auto = useId();
  const fieldId = id ?? auto;
  return (
    <FieldShell label={label} hint={hint} error={error} id={fieldId} className={fieldClassName}>
      <textarea {...rest} rows={rows} id={fieldId} className={cx("input", "textarea", rest.className)} aria-invalid={error ? true : undefined} onChange={(event) => onValue(event.target.value)} />
    </FieldShell>
  );
}

type SelectFieldProps = Omit<ComponentPropsWithRef<"select">, "onChange"> & { label: string; hint?: ReactNode; onValue: (value: string) => void; options: ReadonlyArray<{ value: string; label: string }>; fieldClassName?: string; info?: InfoContent };

export function SelectField({ label, hint, id, onValue, options, fieldClassName, info, ...rest }: SelectFieldProps) {
  const auto = useId();
  const fieldId = id ?? auto;
  return (
    <FieldShell label={label} hint={hint} id={fieldId} className={fieldClassName} info={info}>
      <select {...rest} id={fieldId} className={cx("input", "select", rest.className)} onChange={(event) => onValue(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </FieldShell>
  );
}

type PasswordInputProps = Omit<ComponentPropsWithRef<"input">, "type"> & { label: string; capsLockWarning?: boolean; revealable?: boolean };

/** Password input with a reveal toggle and an optional Caps Lock warning. Reveal resets when cleared or disabled. */
export function PasswordInput({ label, capsLockWarning, revealable = true, className, ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const [caps, setCaps] = useState(false);
  useEffect(() => { if (props.value === "" || props.disabled) setVisible(false); }, [props.value, props.disabled]);
  const checkCaps = (event: KeyboardEvent<HTMLInputElement>) => {
    if (capsLockWarning && typeof event.getModifierState === "function") setCaps(event.getModifierState("CapsLock"));
  };
  return (
    <>
      <div className="secret-input">
        <input {...props} className={cx("input", className)} type={visible && !props.disabled ? "text" : "password"} spellCheck={false}
          onKeyDown={(event) => { checkCaps(event); props.onKeyDown?.(event); }}
          onKeyUp={(event) => { checkCaps(event); props.onKeyUp?.(event); }}
          onBlur={(event) => { setCaps(false); props.onBlur?.(event); }} />
        {revealable && <button className="secret-toggle" type="button" disabled={props.disabled} aria-label={`${visible ? "Hide" : "Show"} ${label}`} title={visible ? codeText.hide2 : passwordImportText.filter} aria-pressed={visible} aria-controls={props.id} onClick={() => setVisible((current) => !current)}>
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>}
      </div>
      {capsLockWarning && caps && <p className="caps-warning" role="status"><TriangleAlert aria-hidden="true" /> Caps Lock is on</p>}
    </>
  );
}

type PasswordFieldProps = PasswordInputProps & { hint?: ReactNode; error?: string; fieldClassName?: string; trailing?: ReactNode; onValue?: (value: string) => void; info?: InfoContent };

export function PasswordField({ label, hint, error, id, fieldClassName, trailing, onValue, onChange, info, ...rest }: PasswordFieldProps) {
  const auto = useId();
  const fieldId = id ?? auto;
  return (
    <FieldShell label={label} hint={hint} error={error} id={fieldId} className={fieldClassName} trailing={trailing} info={info}>
      <PasswordInput {...rest} id={fieldId} label={label.toLowerCase()} aria-invalid={error ? true : undefined}
        onChange={(event) => { onChange?.(event); onValue?.(event.target.value); }} />
    </FieldShell>
  );
}

export function Toggle({ checked, onChange, label, disabled, id, describedBy }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean; id?: string; describedBy?: string }) {
  return (
    <button type="button" role="switch" id={id} aria-checked={checked} aria-label={label} aria-describedby={describedBy} disabled={disabled} className={cx("switch", checked && "is-on")} onClick={() => onChange(!checked)}>
      <span className="switch-thumb" aria-hidden="true" />
    </button>
  );
}

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label, size }: { value: T; onChange: (value: T) => void; options: ReadonlyArray<{ value: T; label: string; icon?: ComponentType<{ "aria-hidden"?: boolean | "true" }> }>; label: string; size?: "sm" }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  // A radio group with one tab stop: arrows move and select, as in AppearancePicker.
  const move = (event: KeyboardEvent, index: number) => {
    const last = options.length - 1;
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else return;
    event.preventDefault();
    refs.current[next]?.focus();
    onChange(options[next].value);
  };
  return (
    <div className={cx("segmented", size === "sm" && "segmented-sm")} role="radiogroup" aria-label={label}>
      {options.map(({ value: optionValue, label: optionLabel, icon: Icon }, index) => (
        <button key={optionValue} type="button" role="radio" aria-checked={value === optionValue} className={cx(value === optionValue && "is-selected")}
          tabIndex={index === selectedIndex ? 0 : -1} ref={(node) => { refs.current[index] = node; }}
          onClick={() => onChange(optionValue)} onKeyDown={(event) => move(event, index)}>
          {Icon && <Icon aria-hidden="true" />}<span>{optionLabel}</span>
        </button>
      ))}
    </div>
  );
}
