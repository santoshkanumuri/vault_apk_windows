// When an encrypted backup file was last saved on this PC (Ways back in), as Android keeps LAST_EXPORT_AT. Only a
// time, kept in this app's own storage on this PC; nothing about the file. Files saved before this was kept read
// as none.
const KEY = "nuvori.lastBackupFileAt";

export function lastBackupFileAt(): number {
  try {
    const value = Number(localStorage.getItem(KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function rememberBackupFile(at = Date.now()): void {
  try { localStorage.setItem(KEY, String(at)); } catch { /* Not remembered. */ }
}
