import { useMemo, useState, type ReactNode } from "react";
import { FolderPen, FolderPlus, Layers, Plus } from "lucide-react";
import { DropdownChip, type ChipAction } from "../../components/DropdownChip";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import type { VaultGroup } from "../../lib/api";
import { listFilter } from "../../lib/groups";
import { groupsText as text } from "../../text/groups";
import { codeText, strings } from "../../strings";
import { FolderDialog } from "../FolderDialog";
import { useNewGroup } from "../groups/GroupDialog";

type Items = ReadonlyArray<{ groupIds?: readonly string[] }>;
type Filter = {
  /** The folder or group the list shows, "" for all: `value`, unless that one is gone. */
  chosen: string;
  /** For the topbar. */
  picker: ReactNode;
  /** For the page's end. */
  dialog: ReactNode;
};

/**
 * A list's folder filter: its own folders, then the groups that hold one of its items. Under them New folder,
 * and Edit folder or Open group for the chosen one. `type` is the list's entry type or "NOTE".
 */
export function useFolderFilter(type: string, items: Items, value: string, onChange: (id: string) => void): Filter {
  const { groups: all } = useVault();
  const router = useRouter();
  const [editing, setEditing] = useState<{ folder: VaultGroup | null } | null>(null);
  const { folders, groups, chosen } = useMemo(() => listFilter(all, type, items, value), [all, type, items, value]);
  const folder = folders.find((item) => item.id === chosen);
  const forChosen: ChipAction[] = folder ? [{ key: "edit", label: strings.editFolder, icon: FolderPen, onSelect: () => setEditing({ folder }) }]
    : chosen ? [{ key: "open", label: text.openGroup, icon: Layers, onSelect: () => void router.navigate({ page: "group", id: chosen }) }] : [];
  return {
    chosen,
    picker: <DropdownChip label={strings.folder} value={chosen} onChange={onChange}
      options={[{ value: "", label: codeText.allFolders }, ...folders.map(({ id, name }) => ({ value: id, label: name })), ...groups.map(({ id, name }) => ({ value: id, label: name, hint: text.group }))]}
      actions={[...forChosen, { key: "new", label: strings.newFolder, icon: FolderPlus, onSelect: () => setEditing({ folder: null }) }]} />,
    dialog: <FolderDialog open={editing !== null} folder={editing?.folder} onClose={() => setEditing(null)} scope={type}
      onSaved={(saved) => { if (!editing?.folder) onChange(saved.id); }} onDeleted={(id) => { if (chosen === id) onChange(""); }} />
  };
}

/** The Cards page's filter: cards have no folders, only the groups that hold one. */
export function useCardGroupFilter(items: Items, value: string, onChange: (id: string) => void): Filter {
  const { groups: all } = useVault();
  const router = useRouter();
  const { openNewGroup, newGroupDialog } = useNewGroup();
  const { groups, chosen } = useMemo(() => listFilter(all, "CARD", items, value), [all, items, value]);
  return {
    chosen,
    picker: <DropdownChip label={text.group} value={chosen} onChange={onChange}
      options={[{ value: "", label: text.allCards }, ...groups.map(({ id, name }) => ({ value: id, label: name }))]}
      actions={[
        ...(chosen ? [{ key: "open", label: text.openGroup, icon: Layers, onSelect: () => void router.navigate({ page: "group", id: chosen }) }] : []),
        { key: "new", label: text.newGroup, icon: Plus, onSelect: openNewGroup }
      ]} />,
    dialog: newGroupDialog
  };
}
