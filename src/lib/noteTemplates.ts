// Note templates, Untick all and the Expires line (NOTE-3 + ESS-1; spec: nuvori-build/top15/spec/note-templates.md).
// Templates are ordinary rich notes, format v1, kept in note-templates.json, a file byte-identical to Nuvori for
// Android's app/src/main/assets/note-templates.json. Both apps run docs/rich-notes/note-template-vectors.json.
// Nothing here syncs: a note made from a template is a normal note, and the Expires line is worked out on this PC.

import { load, normalize, type Block, type RichDocument, type Span } from "./richNote.ts";

export const TEMPLATES_FORMAT = "nuvori.notetemplates";
export const TEMPLATES_VERSION = 1;

export type TemplateGroup = "plans" | "documents";
export type NoteTemplate = {
  id: string; group: TemplateGroup; name: string; description: string; icon: string; title: string;
  /** The template's body, read through the normal rich-note reader. */
  document: RichDocument;
};

const TEMPLATE_ID = /^[a-z0-9-]{1,40}$/;
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

/**
 * The templates in a parsed note-templates.json, in file order. A template that doesn't read as a rich note,
 * or a file of another format or a newer version, is left out.
 */
export function readTemplates(file: unknown): NoteTemplate[] {
  if (!file || typeof file !== "object") return [];
  const root = file as Record<string, unknown>;
  if (root.format !== TEMPLATES_FORMAT || root.version !== TEMPLATES_VERSION || !Array.isArray(root.templates)) return [];
  const out: NoteTemplate[] = [];
  for (const raw of root.templates as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as Record<string, unknown>;
    const id = text(t.id), name = text(t.name), title = text(t.title), plain = text(t.plain), encoded = text(t.encoded);
    if (!id || !TEMPLATE_ID.test(id) || !name || !title || !plain || !encoded) continue;
    if (t.group !== "plans" && t.group !== "documents") continue;
    if (out.some((other) => other.id === id)) continue;
    const loaded = load(plain, encoded);
    if (loaded.source !== "rich") continue;
    out.push({ id, group: t.group, name, description: text(t.description) ?? "", icon: text(t.icon) ?? "", title, document: loaded.document });
  }
  return out;
}

// ---- Untick all ----

/** A ticked line of a note's plain text, as the Notes list's "4 of 12" counts it (notebook.ts). */
const TICKED_LINE = /^\s*☑(\s|$)/;
const TICKED_START_ANY = /^(\s*)☑/;

/** True when the note's plain text has a ticked line: then its menu offers Untick all. */
export function hasTicked(plain: string): boolean {
  return plain.split(/\r?\n/).some((line) => TICKED_LINE.test(line));
}

/** Spans whose text starts with ☑ (after spaces), with ☐ in its place. Null when they don't. */
function untickSpans(spans: Span[]): Span[] | null {
  if (!TICKED_LINE.test(spans.map((s) => s.text).join(""))) return null;
  // The ☑ is the first character after spaces, so it is in the first span that isn't only spaces.
  const index = spans.findIndex((s) => s.text.trim() !== "");
  const next = spans.slice();
  next[index] = { ...spans[index], text: spans[index].text.replace(TICKED_START_ANY, "$1☐") };
  return next;
}

/**
 * Every check item unticked. A paragraph, heading or code line, or a table row's first cell, that starts with ☑
 * (as a note from an app without rich notes writes a ticked line) gets ☐ instead.
 */
export function untickAll(document: RichDocument): RichDocument {
  const blocks = document.blocks.map((block): Block => {
    if (block.type === "text") {
      if (block.kind === "check") return block.checked ? { ...block, checked: false } : block;
      if (block.kind !== "paragraph" && block.kind !== "heading" && block.kind !== "code") return block;
      const spans = untickSpans(block.spans);
      return spans ? { ...block, spans } : block;
    }
    if (block.type === "table") {
      let changed = false;
      const rows = block.rows.map((row) => {
        const first = row.length ? untickSpans(row[0]) : null;
        if (!first) return row;
        changed = true;
        return [first, ...row.slice(1)];
      });
      return changed ? { ...block, rows } : block;
    }
    return block;
  });
  return normalize({ blocks });
}

/** "Use as template": the note's document unticked, without its photos (they belong to the original note). */
export function asTemplate(document: RichDocument): RichDocument {
  return untickAll({ blocks: document.blocks.filter((block) => block.type !== "photo") });
}

// ---- The Expires line ----

/** A date read from a note: a day, or a whole month (day null). */
export type ExpiryDate = { year: number; month: number; day: number | null };
export type ExpiryKind = "expired" | "today" | "endOfMonth" | "tomorrow" | "days" | "months" | "years";
export type ExpiryLine = { kind: ExpiryKind; count: number; label: string };

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function monthNumber(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w === "sept") return 9;
  const full = MONTH_NAMES.indexOf(w);
  if (full >= 0) return full + 1;
  const short = MONTH_NAMES.findIndex((name) => name.slice(0, 3) === w);
  return short >= 0 ? short + 1 : null;
}

const daysIn = (year: number, month: number) => [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];

function make(year: number, month: number, day: number | null): ExpiryDate | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2199 || !Number.isInteger(month) || month < 1 || month > 12) return null;
  if (day !== null && (!Number.isInteger(day) || day < 1 || day > daysIn(year, month))) return null;
  return { year, month, day };
}

const MONTH_WORD = "([A-Za-z]{3,9}\\.?)";

/** Reads one value the way the spec's table lists, or null. Digits are ASCII only, as on Android. */
export function parseExpiry(value: string): ExpiryDate | null {
  const v = value.replace(/\s+/g, " ").trim();
  let m: RegExpExecArray | null;
  if ((m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(v))) return make(+m[1], +m[2], +m[3]);
  if ((m = /^([0-9]{4})-([0-9]{2})$/.exec(v))) return make(+m[1], +m[2], null);
  if ((m = new RegExp(`^([0-9]{1,2}) ${MONTH_WORD},? ([0-9]{4})$`).exec(v))) {
    const month = monthNumber(m[2]);
    return month ? make(+m[3], month, +m[1]) : null;
  }
  if ((m = new RegExp(`^${MONTH_WORD} ([0-9]{1,2}),? ([0-9]{4})$`).exec(v))) {
    const month = monthNumber(m[1]);
    return month ? make(+m[3], month, +m[2]) : null;
  }
  if ((m = new RegExp(`^${MONTH_WORD},? ([0-9]{4})$`).exec(v))) {
    const month = monthNumber(m[1]);
    return month ? make(+m[2], month, null) : null;
  }
  if ((m = /^([0-9]{1,2}) ?\/ ?([0-9]{4}|[0-9]{2})$/.exec(v))) return make(m[2].length === 2 ? 2000 + +m[2] : +m[2], +m[1], null);
  if ((m = /^([0-9]{1,2})\.([0-9]{1,2})\.([0-9]{4})$/.exec(v))) return make(+m[3], +m[2], +m[1]);
  if ((m = /^([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{4})$/.exec(v))) {
    const a = +m[1], b = +m[2], year = +m[3];
    if (a === b || a > 12) return make(year, b, a);
    if (b > 12) return make(year, a, b);
    return null;
  }
  return null;
}

/** The note's expiry: the first "Expires | value" row or "Expires: value" line whose value reads as a date. */
export function findExpiry(plain: string): ExpiryDate | null {
  for (const raw of plain.split(/\r?\n/)) {
    const line = raw.trim();
    let label: string, value: string;
    if (line.includes(" | ")) {
      const cells = line.split(" | ");
      label = cells[0]; value = cells[1] ?? "";
    } else {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      label = line.slice(0, colon); value = line.slice(colon + 1);
    }
    if (label.trim().toLowerCase() !== "expires") continue;
    const date = parseExpiry(value);
    if (date) return date;
  }
  return null;
}

/** "30 Apr 2031", or "Apr 2031" for a month. */
export function expiryLabel(date: ExpiryDate): string {
  const month = `${SHORT_MONTHS[date.month - 1]} ${date.year}`;
  return date.day === null ? month : `${date.day} ${month}`;
}

/** Day number in UTC, so a time zone change never moves a day. */
const dayNumber = (year: number, month: number, day: number) => Math.round(Date.UTC(year, month - 1, day) / 86_400_000);

/** How the line reads on [today] (the device's local date: year, month 1-12, day). */
export function expiryLine(date: ExpiryDate, today: { year: number; month: number; day: number }): ExpiryLine {
  const label = expiryLabel(date);
  const endDay = date.day ?? daysIn(date.year, date.month);
  const days = dayNumber(date.year, date.month, endDay) - dayNumber(today.year, today.month, today.day);
  if (days < 0) return { kind: "expired", count: 0, label };
  if (days === 0) return { kind: "today", count: 0, label };
  if (date.day === null && date.year === today.year && date.month === today.month) return { kind: "endOfMonth", count: 0, label };
  if (days === 1) return { kind: "tomorrow", count: 1, label };
  if (days < 60) return { kind: "days", count: days, label };
  const months = (date.year - today.year) * 12 + (date.month - today.month) - (endDay < today.day ? 1 : 0);
  if (months < 24) return { kind: "months", count: months, label };
  return { kind: "years", count: Math.floor(months / 12), label };
}

/** The line's words (English, as both apps write them). */
export function expiryText(line: ExpiryLine): string {
  switch (line.kind) {
    case "expired": return `Expired ${line.label}`;
    case "today": return "Expires today";
    case "endOfMonth": return "Expires at the end of this month";
    case "tomorrow": return "Expires tomorrow";
    case "days": return `Expires in ${line.count} days · ${line.label}`;
    case "months": return `Expires in ${line.count} ${line.count === 1 ? "month" : "months"} · ${line.label}`;
    case "years": return `Expires in ${line.count} ${line.count === 1 ? "year" : "years"} · ${line.label}`;
  }
}

/** The Expires line for a note's plain text on [now], or null when the note has no readable Expires row. */
export function noteExpiryText(plain: string, now: Date = new Date()): string | null {
  const date = findExpiry(plain);
  return date ? expiryText(expiryLine(date, { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() })) : null;
}
