import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type VaultGroup } from "../../lib/api";
import { difference, groupsByName, isChanged, type Change, type GroupItem } from "../../lib/groups";
import { fold, tokenize } from "../../lib/search";
import { groupsText as text } from "../../text/groups";
import { strings } from "../../strings";
import { pickerKeys, SearchBox, useDiscardQuestion } from "./AddItemsDialog";
import { countLineOf, GroupMark, useGroupMembers } from "./GroupMark";
import { PickList, type PickListApi, type PickRow } from "./PickList";
import "./groups.css";

/** More groups than this get a search field, here and on the Groups page. */
export const SEARCH_FROM = 9;

/**
 * The groups of one item, the same dialog from an item's page and from every editor. Mounted when it opens and
 * drawn from the groups as they were then: the item's own first, then the rest, by name. "New group" saves the
 * group at once and ticks it. `onSave` gets only what the user changed; when it throws, the dialog stays open.
 */
export function GroupChooser({ itemTitle, chosen, saveLabel = strings.save, onSave, onClose }: { itemTitle: string; chosen: readonly string[]; saveLabel?: string; onSave: (change: Change) => Promise<void> | void; onClose: () => void }) {
  const { entries, groups, refresh, upsertGroup } = useVault();
  const toast = useToast();
  const members = useGroupMembers();
  const rowFor = (group: VaultGroup, items: readonly GroupItem[]): PickRow => ({ id: group.id, title: group.name, subtitle: countLineOf(items), leading: <GroupMark items={items} entries={entries} size="sm" /> });
  const [opened] = useState(() => {
    const start = new Set(chosen);
    const all = groupsByName(groups);
    const shown = [...all.filter((group) => start.has(group.id)), ...all.filter((group) => !start.has(group.id))];
    return { start, rows: shown.map((group) => rowFor(group, members.get(group.id) ?? [])) };
  });
  const [added, setAdded] = useState<PickRow[]>([]);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(opened.start);
  const [query, setQuery] = useState("");
  // The new group's name while its field shows; with no groups at all, the dialog starts on it.
  const [naming, setNaming] = useState<string | null>(opened.rows.length ? null : "");
  const [busy, setBusy] = useState<"add" | "save" | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<PickListApi>(null);

  const searchable = opened.rows.length >= SEARCH_FROM;
  const rows = useMemo(() => {
    const tokens = tokenize(query);
    return [...opened.rows, ...added].filter((row) => tokens.every((token) => fold(row.title).includes(token)));
  }, [opened, added, query]);
  const sections = useMemo(() => [{ key: "groups", rows }], [rows]);
  const change = difference(opened.start, ticked);
  const pending = Boolean(naming?.trim());
  const changed = isChanged(change) || pending;
  const close = useDiscardQuestion(changed, onClose);
  const toggle = (id: string) => { if (!busy) setTicked((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; }); };

  /** Saves the named group and ticks it. Its id, or null when that failed. */
  const create = async (): Promise<string | null> => {
    const name = naming?.trim();
    if (!name) return null;
    try {
      const saved = await api.saveGroup({ name, notes: "", folderType: "" });
      upsertGroup(saved);
      setAdded((current) => [...current, rowFor(saved, [])]);
      setTicked((current) => new Set([...current, saved.id]));
      setNaming(null);
      setQuery("");
      void refresh();
      return saved.id;
    } catch (failure) {
      toast.error(failure, text.couldntSave);
      return null;
    }
  };
  const add = async () => {
    if (busy || !pending) return;
    setBusy("add");
    const id = await create();
    setBusy(null);
    if (id) window.setTimeout(() => list.current?.focusRow(id), 0);
  };
  const save = async () => {
    if (busy || !changed) return;
    setBusy("save");
    // A name typed but not added yet counts too: Save makes that group first.
    const id = pending ? await create() : null;
    if (pending && !id) { setBusy(null); return; }
    try {
      await onSave(difference(opened.start, id ? [...ticked, id] : ticked));
      onClose();
    } catch (failure) {
      toast.error(failure, text.couldntSaveGroups);
      setBusy(null);
    }
  };

  // In the body, so an editor's form around it never takes its fields and keys.
  return createPortal(
    <Dialog open className="group-chooser" title={text.title} description={itemTitle.trim() ? <span className="truncate">{itemTitle}</span> : undefined} locked={busy !== null} onClose={() => void close()}
      onKeyDown={(event) => pickerKeys(event, () => void save(), () => { if (!busy) void close(); })}
      footer={<>
        <Button variant="ghost" onClick={() => void close()} disabled={busy !== null}>{strings.cancel}</Button>
        <Button variant="primary" onClick={() => void save()} busy={busy === "save"} disabled={!changed || busy !== null}>{saveLabel}</Button>
      </>}>
      <div className="group-picker-body">
        {opened.rows.length + added.length === 0 && <p className="muted">{text.pitch}</p>}
        {searchable && <SearchBox ref={search} label={text.search} value={query} onValue={setQuery} onDown={() => list.current?.focusFirst()} />}
        {rows.length > 0 && <PickList label={text.title} sections={sections} ticked={ticked} onToggle={toggle} toSearch={searchable ? () => search.current?.focus() : undefined} autoFocus={!searchable} api={list} />}
        {rows.length === 0 && query && <p className="muted pick-none">{text.noMatches}</p>}
        {naming === null ? <button type="button" className="group-new" onClick={() => setNaming("")} disabled={busy !== null}><Plus aria-hidden="true" /><span>{text.newGroup}</span></button>
          : (
            <div className="group-new-name">
              {/* Shown by "New group", or the first thing in a vault without groups. */}
              <input type="text" className="input" value={naming} onChange={(event) => setNaming(event.target.value)} maxLength={120} autoFocus data-autofocus={rows.length === 0 || undefined}
                aria-label={text.groupName} placeholder={text.groupName} autoComplete="off" readOnly={busy !== null}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) { event.preventDefault(); void add(); } }} />
              <Button variant="tonal" onClick={() => void add()} busy={busy === "add"} disabled={!pending || busy !== null}>{text.add}</Button>
            </div>
          )}
      </div>
    </Dialog>, document.body);
}
