import type { LocalNote, VaultEntry, VaultGroup } from "./api";
import { entrySubtitle, profileFrom } from "./entries";
import { cardLast4, hostFromUrl } from "./format";
import { tokenize } from "./text.ts";
import { field, scoreFields, type Field } from "./searchEverything.ts";

// Folding, tokenizing and highlighting moved to text.ts, which imports nothing, so the Help page and
// the tests can load them. They stay part of this module's surface for everything that already uses it.
export { fold, highlight, tokenize } from "./text.ts";
export type { Segment } from "./text.ts";

export type SearchDoc =
  | { kind: "entry"; id: string; title: string; subtitle: string; favorite: boolean; updatedAt: number; entry: VaultEntry; fields: Field[] }
  | { kind: "note"; id: string; title: string; subtitle: string; favorite: boolean; updatedAt: number; note: LocalNote; fields: Field[] };

/**
 * Builds index text without secret values (no passwords, answers, card numbers beyond last 4, or TOTP keys).
 * With `groups`, an item is also found by the names of its folders.
 */
export function buildIndex(entries: VaultEntry[], notes: LocalNote[], groups: VaultGroup[] = []): SearchDoc[] {
  const folderNames = new Map(groups.map((group) => [group.id, group.name]));
  const folders = (ids: string[] | undefined) => field((ids ?? []).map((id) => folderNames.get(id) ?? "").join(" "), 3);
  const docs: SearchDoc[] = entries.map((entry) => {
    const fields: Field[] = [field(entry.title, 10), field(entry.tags.replace(/,/g, " "), 4), field(entry.notes, 2), folders(entry.groupIds)];
    switch (entry.type) {
      case "PASSWORD": fields.push(field(entry.primaryValue, 5), field(hostFromUrl(entry.tertiaryValue), 6)); break;
      case "CARD": fields.push(field(cardLast4(entry.primaryValue), 6), field(entry.network, 4), field(entry.secondaryValue, 3), field(entry.cardKind === "DEBIT" ? "debit" : "credit", 2)); break;
      case "AUTHENTICATOR": fields.push(field(entry.primaryValue, 5)); break;
      case "QUESTION": fields.push(field(entry.primaryValue, 4)); break;
      case "AUTOFILL": { const p = profileFrom(entry.primaryValue); fields.push(field(p.name, 5), field(p.email, 5), field(p.phone, 3), field(p.city, 2)); break; }
    }
    return { kind: "entry", id: entry.id, title: entry.title, subtitle: entrySubtitle(entry), favorite: entry.favorite, updatedAt: entry.updatedAt, entry, fields: fields.filter((f) => f.text) };
  });
  for (const note of notes) {
    const preview = note.body.split(/\r?\n/).find((line) => line.trim()) ?? "";
    docs.push({ kind: "note", id: note.id, title: note.title, subtitle: preview.slice(0, 120), favorite: false, updatedAt: note.updatedAt, note, fields: [field(note.title, 10), field(note.body, 2), folders(note.groupIds)].filter((f) => f.text) });
  }
  return docs;
}

/** Score a doc against tokens. Every token must match some field. Returns 0 when it does not match. */
export function scoreDoc(doc: SearchDoc, tokens: string[]): number {
  return scoreFields(doc.fields, tokens, doc.title, doc.favorite);
}

export function searchDocs(docs: SearchDoc[], query: string, limit = 60): Array<{ doc: SearchDoc; score: number }> {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  return docs
    .map((doc) => ({ doc, score: scoreDoc(doc, tokens) }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt)
    .slice(0, limit);
}

/** Simple list filter used by category pages. */
export function matchesFilter(doc: SearchDoc, query: string): boolean {
  const tokens = tokenize(query);
  return !tokens.length || scoreDoc(doc, tokens) > 0;
}
