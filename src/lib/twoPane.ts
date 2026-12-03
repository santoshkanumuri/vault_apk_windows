/**
 * The two-pane lists on wide windows (pages/panes): which list shows beside which item, and the
 * list's keys. Pure, so the tests run it in Node.
 *
 * From 1100px (where the sidebar shows), a list of logins, codes, questions, autofill profiles or
 * notes shows beside the item's details or editor. The selection is the router's own stack: the
 * list route with the item's detail or editor routes on top, so Back, Esc and a resize keep working
 * as they do with one page at a time. Cards keep their own wallet page.
 */
import type { VaultEntry } from "./api";
import { linkedCode } from "./linkedCode.ts";

/** The window width where the sidebar shows (styles.css). From here up, lists show beside the item. */
export const TWO_PANE_MIN_WIDTH = 1100;
export const twoPaneQuery = `(min-width: ${TWO_PANE_MIN_WIDTH}px)`;

export type PaneKind = "logins" | "questions" | "autofill" | "codes" | "notes";

/** The parts of a route (app/router.tsx) read here. */
export type RouteLike = { page: string; id?: string; category?: string };

export type PaneLayout = {
  /** Where the list route is in the router's stack. The pane shows the top route, if it is above. */
  listIndex: number;
  kind: PaneKind;
  /** The item the pane shows, so its row is the selected one. Null with no item, or a new item's editor. */
  selectedId: string | null;
  /** The pane shows an editor (an item's, a note's or a new one). */
  editing: boolean;
};

const kindOfType: Record<string, PaneKind | "cards"> = { PASSWORD: "logins", QUESTION: "questions", AUTOFILL: "autofill", AUTHENTICATOR: "codes", CARD: "cards" };
const entryKinds = new Set<string>(["logins", "questions", "autofill", "codes"]);

/** The list a route shows, or null for every other page (Cards included). */
export function listKindOf(route: RouteLike): PaneKind | null {
  if (route.page === "codes") return "codes";
  if (route.page === "notes") return "notes";
  if (route.page === "list" && route.category && route.category !== "codes" && entryKinds.has(route.category)) return route.category as PaneKind;
  return null;
}

/**
 * The list an item's route belongs to: undefined for a route that isn't an item's details or editor,
 * "cards" for a card, and null for an item that isn't in the vault (deleted elsewhere), which goes
 * with whatever list is under it.
 */
function itemKindOf(route: RouteLike, typeOf: (id: string) => string | undefined): PaneKind | "cards" | null | undefined {
  switch (route.page) {
    case "note": case "note-edit": return "notes";
    case "item": {
      const type = route.id ? typeOf(route.id) : undefined;
      return type ? kindOfType[type] ?? null : null;
    }
    case "edit": {
      const type = route.id ? typeOf(route.id) : undefined;
      if (type) return kindOfType[type] ?? null;
      return route.category === "cards" ? "cards" : route.category && entryKinds.has(route.category) ? route.category as PaneKind : null;
    }
    default: return undefined;
  }
}

/**
 * The two-pane layout for the router's stack, or null for one page at a time. The top route is a
 * list (nothing selected), or the details and editors of one kind right on top of that kind's list.
 */
export function paneLayout(stack: RouteLike[], typeOf: (id: string) => string | undefined): PaneLayout | null {
  const top = stack[stack.length - 1];
  if (!top) return null;
  const listed = listKindOf(top);
  if (listed) return { listIndex: stack.length - 1, kind: listed, selectedId: null, editing: false };
  let kind: PaneKind | null = null;
  let index = stack.length - 1;
  for (; index >= 0; index--) {
    const itemKind = itemKindOf(stack[index], typeOf);
    if (itemKind === undefined) break;
    if (itemKind === "cards") return null;
    if (itemKind) {
      if (kind && kind !== itemKind) return null;
      kind = itemKind;
    }
  }
  if (index === stack.length - 1 || index < 0) return null;
  const list = listKindOf(stack[index]);
  if (!list || (kind && kind !== list)) return null;
  return { listIndex: index, kind: list, selectedId: top.id ?? null, editing: top.page === "edit" || top.page === "note-edit" };
}

/** True for the routes of an editor: a resize leaves the layout as it is while one is open. */
export function isEditorRoute(route: RouteLike | undefined): boolean {
  return route?.page === "edit" || route?.page === "note-edit";
}

/** The row Up, Down, Home and End move to, or null for any other key. Doesn't wrap, as Windows lists don't. */
export function nextRowIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  const current = Math.min(Math.max(index, 0), count - 1);
  switch (key) {
    case "ArrowDown": return Math.min(count - 1, current + 1);
    case "ArrowUp": return Math.max(0, current - 1);
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}

/**
 * The row that takes the list's one tab stop: the row last focused, or the row now at its place
 * when it was deleted or filtered out, then the selected row, then the first.
 */
export function tabStopIndex(ids: string[], focused: { id: string; index: number } | null, selectedId: string | null): number {
  if (!ids.length) return -1;
  if (focused) {
    const at = ids.indexOf(focused.id);
    if (at >= 0) return at;
  }
  const selected = selectedId ? ids.indexOf(selectedId) : -1;
  if (selected >= 0) return selected;
  if (focused) return Math.min(Math.max(focused.index, 0), ids.length - 1);
  return 0;
}

export type RowCopy = "username" | "password" | "code";

/** The parts of a keydown event the copy and menu keys read. */
export type KeyPress = { key: string; code: string; ctrlKey: boolean; metaKey?: boolean; shiftKey: boolean; altKey: boolean };

/**
 * True when the key is `letter`, by the character it types, or by its place on the keyboard when
 * the layout types no Latin letter there (Cyrillic, Greek), as Windows does for Ctrl+C.
 */
function isLetter(press: KeyPress, letter: string): boolean {
  const key = press.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key === letter;
  return press.code === `Key${letter.toUpperCase()}`;
}

/**
 * The copy a key asks for on the focused row, the same keys as quick search: Ctrl+C the username,
 * Ctrl+Shift+C the password, Ctrl+T the one-time code. Ctrl+Alt is AltGr on many layouts (AltGr+C
 * types "ć" in Polish), so a press with Alt is never a copy key. Ctrl+C with text selected anywhere
 * is left alone, so it copies that text as usual.
 */
export function rowCopyKey(press: KeyPress, textSelected: boolean): RowCopy | null {
  if (!(press.ctrlKey || press.metaKey) || press.altKey) return null;
  if (isLetter(press, "c")) {
    if (press.shiftKey) return "password";
    return textSelected ? null : "username";
  }
  if (isLetter(press, "t") && !press.shiftKey) return "code";
  return null;
}

/**
 * The item and copy action (its key in items/actions.tsx) a copy key runs, or null when the item
 * has nothing of the kind: Ctrl+C and Ctrl+Shift+C are for logins, Ctrl+T for a code item or a
 * login's linked code.
 */
export function rowCopyTarget(copy: RowCopy, entry: VaultEntry, entries: VaultEntry[]): { entry: VaultEntry; action: string } | null {
  if (copy === "code") {
    if (entry.type === "AUTHENTICATOR") return { entry, action: "code" };
    const code = linkedCode(entry, entries);
    return code ? { entry: code, action: "code" } : null;
  }
  if (entry.type !== "PASSWORD") return null;
  return { entry, action: copy };
}

/** Shift+F10 or the Menu key: the focused row's menu. */
export function isMenuKey(press: KeyPress): boolean {
  if (press.ctrlKey || press.metaKey || press.altKey) return false;
  return press.key === "ContextMenu" || (press.key === "F10" && press.shiftKey);
}

/**
 * Where a menu of `width` x `height` opens for a point, inside the window with a margin. It opens
 * right of and below the point, and flips left of it, or above `flipY` (a row's top), when it
 * wouldn't fit.
 */
export function menuPosition(point: { x: number; y: number; flipY?: number }, width: number, height: number, viewWidth: number, viewHeight: number, margin = 8): { left: number; top: number } {
  let left = point.x;
  if (left + width > viewWidth - margin) left = point.x - width;
  let top = point.y;
  if (top + height > viewHeight - margin) top = (point.flipY ?? point.y) - height;
  left = Math.max(margin, Math.min(left, viewWidth - margin - width));
  top = Math.max(margin, Math.min(top, viewHeight - margin - height));
  return { left, top };
}
