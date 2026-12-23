import { useCallback, useRef, type ReactNode } from "react";
import { Copy, PanelRightOpen, Pencil, Star, Trash2 } from "lucide-react";
import { useCopy } from "../../app/clipboard";
import { useConfirm } from "../../app/confirm";
import { markUsed } from "../../app/recent";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import type { MenuItem } from "../../components/Menu";
import { api, type LocalNote, type VaultEntry } from "../../lib/api";
import { typeLabel } from "../../lib/entries";
import { linkedCode } from "../../lib/linkedCode";
import { alsoPinsStay } from "../../lib/pins";
import { usePins } from "../pins/PinsProvider";
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import type { PaneKind } from "../../lib/twoPane";
import { codeText, strings } from "../../strings";
import { twoPaneText } from "../../text/two-pane";
import { useEntryActions } from "../items/actions";
import { isLockedEntry, type LockItem } from "../../lib/lock";
import { lockApi } from "../../lib/lockApi";
import { useLockCode } from "../lock/LockProvider";

/** One row of a two-pane list: a vault item or a note. */
export type PaneRow = {
  id: string;
  title: string;
  subtitle: string;
  avatar: ReactNode;
  favorite?: boolean;
  /** A passkey for the same account is saved too. */
  passkey?: boolean;
  /** One of the logins your devices use most (src/app/mostUsed.ts). */
  mostUsed?: boolean;
  /** Shown before the copy buttons, e.g. a code's live value. */
  trailing?: ReactNode;
  /** A note's preview: the subtitle wraps to two lines and may be any content. */
  preview?: ReactNode;
  /** A group's caption ("Pinned"), drawn above this row, the first of its group. */
  caption?: string;
  /** Read by a screen reader in place of the title and marks, when the row has more to say ("Trip, Pinned, 4 of 12 checked"). */
  label?: string;
  urgent?: boolean;
  entry?: VaultEntry;
  note?: LocalNote;
};

/** What the list asks of the pane next to it (TwoPane.tsx). */
export type PaneController = {
  kind: PaneKind;
  /** The row whose item the pane shows. */
  selectedId: string | null;
  /** The pane shows an editor, so moving through the list doesn't open rows. */
  editing: boolean;
  /** Shows a row's item in the pane (asking first if an editor there has unsaved changes). */
  select: (id: string, focusPane?: boolean) => Promise<boolean>;
  edit: (id: string) => Promise<void>;
  /** After a delete: empties the pane if it showed that item. */
  closeIfShown: (id: string) => void;
};

/** The shortcut a copy action has on a focused row, as in quick search. */
function hintFor(entry: VaultEntry, action: string): string | undefined {
  if (entry.type === "PASSWORD" && action === "username") return twoPaneText.hintUsername;
  if (entry.type === "PASSWORD" && action === "password") return twoPaneText.hintPassword;
  if (entry.type === "AUTHENTICATOR" && action === "code") return twoPaneText.hintCode;
  return undefined;
}

/** The row's item, when a lock can be on it. */
function lockItemOf(row: PaneRow): LockItem | null {
  if (row.note) return { id: row.id, type: "NOTE", title: row.note.title, locked: row.note.locked === true };
  return row.entry?.type === "QUESTION" ? { id: row.id, type: "QUESTION", title: row.entry.title, locked: isLockedEntry(row.entry) } : null;
}

/**
 * A row's context menu: the item's copy actions (items/actions.tsx, so copies keep their clipboard
 * protections), then Open, Edit, Favorite, Lock and Delete. A locked one is copied from its own page only.
 */
export function useRowMenu(controller: PaneController) {
  const { entries } = useVault();
  const actionsFor = useEntryActions();
  const copy = useCopy();
  const { menuItem } = useLockCode();
  const toggleFavorite = useToggleFavorite();
  const remove = useDeleteRow(controller.closeIfShown);
  return useCallback((row: PaneRow): MenuItem[] => {
    const items: MenuItem[] = [];
    const entry = row.entry;
    if (entry) {
      for (const action of actionsFor(entry)) {
        items.push({ key: `copy-${action.key}`, label: action.label, icon: action.icon, hint: hintFor(entry, action.key), onSelect: () => { markUsed(entry.id); void action.run(); } });
      }
      // A login's linked code, as Ctrl+T copies it.
      const code = linkedCode(entry, entries);
      const codeAction = code ? actionsFor(code).find((action) => action.key === "code") : undefined;
      if (codeAction) items.push({ key: "copy-linked-code", label: strings.copyCode, icon: codeAction.icon, hint: twoPaneText.hintCode, onSelect: () => { markUsed(entry.id); void codeAction.run(); } });
    }
    const note = row.note;
    if (note && !note.covered) items.push({ key: "copy-note", label: twoPaneText.copyNote, icon: Copy, onSelect: () => void copy(note.body, { label: strings.note }) });
    items.push({ key: "open", label: strings.open, icon: PanelRightOpen, hint: strings.enter, onSelect: () => void controller.select(row.id, true) });
    items.push({ key: "edit", label: strings.edit, icon: Pencil, onSelect: () => void controller.edit(row.id) });
    // The item's editor has its own Favorite box; a change here would be undone by saving it.
    if (entry && !(controller.editing && controller.selectedId === entry.id)) {
      items.push({ key: "favorite", label: entry.favorite ? codeText.removeFromFavorites : codeText.addToFavorites, icon: Star, onSelect: () => void toggleFavorite(entry) });
    }
    const lockable = lockItemOf(row);
    if (lockable) items.push(menuItem(lockable));
    items.push({ key: "delete", label: strings.delete, icon: Trash2, danger: true, onSelect: () => void remove(row) });
    return items;
  }, [actionsFor, entries, copy, controller, toggleFavorite, menuItem, remove]);
}

/** Favorite or unfavorite an item, as its page's star does. */
function useToggleFavorite() {
  const { upsertEntry, refresh } = useVault();
  const toast = useToast();
  const busy = useRef(new Set<string>());
  return useCallback(async (entry: VaultEntry) => {
    if (busy.current.has(entry.id)) return;
    busy.current.add(entry.id);
    try {
      // A locked question's star goes on the stored item alone: this copy is without its answer.
      if (entry.covered || isLockedEntry(entry)) await lockApi.setFavorite(entry.id, !entry.favorite);
      else upsertEntry(await api.saveEntry({ ...entry, favorite: !entry.favorite }));
      toast.success(entry.favorite ? codeText.removedFromFavorites : codeText.addedToFavorites);
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTUpdateFavorites);
    } finally {
      busy.current.delete(entry.id);
    }
  }, [upsertEntry, refresh, toast]);
}

/**
 * Delete with the same confirmation, Recently deleted copy and Undo as the item's or note's own
 * page (items/ItemDetail.tsx, notes/Notes.tsx). The dialog's focus starts on Cancel. A locked item asks for its code first.
 */
function useDeleteRow(onDeleted: (id: string) => void) {
  const { removeEntry, removeNote, refresh } = useVault();
  const confirm = useConfirm();
  const toast = useToast();
  const { linkedTo } = usePins();
  const { withOpen } = useLockCode();
  const busy = useRef(new Set<string>());

  const deleteEntry = useCallback(async (entry: VaultEntry) => {
    // Recently deleted keeps the item's fields, folders and previous passwords, not its photos.
    const photoCount = await api.listEntryPhotos(entry.id).then((list) => list.length).catch(() => -1);
    const ok = await confirm({
      title: codeText.delete2(entry.title),
      message: `${deleteMessage}${photoCount > 0 ? twoPaneText.photosDeleted(photoCount) : ""}${alsoPinsStay(linkedTo(entry).length)}`,
      confirmLabel: strings.delete, danger: true
    });
    if (!ok) return;
    const copy = { ...entry };
    try {
      await api.deleteEntry(entry.id);
      removeEntry(entry.id);
      const undo = {
        label: codeText.undo,
        run: async () => {
          try {
            await restoreDeleted(copy.id);
            toast.success(codeText.restored2(typeLabel(copy.type)));
            void refresh();
          } catch (failure) {
            toast.error(failure, codeText.couldnTRestoreTheItemOpen);
          }
        }
      };
      toast.success(codeText.deleted(typeLabel(entry.type)), { action: undo });
      onDeleted(entry.id);
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteThisItem);
    }
  }, [confirm, removeEntry, refresh, toast, onDeleted, linkedTo]);

  const deleteNote = useCallback(async (note: LocalNote) => {
    if (!(await confirm({ title: codeText.delete2(note.title), message: deleteMessage, confirmLabel: strings.delete, danger: true }))) return;
    const copy = { ...note };
    try {
      await api.deleteNote(note.id);
      removeNote(note.id);
      toast.success(codeText.noteDeleted, {
        action: {
          label: codeText.undo,
          run: async () => {
            try {
              await restoreDeleted(copy.id);
              toast.success(codeText.noteRestored);
              void refresh();
            } catch (failure) {
              toast.error(failure, codeText.couldnTRestoreTheNote);
            }
          }
        }
      });
      onDeleted(note.id);
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteTheNote);
    }
  }, [confirm, removeNote, refresh, toast, onDeleted]);

  return useCallback(async (row: PaneRow) => {
    if (busy.current.has(row.id)) return;
    busy.current.add(row.id);
    try {
      const { entry, note } = row;
      await withOpen(row, entry?.covered === true || note?.covered === true, async () => {
        if (entry) await deleteEntry(entry);
        else if (note) await deleteNote(note);
      });
    } finally {
      busy.current.delete(row.id);
    }
  }, [deleteEntry, deleteNote, withOpen]);
}
