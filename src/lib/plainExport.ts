// Unencrypted exports in Settings > Backup (plain_export.rs, plain_export_save.rs). The files are
// built and saved in Rust, so the web view only sends the master password and gets back the file's
// name and counts.
import { plainExportText as text } from "../strings.ts";

export type PlainExportKind = "logins" | "codes";
export type PlainExportSaved = { fileName: string; count: number; skipped: number };

/** The message after an export, a warning when codes were left out. */
export function exportResult(kind: PlainExportKind, saved: PlainExportSaved): { message: string; tone: "success" | "warning" } {
  const items = kind === "logins" ? text.logins(saved.count) : text.codes(saved.count);
  const message = text.saved(saved.fileName, items);
  return saved.skipped ? { message: `${message} ${text.skipped(saved.skipped)}`, tone: "warning" } : { message, tone: "success" };
}
