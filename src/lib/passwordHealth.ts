// Password health (PWD-1): what the page shows, from the vault's report (password_health.rs) and
// the logins ignored on this PC. Pure functions, so the Node tests can run them.
//
// The report holds ids, titles, sites, group ids and dates. It never holds a password, a hash or
// a score: the vault works those out and keeps nothing.

/** A login a list names. `site` is its website's registrable domain or host, "" when it has none. */
export type HealthLogin = { id: string; title: string; site: string; canOpen: boolean };
/** Logins that share one password across `sites` different sites. `id` is the group's smallest login id. */
export type ReusedGroup = { id: string; logins: string[]; sites: number };
/** `changed`: `changedAt` is a change this PC saw; otherwise it is when the login was saved. */
export type OldLogin = { id: string; changedAt: number; changed: boolean };
export type HealthReport = { checked: number; logins: HealthLogin[]; reused: ReusedGroup[]; weak: string[]; old: OldLogin[] };

export type HealthReason = "reused" | "weak" | "old";

export type HealthView = {
  /** Groups with at least one login that isn't ignored: `logins` are those, `total` counts all of them. */
  reused: Array<{ id: string; total: number; ignored: number; logins: string[] }>;
  weak: string[];
  old: OldLogin[];
  /** Ignored logins that a list would name, with the lists that would name them. */
  ignored: Array<{ id: string; reasons: HealthReason[] }>;
  /** Logins each list shows. */
  counts: Record<HealthReason, number>;
};

/** Where this PC keeps the ignored logins: their ids only. Not synced. */
export const IGNORED_KEY = "nuvori.passwordHealth.ignored";
/** More ids than anyone ignores by hand; keeps a damaged value from growing without end. */
export const MAX_IGNORED = 5000;

/** The stored list, read defensively: strings only, each once, at most [MAX_IGNORED]. */
export function parseIgnored(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const ids = parsed.filter((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 200);
  return [...new Set(ids)].slice(0, MAX_IGNORED);
}

/** The list with `id` added (newest first) or taken out. */
export function setIgnored(list: readonly string[], id: string, ignore: boolean): string[] {
  const rest = list.filter((value) => value !== id);
  return ignore ? [id, ...rest].slice(0, MAX_IGNORED) : rest;
}

/** The lists the page shows: ignored logins leave every list and are listed on their own. */
export function healthView(report: HealthReport, ignored: ReadonlySet<string>): HealthView {
  const reasons = new Map<string, HealthReason[]>();
  const note = (id: string, reason: HealthReason) => {
    if (!ignored.has(id)) return;
    const list = reasons.get(id) ?? [];
    if (!list.includes(reason)) list.push(reason);
    reasons.set(id, list);
  };
  const reused: HealthView["reused"] = [];
  for (const group of report.reused) {
    group.logins.forEach((id) => note(id, "reused"));
    const shown = group.logins.filter((id) => !ignored.has(id));
    if (shown.length) reused.push({ id: group.id, total: group.logins.length, ignored: group.logins.length - shown.length, logins: shown });
  }
  report.weak.forEach((id) => note(id, "weak"));
  report.old.forEach((login) => note(login.id, "old"));
  const weak = report.weak.filter((id) => !ignored.has(id));
  const old = report.old.filter((login) => !ignored.has(login.id));
  // By title, as the other lists.
  const titles = new Map(report.logins.map((login) => [login.id, login.title.toLowerCase()] as const));
  const key = (id: string) => titles.get(id) ?? "";
  const ignoredRows = [...reasons].map(([id, list]) => ({ id, reasons: list }))
    .sort((a, b) => key(a.id).localeCompare(key(b.id)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    reused, weak, old, ignored: ignoredRows,
    counts: { reused: reused.reduce((sum, group) => sum + group.logins.length, 0), weak: weak.length, old: old.length },
  };
}
