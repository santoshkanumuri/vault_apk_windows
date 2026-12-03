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
import { deleteMessage, restoreDeleted } from "../../lib/trash";
import type { PaneKind } from "../../lib/twoPane";
import { strings } from "../../strings";
import { twoPaneText } from "../../text/two-pane";
import { useEntryActions } from "../items/actions";

/** One row of a two-pane list: a vault item or a note. */
export type PaneRow = {
  id: string;
  title: string;
  subtitle: string;
  avatar: ReactNode;
  favorite?: boolean;
  /** A passkey for the same account is saved too. */
  passkey?: boolean;
  /** Shown before the copy buttons, e.g. a code's live value. */
  trailing?: ReactNode;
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

/**
 * A row's context menu: the item's copy actions (items/actions.tsx, so copies keep their clipboard
 * protections), then Open, Edit, Favorite and Delete.
 */
export function useRowMenu(controller: PaneController) {
  const { entries } = useVault();
  const actionsFor = useEntryActions();
  const copy = useCopy();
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
      if (codeAction) items.push({ key: "copy-linked-code", label: twoPaneText.copyCode, icon: codeAction.icon, hint: twoPaneText.hintCode, onSelect: () => { markUsed(entry.id); void codeAction.run(); } });
    }
    const note = row.note;
    if (note) items.push({ key: "copy-note", label: twoPaneText.copyNote, icon: Copy, onSelect: () => void copy(note.body, { label: strings.note }) });
    items.push({ key: "open", label: twoPaneText.open, icon: PanelRightOpen, hint: twoPaneText.hintOpen, onSelect: () => void controller.select(row.id, true) });
    items.push({ key: "edit", label: twoPaneText.edit, icon: Pencil, onSelect: () => void controller.edit(row.id) });
    // The item's editor has its own Favorite box; a change here would be undone by saving it.
    if (entry && !(controller.editing && controller.selectedId === entry.id)) {
      items.push({ key: "favorite", label: entry.favorite ? twoPaneText.removeFavorite : twoPaneText.addFavorite, icon: Star, onSelect: () => void toggleFavorite(entry) });
    }
    items.push({ key: "delete", label: twoPaneText.delete, icon: Trash2, danger: true, onSelect: () => void remove(row) });
    return items;
  }, [actionsFor, entries, copy, controller, toggleFavorite, remove]);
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
      const saved = await api.saveEntry({ ...entry, favorite: !entry.favorite });
      upsertEntry(saved);
      toast.success(saved.favorite ? twoPaneText.addedToFavorites : twoPaneText.removedFromFavorites);
      void refresh();
    } catch (failure) {
      toast.error(failure, twoPaneText.favoritesFailed);
    } finally {
      busy.current.delete(entry.id);
    }
  }, [upsertEntry, refresh, toast]);
}

/**
 * Delete with the same confirmation, Recently deleted copy and Undo as the item's or note's own
 * page (items/ItemDetail.tsx, notes/Notes.tsx). The dialog's focus starts on Cancel.
 */
function useDeleteRow(onDeleted: (id: string) => void) {
  const { removeEntry, removeNote, refresh } = useVault();
  const confirm = useConfirm();
  const toast = useToast();
  const busy = useRef(new Set<string>());

  const deleteEntry = useCallback(async (entry: VaultEntry) => {
    // Recently deleted keeps the item's fields, folders and previous passwords, not its photos.
    const photoCount = await api.listEntryPhotos(entry.id).then((list) => list.length).catch(() => -1);
    const ok = await confirm({
      title: twoPaneText.deleteTitle(entry.title),
      message: `${deleteMessage}${photoCount > 0 ? twoPaneText.photosDeleted(photoCount) : ""}`,
      confirmLabel: twoPaneText.deleteLabel, danger: true
    });
    if (!ok) return;
    const copy = { ...entry };
    try {
      await api.deleteEntry(entry.id);
      removeEntry(entry.id);
      const undo = {
        label: twoPaneText.undo,
        run: async () => {
          try {
            await restoreDeleted(copy.id);
            toast.success(twoPaneText.restored(typeLabel(copy.type)));
            void refresh();
          } catch (failure) {
            toast.error(failure, twoPaneText.restoreFailed);
          }
        }
      };
      toast.success(twoPaneText.deleted(typeLabel(entry.type)), { action: undo });
      onDeleted(entry.id);
      void refresh();
    } catch (failure) {
      toast.error(failure, twoPaneText.deleteFailed);
    }
  }, [confirm, removeEntry, refresh, toast, onDeleted]);

  const deleteNote = useCallback(async (note: LocalNote) => {
    if (!(await confirm({ title: twoPaneText.deleteTitle(note.title), message: deleteMessage, confirmLabel: twoPaneText.deleteLabel, danger: true }))) return;
    const copy = { ...note };
    try {
      await api.deleteNote(note.id);
      removeNote(note.id);
      toast.success(twoPaneText.noteDeleted, {
        action: {
          label: twoPaneText.undo,
          run: async () => {
            try {
              await restoreDeleted(copy.id);
              toast.success(twoPaneText.noteRestored);
              void refresh();
            } catch (failure) {
              toast.error(failure, twoPaneText.noteRestoreFailed);
            }
          }
        }
      });
      onDeleted(note.id);
      void refresh();
    } catch (failure) {
      toast.error(failure, twoPaneText.noteDeleteFailed);
    }
  }, [confirm, removeNote, refresh, toast, onDeleted]);

  return useCallback(async (row: PaneRow) => {
    if (busy.current.has(row.id)) return;
    busy.current.add(row.id);
    try {
      if (row.entry) await deleteEntry(row.entry);
      else if (row.note) await deleteNote(row.note);
    } finally {
      busy.current.delete(row.id);
    }
  }, [deleteEntry, deleteNote]);
}
