// On-screen text for groups: their list, a group's page, choosing items for a group and groups for an item
// (pages/groups). Kept out of src/strings.ts to keep merges simple. Always "group" and "items".

import type { GroupKind } from "../lib/groups";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const kindWords: Record<GroupKind, [string, string?]> = {
  cards: ["card"], logins: ["password"], codes: ["code"], other: ["other card"], questions: ["question"], autofill: ["autofill profile"], notes: ["note"],
};
const noItems = "No items yet";

export const groupsText = {
  title: "Groups",
  pageTitle: "Group",
  info: "Keep a bank's or a service's cards, passwords, codes and notes together on one page. An item can be in several groups. Deleting a group never deletes its items.",
  pitch: "Keep a bank's card, password and codes on one page.",
  noGroups: "No groups yet",
  newGroup: "New group",
  search: "Search groups",
  noMatches: "No matches",
  clearSearch: "Clear search",
  count: (count: number) => plural(count, "group"),
  items: (count: number) => (count ? plural(count, "item") : noItems),
  /** "1 card · 2 passwords · 1 code" */
  countLine: (counts: ReadonlyArray<{ kind: GroupKind; count: number }>) =>
    counts.filter(({ count }) => count > 0).map(({ kind, count }) => plural(count, ...kindWords[kind])).join(" · ") || noItems,

  /** The sections of a group's page, and the picker's kind chips. */
  kinds: { cards: "Cards", logins: "Passwords", codes: "Codes", other: "Other cards", questions: "Security questions", autofill: "Autofill details", notes: "Notes" } satisfies Record<GroupKind, string>,

  // A group's page
  addItems: "Add items",
  moreActions: "More actions",
  editGroup: "Edit group",
  deleteGroup: "Delete group",
  empty: "Nothing in this group yet",
  gone: "This group isn't here anymore",
  showMore: "Show more",
  showLess: "Show less",
  open: (title: string) => `Open ${title}`,
  noNumber: "No number",
  removeFromGroup: "Remove from group",
  removeItem: (title: string) => `Remove ${title} from group`,
  removed: (group: string) => `Removed from ${group}`,
  addedBack: (group: string) => `Back in ${group}`,
  couldntRemove: "Couldn't remove it from the group.",
  couldntAddBack: "Couldn't put it back in the group.",

  // New, edit and delete
  name: "Name",
  notes: "Notes",
  optional: "Optional",
  next: "Next",
  nameMissing: "Give the group a name.",
  groupUpdated: "Group updated",
  couldntSave: "Couldn't save the group.",
  deleteTitle: (name: string) => `Delete ${name}?`,
  deleteMessage: "Only the group and its notes are deleted. Its items stay in your vault.",
  groupDeleted: "Group deleted",
  couldntDelete: "Couldn't delete the group.",

  // Add items
  addTo: (group: string) => `Add to ${group}`,
  searchItems: "Search your items",
  showKind: "Show",
  all: "All",
  inThisGroup: "In this group",
  suggested: "Suggested",
  everythingElse: "Everything else",
  results: "Results",
  itemsLabel: "Items",
  selected: (count: number) => `${count} selected`,
  noItems,

  // Groups on an item
  addToGroup: "Add to group",
  addToAGroup: "Add to a group",
  chooseGroups: "Choose groups",
  changeGroups: "Change groups",
  openGroup: "Open group",
  groupName: "Group name",
  add: "Add",
  done: "Done",
  removeChip: (group: string) => `Remove from ${group}`,
  groupsUpdated: "Groups updated",
  couldntSaveGroups: "Couldn't change the item's groups.",

  // Lists: a folder is one of theirs, a group only filters them
  group: "Group",
  allCards: "All cards",
  folder: "Folder",
  noFolder: "No folder",
  /** In the "More details" line of the forms. */
  hintFolder: "folder",
  hintGroups: "groups",
} as const;
