import { useId, useRef, useState, type FormEvent } from "react";
import { Clock3, FileKey, FileText, FolderOpen, KeyRound, Upload, X } from "lucide-react";
import { Button, IconButton } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { SettingsRow } from "../components/Display";
import { InfoButton } from "../components/InfoButton";
import { PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api, type KeepassSummary } from "../lib/api";
import { cx, plural } from "../lib/format";
import { codeText, strings } from "../strings";
import { importEverythingText as extraText } from "../text/import-everything";
import { p2SyncText as p2 } from "../text/p2-sync";
import "./p2-sync.css";

/** The largest KeePass file the import reads (keepass_import.rs MAX_FILE_BYTES). */
const MAX_BYTES = 32 * 1024 * 1024;

export async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/** A styled "Choose file" button with the chosen file's name, like the pairing "Read QR image" button. */
export function FilePicker({ label, hint, accept, file, onFile }: { label: string; hint: string; accept: string; file: File | null; onFile: (file: File | null) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="file-picker">
        <Button id={id} icon={FolderOpen} onClick={() => input.current?.click()} aria-describedby={`${id}-name`}>{file ? codeText.changeFile : codeText.chooseFile}</Button>
        <span id={`${id}-name`} className={cx("file-picker-name", !file && "muted")}>{file ? codeText.kb(file.name, Math.max(1, Math.round(file.size / 1024))) : codeText.noFileChosen}</span>
        {file && <IconButton label={codeText.remove(label.toLowerCase())} icon={X} size="sm" onClick={() => { if (input.current) input.current.value = ""; onFile(null); }} />}
      </div>
      <input ref={input} type="file" accept={accept} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => onFile(event.target.files?.[0] ?? null)} />
      <span className="field-hint">{hint}</span>
    </div>
  );
}

/**
 * Import from KeePass: choose a .kdbx file and its password (and key file), see what it holds,
 * then import. The file is opened in memory on this PC only and never stored.
 */
export function KeepassImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const { refresh } = useVault();
  const [file, setFile] = useState<File | null>(null);
  const [keyFile, setKeyFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [preview, setPreview] = useState<KeepassSummary | null>(null);
  const [busy, setBusy] = useState<"" | "open" | "import">("");
  const [error, setError] = useState("");

  const close = () => {
    if (busy) return;
    setFile(null); setKeyFile(null); setPassword(""); setPreview(null); setError("");
    onClose();
  };

  const inputs = async () => {
    if (!file) throw new Error("Choose a KeePass file.");
    if (file.size > MAX_BYTES) throw new Error("The KeePass file is larger than 32 MB.");
    return { data: await base64Of(file), key: keyFile ? await base64Of(keyFile) : null };
  };

  const openFile = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy("open");
    try {
      const { data, key } = await inputs();
      setPreview(await api.keepassPreview(data, password, key));
    } catch (failure) {
      setError(typeof failure === "string" ? failure : failure instanceof Error ? failure.message : codeText.theKeepassFileCouldnTBe);
    } finally {
      setBusy("");
    }
  };

  const runImport = async () => {
    setError("");
    setBusy("import");
    try {
      const { data, key } = await inputs();
      const done = await api.keepassImport(data, password, key);
      await refresh();
      const parts = [plural(done.logins, "login"), plural(done.codes, "code"), plural(done.notes, "note")].join(", ");
      toast.success(`Imported ${parts} from KeePass${done.duplicates ? `. Skipped ${plural(done.duplicates, "login")} already in Nuvori` : ""}.`);
      setBusy("");
      close();
    } catch (failure) {
      setError(typeof failure === "string" ? failure : failure instanceof Error ? failure.message : codeText.theImportStopped);
      setBusy("");
    }
  };

  const skipped = preview ? [
    preview.inRecycleBin && `${plural(preview.inRecycleBin, "entry", "entries")} in the Recycle Bin`,
    preview.withoutContent && `${plural(preview.withoutContent, "empty entry", "empty entries")}`,
    preview.attachments && `${plural(preview.attachments, "attachment")}`,
    preview.passkeys && `${plural(preview.passkeys, "passkey")}`,
  ].filter(Boolean) as string[] : [];

  return (
    <Dialog open={open} onClose={close} locked={busy !== ""} size="md" title={strings.importFromKeepass}
      description={<span className="p2-line">{p2.keepassLine}<InfoButton topic={strings.importFromKeepass} title={p2.keepassInfoTitle}>
        <p>{p2.keepassPrivate}</p>
        <p>{strings.openingTheFileCanTakeA}</p>
      </InfoButton></span>}
      footer={preview ? <>
        <Button variant="ghost" onClick={() => setPreview(null)} disabled={busy !== ""}>{strings.back}</Button>
        <Button variant="primary" icon={Upload} busy={busy === "import"} onClick={() => void runImport()} disabled={preview.logins + preview.codes + preview.notes === 0}>{strings.import}</Button>
      </> : <>
        <Button variant="ghost" onClick={close} disabled={busy !== ""}>{strings.cancel}</Button>
        <Button variant="primary" type="submit" form="keepass-form" icon={FileKey} busy={busy === "open"} disabled={!file}>{strings.openFile}</Button>
      </>}>
      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {!preview ? (
        <form id="keepass-form" className="form-stack" onSubmit={(event) => void openFile(event)}>
          <FilePicker label={strings.keepassDatabase} hint={strings.aKdbxFile} accept=".kdbx" file={file} onFile={(next) => { setFile(next); setError(""); }} />
          <PasswordField label={strings.keepassMasterPassword} value={password} onValue={setPassword} autoComplete="off" hint={strings.thePasswordOfTheKeepassFile} />
          <FilePicker label={strings.keyFileOptional} hint={strings.onlyIfTheDatabaseUsesA} accept=".key,.keyx,*" file={keyFile} onFile={setKeyFile} />
          <p className="field-hint">{p2.keepassSlow}</p>
        </form>
      ) : (
        <div className="form-stack keepass-preview">
          <span className="p2-line"><span><strong>{file?.name}</strong> holds:</span>
            <InfoButton topic={strings.importFromKeepass} title={p2.keepassHoldsInfoTitle}>
              <p>{strings.loginsAlreadyInNuvoriWithThe}</p>
              {preview.groups.length > 0 && <p>{codeText.eachItemGetsItsKeepassGroup(preview.groups[0])}</p>}
            </InfoButton>
          </span>
          <div className="card rows">
            <SettingsRow icon={KeyRound} title={p2.keepassLogins} value={preview.logins} />
            <SettingsRow icon={Clock3} title={p2.keepassCodes} info={{ title: p2.keepassCodes, text: p2.keepassCodesInfo }} value={preview.codes} />
            <SettingsRow icon={FileText} title={p2.keepassNotes} info={{ title: p2.keepassNotes, text: p2.keepassNotesInfo }} value={preview.notes} />
          </div>
          {skipped.length > 0 && <p className="field-hint">{extraText.notImported(skipped)}</p>}
        </div>
      )}
    </Dialog>
  );
}
