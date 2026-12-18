import { useState, type FormEvent } from "react";
import { FileKey2, FileSpreadsheet } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { Dialog } from "../components/Dialog";
import { Checkbox, PasswordField } from "../components/Field";
import { StatusBanner } from "../components/Status";
import { useToast } from "../app/toast";
import { call } from "../lib/api";
import { localDate } from "../lib/backupFile";
import { humanError } from "../lib/errors";
import { exportResult, type PlainExportKind, type PlainExportSaved } from "../lib/plainExport";
import { plainExportText as text, strings } from "../strings";
import { settingsPagesText } from "../text/settings-pages";

/** Builds and saves the file in Rust; `null` when the user cancels the Save dialog. */
const plainExport = (kind: PlainExportKind, password: string, includeCodes: boolean) => kind === "logins"
  ? call<PlainExportSaved | null>("export_logins_csv", { password, includeCodes, today: localDate() })
  : call<PlainExportSaved | null>("export_codes_text", { password, today: localDate() });

/**
 * PWD-3 and PK-4: Settings > Backup's unencrypted exports. Each asks for the master password every
 * time, never Windows Hello, and the file never passes through this page.
 */
export function PlainExportRows() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<PlainExportKind>("logins");
  const [password, setPassword] = useState("");
  const [includeCodes, setIncludeCodes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const logins = kind === "logins";

  const show = (next: PlainExportKind) => { setKind(next); setIncludeCodes(false); setError(""); setOpen(true); };
  const close = () => {
    if (busy) return;
    setOpen(false); setPassword(""); setIncludeCodes(false); setError("");
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) { setError(text.enterPassword); return; }
    setBusy(true); setError("");
    try {
      const saved = await plainExport(kind, password, logins && includeCodes);
      setPassword("");
      if (!saved) return;
      const result = exportResult(kind, saved);
      if (result.tone === "warning") toast.warning(result.message);
      else toast.success(result.message);
      setOpen(false); setIncludeCodes(false);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, text.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsRow icon={FileSpreadsheet} title={text.loginsTitle} description={settingsPagesText.exportLoginsRow} trailing="none" onClick={() => show("logins")} />
      <SettingsRow icon={FileKey2} title={text.codesTitle} description={settingsPagesText.exportCodesRow} trailing="none" onClick={() => show("codes")} />
      <Dialog open={open} onClose={close} title={logins ? text.loginsTitle : text.codesTitle} locked={busy}
        footer={<>
          <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
          <Button variant="danger" type="submit" form="plain-export-form" busy={busy}>{text.save}</Button>
        </>}>
        <form id="plain-export-form" className="form-stack" onSubmit={(event) => void save(event)}>
          <StatusBanner kind="error" title={text.warningTitle}>{logins ? text.loginsWarning : text.codesWarning}</StatusBanner>
          <p className="field-hint">{logins ? text.loginsOnly : text.codesOnly}</p>
          {logins && <>
            <Checkbox checked={includeCodes} onChange={setIncludeCodes} disabled={busy} label={text.includeCodes} />
            <p className="field-hint">{text.includeCodesHint}</p>
          </>}
          {error && <StatusBanner kind="error">{error}</StatusBanner>}
          <PasswordField label={text.password} hint={text.passwordHint} value={password} onValue={setPassword}
            autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
        </form>
      </Dialog>
    </>
  );
}
