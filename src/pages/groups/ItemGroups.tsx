import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Folder, Layers, Plus, X } from "lucide-react";
import { Button } from "../../components/Button";
import { SelectField } from "../../components/Field";
import { FormLabel } from "../../components/FormParts";
import type { MenuItem } from "../../components/Menu";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api } from "../../lib/api";
import { applyChange, folderOf, foldersFor, groupsAmong, settled, withFolder, type Change } from "../../lib/groups";
import { groupsText as text } from "../../text/groups";
import { strings } from "../../strings";
import { GroupChooser } from "./GroupChooser";
import "./groups.css";

type Item = { id: string; title: string; groupIds?: readonly string[] };
type ItemGroups = {
  inGroups: boolean;
  /** Its folder's name, "" for none. */
  folder: string;
  openGroups: () => void;
  /** "Add to group" or "Groups", for the page's More actions menu. */
  groupsAction: MenuItem;
  groupsDialog: ReactNode;
};

/** Marks the buttons that open the chooser, first a page's More actions: the focus goes to the first one there when what had it is gone. */
export const groupsButton = { "data-groups-button": "" };
const focusGroupsButton = () => document.querySelector<HTMLElement>("[data-groups-button]")?.focus();

/** The folder and groups of a saved item (`type`: its own, or "NOTE"), and the chooser, whose Save writes the groups. */
export function useItemGroups(item: Item | undefined, type: string): ItemGroups {
  const { groups, applyGroupItems, refresh } = useVault();
  const toast = useToast();
  const [open, setOpen] = useState(false);

  const save = async (change: Change) => {
    if (!item) return;
    const here = new Set(groups.map((group) => group.id));
    try {
      for (const groupId of change.add) { await api.setGroupItems(groupId, [item.id], []); applyGroupItems(groupId, [item.id], []); }
      // A group deleted meanwhile needs no goodbye.
      for (const groupId of change.remove.filter((id) => here.has(id))) { await api.setGroupItems(groupId, [], [item.id]); applyGroupItems(groupId, [], [item.id]); }
    } finally {
      void refresh();
    }
    toast.success(text.groupsUpdated);
  };
  const close = () => {
    flushSync(() => setOpen(false));
    // The button that opened it goes away with the item's last group, or with its first.
    if (!document.activeElement || document.activeElement === document.body) focusGroupsButton();
  };
  const ids = item?.groupIds ?? [];
  const folderId = folderOf(ids, groups, type);
  const inGroups = groupsAmong(ids, groups).length > 0;
  return {
    inGroups,
    folder: groups.find((group) => group.id === folderId)?.name ?? "",
    openGroups: () => setOpen(true),
    groupsAction: { key: "groups", label: inGroups ? text.title : text.addToGroup, icon: Layers, onSelect: () => { focusGroupsButton(); setOpen(true); } },
    groupsDialog: item && open ? <GroupChooser itemTitle={item.title} chosen={ids} onSave={save} onClose={close} /> : null,
  };
}

/** The "Folder" part of an item's page. */
export function ItemFolderField({ name }: { name: string }) {
  if (!name) return null;
  return (
    <div className="detail-field">
      <div className="detail-field-text"><span className="detail-label">{strings.folder}</span>
        <span className="tag-list"><span className="tag"><Folder aria-hidden="true" />{name}</span></span>
      </div>
    </div>
  );
}

/** The "Groups" part of an item's page: a chip per group, which opens it, then "Add to group". Nothing for an item in no group. */
export function ItemGroupsField({ groupIds, onChange }: { groupIds: readonly string[] | undefined; onChange: () => void }) {
  const { groups } = useVault();
  const router = useRouter();
  const mine = groupsAmong(groupIds, groups);
  if (!mine.length) return null;
  return (
    <div className="detail-field">
      <div className="detail-field-text"><span className="detail-label">{text.title}</span>
        <span className="group-chips">
          {/* A row id each, so coming back from the group's page puts the focus on its chip. */}
          {mine.map((group) => (
            <span key={group.id} data-row-id={group.id}>
              <button type="button" className="group-chip" onClick={() => void router.navigate({ page: "group", id: group.id })}><Layers aria-hidden="true" /><span className="truncate">{group.name}</span></button>
            </span>
          ))}
          <button type="button" className="group-chip is-add" aria-label={text.changeGroups} title={text.changeGroups} onClick={onChange} {...groupsButton}><Plus aria-hidden="true" /><span>{text.addToGroup}</span></button>
        </span>
      </div>
    </div>
  );
}

/** "Add to group" for a panel without a More actions menu. An item in a group has the chip for it. */
export function AddToGroupButton({ inGroups, onClick }: { inGroups: boolean; onClick: () => void }) {
  return inGroups ? null : <Button variant="ghost" size="sm" icon={Layers} onClick={onClick} {...groupsButton}>{text.addToGroup}</Button>;
}

/** An editor's "Groups": the chosen ones as chips to take off, and the chooser. The item's own Save writes them. */
export function GroupsField({ itemTitle, start, value, onChange }: { itemTitle: string; start: string[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { groups } = useVault();
  const [open, setOpen] = useState(false);
  const choose = useRef<HTMLButtonElement>(null);
  const mine = groupsAmong(value, groups);
  const apply = (change: Change) => onChange(settled(start, applyChange(value, change)));
  return (
    <div className="field" role="group" aria-label={text.title}>
      <FormLabel>{text.title}</FormLabel>
      <div className="group-chips">
        {mine.map((group) => (
          <span key={group.id} className="group-chip has-remove"><Layers aria-hidden="true" /><span className="truncate">{group.name}</span>
            <button type="button" aria-label={text.removeChip(group.name)} title={text.removeChip(group.name)} onClick={() => { apply({ add: [], remove: [group.id] }); choose.current?.focus(); }}><X aria-hidden="true" /></button>
          </span>
        ))}
        <Button ref={choose} size="sm" icon={mine.length ? undefined : Plus} onClick={() => setOpen(true)}>{mine.length ? text.chooseGroups : text.addToAGroup}</Button>
      </div>
      {open && <GroupChooser itemTitle={itemTitle} chosen={value} saveLabel={text.done} onSave={apply} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** An editor's "Folder": one of the folders of the item's own kind, or none. Nothing when the list has no folders. */
export function FolderField({ type, start, value, onChange }: { type: string; start: string[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { groups } = useVault();
  const folders = foldersFor(groups, type);
  if (!folders.length) return null;
  return (
    <SelectField label={strings.folder} value={folderOf(value, groups, type)} onValue={(folder) => onChange(settled(start, withFolder(value, groups, type, folder)))}
      options={[{ value: "", label: text.noFolder }, ...folders.map((folder) => ({ value: folder.id, label: folder.name }))]} />
  );
}
