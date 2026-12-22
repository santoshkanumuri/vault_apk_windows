import { useMemo, useRef, useState, type FormEvent } from "react";
import { CopyPlus, FileText, Folder, Pencil, Pin, PinOff, Plus, SearchX, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { Avatar, EmptyState } from "../../components/Display";
import { CopyButton } from "../../components/DetailField";
import { TextField } from "../../components/Field";
import { ListRow, useNewIds } from "../../components/ListRow";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { TagChips } from "../../components/TagChips";
import { useConfirm } from "../../app/confirm";
import { useRouteState, useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type LocalNote, type VaultGroup } from "../../lib/api";
import { foldersFor, type SortMode } from "../../lib/entries";
import { formatDateTime, relativeTime } from "../../lib/format";
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import { FolderDialog } from "../FolderDialog";
import { FolderChecks, useSaveShortcut, useUnsavedGuard } from "../items/ItemEditor";
import { FormActions, FormSection, MoreDetails } from "../../components/FormParts";
import { itemFormText } from "../../text/item-form";
import { AddButton, FolderPicker, SortPicker } from "../items/Toolbar";
import { NotePreview, NoteProgress, noteAvatar, noteRowLabel, TagPicker, useNotebook, type NotebookRow } from "./NoteRows";
import { notebookText } from "../../text/notebook";
import { TopbarTools } from "../../app/topbar";
import { searchText } from "../../text/search";
import { load, NoteTooLargeError, placedPhotoIds, plainText, sameDocument, storageFields, withoutPhotos, type Loaded, type RichDocument } from "../../lib/richNote";
import { toggleChecked } from "../../lib/richNoteEdit";
import { RichNoteEditor } from "./RichNoteEditor";
import { RichNoteView } from "./RichNoteView";
import { OnYourDevices } from "../items/OnYourDevices";
import { codeText, strings } from "../../strings";
import { Photos, useEntryPhotos } from "../photos/Photos";
import { notePhotoText } from "../../text/note-photos";
import { addPlacedPhotos, placedStaged, useStagedPhotos } from "./notePhotos";
import { firstImage, MAX_PHOTO_BYTES, MAX_PHOTOS } from "../../lib/photoEdit";
import { asTemplate, hasTicked, untickAll, type NoteTemplate } from "../../lib/noteTemplates";
import { noteTemplateText } from "../../text/note-templates";
import { NoteExpiryLine, NoteMoreMenu, TemplateStart, useTitleFromNote } from "./NoteTemplates";
import { MentionedIn, useMentionTargets } from "./NoteMentions";
import { withCurrentNames } from "../../lib/noteMentions";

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
  const [tag, setTag] = useRouteState("tag", "");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);
  const folders = foldersFor(groups, "NOTE");
  const notebook = useNotebook(notes, folderId, tag, sort);
  const visible = notebook.rows;
  const fresh = useNewIds(visible.map((row) => row.note.id));
  const add = () => void router.navigate({ page: "note-edit" });
  // Pinned notes are a group of their own: one card each, under the one heading style.
  const groupsOfRows = visible.reduce<NotebookRow[][]>((all, row) => {
    if (row.caption || all.length === 0) all.push([]);
    all[all.length - 1].push(row);
    return all;
  }, []);

  return (
    <div className="page">
      <TopbarTools count={loaded && notes.length ? searchText.count(visible.length, notes.length) : undefined}>
        <SortPicker value={sort} onChange={setSort} withFavorites={false} />
        <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={codeText.allFolders} onNew={() => setFolderDialog({ folder: null })} onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
        <TagPicker tags={notebook.tags} value={notebook.tag} onChange={setTag} />
        <AddButton label={strings.addNote} onClick={add} />
      </TopbarTools>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : notes.length === 0 ? <div className="card"><EmptyState icon={FileText} title={strings.noNotesYet} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addNote}</Button>} /></div>
        : visible.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={notebook.tag && !folderId ? notebookText.noNotesWithTag : strings.noMatches} action={<Button onClick={() => { setFolderId(""); setTag(""); }}>{strings.clearFilters}</Button>} /></div>
        : groupsOfRows.map((rows) => (
          <div className="notebook-group" key={rows[0].note.id}>
            {rows[0].caption && <h2 className="group-caption">{rows[0].caption}</h2>}
            <ul className="card list" aria-label={rows[0].caption ?? strings.notes}>
              {rows.map((row) => (
                <ListRow key={row.note.id} id={row.note.id} title={row.note.title || codeText.untitled} subtitle={<NotePreview note={row.note} />} twoLines
                  leading={noteAvatar(row.note)} trailing={<NoteProgress note={row.note} />} highlighted={router.highlight === row.note.id} entering={fresh.has(row.note.id)}
                  onOpen={() => void router.navigate({ page: "note", id: row.note.id })} openLabel={codeText.open2(noteRowLabel(row))} />
              ))}
            </ul>
          </div>
        ))}
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope="NOTE" scopeLabel={strings.notes}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }} onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </div>
  );
}

export function NoteDetailPage({ id }: { id: string }) {
  const { notes, groups, loaded, removeNote, upsertNote, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const note = notes.find((item) => item.id === id);
  const shown = useMemo(() => (note ? loadNote(note) : null), [note]);
  // The note's photos: drawn where they're placed in the text, the rest in the Photos section.
  const photoStore = useEntryPhotos(id);
  const [viewingPhoto, setViewingPhoto] = useState<string | null>(null);
  const placed = useMemo(() => new Set(shown?.source === "rich" ? placedPhotoIds(shown.document) : []), [shown]);
  if (!note || !shown) return <div className="page page-narrow">{loaded ? <div className="card"><EmptyState icon={X} title={strings.thisNoteIsnTHereAnymore} action={<Button onClick={() => void router.back()}>{strings.goBack}</Button>} /></div> : <Spinner label={strings.loading} />}</div>;
  const folderNames = groups.filter((group) => note.groupIds?.includes(group.id)).map((group) => group.name);

  // Notes say "Pin" where other items say "favorite"; it's the entry's own `favorite`.
  const togglePin = async () => {
    setBusy(true);
    try {
      const saved = await api.saveNote({ id: note.id, title: note.title, body: note.body, groupIds: note.groupIds ?? [], favorite: !note.favorite });
      upsertNote(saved);
      toast.success(saved.favorite ? notebookText.pinnedDone : notebookText.unpinnedDone);
    } catch (failure) {
      toast.error(failure, notebookText.couldNotPin);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (index: number) => {
    try {
      const [body, rich] = storageFields(toggleChecked(shown.document, index));
      upsertNote(await api.saveNote({ id: note.id, title: note.title, body, groupIds: note.groupIds ?? [], rich }));
    } catch (failure) {
      toast.error(failure, codeText.couldnTUpdateTheChecklist);
    }
  };

  // Untick all: a normal note save, offered when a line counts as ticked in the list's "4 of 12".
  const canUntick = (shown.source === "rich" || shown.source === "plain") && hasTicked(note.body);
  const untick = async () => {
    setBusy(true);
    try {
      const [body, rich] = storageFields(untickAll(shown.document));
      upsertNote(await api.saveNote({ id: note.id, title: note.title, body, groupIds: note.groupIds ?? [], rich }));
      toast.success(noteTemplateText.allUnticked);
    } catch (failure) {
      toast.error(failure, codeText.couldnTUpdateTheChecklist);
    } finally {
      setBusy(false);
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

  // A photo deleted here leaves the text too, so no device shows an empty place for it.
  const photoDeleted = async (photoId: string) => {
    if (!placed.has(photoId) || shown.source !== "rich") return;
    try {
      const [body, rich] = storageFields(withoutPhotos(shown.document, [photoId]));
      upsertNote(await api.saveNote({ id: note.id, title: note.title, body, groupIds: note.groupIds ?? [], rich }));
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveTheNote);
    }
  };

  const remove = async () => {
    // Recently deleted keeps the note's text and folders, not its photos.
    const photoCount = (photoStore.photos ?? (await api.listEntryPhotos(note.id).catch(() => []))).length;
    const message = `${deleteMessage}${photoCount > 0 ? notePhotoText.notePhotosGone(photoCount) : ""}`;
    if (!(await confirm({ title: codeText.delete2(note.title), message, confirmLabel: strings.delete, danger: true }))) return;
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
        <Avatar title={note.title} icon={FileText} size="lg" coverOf={note.id} />
        <div className="detail-hero-text">
          <h2>{note.title || codeText.untitled}{note.favorite && <Pin className="note-pin-mark" aria-label={notebookText.pinned} />}</h2>
          <p>{codeText.noteUpdated(relativeTime(note.updatedAt))}</p>
          <NoteExpiryLine plain={note.body} />
        </div>
        <div className="detail-hero-actions">
          <CopyButton value={note.body} label={strings.note} />
          <Button icon={Pencil} onClick={() => void router.navigate({ page: "note-edit", id: note.id })}>{strings.edit}</Button>
          <IconButton label={note.favorite ? notebookText.unpin : notebookText.pin} icon={note.favorite ? PinOff : Pin} onClick={() => void togglePin()} disabled={busy} />
          <IconButton label={strings.duplicate} icon={CopyPlus} onClick={() => void duplicate()} disabled={busy} />
          <NoteMoreMenu disabled={busy} onUseAsTemplate={() => void router.navigate({ page: "note-edit", from: note.id })} onUntick={canUntick ? () => void untick() : undefined} />
          <IconButton label={strings.delete} icon={Trash2} className="btn-danger-text" onClick={() => void remove()} disabled={busy} />
        </div>
      </section>
      <FormattingNotice source={shown.source} />
      <article className="card card-padded note-body"><RichNoteView document={shown.document} onToggleCheck={shown.source === "rich" || shown.source === "plain" ? (index) => void toggle(index) : undefined}
        photoUrl={(photoId) => photoStore.photos?.find((photo) => photo.id === photoId)?.dataUrl} onOpenPhoto={setViewingPhoto} /></article>
      <Photos entryId={note.id} store={photoStore} placed={placed} onDeleted={(photoId) => void photoDeleted(photoId)} viewing={viewingPhoto} onViewing={setViewingPhoto} />
      <MentionedIn id={note.id} />
      {folderNames.length > 0 && <div className="tag-list">{folderNames.map((name) => <span className="tag" key={name}><Folder aria-hidden="true" />{name}</span>)}</div>}
      <TagChips tags={note.tags} />
      <p className="detail-meta">{codeText.updatedCreated(formatDateTime(note.updatedAt), formatDateTime(note.createdAt))}</p>
      <OnYourDevices id={note.id} updatedAt={note.updatedAt} />
    </div>
  );
}

export function NoteEditorPage({ id, from }: { id?: string; from?: string }) {
  const { notes, groups, upsertNote, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const existing = id ? notes.find((note) => note.id === id) : undefined;
  const initial = useMemo(() => ({ title: existing?.title ?? "", groupIds: [...(existing?.groupIds ?? [])], tags: existing?.tags ?? "" }), [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const opened = useMemo(() => (existing ? loadNote(existing) : load("", "")), [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(initial);
  // "Use as template": a new note like [from], every box unticked and without its photos. Nothing is saved until Save.
  const source = !id && from ? notes.find((note) => note.id === from) : undefined;
  const startDocument = useMemo(() => (source ? asTemplate(loadNote(source).document) : opened.document), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [noteDoc, setNoteDoc] = useState<RichDocument>(startDocument);
  // A template picked while the new note was still empty; the editor starts again from it.
  const [editorStart, setEditorStart] = useState({ key: 0, document: startDocument });
  const [picked, setPicked] = useState<NoteTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);
  const [moreOpen, setMoreOpen] = useState(() => initial.groupIds.length > 0 || initial.tags.trim() !== "");
  const form = useRef<HTMLFormElement>(null);
  // Photos: the note's own, and the ones pasted or dropped here, which are added when the note is saved.
  const { photos: savedPhotos } = useEntryPhotos(existing?.id ?? null);
  const { staged, stage, version: stagedVersion } = useStagedPhotos();
  const mentions = useMentionTargets();
  const photoUrls = useMemo(() => {
    const urls = new Map<string, string>();
    for (const photo of savedPhotos ?? []) urls.set(photo.id, photo.dataUrl);
    for (const [photoId, photo] of staged) urls.set(photoId, photo.dataUrl);
    return urls;
  }, [savedPhotos, staged, stagedVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const takeImage = async (file: File): Promise<string | null> => {
    if (!firstImage([file])) { toast.warning(notePhotoText.notAnImage); return null; }
    if (file.size > MAX_PHOTO_BYTES) { toast.warning(codeText.chooseAnImageUnder10Mb); return null; }
    if ((savedPhotos?.length ?? 0) + placedStaged(noteDoc, staged).length >= MAX_PHOTOS) { toast.warning(notePhotoText.tooMany); return null; }
    try { return await stage(file); } catch (failure) { toast.error(failure, codeText.couldnTAddThePhoto); return null; }
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial) || !sameDocument(noteDoc, opened.document);
  useUnsavedGuard(dirty && !busy);
  useSaveShortcut(form);
  useTitleFromNote(source?.title, draft.title, (title) => setDraft((current) => ({ ...current, title })), form);
  // While the body is empty, or still exactly the template last picked; anything typed keeps it from being replaced.
  const offerTemplates = !existing && !source && (!plainText(noteDoc).trim() || (picked !== null && sameDocument(noteDoc, picked.document)));
  const pickTemplate = (template: NoteTemplate) => {
    setDraft((current) => (!current.title.trim() || current.title === picked?.title ? { ...current, title: template.title } : current));
    setPicked(template);
    setNoteDoc(template.document);
    setEditorStart((current) => ({ key: current.key + 1, document: template.document }));
  };
  const folders = foldersFor(groups, "NOTE");
  // Problems show once Save has been pressed, and each clears as soon as it's fixed.
  const titleProblem = tried && !draft.title.trim() ? itemFormText.addTitle : undefined;
  const bodyProblem = tried && !plainText(noteDoc).trim() ? itemFormText.writeSomething : undefined;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    let fields: [string, string];
    // Each mention is saved with its item's current name (spec: note-mentions.md, section 3).
    const toSave = withCurrentNames(noteDoc, (itemId) => {
      const target = mentions.find(itemId);
      return target?.kind === "note" ? target.note.title : target?.entry.title;
    });
    try {
      fields = storageFields(toSave);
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
      let saved = await api.saveNote({ id: existing?.id, title: draft.title.trim(), body, groupIds: draft.groupIds, rich, tags: draft.tags.trim() });
      // The note exists now: add the photos placed in it, under the ids its text already holds.
      const { added, failed } = await addPlacedPhotos(saved.id, noteDoc, staged);
      if (failed.length) {
        const [fixedBody, fixedRich] = storageFields(withoutPhotos(toSave, failed));
        saved = await api.saveNote({ id: saved.id, title: saved.title, body: fixedBody, groupIds: draft.groupIds, rich: fixedRich });
      }
      upsertNote(saved);
      if (failed.length) toast.warning(notePhotoText.photosNotAdded(failed.length));
      else toast.success(added ? notePhotoText.photosAddedWithNote(added) : codeText.noteSaved);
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
          {offerTemplates && <TemplateStart onPick={pickTemplate} />}
          <RichNoteEditor key={editorStart.key} label={strings.note} initial={editorStart.document} onChange={setNoteDoc} photos={photoUrls} onImage={takeImage} noteId={existing?.id} />
          <p className="field-hint">{notePhotoText.editorHint}</p>
          {bodyProblem && <StatusBanner kind="error">{bodyProblem}</StatusBanner>}
        </FormSection>
        <MoreDetails open={moreOpen} onOpen={setMoreOpen} hint={itemFormText.moreHint([itemFormText.tags, ...(folders.length > 0 ? [itemFormText.folders] : [])])}>
          <TextField label={strings.tags} value={draft.tags} onValue={(tags) => setDraft((current) => ({ ...current, tags }))} placeholder={strings.workTravel} hint={strings.separateWithCommas} maxLength={2000} />
          {folders.length > 0 && <FolderChecks folders={folders} chosen={draft.groupIds} onChange={(groupIds) => setDraft((current) => ({ ...current, groupIds }))} />}
        </MoreDetails>
        <FormActions saveLabel={strings.saveNote} busy={busy} onCancel={() => void router.back()} />
      </form>
    </div>
  );
}
