// Searching everything (pages/SearchPalette.tsx): which group a result belongs to, which page a
// search narrows to (Ctrl+F), the places besides the vault's items that it finds (passkeys, sign-in
// methods, settings and help answers), and how the results are grouped and ordered. Imports only
// text, so `node --test` loads it (searchEverything.test.mjs).
//
// Nothing secret is indexed or shown: a passkey is found by its site and user name, a sign-in method
// by its site, provider and account, and the vault's items by what lib/search.ts indexes (titles,
// usernames, websites, folders and a card's last 4, never a password, code or full card number).
import { fold } from "./text.ts";
import { searchText } from "../text/search.ts";
import { settingsPlacesText } from "../text/settings-search.ts";

/** A group of results. "goto" is the palette's own commands (open a list, add an item, lock). */
export type ResultType = "passwords" | "cards" | "codes" | "questions" | "autofill" | "pins" | "notes" | "groups" | "passkeys" | "signins" | "settings" | "help" | "goto";

/** The groups in the order they show when nothing else decides it. */
export const RESULT_TYPES: readonly ResultType[] = ["passwords", "cards", "codes", "questions", "autofill", "pins", "notes", "groups", "passkeys", "signins", "settings", "help", "goto"];

const ITEM_TYPES: readonly ResultType[] = ["passwords", "cards", "codes", "questions", "autofill", "notes"];

// Other cards are found with the cards, in the wallet.
const ENTRY_TYPES: Readonly<Record<string, ResultType>> = { PASSWORD: "passwords", CARD: "cards", AUTHENTICATOR: "codes", QUESTION: "questions", AUTOFILL: "autofill", PASS: "cards" };
const CATEGORY_TYPES: Readonly<Record<string, ResultType>> = { logins: "passwords", cards: "cards", codes: "codes", questions: "questions", autofill: "autofill" };

/** The group of a vault item's type (VaultEntry.type). */
export function entryResultType(type: string): ResultType | null {
  return ENTRY_TYPES[type] ?? null;
}

/** The parts of a route (app/router.tsx) read here. */
export type RouteLike = { page: string; category?: string; id?: string };

/**
 * The page a route shows, as search sees it: its group comes first in every search, and Ctrl+F
 * searches only `types`. Null for a page that isn't a list
 * of something search finds (Home, Devices & sync, Activity and the like): Ctrl+F there searches
 * everything.
 */
export type PageScope = { type: ResultType; types: readonly ResultType[] };

export function pageScope(route: RouteLike, typeOf: (id: string) => string | undefined = () => undefined): PageScope | null {
  const of = (type: ResultType | null | undefined): PageScope | null =>
    !type ? null : { type, types: [type] };
  switch (route.page) {
    case "list": return of(CATEGORY_TYPES[route.category ?? ""]);
    case "codes": return of("codes");
    case "pins": return of("pins");
    case "passkeys": return of("passkeys");
    case "item": return of(route.id ? entryResultType(typeOf(route.id) ?? "") : null);
    case "edit": {
      const type = route.id ? typeOf(route.id) : undefined;
      return of(type ? entryResultType(type) : CATEGORY_TYPES[route.category ?? ""]);
    }
    case "notes": case "note": case "note-edit": return of("notes");
    case "groups": return of("groups");
    case "signins": return of("signins");
    case "settings": return of("settings");
    case "help": return of("help");
    default: return null;
  }
}

// ---------- Matching ----------

/** Folded text and how much a match in it counts. */
export type Field = { text: string; weight: number };

export const field = (text: string, weight: number): Field => ({ text: fold(text), weight });

function boundaryBefore(text: string, index: number): boolean {
  return index === 0 || /[\s\-_.@/:,(]/.test(text[index - 1]);
}

/**
 * Scores fields against folded query tokens. Every token must match some field, or the score is 0.
 * A match at the start of a field counts most, then one at the start of a word, then one inside a
 * word; a title that is the query, or starts with it, counts extra.
 */
export function scoreFields(fields: readonly Field[], tokens: readonly string[], title: string, favorite = false): number {
  if (!tokens.length) return 0;
  let total = 0;
  for (const token of tokens) {
    let best = 0;
    for (const f of fields) {
      const at = f.text.indexOf(token);
      if (at < 0) continue;
      const position = at === 0 ? 3 : boundaryBefore(f.text, at) ? 2 : 1;
      best = Math.max(best, position * f.weight);
    }
    if (!best) return 0;
    total += best;
  }
  const folded = fold(title);
  const whole = tokens.join(" ");
  if (folded === whole) total += 60;
  else if (folded.startsWith(whole)) total += 30;
  if (favorite) total += 2;
  return total;
}

// ---------- Places besides the vault's items ----------

/** Where a place's result goes: the page, and what that page shows or scrolls to. */
export type PlaceTarget =
  | { kind: "pin"; id: string }
  | { kind: "passkey"; id: string }
  | { kind: "signin"; site: string }
  | { kind: "group"; id: string }
  | { kind: "settings"; page: "settings" | "trash" | "updates"; section?: string }
  | { kind: "help"; question: string };

export type Place = { type: ResultType; key: string; title: string; subtitle: string; fields: Field[]; target: PlaceTarget };

/** The parts of a group read here, with its count line ("1 card · 2 passwords"). */
export type GroupPlace = { id: string; name: string; notes: string; summary: string };

/** Groups by name and notes. Their items are found by the group's name as well (lib/search.ts). */
export function groupPlaces(groups: readonly GroupPlace[]): Place[] {
  return groups.map((group) => ({
    type: "groups", key: `group:${group.id}`, title: group.name, subtitle: group.summary,
    fields: [field(group.name, 10), field(group.notes, 2)].filter((f) => f.text),
    target: { kind: "group", id: group.id },
  }));
}

/** The parts of a passkey (api.ts PasskeySummary) read here: never its key. */
export type PasskeyLike = { id: string; rpId: string; username: string; displayName: string };

export function passkeyPlaces(passkeys: readonly PasskeyLike[]): Place[] {
  return passkeys.map((passkey) => ({
    type: "passkeys", key: `passkey:${passkey.id}`, title: passkey.rpId, subtitle: searchText.passkeyFor(passkey.displayName || passkey.username),
    fields: [field(passkey.rpId, 10), field(passkey.username, 5), field(passkey.displayName, 5), field("passkey", 1)].filter((f) => f.text),
    target: { kind: "passkey", id: passkey.id },
  }));
}

/** A PIN's name and the title of its linked item. The PIN itself isn't in the window to be found. */
export function pinPlaces(pins: readonly { id: string; title: string; linked: string }[]): Place[] {
  return pins.map(({ id, title, linked }) => ({
    type: "pins", key: `pin:${id}`, title: title.trim() || searchText.pin, subtitle: linked && linked !== title.trim() ? linked : searchText.pin,
    fields: [field(title, 10), field(linked, 5), field("pin", 1)].filter((f) => f.text),
    target: { kind: "pin", id },
  }));
}

/** The parts of a remembered sign-in method (lib/signIns.ts SignIn) read here. */
export type SignInLike = { site: string; provider: string; account: string; lastUsedAt: number };

/** One result per site, the most recently used site first, naming its providers and accounts. */
export function signInPlaces(items: readonly SignInLike[], providerName: (id: string) => string): Place[] {
  const sites = new Map<string, SignInLike[]>();
  for (const item of items) sites.set(item.site, [...(sites.get(item.site) ?? []), item]);
  return [...sites.entries()]
    .map(([site, methods]) => ({ site, methods: [...methods].sort((a, b) => b.lastUsedAt - a.lastUsedAt) }))
    .sort((a, b) => b.methods[0].lastUsedAt - a.methods[0].lastUsedAt || a.site.localeCompare(b.site))
    .map(({ site, methods }) => {
      const named = methods.map((method) => method.account ? `${providerName(method.provider)} (${method.account})` : providerName(method.provider));
      return {
        type: "signins" as const, key: `signin:${site}`, title: site, subtitle: searchText.signInWith(named.join(", ")),
        fields: [field(site, 10), field(methods.map((method) => providerName(method.provider)).join(" "), 5), field(methods.map((method) => method.account).join(" "), 5), field("sign in", 1)].filter((f) => f.text),
        target: { kind: "signin" as const, site },
      };
    });
}

/**
 * Settings' pages and places (lib/settingsSections.ts, a page or an alias that scrolls to a row) and
 * the pages Settings opens (Recently deleted, Check for updates).
 */
const SETTINGS_PLACES: ReadonlyArray<[keyof typeof settingsPlacesText, PlaceTarget]> = [
  ["waysBackIn", { kind: "settings", page: "settings", section: "ways" }],
  ["security", { kind: "settings", page: "settings", section: "lock" }],
  ["hello", { kind: "settings", page: "settings", section: "lock" }],
  ["masterPassword", { kind: "settings", page: "settings", section: "lock" }],
  ["lockCode", { kind: "settings", page: "settings", section: "lock-code" }],
  ["recoveryKit", { kind: "settings", page: "settings", section: "kit" }],
  ["autoLock", { kind: "settings", page: "settings", section: "lock" }],
  ["clipboard", { kind: "settings", page: "settings", section: "lock" }],
  ["quickSearch", { kind: "settings", page: "settings", section: "general" }],
  ["autoType", { kind: "settings", page: "settings", section: "autofill" }],
  ["passkeyProvider", { kind: "settings", page: "settings", section: "passkeys" }],
  ["screenCapture", { kind: "settings", page: "settings", section: "lock" }],
  ["browser", { kind: "settings", page: "settings", section: "autofill" }],
  ["theme", { kind: "settings", page: "settings", section: "appearance" }],
  ["colors", { kind: "settings", page: "settings", section: "colors" }],
  ["siteIcons", { kind: "settings", page: "settings", section: "appearance" }],
  ["startAtSignIn", { kind: "settings", page: "settings", section: "general" }],
  ["importPasswords", { kind: "settings", page: "settings", section: "import" }],
  ["export", { kind: "settings", page: "settings", section: "backup" }],
  ["restore", { kind: "settings", page: "settings", section: "backup" }],
  ["exportPlain", { kind: "settings", page: "settings", section: "export" }],
  ["duplicates", { kind: "settings", page: "settings", section: "duplicates" }],
  ["trash", { kind: "settings", page: "trash" }],
  ["about", { kind: "settings", page: "settings", section: "about" }],
  ["updates", { kind: "settings", page: "updates" }],
  ["danger", { kind: "settings", page: "settings", section: "danger" }],
];

export function settingsPlaces(): Place[] {
  return SETTINGS_PLACES.map(([id, target]) => {
    const place = settingsPlacesText[id];
    return { type: "settings", key: `settings:${id}`, title: place.title, subtitle: place.hint, fields: [field(place.title, 10), field(place.words, 4), field(place.hint, 2)], target };
  });
}

/** The parts of a help answer (lib/help.ts HelpTopic) read here. */
export type HelpLike = { section: string; question: string; answer: string };

export function helpPlaces(topics: readonly HelpLike[]): Place[] {
  return topics.map((topic) => ({
    type: "help", key: `help:${topic.question}`, title: topic.question, subtitle: searchText.helpIn(topic.section),
    fields: [field(topic.question, 10), field(topic.section, 3), field(topic.answer, 2)],
    target: { kind: "help", question: topic.question },
  }));
}

// ---------- Grouping and order ----------

/** What arrange() needs of a result. Results of equal score keep the order they came in. */
/**
 * `marks`: a login's flame (2) plus its passkey (1), which break ties between equal matches as every
 * list of logins orders them (a star already adds to `score`).
 */
export type Hit = { type: ResultType; score: number; updatedAt?: number; marks?: number };

export type ResultGroup<H> = { type: ResultType; total: number; items: H[] };

export type Arranged<H> = {
  /** The groups to draw, each cut to what shows. */
  groups: ResultGroup<H>[];
  /** Every result in scope. */
  total: number;
  /** "All" and each group with its count, in the groups' order. */
  chips: Array<{ type: ResultType | "all"; count: number }>;
  /** The type chip that is on: the one asked for, or "all" when that group has no results now. */
  show: ResultType | "all";
};

export type ArrangeOptions = {
  /** The page's groups (pageScope().types), drawn first. */
  first?: readonly ResultType[];
  /** Only these groups count (Ctrl+F). */
  scope?: readonly ResultType[] | null;
  /** One group only (a type chip), or "all". */
  show?: ResultType | "all";
  /** How many of each group show under "All" while searching everything. */
  perGroup?: number;
  /** How many of a group show when it's the only one asked for, or the search is narrowed. */
  max?: number;
};

/**
 * Groups results by type. The page's own groups come first, then the others by their best result,
 * and the palette's commands ("Go to") last unless nothing else matched. Groups come after
 * every kind of item. Under "All", while
 * searching everything, each group shows its first `perGroup`; its chip says how many it has.
 */
export function arrange<H extends Hit>(hits: readonly H[], options: ArrangeOptions = {}): Arranged<H> {
  const { first = [], scope = null, show = "all", perGroup = 5, max = 50 } = options;
  const inScope = scope ? hits.filter((hit) => scope.includes(hit.type)) : [...hits];
  const ranked = inScope
    .map((hit, index) => ({ hit, index }))
    .sort((a, b) => b.hit.score - a.hit.score || (b.hit.marks ?? 0) - (a.hit.marks ?? 0) || (b.hit.updatedAt ?? 0) - (a.hit.updatedAt ?? 0) || a.index - b.index)
    .map(({ hit }) => hit);
  const byType = new Map<ResultType, H[]>();
  for (const hit of ranked) byType.set(hit.type, [...(byType.get(hit.type) ?? []), hit]);
  const rankOf = (type: ResultType) => {
    const firstAt = first.indexOf(type);
    if (firstAt >= 0) return firstAt - first.length;
    if (type === "goto") return byType.size > 1 ? Number.MAX_SAFE_INTEGER : -1;
    const at = (wanted: ResultType) => ranked.findIndex((hit) => hit.type === wanted);
    // Groups follow the last kind of item: a group named like its items never pushes them down.
    return type === "groups" ? Math.max(...ITEM_TYPES.map(at)) + 0.5 : at(type);
  };
  const order = [...byType.keys()].sort((a, b) => rankOf(a) - rankOf(b) || RESULT_TYPES.indexOf(a) - RESULT_TYPES.indexOf(b));
  const all = order.map((type) => ({ type, total: byType.get(type)!.length, items: byType.get(type)! }));
  const chips: Arranged<H>["chips"] = [{ type: "all", count: inScope.length }, ...all.map((group) => ({ type: group.type, count: group.total }))];
  const shown = show !== "all" && byType.has(show) ? show : "all";
  const limit = shown === "all" && !scope ? perGroup : max;
  const groups = (shown === "all" ? all : all.filter((group) => group.type === shown)).map((group) => ({ ...group, items: group.items.slice(0, limit) }));
  return { groups, total: inScope.length, chips, show: shown };
}

/** The items opened most recently (app/recent.ts keeps their ids, newest first) that still exist. */
export function recentlyOpened<T extends { id: string }>(items: readonly T[], recentIds: readonly string[], limit = 6): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const found: T[] = [];
  for (const id of recentIds) {
    const item = byId.get(id);
    if (item && !found.includes(item)) found.push(item);
    if (found.length >= limit) break;
  }
  return found;
}
