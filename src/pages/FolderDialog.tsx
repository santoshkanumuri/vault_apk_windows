import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { TextArea, TextField } from "../components/Field";
import { useConfirm } from "../app/confirm";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api, type VaultGroup } from "../lib/api";
import { codeText, strings } from "../strings";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The list a new folder belongs to: an entry type or "NOTE". */
  scope: string;
  folder?: VaultGroup | null;
  onDeleted?: (id: string) => void;
  onSaved?: (folder: VaultGroup) => void;
};

/** A folder of one list. Groups have a dialog of their own (groups/GroupDialog.tsx). */
export function FolderDialog({ open, onClose, scope, folder, onDeleted, onSaved }: Props) {
  const { refresh } = useVault();
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setName(folder?.name ?? "");
    setNotes(folder?.notes ?? "");
    setError("");
  }, [open, folder]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) { setError(codeText.giveTheFolderAName); return; }
    setBusy(true);
    try {
      const saved = await api.saveGroup({ id: folder?.id, name: name.trim(), notes, folderType: folder?.folderType ?? scope });
      toast.success(folder ? codeText.folderUpdated : codeText.folderCreated);
      await refresh();
      onSaved?.(saved);
      onClose();
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveTheFolder);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!folder) return;
    const ok = await confirm({ title: codeText.delete(folder.name), message: codeText.itemsInThisFolderStayIn, confirmLabel: codeText.deleteFolder, danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteGroup(folder.id);
      toast.success(codeText.folderDeleted);
      onDeleted?.(folder.id);
      await refresh();
      onClose();
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteTheFolder);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={folder ? strings.editFolder : strings.newFolder} locked={busy}
      footer={<>
        {folder && <Button variant="ghost" className="btn-danger-text push-start" icon={Trash2} onClick={() => void remove()} disabled={busy}>{strings.delete}</Button>}
        <Button variant="ghost" onClick={onClose} disabled={busy}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="folder-form" busy={busy}>{strings.save}</Button>
      </>}>
      <form id="folder-form" className="form-stack" onSubmit={(event) => void save(event)}>
        <TextField label={strings.name} value={name} onValue={(value) => { setName(value); setError(""); }} error={error} maxLength={120} required data-autofocus />
        <TextArea label={strings.notes} value={notes} onValue={setNotes} rows={3} hint={strings.optional} />
      </form>
    </Dialog>
  );
}
