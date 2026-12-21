/** Mentions of vault items in notes (spec: nuvori-build/top15/spec/note-mentions.md). */
export const noteMentionText = {
  mentionAnItem: "Mention an item",
  findAnItem: "Find an item to mention",
  noItems: "No items to mention yet.",
  noMatches: (query: string) => `Nothing matches "${query}".`,
  recentlyOpened: "Recently opened",
  items: "Items",
  itemDeleted: "This item was deleted. The text stays.",
  /** A chip's accessible name: "Airline login, password". */
  chipLabel: (name: string, kind: string) => `${name}, ${kind.toLowerCase()}`,
  deletedLabel: (name: string) => `${name}, deleted item`,
  mentionedIn: "Mentioned in",
} as const;
