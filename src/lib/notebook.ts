// The Notes list as a notebook (NOTE-4): pinned notes first, a two-line preview, "4 of 12" on
// checklists and a tag filter. Worked out on this PC from what every note already holds (its text,
// `favorite` and `tags`), so nothing new syncs. Nuvori for Android follows the same rules
// (`notes/NotebookList.kt`); keep the two in step.

/** The longest preview kept, in characters; two lines never need more. */
export const PREVIEW_CHARS = 240;

export type Progress = { done: number; total: number };
export type TagCount = { tag: string; count: number };

const DIVIDER_TEXT = "———";
/** The photo line of the plain text, the divider and blank lines say nothing in a preview. */
const SKIPPED = new Set([DIVIDER_TEXT, "(photo)"]);
const CHECK_LINE = /^\s*([☐☑])(\s|$)/;

/**
 * The checklist progress of a note's plain text: every line that starts with ☐ or ☑ (how every app
 * writes check items into the plain text) counts, ☑ as done. Null when the note has no check items.
 */
export function checklistProgress(plain: string): Progress | null {
  let done = 0;
  let total = 0;
  for (const line of plain.split(/\r?\n/)) {
    const match = CHECK_LINE.exec(line);
    if (!match) continue;
    total++;
    if (match[1] === "☑") done++;
  }
  return total === 0 ? null : { done, total };
}

/**
 * Up to two lines of a note's plain text for its row: its lines in order, each trimmed with runs of
 * spaces made one, without blank lines, dividers or photo lines, cut at PREVIEW_CHARS.
 */
export function notePreview(plain: string): string {
  let out = "";
  for (const raw of plain.split(/\r?\n/)) {
    const line = raw.trim().replace(/\s+/g, " ");
    if (!line || SKIPPED.has(line)) continue;
    out += (out ? "\n" : "") + line;
    if (out.length >= PREVIEW_CHARS) break;
  }
  if (out.length <= PREVIEW_CHARS) return out;
  let end = PREVIEW_CHARS;
  // Never cut a character made of two UTF-16 units (an emoji) in half.
  const last = out.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return out.slice(0, end).trimEnd();
}

const key = (tag: string) => tag.toLowerCase();

/** An item's tags as written ("Travel, work"): trimmed, without empty ones, each once ignoring case. */
export function splitTags(raw: string | undefined | null): string[] {
  const seen = new Set<string>();
  return (raw ?? "").split(",").map((tag) => tag.trim()).filter((tag) => {
    if (!tag || seen.has(key(tag))) return false;
    seen.add(key(tag));
    return true;
  });
}

/** True when `raw` holds `tag`, ignoring case. */
export function hasTag(raw: string | undefined | null, tag: string): boolean {
  const wanted = key(tag.trim());
  return wanted !== "" && splitTags(raw).some((item) => key(item) === wanted);
}

/**
 * Every tag of `raws` (one item's tags each) with the number of items that carry it, by name as the
 * lists sort names. Tags that differ only in case are one tag, shown as first written.
 */
export function tagCounts(raws: Array<string | undefined | null>): TagCount[] {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const raw of raws) {
    for (const tag of splitTags(raw)) {
      const k = key(tag);
      if (!names.has(k)) names.set(k, tag);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return [...names].map(([k, tag]) => ({ tag, count: counts.get(k) ?? 0 }))
    .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: "base", numeric: true }) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

/** `items` split into the pinned group and the rest, each keeping the order it came in (the list's sort). */
export function pinnedFirst<T>(items: T[], pinned: (item: T) => boolean): [T[], T[]] {
  const top: T[] = [];
  const rest: T[] = [];
  for (const item of items) (pinned(item) ? top : rest).push(item);
  return [top, rest];
}
