import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Search, SearchX } from "lucide-react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { EmptyState } from "../../components/Display";
import { useConfirm } from "../../app/confirm";
import { readRecent } from "../../app/recent";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type VaultGroup } from "../../lib/api";
import { entrySubtitle } from "../../lib/entries";
import { cx } from "../../lib/format";
import { GROUP_KINDS, difference, groupItems, isChanged, pickerSections, suggestionsFor, type GroupItem, type GroupKind } from "../../lib/groups";
import { buildIndex, scoreDoc, tokenize } from "../../lib/search";
import { groupsText as text } from "../../text/groups";
import { lockText } from "../../text/lock";
import { codeText, strings } from "../../strings";
import { ItemAvatar } from "./GroupMark";
import { PickList, type PickListApi, type PickRow, type PickSection } from "./PickList";
import "./groups.css";

const subtitleOf = (item: GroupItem) => item.entry?.covered || item.note?.covered ? lockText.locked : item.entry ? entrySubtitle(item.entry) : (item.note.body.split(/\r?\n/).find((line) => line.trim()) ?? "").slice(0, 140);

/** Asks before a picker with unsaved ticks closes. Never two questions at once. */
export function useDiscardQuestion(changed: boolean, onClose: () => void) {
  const confirm = useConfirm();
  const asking = useRef(false);
  return async () => {
    if (asking.current) return;
    if (changed) {
      asking.current = true;
      const leave = await confirm({ title: codeText.discardChanges, message: codeText.yourEditsHavenTBeenSaved, confirmLabel: codeText.discard, cancelLabel: codeText.keepEditing, danger: true });
      asking.current = false;
      if (!leave) return;
    }
    onClose();
  };
}

/** Ctrl+S or Ctrl+Enter saves and Esc closes a picker. Nothing under the dialog hears these keys. */
export function pickerKeys(event: KeyboardEvent, save: () => void, close: () => void) {
  const saves = (event.ctrlKey || event.metaKey) && !event.altKey && (event.key.toLowerCase() === "s" || event.key === "Enter");
  if (!saves && event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  if (saves) save(); else close();
}

/**
 * Add items: every item of the vault, ticked when it is in the group. Mounted when it opens and drawn from
 * the vault as it was then, so a sync meanwhile never moves a row, a tick or the focus. Save sends only the
 * difference the user made.
 */
export function AddItemsDialog({ group, onClose }: { group: VaultGroup; onClose: () => void }) {
  const { entries, notes, groups, refresh, applyGroupItems } = useVault();
  const toast = useToast();
  const [opened] = useState(() => {
    const items = groupItems(entries, notes);
    const members = new Set(items.filter((item) => item.groupIds.includes(group.id)).map((item) => item.id));
    return {
      items, members, suggested: suggestionsFor(group.name, items, members, readRecent()),
      rows: new Map<string, PickRow>(items.map((item) => [item.id, { id: item.id, title: item.title || codeText.untitled, subtitle: subtitleOf(item), leading: <ItemAvatar item={item} entries={entries} /> }])),
      byId: new Map(items.map((item) => [item.id, item])),
      docs: buildIndex(entries, notes, groups),
      kinds: GROUP_KINDS.filter((kind) => items.some((item) => item.kind === kind)),
    };
  });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(opened.members);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<GroupKind | "all">("all");
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const list = useRef<PickListApi>(null);

  const sections = useMemo<PickSection[]>(() => {
    const row = (id: string) => opened.rows.get(id) ?? [];
    const tokens = tokenize(query);
    if (tokens.length) {
      const found = opened.docs.map((doc) => ({ doc, score: scoreDoc(doc, tokens) }))
        .filter(({ doc, score }) => score > 0 && (kind === "all" || opened.byId.get(doc.id)?.kind === kind))
        .sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt).flatMap(({ doc }) => row(doc.id));
      return found.length ? [{ key: "found", rows: found }] : [];
    }
    const titles = { members: text.inThisGroup, suggested: text.suggested, rest: text.everythingElse };
    const shown = pickerSections(opened.items, opened.members, opened.suggested, kind);
    return shown.map((section) => ({ key: section.key, title: shown.length > 1 || section.key !== "rest" ? titles[section.key] : undefined, rows: section.items.flatMap((item) => row(item.id)) }));
  }, [opened, query, kind]);
  // A new search or kind starts at the top.
  useEffect(() => { const box = body.current?.querySelector(".pick-list"); if (box) box.scrollTop = 0; }, [query, kind]);

  const change = useMemo(() => difference(opened.members, ticked), [opened, ticked]);
  const changed = isChanged(change);
  const close = useDiscardQuestion(changed, onClose);
  const toggle = (id: string) => { if (!busy) setTicked((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; }); };

  const save = async () => {
    if (busy || !changed) return;
    setBusy(true);
    try {
      await api.setGroupItems(group.id, change.add, change.remove);
      applyGroupItems(group.id, change.add, change.remove);
      toast.success(text.groupUpdated);
      onClose();
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntSave);
      setBusy(false);
    }
  };
  const toSearch = () => search.current?.focus();
  const clearSearch = () => { setQuery(""); toSearch(); };

  return (
    <Dialog open size="lg" className="group-picker" title={text.addTo(group.name)} locked={busy} onClose={() => void close()}
      onKeyDown={(event) => pickerKeys(event, () => void save(), () => { if (!busy) void close(); })}
      footer={<>
        <span className="push-start pick-count" role="status" aria-live="polite">{text.selected(ticked.size)}</span>
        <Button variant="ghost" onClick={() => void close()} disabled={busy}>{strings.cancel}</Button>
        <Button variant="primary" onClick={() => void save()} busy={busy} disabled={!changed}>{strings.save}</Button>
      </>}>
      <div className="group-picker-body" ref={body}>
        <SearchBox ref={search} label={text.searchItems} value={query} onValue={setQuery} onDown={() => list.current?.focusFirst()} />
        {opened.kinds.length > 1 && (
          <div className="chip-filter pick-kinds" role="group" aria-label={text.showKind}>
            {(["all", ...opened.kinds] as const).map((value) => (
              <button key={value} type="button" className={cx("filter-chip", kind === value && "is-selected")} aria-pressed={kind === value} onClick={() => setKind(value)}>{value === "all" ? text.all : text.kinds[value]}</button>
            ))}
          </div>
        )}
        {sections.length > 0 ? <PickList label={query.trim() ? text.results : text.itemsLabel} sections={sections} ticked={ticked} onToggle={toggle} toSearch={toSearch} api={list} />
          : <div className="pick-list"><EmptyState icon={SearchX} title={opened.items.length ? text.noMatches : text.noItems} action={query ? <Button onClick={clearSearch}>{text.clearSearch}</Button> : undefined} /></div>}
      </div>
    </Dialog>
  );
}

/** The search field over a list of rows. Down moves into the list. */
export function SearchBox({ label, value, onValue, onDown, autoFocus = true, ref }: { label: string; value: string; onValue: (value: string) => void; onDown?: () => void; autoFocus?: boolean; ref?: Ref<HTMLInputElement> }) {
  return (
    <div className="group-search">
      <Search aria-hidden="true" />
      <input ref={ref} type="text" className="input" value={value} placeholder={label} aria-label={label} spellCheck={false} autoComplete="off" data-autofocus={autoFocus || undefined}
        onChange={(event) => onValue(event.target.value)}
        onKeyDown={(event) => { if (event.key === "ArrowDown" && onDown) { event.preventDefault(); onDown(); } }} />
    </div>
  );
}
