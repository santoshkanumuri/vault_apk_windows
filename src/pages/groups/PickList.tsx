import { memo, useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { Check } from "lucide-react";
import { cx } from "../../lib/format";
import { nextRowIndex } from "../../lib/twoPane";
import "./groups.css";

export type PickRow = { id: string; title: string; subtitle: ReactNode; leading: ReactNode };
export type PickSection = { key: string; title?: string; rows: PickRow[] };
export type PickListApi = { focusFirst: () => boolean; focusRow: (id: string) => boolean };

type Props = {
  label: string;
  sections: PickSection[];
  ticked: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** Up on the first row, or a letter typed on a row: back to the search field, which then takes the letter. */
  toSearch?: () => void;
  /** The dialog's focus starts on the first row (no search field above it). */
  autoFocus?: boolean;
  api?: Ref<PickListApi>;
};

/**
 * Rows to tick, one tab stop for the whole list: Up, Down, Home and End move, Space or Enter ticks, and so
 * does a click anywhere on a row. A list box of options for screen readers. The rows keep their places while
 * ticking; the dialogs that use it hand it the rows as they were when they opened.
 */
export function PickList({ label, sections, ticked, onToggle, toSearch, autoFocus, api }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const ids = useMemo(() => sections.flatMap((section) => section.rows.map((row) => row.id)), [sections]);
  const [active, setActive] = useState("");
  const stop = ids.includes(active) ? active : ids[0] ?? "";

  const focusRow = (id: string | undefined) => {
    const row = id === undefined ? null : box.current?.querySelector<HTMLElement>(`[data-pick="${CSS.escape(id)}"]`);
    if (!row) return false;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    return true;
  };
  useImperativeHandle(api, () => ({ focusFirst: () => focusRow(ids[0]), focusRow }), [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  const rowOf = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>("[data-pick]")?.dataset.pick;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const id = rowOf(event.target);
    if (id === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    const index = ids.indexOf(id);
    if (event.key === "ArrowUp" && index === 0 && toSearch) { event.preventDefault(); toSearch(); return; }
    const next = nextRowIndex(event.key, index, ids.length);
    if (next !== null) { event.preventDefault(); focusRow(ids[next]); return; }
    if (event.key === " " || event.key === "Enter") { event.preventDefault(); if (!event.repeat) onToggle(id); return; }
    // The key itself goes on to the field that now has the focus.
    if (toSearch && (event.key.length === 1 || event.key === "Backspace")) toSearch();
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => { const id = rowOf(event.target); if (id !== undefined) onToggle(id); };

  return (
    <div className="pick-list" ref={box} role="listbox" aria-multiselectable="true" aria-label={label} onKeyDown={onKeyDown} onClick={onClick}
      onFocus={(event) => { const id = rowOf(event.target); if (id !== undefined) setActive(id); }}>
      {sections.map((section) => (
        <div key={section.key} className="pick-section" role="group" aria-labelledby={section.title ? `${baseId}-${section.key}` : undefined} aria-label={section.title ? undefined : label}>
          {section.title && <div className="group-caption" id={`${baseId}-${section.key}`} aria-hidden="true">{section.title}</div>}
          <div className="card pick-rows">
            {section.rows.map((row) => <Row key={row.id} row={row} ticked={ticked.has(row.id)} tabbable={row.id === stop} autoFocus={autoFocus && row.id === ids[0]} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

const Row = memo(function Row({ row, ticked, tabbable, autoFocus }: { row: PickRow; ticked: boolean; tabbable: boolean; autoFocus?: boolean }) {
  return (
    <div role="option" aria-selected={ticked} tabIndex={tabbable ? 0 : -1} data-pick={row.id} data-autofocus={autoFocus || undefined} className={cx("pick-row", ticked && "is-ticked")}>
      {row.leading}
      <span className="pick-text">
        <span className="pick-title truncate">{row.title}</span>
        {row.subtitle && <span className="pick-subtitle truncate">{row.subtitle}</span>}
      </span>
      <span className="pick-box" aria-hidden="true">{ticked && <Check />}</span>
    </div>
  );
});
