import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cx } from "../lib/format";

export type MenuItem = { key: string; label: string; icon?: LucideIcon; hint?: string; danger?: boolean; onSelect: () => void };

type TriggerProps = { "aria-haspopup": "menu"; "aria-expanded": boolean; "aria-controls": string; onClick: () => void; ref: (element: HTMLButtonElement | null) => void };

/** How a menu closed: an item was chosen, or Esc or Tab was pressed. */
export type MenuClose = "select" | "escape" | "tab";

/** Small popup menu (e.g. the Add type picker). Arrow keys move, Esc closes and returns focus. */
export function Menu({ trigger, items, align = "end", label }: { trigger: (props: TriggerProps) => ReactNode; items: MenuItem[]; align?: "start" | "end"; label: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  return (
    <div className="menu-wrap" ref={wrap}>
      {trigger({ "aria-haspopup": "menu", "aria-expanded": open, "aria-controls": id, onClick: () => setOpen((value) => !value), ref: (element) => { button.current = element; } })}
      {open && <MenuPopup id={id} label={label} items={items} className={cx("menu", align === "start" ? "menu-start" : "menu-end")}
        onClose={(how) => { if (how === "escape") button.current?.focus(); setOpen(false); }} />}
    </div>
  );
}

/**
 * The menu itself, also a list row's context menu (pages/panes/RowMenu.tsx). Focuses the first
 * item when it opens; arrow keys, Home and End move; Esc and Tab close.
 */
export function MenuPopup({ id, label, items, className, onClose }: { id?: string; label: string; items: MenuItem[]; className: string; onClose: (how: MenuClose) => void }) {
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => { list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus(); }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const options = Array.from(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
    const index = options.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") { event.preventDefault(); options[(index + 1) % options.length]?.focus(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); options[(index - 1 + options.length) % options.length]?.focus(); }
    else if (event.key === "Home") { event.preventDefault(); options[0]?.focus(); }
    else if (event.key === "End") { event.preventDefault(); options[options.length - 1]?.focus(); }
    else if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); }
      onClose(event.key === "Escape" ? "escape" : "tab");
    }
  };

  return (
    <div className={className} role="menu" id={id} aria-label={label} ref={list} onKeyDown={onKeyDown}>
      {items.map(({ key, label: itemLabel, icon: Icon, hint, danger, onSelect }) => (
        <button key={key} type="button" role="menuitem" className={cx("menu-item", danger && "is-danger")} tabIndex={-1} onClick={() => { onClose("select"); onSelect(); }}>
          {Icon && <span className="menu-icon" aria-hidden="true"><Icon /></span>}
          <span className="menu-text"><span>{itemLabel}</span>{hint && <span className="menu-hint">{hint}</span>}</span>
        </button>
      ))}
    </div>
  );
}
