// Groups and folders. A folder (a group row with a folderType) sorts one list, and an item sits in at most
// one folder of its own kind. A group (a blank folderType) keeps different things together, and an item can be
// in several. Both are ids in the item's `groupIds`. Here: telling them apart, a group's members, the sections
// of the group page and of the picker, and what a save writes. Pure, tested in groups.test.mjs.
//
// The suggestions rule is the phone's too: both apps run group-suggestions.json.
import type { LocalNote, VaultEntry, VaultGroup } from "./api";
import { hostFromUrl } from "./format.ts";
import { fold } from "./text.ts";

type GroupRow = Pick<VaultGroup, "id" | "name" | "folderType">;

/** The kinds a group can hold, in the order its page, its picture and its count line use. */
export type GroupKind = "cards" | "logins" | "codes" | "other" | "questions" | "autofill" | "notes";
export const GROUP_KINDS: readonly GroupKind[] = ["cards", "logins", "codes", "other", "questions", "autofill", "notes"];

const KIND_OF_TYPE: Readonly<Record<string, GroupKind | undefined>> = { CARD: "cards", PASSWORD: "logins", AUTHENTICATOR: "codes", PASS: "other", QUESTION: "questions", AUTOFILL: "autofill" };

/** One vault item or note, as groups see it. */
export type GroupItem = { id: string; kind: GroupKind; title: string; favorite: boolean; updatedAt: number; groupIds: readonly string[] }
  & ({ entry: VaultEntry; note?: undefined } | { note: LocalNote; entry?: undefined });

const none: readonly string[] = [];

/** Everything a group can hold. Items of a type this version doesn't know are left out. */
export function groupItems(entries: readonly VaultEntry[], notes: readonly LocalNote[]): GroupItem[] {
  const items: GroupItem[] = [];
  for (const entry of entries) {
    const kind = KIND_OF_TYPE[entry.type];
    if (kind) items.push({ id: entry.id, kind, title: entry.title, favorite: entry.favorite, updatedAt: entry.updatedAt, groupIds: entry.groupIds ?? none, entry });
  }
  for (const note of notes) items.push({ id: note.id, kind: "notes", title: note.title, favorite: note.favorite ?? false, updatedAt: note.updatedAt, groupIds: note.groupIds ?? none, note });
  return items;
}

// ---------- Order ----------

const names = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const byTitle = (a: GroupItem, b: GroupItem) => names.compare(a.title, b.title) || GROUP_KINDS.indexOf(a.kind) - GROUP_KINDS.indexOf(b.kind) || byId(a, b);
/** As the group page shows them: by kind, then favorites, then by name. */
export const byKind = (a: GroupItem, b: GroupItem) => GROUP_KINDS.indexOf(a.kind) - GROUP_KINDS.indexOf(b.kind) || Number(b.favorite) - Number(a.favorite) || byTitle(a, b);

// ---------- Folders and groups ----------

export const isGroup = (group: Pick<VaultGroup, "folderType">): boolean => !group.folderType.trim();

/** The groups, by name. */
export function groupsByName<G extends GroupRow>(groups: readonly G[]): G[] {
  return groups.filter(isGroup).sort((a, b) => names.compare(a.name, b.name) || byId(a, b));
}

/** The groups among `ids`, by name. */
export function groupsAmong<G extends GroupRow>(ids: readonly string[] | undefined, groups: readonly G[]): G[] {
  return ids?.length ? groupsByName(groups.filter((group) => ids.includes(group.id))) : [];
}

/** The folders of one list: an entry's type, or "NOTE". */
export function foldersFor<G extends GroupRow>(groups: readonly G[], type: string): G[] {
  return groups.filter((group) => group.folderType === type);
}

/** The folder of its own kind an item is in, or "". Of two, the lowest id, the one the phone keeps. */
export function folderOf(ids: readonly string[], groups: readonly GroupRow[], type: string): string {
  return foldersFor(groups, type).map((folder) => folder.id).filter((id) => ids.includes(id)).sort()[0] ?? "";
}

/** `ids` with `folder` ("" for none) as the item's only folder of its kind. Every other id stays. */
export function withFolder(ids: readonly string[], groups: readonly GroupRow[], type: string, folder: string): string[] {
  const own = new Set(foldersFor(groups, type).map((item) => item.id));
  const rest = ids.filter((id) => !own.has(id));
  return folder ? [...rest, folder] : rest;
}

/**
 * What a list can be filtered by: its own folders, then the groups that hold one of its items. A chosen
 * folder or group that is gone stops filtering; one that only ran empty stays, so the chip still names it.
 */
export function listFilter<G extends GroupRow>(all: readonly G[], type: string, items: ReadonlyArray<{ groupIds?: readonly string[] }>, chosen: string): { folders: G[]; groups: G[]; chosen: string } {
  const used = new Set(items.flatMap((item) => item.groupIds ?? none));
  const folders = foldersFor(all, type);
  const groups = groupsByName(all).filter((group) => used.has(group.id) || group.id === chosen);
  return { folders, groups, chosen: [...folders, ...groups].some((group) => group.id === chosen) ? chosen : "" };
}

// ---------- Changes ----------

export type Change = { add: string[]; remove: string[] };

/** What the user changed since `start`: only this is saved, so a change that synced meanwhile stays. */
export function difference(start: Iterable<string>, now: Iterable<string>): Change {
  const before = new Set(start);
  const after = new Set(now);
  return { add: [...after].filter((id) => !before.has(id)), remove: [...before].filter((id) => !after.has(id)) };
}

export const isChanged = (change: Change): boolean => change.add.length + change.remove.length > 0;

export function applyChange(ids: readonly string[], { add, remove }: Change): string[] {
  return [...ids.filter((id) => !remove.includes(id)), ...add.filter((id) => !ids.includes(id) && !remove.includes(id))];
}

/** `ids`, or `start` itself when they hold the same: putting a choice back isn't an unsaved change. */
export function settled(start: string[], ids: string[]): string[] {
  return isChanged(difference(start, ids)) || start.length !== ids.length ? ids : start;
}

/**
 * The groupIds an editor saves: the ones the item has now (`latest`; none for a new item) with the changes
 * made in the editor, so ids it didn't show and changes that synced meanwhile stay, and at most one folder.
 * Undefined for a saved item whose groups weren't changed: the vault then keeps what it has. A group deleted
 * since it was chosen is left out, or the item could never be saved.
 */
export function idsToSave({ start, draft, latest, groups, type }: { start: readonly string[]; draft: readonly string[]; latest?: readonly string[]; groups: readonly GroupRow[]; type: string }): string[] | undefined {
  const change = difference(start, draft);
  if (latest && !isChanged(change)) return undefined;
  const here = (id: string) => groups.some((group) => group.id === id);
  const ids = applyChange(latest ?? start.filter(here), { ...change, add: change.add.filter(here) });
  const chosen = folderOf(draft, groups, type);
  const folder = chosen !== folderOf(start, groups, type) ? chosen : folderOf(ids, groups, type);
  return withFolder(ids, groups, type, folder);
}

// ---------- Members ----------

/** Each group's items, in the group page's order. One pass over the vault for all of them. */
export function membersByGroup(items: readonly GroupItem[]): Map<string, GroupItem[]> {
  const members = new Map<string, GroupItem[]>();
  for (const item of items) {
    for (const id of item.groupIds) {
      const list = members.get(id);
      if (list) list.push(item); else members.set(id, [item]);
    }
  }
  for (const list of members.values()) list.sort(byKind);
  return members;
}

export type KindSection = { kind: GroupKind; items: GroupItem[] };

/** Members by kind, only the kinds there are. */
export function sectionsOf(members: readonly GroupItem[]): KindSection[] {
  return GROUP_KINDS.map((kind) => ({ kind, items: members.filter((item) => item.kind === kind) })).filter((section) => section.items.length > 0);
}

// ---------- The picker (Add items) ----------

export type PickerSection = { key: "members" | "suggested" | "rest"; items: GroupItem[] };

/**
 * The picker's list with nothing typed: the members it opened with, up to eight suggestions, then everything
 * else by name. With one kind chosen there are no suggestions. An item shows once.
 */
export function pickerSections(items: readonly GroupItem[], members: ReadonlySet<string>, suggested: readonly string[], kind: GroupKind | "all"): PickerSection[] {
  const shown = kind === "all" ? items : items.filter((item) => item.kind === kind);
  const hints = kind === "all" ? suggested.filter((id) => !members.has(id)) : [];
  const sections: PickerSection[] = [
    { key: "members", items: shown.filter((item) => members.has(item.id)).sort(byKind) },
    { key: "suggested", items: hints.flatMap((id) => shown.find((item) => item.id === id) ?? []) },
    { key: "rest", items: shown.filter((item) => !members.has(item.id) && !hints.includes(item.id)).sort(byTitle) },
  ];
  return sections.filter((section) => section.items.length > 0);
}

// ---------- Suggestions ----------

export type SuggestItem = { id: string; title: string; host: string; linkedCodeId: string };

export const MAX_SUGGESTIONS = 8;
const STOP = new Set(("the and for new old my our your bank card cards credit debit account accounts login logins password passwords "
  + "code codes note notes group groups app www com").split(" "));

const wordsOf = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function keysOf(name: string): string[] {
  const words = wordsOf(name).filter((word) => !STOP.has(word));
  const keys = words.filter((word) => word.length >= 3);
  if (keys.length) return keys;
  const short = words.filter((word) => word.length === 2);
  return short.length === 1 ? short : [];
}

const hostLabels = (host: string): string[] => fold(host).split(".").slice(0, -1).filter((label) => label && label !== "www");
const hits = (key: string, word: string): boolean => word === key || (key.length >= 4 && word.startsWith(key));

/**
 * The candidates that likely belong in a group: first those its name matches, by title or website, then those
 * tied to a member (the same website, a linked code, the same first word). Each part keeps the order given.
 */
export function suggestItems(name: string, members: readonly SuggestItem[], candidates: readonly SuggestItem[]): string[] {
  const keys = keysOf(name);
  const memberIds = new Set(members.map((item) => item.id));
  const hosts = new Set(members.map((item) => fold(item.host)).filter(Boolean));
  const codes = new Set(members.map((item) => item.linkedCodeId).filter(Boolean));
  const firstKey = (title: string) => { const key = keysOf(title)[0] ?? ""; return key.length >= 4 ? key : ""; };
  const firsts = new Set(members.map((item) => firstKey(item.title)).filter(Boolean));
  const byName: string[] = [];
  const byMember: string[] = [];
  for (const item of candidates) {
    if (memberIds.has(item.id)) continue;
    const words = [...wordsOf(item.title), ...hostLabels(item.host)];
    if (keys.some((key) => words.some((word) => hits(key, word)))) byName.push(item.id);
    else if ((item.host && hosts.has(fold(item.host))) || codes.has(item.id) || (item.linkedCodeId && memberIds.has(item.linkedCodeId)) || firsts.has(firstKey(item.title))) byMember.push(item.id);
  }
  return [...byName, ...byMember].slice(0, MAX_SUGGESTIONS);
}

/** The suggestions for a group from the whole vault: `recent` (ids opened lately) first, then by last change. */
export function suggestionsFor(name: string, items: readonly GroupItem[], members: ReadonlySet<string>, recent: readonly string[]): string[] {
  const plain = ({ id, title, entry }: GroupItem): SuggestItem => ({
    id, title, host: entry?.type === "PASSWORD" ? hostFromUrl(entry.tertiaryValue) : "", linkedCodeId: entry?.linkedAuthenticatorId ?? "",
  });
  const rank = (id: string) => { const at = recent.indexOf(id); return at < 0 ? recent.length : at; };
  const rest = items.filter((item) => !members.has(item.id)).sort((a, b) => rank(a.id) - rank(b.id) || b.updatedAt - a.updatedAt);
  return suggestItems(name, items.filter((item) => members.has(item.id)).map(plain), rest.map(plain));
}
