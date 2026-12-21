import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Clock3, FileText, Plus, SearchX } from "lucide-react";
import { Button } from "../../components/Button";
import { Avatar, CountdownRing, EmptyState } from "../../components/Display";
import { Spinner } from "../../components/Spinner";
import { useNow } from "../../app/hooks";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import { type VaultGroup } from "../../lib/api";
import { categories, foldersFor, sortItems, type SortMode } from "../../lib/entries";
import { groupCode } from "../../lib/format";
import { buildIndex } from "../../lib/search";
import { iconHints } from "../../lib/siteIcons";
import { coverHint } from "../../lib/covers";
import { codeText, strings } from "../../strings";
import { TopbarTools } from "../../app/topbar";
import { searchText } from "../../text/search";
import { useTotpCodes } from "../codes/useTotp";
import { FolderDialog } from "../FolderDialog";
import { AddButton, FolderPicker, LoginSourcePicker, SortPicker } from "../items/Toolbar";
import { isAndroidAppLogin, matchesLoginSource, type LoginSource } from "../../lib/appLogins";
import { PaneListbox, type ListApi } from "./PaneListbox";
import { NotePreview, NoteProgress, noteAvatar, noteRowLabel, TagPicker, useNotebook } from "../notes/NoteRows";
import { notebookText } from "../../text/notebook";
import type { PaneController, PaneRow } from "./rowActions";
import { useMostUsedLogins, useShowUseCounts, useUseCounts } from "../../app/mostUsed";
import { mostUsedText } from "../../text/most-used";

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
 * The list column. Its count, filters and Add button sit in the topbar beside the list's name
 * (app/topbar.tsx), which stays the topbar's title while an item shows beside the list; an editor
 * beside it has the topbar to itself ("Edit login"). Remembers where the rows were scrolled, and
 * shows the selected row when the column opens.
 */
function PaneColumn({ listKey, title, count, toolbar, editing, children }: { listKey: string; title: string; count?: string; toolbar: ReactNode; editing: boolean; children: ReactNode }) {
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
  return (
    <div className="pane-list">
      {!editing && <TopbarTools title={title} count={count}>{toolbar}</TopbarTools>}
      <div className="pane-list-scroll" ref={scroller} onScroll={(event) => { routeState.current.set(scrollKey, event.currentTarget.scrollTop); }}>{children}</div>
    </div>
  );
}

/** Logins, security questions or autofill profiles: the same rows, filters and sorting as the list page. */
export function EntriesColumn({ category, listKey, controller, apiRef }: ColumnProps & { category: "logins" | "questions" | "autofill" }) {
  const info = categories[category];
  const { entries, groups, passkeyIds, loaded } = useVault();
  const loginsList = category === "logins";
  const mostUsed = useMostUsedLogins(loginsList);
  const useCounts = useUseCounts(loginsList);
  const showCounts = useShowUseCounts();
  const { navigate } = useRouter();
  const [folderId, setFolderId] = useListState(listKey, "folder", "");
  const [sort, setSort] = useListState<SortMode>(listKey, "sort", loginsList ? "suggested" : "recent");
  const [source, setSource] = useListState<LoginSource>(listKey, "source", "all");
  const marks = useMemo(() => ({ mostUsed, passkey: passkeyIds, scores: new Map([...useCounts].map(([id, count]) => [id, count.score])) }), [mostUsed, passkeyIds, useCounts]);
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);

  const folders = foldersFor(groups, info.type);
  const ofType = useMemo(() => entries.filter((entry) => entry.type === info.type), [entries, info.type]);
  // Logins: websites, Android apps ("android://…") or both, offered only when there are app logins.
  const hasAppLogins = useMemo(() => ofType.some(isAndroidAppLogin), [ofType]);
  const bySource = hasAppLogins ? source : "all";
  const docs = useMemo(() => buildIndex(ofType, []), [ofType]);
  const rows = useMemo<PaneRow[]>(() => {
    const matched = docs.filter((doc) => doc.kind === "entry" && (!folderId || doc.entry.groupIds?.includes(folderId))
      && matchesLoginSource(doc.entry, bySource));
    const subtitles = new Map(matched.map((doc) => [doc.id, doc.subtitle]));
    return sortItems(matched.map((doc) => doc.kind === "entry" ? doc.entry : null).filter((entry) => entry !== null), sort, marks).map((entry) => {
      const uses = showCounts ? useCounts.get(entry.id)?.total : undefined;
      return {
        id: entry.id, title: entry.title || codeText.untitled, subtitle: subtitles.get(entry.id) ?? "", favorite: entry.favorite,
        passkey: entry.type === "PASSWORD" && passkeyIds.has(entry.id), mostUsed: entry.type === "PASSWORD" && mostUsed.has(entry.id), entry,
        avatar: <Avatar title={entry.title || info.label} {...iconHints(entry, entries)} {...coverHint(entry)} />,
        trailing: uses ? <span className="use-count">{mostUsedText.uses(uses)}</span> : undefined,
      };
    });
  }, [docs, folderId, sort, passkeyIds, mostUsed, entries, info.label, bySource, marks, showCounts, useCounts]);

  // A new item replaces what the pane shows (asking first about unsaved changes there).
  const add = () => void navigate({ page: "edit", category }, { above: listKey });

  const toolbar = <>
    <SortPicker value={sort} onChange={setSort} logins={loginsList} />
    <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={codeText.allFolders}
      onNew={() => setFolderDialog({ folder: null })}
      onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
    {hasAppLogins && <LoginSourcePicker value={source} onChange={setSource} />}
    <AddButton label={codeText.add(info.singular)} onClick={add} />
  </>;

  return (
    <PaneColumn listKey={listKey} title={info.label} count={loaded && ofType.length ? searchText.count(rows.length, ofType.length) : undefined} toolbar={toolbar} editing={controller.editing}>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : ofType.length === 0 ? <div className="card"><EmptyState icon={info.icon} title={codeText.noYet(info.label.toLowerCase())} action={<Button variant="primary" icon={Plus} onClick={add}>{codeText.add(info.singular)}</Button>} /></div>
        : rows.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} action={<Button onClick={() => { setFolderId(""); setSource("all"); }}>{strings.clearFilters}</Button>} /></div>
        : <PaneListbox rows={rows} label={info.label} listKey={listKey} controller={controller} apiRef={apiRef} />}
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope={info.type} scopeLabel={info.label}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }}
        onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </PaneColumn>
  );
}

/** Notes: the same rows, filters and sorting as the notes page. */
export function NotesColumn({ listKey, controller, apiRef }: ColumnProps) {
  const { notes, groups, loaded } = useVault();
  const { navigate } = useRouter();
  const [folderId, setFolderId] = useListState(listKey, "folder", "");
  const [sort, setSort] = useListState<SortMode>(listKey, "sort", "recent");
  const [tag, setTag] = useListState(listKey, "tag", "");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);
  const folders = foldersFor(groups, "NOTE");
  // The same notebook rows as the Notes page (notes/NoteRows.tsx): pinned first, previews, progress.
  const notebook = useNotebook(notes, folderId, tag, sort);
  const rows = useMemo<PaneRow[]>(() => notebook.rows.map((row) => ({
    id: row.note.id, title: row.note.title || codeText.untitled, subtitle: "", note: row.note, caption: row.caption,
    preview: <NotePreview note={row.note} />, trailing: <NoteProgress note={row.note} />, label: noteRowLabel(row),
    avatar: noteAvatar(row.note)
  })), [notebook.rows]);
  const add = () => void navigate({ page: "note-edit" }, { above: listKey });

  const toolbar = <>
    <SortPicker value={sort} onChange={setSort} withFavorites={false} />
    <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={codeText.allFolders} onNew={() => setFolderDialog({ folder: null })} onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
    <TagPicker tags={notebook.tags} value={notebook.tag} onChange={setTag} />
    <AddButton label={strings.addNote} onClick={add} />
  </>;

  return (
    <PaneColumn listKey={listKey} title={strings.notes} count={loaded && notes.length ? searchText.count(rows.length, notes.length) : undefined} toolbar={toolbar} editing={controller.editing}>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : notes.length === 0 ? <div className="card"><EmptyState icon={FileText} title={strings.noNotesYet} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addNote}</Button>} /></div>
        : rows.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={notebook.tag && !folderId ? notebookText.noNotesWithTag : strings.noMatches} action={<Button onClick={() => { setFolderId(""); setTag(""); }}>{strings.clearFilters}</Button>} /></div>
        : <PaneListbox rows={rows} label={strings.notes} listKey={listKey} controller={controller} apiRef={apiRef} />}
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope="NOTE" scopeLabel={strings.notes}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }} onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </PaneColumn>
  );
}

/** Codes, with their live values, as on the codes page. Passkeys have their own page. */
export function CodesColumn({ listKey, controller, apiRef }: ColumnProps) {
  const { entries } = useVault();
  const { navigate } = useRouter();
  const codes = useMemo(() => entries.filter((entry) => entry.type === "AUTHENTICATOR").sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.title.localeCompare(b.title, undefined, { sensitivity: "base" })), [entries]);
  const now = useNow(1000);
  const live = useTotpCodes(codes, now);
  const rows: PaneRow[] = codes.map((entry) => {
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

  return (
    <PaneColumn listKey={listKey} title={strings.codes} count={codes.length ? `${codes.length}` : undefined} toolbar={<AddButton label={strings.addCode} onClick={add} />} editing={controller.editing}>
      {codes.length === 0 ? <div className="card"><EmptyState icon={Clock3} title={strings.noCodesYet} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addCode}</Button>} /></div>
        : <PaneListbox rows={rows} label={strings.authenticatorCodes} listKey={listKey} controller={controller} apiRef={apiRef} />}
    </PaneColumn>
  );
}
