// On-screen text for the lists that show beside the item on wide windows (pages/panes). Kept out of
// src/strings.ts to keep merges simple; the list, menu and delete text the single pages already use
// comes from there.

export const twoPaneText = {
  /** The empty pane, before a row is chosen. */
  selectTitle: (singular: string) => `Select a ${singular} to see its details`,
  keyMove: "move",
  keyOpen: "open",
  keyBack: "back to the list",
  keyMenu: "more actions",
  keyUsername: "copy username",
  keyPassword: "copy password",
  keyCode: "copy code",
  /** The pane, as a screen reader names it when Enter moves there. */
  detailsPane: "Details",
  editorPane: "Editor",

  /** A row's context menu (right-click, Shift+F10 or the Menu key). */
  menuLabel: (title: string) => `Actions for ${title || "Untitled"}`,
  copyNote: "Copy note",
  hintUsername: "Ctrl+C",
  hintPassword: "Ctrl+Shift+C",
  hintCode: "Ctrl+T",

  /** The item's photos, in the delete question (as on the item's own page): Recently deleted doesn't keep them. */
  photosDeleted: (count: number) => ` Its ${count === 1 ? "photo is" : `${count} photos are`} deleted for good.`,
} as const;
