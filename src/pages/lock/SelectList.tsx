import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ListChecks, Lock, LockOpen, X } from "lucide-react";
import { Button } from "../../components/Button";
import { codeText } from "../../strings";
import { selection, type LockItem } from "../../lib/lock";
import { lockText as text } from "../../text/lock";
import { PickList, type PickListApi, type PickSection } from "../groups/PickList";
import { LockedLine } from "./LockMark";
import { useLockCode } from "./LockProvider";
import "./lock.css";

export type Selecting = { on: boolean; ticked: ReadonlySet<string>; start: () => void; stop: () => void; toggle: (id: string) => void; clear: () => void };

const nothing: ReadonlySet<string> = new Set();

/** Select mode of a list: which rows are ticked. */
export function useSelecting(): Selecting {
  const [on, setOn] = useState(false);
  const [ticked, setTicked] = useState(nothing);
  return useMemo(() => ({
    on, ticked,
    start: () => { setTicked(nothing); setOn(true); },
    stop: () => { setTicked(nothing); setOn(false); },
    toggle: (id) => setTicked((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; }),
    clear: () => setTicked(nothing),
  }), [on, ticked]);
}

/** "Select" among a list's filters, while the lock code is on: locking is all it is for. */
export function SelectButton({ selecting, show }: { selecting: Selecting; show: boolean }) {
  const { view } = useLockCode();
  const button = useRef<HTMLButtonElement>(null);
  const wasOn = useRef(false);
  // The rows that had the keyboard are gone: it goes back to where selecting began.
  useEffect(() => {
    if (wasOn.current && !selecting.on && (!document.activeElement || document.activeElement === document.body)) button.current?.focus();
    wasOn.current = selecting.on;
  }, [selecting.on]);
  // Its word stays in a narrow window too: beside the add button an x alone says nothing.
  if (selecting.on) return <Button ref={button} size="sm" variant="ghost" icon={X} className="topbar-push" title={text.stopSelecting} aria-label={text.cancelSelecting} onClick={selecting.stop}>{text.cancel}</Button>;
  if (!show || view?.state !== "on") return null;
  return <Button ref={button} size="sm" variant="ghost" icon={ListChecks} className="topbar-push lock-select-button" title={text.select} aria-label={text.select} onClick={selecting.start}>{text.select}</Button>;
}

export type SelectRow = { item: LockItem; subtitle: ReactNode; leading: ReactNode };

/** The rows of a list to tick, in place of the list itself, and Lock and Remove lock under them. Esc ends it. */
export function SelectList({ selecting, rows }: { selecting: Selecting; rows: readonly SelectRow[] }) {
  const list = useRef<PickListApi>(null);
  // The button that started it is gone: the keyboard goes on in the rows.
  useEffect(() => { list.current?.focusFirst(); }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    selecting.stop();
  };
  return (
    <div className="lock-select" onKeyDown={onKeyDown}>
      <PickList label={text.selectLabel} sections={[{ key: "rows", rows: rows.map(pickRow) }]} ticked={selecting.ticked} onToggle={selecting.toggle} api={list} />
      <LockBar items={rows.map((row) => row.item)} ticked={selecting.ticked} onDone={selecting.stop} />
    </div>
  );
}

export const pickRow = ({ item, subtitle, leading }: SelectRow): PickSection["rows"][number] =>
  ({ id: item.id, title: item.title.trim() || codeText.untitled, subtitle: item.locked ? <LockedLine /> : subtitle, leading });

/** Lock and Remove lock for the ticked items, each with how many it is for. */
export function LockBar({ items, ticked, onDone }: { items: readonly LockItem[]; ticked: ReadonlySet<string>; onDone: () => void }) {
  const { lock, unlock } = useLockCode();
  const [busy, setBusy] = useState(false);
  const chosen = useMemo(() => selection(items, ticked), [items, ticked]);
  const run = async (ids: string[], change: (items: readonly LockItem[]) => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    try { if (await change(items.filter((item) => ids.includes(item.id)))) onDone(); } finally { setBusy(false); }
  };
  return (
    <div className="lock-bar">
      <span className="lock-bar-count" role="status">{text.selected(chosen.lock.length + chosen.remove.length)}</span>
      <Button icon={LockOpen} disabled={busy || chosen.remove.length === 0} onClick={() => void run(chosen.remove, unlock)}>{text.removeCount(chosen.remove.length)}</Button>
      <Button variant="primary" icon={Lock} disabled={busy || chosen.lock.length === 0} onClick={() => void run(chosen.lock, lock)}>{text.lockCount(chosen.lock.length)}</Button>
    </div>
  );
}
