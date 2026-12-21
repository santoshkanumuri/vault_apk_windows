import { useMemo, useRef, useState, type FormEvent } from "react";
import { CopyPlus, FileText, Folder, Pencil, Plus, SearchX, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { Avatar, EmptyState } from "../../components/Display";
import { CopyButton } from "../../components/DetailField";
import { TextField } from "../../components/Field";
import { ListRow, useNewIds } from "../../components/ListRow";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useRouteState, useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type LocalNote, type VaultGroup } from "../../lib/api";
import { foldersFor, sortItems, type SortMode } from "../../lib/entries";
import { formatDateTime, relativeTime } from "../../lib/format";
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import { FolderDialog } from "../FolderDialog";
import { FolderChecks, useSaveShortcut, useUnsavedGuard } from "../items/ItemEditor";
import { FormActions, FormSection, MoreDetails } from "../../components/FormParts";
import { itemFormText } from "../../text/item-form";
import { AddButton, FolderPicker, SortPicker } from "../items/Toolbar";
import { TopbarTools } from "../../app/topbar";
import { searchText } from "../../text/search";
import { load, NoteTooLargeError, plainText, sameDocument, storageFields, type Loaded, type RichDocument } from "../../lib/richNote";
import { toggleChecked } from "../../lib/richNoteEdit";
import { RichNoteEditor } from "./RichNoteEditor";
import { RichNoteView } from "./RichNoteView";
import { OnYourDevices } from "../items/OnYourDevices";
import { codeText, strings } from "../../strings";

const loadNote = (note: LocalNote): Loaded => load(note.body, note.rich ?? "");

/** Why a note shows as plain text, when it has formatting this app can't use. */
function FormattingNotice({ source, editing }: { source: Loaded["source"]; editing?: boolean }) {
  if (source === "diverged") return <StatusBanner kind="info">{strings.thisNoteSTextWasChanged}</StatusBanner>;
  if (source === "newer") return <StatusBanner kind="warning">{editing ? codeText.thisNoteHasFormattingFromA : codeText.thisNoteHasFormattingFromA2}</StatusBanner>;
  return null;
}

export function NotesListPage() {
  const { notes, groups, loaded } = useVault();
  const router = useRouter();
  const [folderId, setFolderId] = useRouteState("folder", "");
  const [sort, setSort] = useRouteState<SortMode>("sort", "recent");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);
  const folders = foldersFor(groups, "NOTE");
  const visible = useMemo(() => sortItems(notes.filter((note) => !folderId || note.groupIds?.includes(folderId)), sort), [notes, folderId, sort]);
  const fresh = useNewIds(visible.map((note) => note.id));
  const add = () => void router.navigate({ page: "note-edit" });

  return (
    <div className="page">
      <TopbarTools count={loaded && notes.length ? searchText.count(visible.length, notes.length) : undefined}>
        <SortPicker value={sort} onChange={setSort} withFavorites={false} />
        <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={codeText.allFolders} onNew={() => setFolderDialog({ folder: null })} onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
        <AddButton label={strings.addNote} onClick={add} />
      </TopbarTools>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : notes.length === 0 ? <div className="card"><EmptyState icon={FileText} title={strings.noNotesYet} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addNote}</Button>} /></div>
        : visible.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} action={<Button onClick={() => setFolderId("")}>{strings.clearFilters}</Button>} /></div>
        : <>
          <ul className="card list" aria-label={strings.notes}>
            {visible.map((note) => (
              <ListRow key={note.id} id={note.id} title={note.title || codeText.untitled} subtitle={`${relativeTime(note.updatedAt)} · ${firstLine(note.body)}`}
                leading={<Avatar title={note.title || strings.note} icon={FileText} />} highlighted={router.highlight === note.id} entering={fresh.has(note.id)}
                onOpen={() => void router.navigate({ page: "note", id: note.id })} openLabel={codeText.open2(note.title)} />
            ))}
          </ul>
        </>}
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope="NOTE" scopeLabel={strings.notes}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }} onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </div>
  );
}

function firstLine(body: string): string {
  return (body.split(/\r?\n/).find((line) => line.trim()) ?? "").slice(0, 140);
}

export function NoteDetailPage({ id }: { id: string }) {
  const { notes, groups, loaded, removeNote, upsertNote, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const note = notes.find((item) => item.id === id);
  const shown = useMemo(() => (note ? loadNote(note) : null), [note]);
  if (!note || !shown) return <div className="page page-narrow">{loaded ? <div className="card"><EmptyState icon={X} title={strings.thisNoteIsnTHereAnymore} action={<Button onClick={() => void router.back()}>{strings.goBack}</Button>} /></div> : <Spinner label={strings.loading} />}</div>;
  const folderNames = groups.filter((group) => note.groupIds?.includes(group.id)).map((group) => group.name);

  const toggle = async (index: number) => {
    try {
      const [body, rich] = storageFields(toggleChecked(shown.document, index));
      upsertNote(await api.saveNote({ id: note.id, title: note.title, body, groupIds: note.groupIds ?? [], rich }));
    } catch (failure) {
      toast.error(failure, codeText.couldnTUpdateTheChecklist);
    }
  };

  const duplicate = async () => {
    setBusy(true);
    try {
      const copy = await api.duplicateNote(note.id);
      upsertNote(copy);
      toast.success(strings.copyCreated);
      void refresh();
      await router.navigate({ page: "note", id: copy.id });
    } catch (failure) {
      toast.error(failure, strings.couldnTCreateACopy);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: codeText.delete2(note.title), message: deleteMessage, confirmLabel: strings.delete, danger: true }))) return;
    setBusy(true);
    const copy = { ...note };
    try {
      await api.deleteNote(note.id);
      removeNote(note.id);
      toast.success(codeText.noteDeleted, {
        action: {
          label: codeText.undo,
          run: async () => {
            try {
              await restoreDeleted(copy.id);
              toast.success(codeText.noteRestored);
              void refresh();
            } catch (failure) {
              toast.error(failure, codeText.couldnTRestoreTheNote);
            }
          }
        }
      });
      await router.back();
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteTheNote);
      setBusy(false);
    }
  };

  return (
    <div className="page page-narrow">
      <section className="detail-hero">
        <Avatar title={note.title} icon={FileText} size="lg" />
        <div className="detail-hero-text">
          <h2>{note.title || codeText.untitled}</h2>
          <p>{codeText.noteUpdated(relativeTime(note.updatedAt))}</p>
        </div>
        <div className="detail-hero-actions">
          <CopyButton value={note.body} label={strings.note} />
          <Button icon={Pencil} onClick={() => void router.navigate({ page: "note-edit", id: note.id })}>{strings.edit}</Button>
          <IconButton label={strings.duplicate} icon={CopyPlus} onClick={() => void duplicate()} disabled={busy} />
          <IconButton label={strings.delete} icon={Trash2} className="btn-danger-text" onClick={() => void remove()} disabled={busy} />
        </div>
      </section>
      <FormattingNotice source={shown.source} />
      <article className="card card-padded note-body"><RichNoteView document={shown.document} onToggleCheck={shown.source === "rich" || shown.source === "plain" ? (index) => void toggle(index) : undefined} /></article>
      {folderNames.length > 0 && <div className="tag-list">{folderNames.map((name) => <span className="tag" key={name}><Folder aria-hidden="true" />{name}</span>)}</div>}
      <OnYourDevices id={note.id} updatedAt={note.updatedAt} />
      <p className="detail-meta">{codeText.updatedCreated(formatDateTime(note.updatedAt), formatDateTime(note.createdAt))}</p>
    </div>
  );
}

export function NoteEditorPage({ id }: { id?: string }) {
  const { notes, groups, upsertNote, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const existing = id ? notes.find((note) => note.id === id) : undefined;
  const initial = useMemo(() => ({ title: existing?.title ?? "", groupIds: [...(existing?.groupIds ?? [])] }), [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const opened = useMemo(() => (existing ? loadNote(existing) : load("", "")), [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(initial);
  const [noteDoc, setNoteDoc] = useState<RichDocument>(opened.document);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);
  const [moreOpen, setMoreOpen] = useState(() => initial.groupIds.length > 0);
  const form = useRef<HTMLFormElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial) || !sameDocument(noteDoc, opened.document);
  useUnsavedGuard(dirty && !busy);
  useSaveShortcut(form);
  const folders = foldersFor(groups, "NOTE");
  // Problems show once Save has been pressed, and each clears as soon as it's fixed.
  const titleProblem = tried && !draft.title.trim() ? itemFormText.addTitle : undefined;
  const bodyProblem = tried && !plainText(noteDoc).trim() ? itemFormText.writeSomething : undefined;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    let fields: [string, string];
    try {
      fields = storageFields(noteDoc);
    } catch (failure) {
      setError(failure instanceof NoteTooLargeError ? failure.message : codeText.thisNoteCanTBeSaved);
      return;
    }
    const [body, rich] = fields;
    setTried(true);
    if (!draft.title.trim() || !plainText(noteDoc).trim()) {
      window.setTimeout(() => (form.current?.querySelector<HTMLElement>("[aria-invalid=true]") ?? form.current?.querySelector<HTMLElement>("[contenteditable=true]"))?.focus(), 0);
      return;
    }
    setBusy(true); setError("");
    try {
      const saved = await api.saveNote({ id: existing?.id, title: draft.title.trim(), body, groupIds: draft.groupIds, rich });
      upsertNote(saved);
      toast.success(codeText.noteSaved);
      router.setGuard(null);
      if (existing) await router.back();
      else await router.navigate({ page: "note", id: saved.id }, { replace: true });
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveTheNote);
      setBusy(false);
    }
  };

  if (id && !existing) return <div className="page page-narrow"><StatusBanner kind="warning" title={strings.thisNoteIsnTAvailable}>{strings.itMayHaveBeenDeletedOn}</StatusBanner></div>;

  return (
    <div className="page page-narrow">
      <form ref={form} className="fp-form" onSubmit={(event) => void save(event)} noValidate aria-busy={busy}>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <FormSection title={itemFormText.noteSection}>
          <TextField label={itemFormText.noteTitle} value={draft.title} onValue={(title) => setDraft((current) => ({ ...current, title }))} error={titleProblem} maxLength={500} autoFocus={!existing} required />
          <FormattingNotice source={opened.source} editing />
          <RichNoteEditor label={strings.note} initial={opened.document} onChange={setNoteDoc} />
          {bodyProblem && <StatusBanner kind="error">{bodyProblem}</StatusBanner>}
        </FormSection>
        {folders.length > 0 && (
          <MoreDetails open={moreOpen} onOpen={setMoreOpen} hint={itemFormText.moreHint([itemFormText.folders])}>
            <FolderChecks folders={folders} chosen={draft.groupIds} onChange={(groupIds) => setDraft((current) => ({ ...current, groupIds }))} />
          </MoreDetails>
        )}
        <FormActions saveLabel={strings.saveNote} busy={busy} onCancel={() => void router.back()} />
      </form>
    </div>
  );
}
