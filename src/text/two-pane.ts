// On-screen text for the lists that show beside the item on wide windows (pages/panes).
// Kept out of src/strings.ts to keep merges simple. Several lines repeat what the single list and
// item pages say (items/ItemsList.tsx, items/ItemDetail.tsx, notes/Notes.tsx), so both read the same.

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
  shift: "Shift",
  /** The pane, as a screen reader names it when Enter moves there. */
  detailsPane: "Details",
  editorPane: "Editor",

  /** The list column. */
  filter: (label: string) => `Filter ${label.toLowerCase()}`,
  allFolders: "All folders",
  add: (singular: string) => `Add ${singular}`,
  count: (shown: string, total: number | null) => total === null ? shown : `${shown} of ${total}`,
  noneYet: (label: string) => `No ${label.toLowerCase()} yet`,
  addFirst: (singular: string) => `Add your first ${singular} to keep it in your encrypted vault.`,
  noMatchesBody: "Try another word, or clear the folder filter.",
  codesEmpty: "Add the setup key from a site's two-step sign-in to get codes here.",
  notesEmpty: "Keep private notes like Wi-Fi details or recovery steps here.",
  untitled: "Untitled",
  /** A row's copy button, with the item it belongs to. */
  actionFor: (action: string, title: string) => `${action} for ${title || "Untitled"}`,

  /** A row's context menu (right-click, Shift+F10 or the Menu key). */
  menuLabel: (title: string) => `Actions for ${title || "Untitled"}`,
  open: "Open",
  edit: "Edit",
  addFavorite: "Add to favorites",
  removeFavorite: "Remove from favorites",
  delete: "Delete",
  copyCode: "Copy code",
  copyNote: "Copy note",
  hintUsername: "Ctrl+C",
  hintPassword: "Ctrl+Shift+C",
  hintCode: "Ctrl+T",
  hintOpen: "Enter",

  /** A copy key on a row that has nothing of that kind. */
  nothingToCopy: {
    username: "No username to copy for this item.",
    password: "No password to copy for this item.",
    code: "No one-time code for this item. A login has one once you link a code to it.",
  },

  /** Favorites and deleting from the menu, as on the item's own page. */
  addedToFavorites: "Added to favorites",
  removedFromFavorites: "Removed from favorites",
  favoritesFailed: "Couldn't update favorites.",
  deleteTitle: (title: string) => `Delete "${title}"?`,
  photosDeleted: (count: number) => ` Its ${count === 1 ? "photo is" : `${count} photos are`} deleted for good.`,
  deleteLabel: "Delete",
  deleted: (type: string) => `${type} deleted`,
  restored: (type: string) => `${type} restored`,
  undo: "Undo",
  restoreFailed: "Couldn't restore the item. Open Recently deleted.",
  deleteFailed: "Couldn't delete this item.",
  noteDeleted: "Note deleted",
  noteRestored: "Note restored",
  noteRestoreFailed: "Couldn't restore the note.",
  noteDeleteFailed: "Couldn't delete the note.",
} as const;
