import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { cx } from "../lib/format";

export type ChipOption<T extends string> = { value: T; label: string; hint?: string };
export type ChipAction = { key: string; label: string; icon: LucideIcon; onSelect: () => void };

/**
 * A filter as one small chip that shows its choice ("Recent first ▾") and opens a menu of the others,
 * for the topbar beside a list's title. A chip that isn't on its first choice is tinted, so a
 * filtered list shows it at a glance. `actions` go under the choices (New folder). Arrow keys,
 * Home and End move in the menu, Enter picks, Esc closes it and returns to the chip.
 */
export function DropdownChip<T extends string>({ label, value, options, onChange, actions = [] }: {
  label: string; value: T; options: ReadonlyArray<ChipOption<T>>; onChange: (value: T) => void; actions?: ChipAction[];
}) {
  const [open, setOpen] = useState(false);
  // A chip near the window's right edge (the topbar's second row on narrow windows) opens its menu leftwards.
  const [alignEnd, setAlignEnd] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = options.find((option) => option.value === value) ?? options[0];

  useLayoutEffect(() => {
    if (!open) { setAlignEnd(false); return; }
    const box = menu.current?.getBoundingClientRect();
    if (box && box.right > window.innerWidth - 8) setAlignEnd(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    menu.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const close = (refocus: boolean) => { setOpen(false); if (refocus) button.current?.focus(); };

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => { event.preventDefault(); items[(to + items.length) % items.length]?.focus(); };
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === "Tab") close(false);
  };

  return (
    <div className="menu-wrap dd-wrap" ref={wrap}>
      <button ref={button} type="button" className={cx("dd-chip", current && current.value !== options[0]?.value && "is-set")}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}: ${current?.label ?? ""}`}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => { if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !open) { event.preventDefault(); setOpen(true); } }}>
        <span className="dd-chip-label">{current?.label}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <div className={cx("menu dd-menu", alignEnd ? "menu-end" : "menu-start")} role="menu" id={id} aria-label={label} ref={menu} onKeyDown={onMenuKey}>
          {options.map((option) => (
            <button key={option.value} type="button" role="menuitemradio" aria-checked={option.value === value} tabIndex={-1} className="menu-item dd-item"
              onClick={() => { close(true); if (option.value !== value) onChange(option.value); }}>
              <Check aria-hidden="true" className="dd-check" />
              <span className="dd-item-label">{option.label}</span>
              {option.hint && <span className="dd-item-hint">{option.hint}</span>}
            </button>
          ))}
          {actions.length > 0 && <div className="dd-separator" role="separator" />}
          {actions.map(({ key, label: actionLabel, icon: Icon, onSelect }) => (
            <button key={key} type="button" role="menuitem" tabIndex={-1} className="menu-item dd-item" onClick={() => { close(true); onSelect(); }}>
              <Icon aria-hidden="true" className="dd-action-icon" />
              <span className="dd-item-label">{actionLabel}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
