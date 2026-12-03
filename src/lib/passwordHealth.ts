// Password health (PWD-1): what the page shows, from the vault's report (password_health.rs) and
// the logins ignored on this PC. Pure functions, so the Node tests can run them. Same rules as the
// Android page (security/PasswordHealth.kt).
//
// The report holds ids, titles, sites, group ids and dates. It never holds a password, a hash or
// a score: the vault works those out and keeps nothing.

/** A login a list names. `site` is its website's registrable domain or host, "" when it has none. */
export type HealthLogin = { id: string; title: string; site: string; canOpen: boolean };
/** Logins that share one password across `sites` different sites. `id` is the group's smallest login id. */
export type ReusedGroup = { id: string; logins: string[]; sites: number };
/** `changed`: `changedAt` is a change this PC saw; otherwise it is when the login was added. */
export type OldLogin = { id: string; changedAt: number; changed: boolean };
export type HealthReport = { checked: number; logins: HealthLogin[]; reused: ReusedGroup[]; weak: string[]; old: OldLogin[] };

export type HealthReason = "reused" | "weak" | "old";

export type HealthView = {
  /** Groups with at least one login that isn't ignored: `logins` are those, `total` counts all of them. */
  reused: Array<{ id: string; total: number; ignored: number; logins: string[] }>;
  weak: string[];
  old: OldLogin[];
  /** Every ignored login still in the vault, by title, with the lists that would name it (maybe none). */
  ignored: Array<{ id: string; reasons: HealthReason[] }>;
  /** Logins each list shows. */
  counts: Record<HealthReason, number>;
  /** Logins in at least one list. */
  attention: number;
};

/** Where this PC keeps the ignored logins: their ids only. Not synced. */
export const IGNORED_KEY = "nuvori.passwordHealth.ignored";
/** The most ignored logins this PC remembers, as on Android. */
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
  return ignore && id ? [id, ...rest].slice(0, MAX_IGNORED) : rest;
}

const nameKey = (title: string) => title.trim().toLowerCase();

/**
 * The lists the page shows: ignored logins leave every list and are listed on their own.
 * `logins` are the vault's logins now (id and title), so the Ignored list skips deleted ones.
 */
export function healthView(report: HealthReport, ignored: ReadonlySet<string>, logins: ReadonlyArray<{ id: string; title: string }>): HealthView {
  const reasons = new Map<string, HealthReason[]>();
  const note = (id: string, reason: HealthReason) => {
    const list = reasons.get(id) ?? [];
    if (!list.includes(reason)) list.push(reason);
    reasons.set(id, list);
  };
  report.reused.forEach((group) => group.logins.forEach((id) => note(id, "reused")));
  report.weak.forEach((id) => note(id, "weak"));
  report.old.forEach((login) => note(login.id, "old"));

  const reused: HealthView["reused"] = [];
  for (const group of report.reused) {
    const shown = group.logins.filter((id) => !ignored.has(id));
    if (shown.length) reused.push({ id: group.id, total: group.logins.length, ignored: group.logins.length - shown.length, logins: shown });
  }
  const weak = report.weak.filter((id) => !ignored.has(id));
  const old = report.old.filter((login) => !ignored.has(login.id));
  const ignoredRows = logins.filter((login) => ignored.has(login.id))
    .sort((a, b) => nameKey(a.title).localeCompare(nameKey(b.title)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((login) => ({ id: login.id, reasons: reasons.get(login.id) ?? [] }));
  const shownIds = new Set([...reused.flatMap((group) => group.logins), ...weak, ...old.map((login) => login.id)]);
  return {
    reused, weak, old, ignored: ignoredRows,
    counts: { reused: reused.reduce((sum, group) => sum + group.logins.length, 0), weak: weak.length, old: old.length },
    attention: shownIds.size,
  };
}
