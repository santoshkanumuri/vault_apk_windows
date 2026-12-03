import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { Clock3, FileText, Plus, SearchX } from "lucide-react";
import { Button } from "../../components/Button";
import { Avatar, CountdownRing, EmptyState } from "../../components/Display";
import { Spinner } from "../../components/Spinner";
import { useNow, usePolling } from "../../app/hooks";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import { api, type PasskeySummary, type VaultGroup } from "../../lib/api";
import { categories, foldersFor, sortItems, type SortMode } from "../../lib/entries";
import { groupCode, plural, relativeTime } from "../../lib/format";
import { buildIndex, matchesFilter } from "../../lib/search";
import { iconHints } from "../../lib/siteIcons";
import { codeText, strings } from "../../strings";
import { Passkeys } from "../codes/CodesPage";
import { useTotpCodes } from "../codes/useTotp";
import { FolderDialog } from "../FolderDialog";
import { FilterInput, FolderPicker, LoginSourcePicker, SortPicker } from "../items/Toolbar";
import { isAndroidAppLogin, matchesLoginSource, type LoginSource } from "../../lib/appLogins";
import { PaneListbox, type ListApi } from "./PaneListbox";
import type { PaneController, PaneRow } from "./rowActions";
import { useMostUsedLogins } from "../../app/mostUsed";

type ColumnProps = { listKey: string; controller: PaneController; apiRef: MutableRefObject<ListApi | null> };

/**
 * A list's filters, folder and sort, kept under the list route's own key (as `useRouteState` does on
 * the list page), so the two layouts share them and they survive leaving the list.
 */
function useListState<T>(listKey: string, name: string, initial: T): [T, (value: T) => void] {
  const { routeState } = useRouter();
  const key = `${listKey}:${name}`;
  const [value, setValue] = useState<T>(() => (routeState.current.has(key) ? routeState.current.get(key) as T : initial));
  const set = useCallback((next: T) => { routeState.current.set(key, next); setValue(next); }, [key, routeState]);
  return [value, set];
}

/**
 * The list column: its toolbar stays put while the rows scroll. Remembers where the rows were
 * scrolled, and shows the selected row when the column opens.
 */
function PaneColumn({ listKey, apiRef, toolbar, children }: { listKey: string; apiRef: MutableRefObject<ListApi | null>; toolbar: ReactNode; children: ReactNode }) {
  const { routeState } = useRouter();
  const scroller = useRef<HTMLDivElement>(null);
  const scrollKey = `${listKey}:paneScroll`;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const saved = routeState.current.get(scrollKey);
    if (typeof saved === "number") element.scrollTop = saved;
    const selected = element.querySelector<HTMLElement>("[role=option][aria-selected=true]");
    if (selected) {
      const box = selected.getBoundingClientRect();
      const view = element.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) element.scrollTop += box.top - view.top - (view.height - box.height) / 2;
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Down from the filter box goes to the rows.
  const onToolbarKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" || event.altKey || event.ctrlKey || !(event.target as HTMLElement).matches("input[type=search]")) return;
    if (apiRef.current?.focus()) event.preventDefault();
  };
  return (
    <div className="pane-list">
      <div className="toolbar pane-toolbar" onKeyDown={onToolbarKey}>{toolbar}</div>
      <div className="pane-list-scroll" ref={scroller} onScroll={(event) => { routeState.current.set(scrollKey, event.currentTarget.scrollTop); }}>{children}</div>
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button variant="primary" icon={Plus} onClick={onClick} className="toolbar-add" title={label}>{label}</Button>;
}

/** Logins, security questions or autofill profiles: the same rows, filters and sorting as the list page. */
export function EntriesColumn({ category, listKey, controller, apiRef }: ColumnProps & { category: "logins" | "questions" | "autofill" }) {
  const info = categories[category];
  const { entries, groups, passkeyIds, loaded } = useVault();
  const mostUsed = useMostUsedLogins(category === "logins");
  const { navigate } = useRouter();
  const [filter, setFilter] = useListState(listKey, "filter", "");
  const [folderId, setFolderId] = useListState(listKey, "folder", "");
  const [sort, setSort] = useListState<SortMode>(listKey, "sort", "recent");
  const [source, setSource] = useListState<LoginSource>(listKey, "source", "all");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);

  const folders = foldersFor(groups, info.type);
  const ofType = useMemo(() => entries.filter((entry) => entry.type === info.type), [entries, info.type]);
  // Logins: websites, Android apps ("android://…") or both, offered only when there are app logins.
  const hasAppLogins = useMemo(() => ofType.some(isAndroidAppLogin), [ofType]);
  const bySource = hasAppLogins ? source : "all";
  const docs = useMemo(() => buildIndex(ofType, []), [ofType]);
  const rows = useMemo<PaneRow[]>(() => {
    const matched = docs.filter((doc) => doc.kind === "entry" && (!folderId || doc.entry.groupIds?.includes(folderId))
      && matchesLoginSource(doc.entry, bySource) && matchesFilter(doc, filter));
    const subtitles = new Map(matched.map((doc) => [doc.id, doc.subtitle]));
    return sortItems(matched.map((doc) => doc.kind === "entry" ? doc.entry : null).filter((entry) => entry !== null), sort).map((entry) => ({
      id: entry.id, title: entry.title || codeText.untitled, subtitle: subtitles.get(entry.id) ?? "", favorite: entry.favorite,
      passkey: entry.type === "PASSWORD" && passkeyIds.has(entry.id), mostUsed: entry.type === "PASSWORD" && mostUsed.has(entry.id), entry,
      avatar: <Avatar title={entry.title || info.label} {...iconHints(entry, entries)} />
    }));
  }, [docs, folderId, filter, sort, passkeyIds, mostUsed, entries, info.label, bySource]);

  // A new item replaces what the pane shows (asking first about unsaved changes there).
  const add = () => void navigate({ page: "edit", category }, { above: listKey });

  const toolbar = <>
    <FilterInput value={filter} onChange={setFilter} placeholder={codeText.filter(info.label.toLowerCase())} />
    {/* Its own row: the column has room for only two pickers beside the buttons. */}
    {hasAppLogins && <LoginSourcePicker value={source} onChange={setSource} />}
    <div className="toolbar-group">
      <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={codeText.allFolders}
        onNew={() => setFolderDialog({ folder: null })}
        onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
      <SortPicker value={sort} onChange={setSort} />
      <AddButton label={codeText.add(info.singular)} onClick={add} />
    </div>
  </>;

  return (
    <PaneColumn listKey={listKey} apiRef={apiRef} toolbar={toolbar}>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : ofType.length === 0 ? <div className="card"><EmptyState icon={info.icon} title={codeText.noYet(info.label.toLowerCase())} body={codeText.addYourFirstToKeepIt(info.singular)} action={<Button variant="primary" icon={Plus} onClick={add}>{codeText.add(info.singular)}</Button>} /></div>
        : rows.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} body={codeText.tryAnotherWordOrClearThe} action={<Button onClick={() => { setFilter(""); setFolderId(""); setSource("all"); }}>{strings.clearFilters}</Button>} /></div>
        : <>
          <p className="list-count">{plural(rows.length, info.singular)}{rows.length !== ofType.length ? codeText.of(ofType.length) : ""}</p>
          <PaneListbox rows={rows} label={info.label} listKey={listKey} controller={controller} apiRef={apiRef} />
        </>}
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope={info.type} scopeLabel={info.label}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }}
        onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </PaneColumn>
  );
}

function firstLine(body: string): string {
  return (body.split(/\r?\n/).find((line) => line.trim()) ?? "").slice(0, 140);
}

/** Notes: the same rows, filters and sorting as the notes page. */
export function NotesColumn({ listKey, controller, apiRef }: ColumnProps) {
  const { notes, groups, loaded } = useVault();
  const { navigate } = useRouter();
  const [filter, setFilter] = useListState(listKey, "filter", "");
  const [folderId, setFolderId] = useListState(listKey, "folder", "");
  const [sort, setSort] = useListState<SortMode>(listKey, "sort", "recent");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);
  const folders = foldersFor(groups, "NOTE");
  const docs = useMemo(() => buildIndex([], notes), [notes]);
  const rows = useMemo<PaneRow[]>(() => {
    const ids = new Set(docs.filter((doc) => matchesFilter(doc, filter)).map((doc) => doc.id));
    return sortItems(notes.filter((note) => ids.has(note.id) && (!folderId || note.groupIds?.includes(folderId))), sort).map((note) => ({
      id: note.id, title: note.title || codeText.untitled, subtitle: `${relativeTime(note.updatedAt)} · ${firstLine(note.body)}`, note,
      avatar: <Avatar title={note.title || strings.note} icon={FileText} />
    }));
  }, [docs, notes, filter, folderId, sort]);
  const add = () => void navigate({ page: "note-edit" }, { above: listKey });

  const toolbar = <>
    <FilterInput value={filter} onChange={setFilter} placeholder={strings.filterNotes} />
    <div className="toolbar-group">
      <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={codeText.allFolders} onNew={() => setFolderDialog({ folder: null })} onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
      <SortPicker value={sort} onChange={setSort} withFavorites={false} />
      <AddButton label={strings.addNote} onClick={add} />
    </div>
  </>;

  return (
    <PaneColumn listKey={listKey} apiRef={apiRef} toolbar={toolbar}>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : notes.length === 0 ? <div className="card"><EmptyState icon={FileText} title={strings.noNotesYet} body={codeText.keepPrivateNotesLikeWiFi} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addNote}</Button>} /></div>
        : rows.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} action={<Button onClick={() => { setFilter(""); setFolderId(""); }}>{strings.clearFilters}</Button>} /></div>
        : <>
          <p className="list-count">{plural(rows.length, "note")}</p>
          <PaneListbox rows={rows} label={strings.notes} listKey={listKey} controller={controller} apiRef={apiRef} />
        </>}
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope="NOTE" scopeLabel={strings.notes}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }} onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </PaneColumn>
  );
}

/** Codes, with their live values, then the passkeys, as on the codes page. */
export function CodesColumn({ listKey, controller, apiRef }: ColumnProps) {
  const { entries, unlocked } = useVault();
  const { navigate } = useRouter();
  const [filter, setFilter] = useListState(listKey, "filter", "");
  const codes = useMemo(() => entries.filter((entry) => entry.type === "AUTHENTICATOR").sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.title.localeCompare(b.title, undefined, { sensitivity: "base" })), [entries]);
  const docs = useMemo(() => buildIndex(codes, []), [codes]);
  const visible = useMemo(() => {
    const ids = new Set(docs.filter((doc) => matchesFilter(doc, filter)).map((doc) => doc.id));
    return codes.filter((entry) => ids.has(entry.id));
  }, [codes, docs, filter]);
  const now = useNow(1000);
  const live = useTotpCodes(visible, now);
  const passkeys = usePolling<PasskeySummary[]>(api.listPasskeys, 30000, unlocked);
  const rows: PaneRow[] = visible.map((entry) => {
    const code = live.get(entry.id);
    return {
      id: entry.id, title: entry.title || codeText.untitled, subtitle: entry.primaryValue, favorite: entry.favorite, entry, urgent: code ? code.seconds <= 5 : false,
      avatar: <Avatar title={entry.title} {...iconHints(entry, entries)} />,
      trailing: <span className="pane-code" aria-hidden="true">
        <span className="pane-code-value">{code?.value ? groupCode(code.value) : "––– –––"}</span>
        {code && <CountdownRing seconds={code.seconds} period={code.period} size={24} />}
      </span>
    };
  });
  const add = () => void navigate({ page: "edit", category: "codes" }, { above: listKey });

  const toolbar = <>
    <FilterInput value={filter} onChange={setFilter} placeholder={strings.filterCodes} />
    <div className="toolbar-group"><AddButton label={strings.addCode} onClick={add} /></div>
  </>;

  return (
    <PaneColumn listKey={listKey} apiRef={apiRef} toolbar={toolbar}>
      {codes.length === 0 ? <div className="card"><EmptyState icon={Clock3} title={strings.noCodesYet} body={codeText.addTheSetupKeyFromA} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addCode}</Button>} /></div>
        : rows.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} action={<Button onClick={() => setFilter("")}>{strings.clearFilter}</Button>} /></div>
        : <PaneListbox rows={rows} label={strings.authenticatorCodes} listKey={listKey} controller={controller} apiRef={apiRef} />}
      <Passkeys list={passkeys.data} error={passkeys.error} reload={passkeys.reload} />
    </PaneColumn>
  );
}
