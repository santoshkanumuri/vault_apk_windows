// On-screen text for the Notes list as a notebook (lib/notebook.ts, pages/notes/NoteRows.tsx): pinned
// notes, previews, checklist progress and tags. Kept out of src/strings.ts to keep merges simple.

export const notebookText = {
  /** The two groups of the Notes list when some notes are pinned. */
  pinned: "Pinned",
  others: "Notes",
  /** Notes say "Pin" where other items say "favorite". */
  pin: "Pin",
  unpin: "Unpin",
  pinnedDone: "Pinned",
  unpinnedDone: "Unpinned",
  couldNotPin: "Couldn't change the pin",
  /** A checklist's progress at the end of its row, and as a screen reader reads it. */
  progress: (done: number, total: number) => `${done} of ${total}`,
  progressSpoken: (done: number, total: number) => `${done} of ${total} checked`,
  /** The Tag filter beside Folder. */
  tag: "Tag",
  allTags: "All tags",
  noNotesWithTag: "No notes with this tag",
  /** A tag chip on an item's page opens search with the tag typed in. */
  searchFor: (tag: string) => `Search for ${tag}`,
} as const;
