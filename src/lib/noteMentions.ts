// Mentions of vault items in notes (spec: nuvori-build/top15/spec/note-mentions.md). The `item` span key holds an
// item's id and the span's text is the item's name. "Mentioned in" is worked out here from the notes this PC already
// holds; nothing of it is stored or synced. Nuvori for Android follows the same rules (notes/NoteMentions.kt).

import { load, mentionText, type RichDocument, type Span } from "./richNote.ts";

/** The part of a note the index reads. */
export type MentionNote = { id: string; body: string; rich?: string; updatedAt: number };

/** The ids mentioned in [document], in order, each once. */
export function mentionedIds(document: RichDocument): string[] {
  const ids: string[] = [];
  const scan = (spans: Span[]) => { for (const span of spans) if (span.marks.item && !ids.includes(span.marks.item)) ids.push(span.marks.item); };
  for (const block of document.blocks) {
    if (block.type === "text") scan(block.spans);
    else if (block.type === "table") for (const row of block.rows) for (const cell of row) scan(cell);
  }
  return ids;
}

/**
 * The document with each mention's name written again from its item's current title ([titleOf] returns
 * undefined for an item not on this PC, whose mention keeps its name). Used when a note is saved from its editor.
 */
export function withCurrentNames(document: RichDocument, titleOf: (id: string) => string | undefined): RichDocument {
  const rename = (spans: Span[]): Span[] => spans.map((span) => {
    const id = span.marks.item;
    const title = id ? titleOf(id) : undefined;
    return title === undefined ? span : { text: mentionText(title), marks: span.marks };
  });
  return { blocks: document.blocks.map((block) =>
    block.type === "text" ? { ...block, spans: rename(block.spans) }
      : block.type === "table" ? { ...block, rows: block.rows.map((row) => row.map(rename)) } : block) };
}

/** The entry types a note can mention (notes are mentioned through their own list). */
export const MENTION_TYPES: readonly string[] = ["PASSWORD", "CARD", "AUTHENTICATOR", "QUESTION", "AUTOFILL"];

/**
 * Item id to the ids of the notes that mention it, each note once, newest note first. A note counts only when its
 * document reads as rich (what its view shows), and never for itself. Notes whose formatting has no "item" text are
 * skipped without being read.
 */
export function mentionIndex(notes: readonly MentionNote[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const note of sorted) {
    if (!note.rich || !note.rich.includes("\"item\"")) continue;
    const loaded = load(note.body, note.rich);
    if (loaded.source !== "rich") continue;
    for (const id of mentionedIds(loaded.document)) {
      if (id === note.id) continue;
      const list = out.get(id);
      if (list) list.push(note.id); else out.set(id, [note.id]);
    }
  }
  return out;
}

// Built once per list of notes (the vault hands out a new list when a note changes), kept as ids only.
const cache = new WeakMap<readonly MentionNote[], Map<string, string[]>>();

/** [mentionIndex] of [notes], cached for that list. */
export function mentionIndexOf(notes: readonly MentionNote[]): Map<string, string[]> {
  let index = cache.get(notes);
  if (!index) { index = mentionIndex(notes); cache.set(notes, index); }
  return index;
}
