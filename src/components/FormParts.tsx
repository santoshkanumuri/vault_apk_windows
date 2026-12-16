import type { ReactNode } from "react";
import { Check, ChevronRight } from "lucide-react";
import { Button } from "./Button";
import { Kbd } from "./Display";
import { cx } from "../lib/format";
import { formPartsText as t } from "../text/form-parts";
import "./form-parts.css";

/*
 * The pieces every add and edit form is built from, so they all read the same way: titled sections of fields,
 * a "More details" row that folds away the extras, and a Save bar that stays in reach at the bottom.
 */

/** A group of fields under a small heading. A fieldset, so a screen reader names the group with each field. */
export function FormSection({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={cx("fp-section", className)}>
      <legend className="fp-section-title">{title}</legend>
      {children}
    </fieldset>
  );
}

/** A label for a control that isn't a single input (a choice of buttons, a summary row). */
export function FormLabel({ id, children }: { id?: string; children: ReactNode }) {
  return <div className="field-label-row"><span className="fp-label" id={id}>{children}</span></div>;
}

/** Extras folded under one row: open or closed as [open] says, and [onOpen] hears the user's toggle. */
export function MoreDetails({ open, onOpen, hint, title = t.moreDetails, children }: { open: boolean; onOpen: (open: boolean) => void; hint?: string; title?: string; children: ReactNode }) {
  return (
    <details className="fp-more" open={open} onToggle={(event) => { const next = event.currentTarget.open; if (next !== open) onOpen(next); }}>
      <summary>
        <ChevronRight className="fp-more-chevron" aria-hidden="true" />
        <span className="fp-more-text"><strong>{title}</strong>{hint && <span>{hint}</span>}</span>
      </summary>
      <div className="fp-more-body">{children}</div>
    </details>
  );
}

/** Cancel and Save, with the Ctrl+S reminder, kept at the bottom of the view while the form scrolls. */
export function FormActions({ saveLabel, busy, onCancel, className }: { saveLabel: string; busy: boolean; onCancel: () => void; className?: string }) {
  return (
    <div className={cx("form-actions fp-actions", className)}>
      <span className="push-start fp-save-keys"><Kbd>Ctrl</Kbd><Kbd>S</Kbd> {t.saves}</span>
      <Button variant="ghost" onClick={onCancel} disabled={busy}>{t.cancel}</Button>
      <Button variant="primary" type="submit" icon={Check} busy={busy}>{saveLabel}</Button>
    </div>
  );
}
