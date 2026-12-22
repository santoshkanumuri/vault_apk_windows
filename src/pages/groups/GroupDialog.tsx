import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { TextArea, TextField } from "../../components/Field";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type VaultGroup } from "../../lib/api";
import { groupsText as text } from "../../text/groups";
import { strings } from "../../strings";

/** A new group's name ("Next" goes on to its items), or a saved group's name and notes. */
export function GroupDialog({ open, group, onClose, onSaved }: { open: boolean; group?: VaultGroup; onClose: () => void; onSaved?: (group: VaultGroup) => void }) {
  const { refresh, upsertGroup } = useVault();
  const toast = useToast();
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(group?.name ?? "");
    setNotes(group?.notes ?? "");
    setError("");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError(text.nameMissing); return; }
    setBusy(true);
    try {
      const saved = await api.saveGroup({ id: group?.id, name: name.trim(), notes, folderType: "" });
      upsertGroup(saved);
      if (group) toast.success(text.groupUpdated);
      onClose();
      onSaved?.(saved);
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntSave);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={group ? text.editGroup : text.newGroup} locked={busy}
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="group-form" busy={busy}>{group ? strings.save : text.next}</Button>
      </>}>
      <form id="group-form" className="form-stack" onSubmit={(event) => void save(event)} noValidate>
        <TextField label={text.name} value={name} onValue={(value) => { setName(value); setError(""); }} error={error} maxLength={120} autoComplete="off" required data-autofocus />
        {group && <TextArea label={text.notes} value={notes} onValue={setNotes} rows={3} hint={text.optional} />}
      </form>
    </Dialog>
  );
}

/**
 * New group, from any page: its name, then the group's page with Add items open. With `shortcut`, Ctrl+N on
 * this page opens it, instead of the shell's new item.
 */
export function useNewGroup(shortcut = false): { openNewGroup: () => void; newGroupDialog: ReactNode } {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "n" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shortcut]);
  const openNewGroup = useRef(() => setOpen(true)).current;
  return {
    openNewGroup,
    newGroupDialog: <GroupDialog open={open} onClose={() => setOpen(false)} onSaved={(group) => void router.navigate({ page: "group", id: group.id, add: true })} />,
  };
}
