import { useMemo } from "react";
import { FileText } from "lucide-react";
import { Avatar } from "../../components/Display";
import { DropdownChip } from "../../components/DropdownChip";
import type { LocalNote } from "../../lib/api";
import { sortItems, type SortMode } from "../../lib/entries";
import { relativeTime } from "../../lib/format";
import { checklistProgress, hasTag, notePreview, pinnedFirst, tagCounts, type TagCount } from "../../lib/notebook";
import { codeText, strings } from "../../strings";
import { notebookText } from "../../text/notebook";
import { lockText } from "../../text/lock";
import { LockedLine } from "../lock/LockMark";
import "./notebook.css";

// The Notes list as a notebook (NOTE-4), shared by the Notes page and the two-pane list
// (panes/PaneColumns.tsx): pinned notes in their own group on top, then the rest in the chosen order;
// each row shows its title, when it changed and two lines of its text, and "4 of 12" on a
// checklist. Nuvori for Android draws the same row (ui/NotebookUi.kt).

/** One note row, in its group. `caption` is set on the first row of each group when some notes are pinned. */
export type NotebookRow = { note: LocalNote; pinned: boolean; caption?: string };

/** The notes a list shows with its folder, tag and sort, pinned first; and every tag with its count. */
export function useNotebook(notes: LocalNote[], folderId: string, tag: string, sort: SortMode): { rows: NotebookRow[]; tags: TagCount[]; tag: string } {
  const tags = useMemo(() => tagCounts(notes.map((note) => note.tags)), [notes]);
  // A chosen tag that no note carries any more stops filtering.
  const chosen = tags.find((item) => item.tag.toLowerCase() === tag.toLowerCase())?.tag ?? "";
  const rows = useMemo(() => {
    const shown = notes.filter((note) => (!folderId || note.groupIds?.includes(folderId)) && (!chosen || hasTag(note.tags, chosen)));
    const [pinned, others] = pinnedFirst(sortItems(shown, sort), (note) => Boolean(note.favorite));
    const grouped = pinned.length > 0;
    return [
      ...pinned.map((note, index) => ({ note, pinned: true, caption: index === 0 ? notebookText.pinned : undefined })),
      ...others.map((note, index) => ({ note, pinned: false, caption: grouped && index === 0 ? notebookText.others : undefined })),
    ];
  }, [notes, folderId, chosen, sort]);
  return { rows, tags, tag: chosen };
}

/** A note's picture in lists: the cover the owner chose (app/covers.tsx), else the note glyph. */
export function noteAvatar(note: LocalNote) {
  return <Avatar title={note.title || strings.note} icon={FileText} coverOf={note.id} />;
}

/** "2 days ago" and up to two lines of the note's text, for the row's second line. */
export function NotePreview({ note, now }: { note: LocalNote; now?: number }) {
  const preview = useMemo(() => notePreview(note.body), [note.body]);
  if (note.covered) return <LockedLine />;
  return <><span className="note-when">{relativeTime(note.updatedAt, now)}</span>{preview}</>;
}

/** "4 of 12" at the end of a checklist's row. The row's label says it aloud. */
export function NoteProgress({ note }: { note: LocalNote }) {
  const progress = useMemo(() => checklistProgress(note.body), [note.body]);
  return progress ? <span className="note-progress" aria-hidden="true">{notebookText.progress(progress.done, progress.total)}</span> : null;
}

/** What a screen reader reads for a note row besides its own text: Pinned, and the checklist's progress. */
export function noteRowLabel(row: NotebookRow): string {
  const progress = checklistProgress(row.note.body);
  return [row.note.title || codeText.untitled, row.pinned ? notebookText.pinned : "", row.note.covered ? lockText.locked : "", progress ? notebookText.progressSpoken(progress.done, progress.total) : ""]
    .filter(Boolean).join(", ");
}

/** "All tags ▾" beside Folder, when notes have tags. */
export function TagPicker({ tags, value, onChange }: { tags: TagCount[]; value: string; onChange: (tag: string) => void }) {
  if (tags.length === 0) return null;
  return (
    <DropdownChip label={notebookText.tag} value={value} onChange={onChange}
      options={[{ value: "", label: notebookText.allTags }, ...tags.map((item) => ({ value: item.tag, label: item.tag, hint: String(item.count) }))]} />
  );
}
