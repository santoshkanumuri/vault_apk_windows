import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { AUTO_LOCK_ALLOWED_MINUTES, normalizeAutoLock, type AutoLockSetting } from "../lib/autoLock";
import { shareClipboardSeconds } from "./browserClipboard";

export const AUTO_LOCK_KEY = "nuvori.autoLockMinutes";
/** "1" when "When Windows locks" was chosen; only read with 0 minutes. */
export const AUTO_LOCK_WINDOWS_KEY = "nuvori.autoLockWithWindows";
export const CLIPBOARD_KEY = "nuvori.clipboardClearSeconds";

export const clipboardChoices = [0, 15, 30, 60, 90] as const;

function readNumber(key: string, fallback: number, allowed: readonly number[]): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = Number(raw);
    return allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function writeNumber(key: string, value: number) {
  try { localStorage.setItem(key, String(value)); } catch { /* Preference stays for this session only. */ }
}

function readAutoLock(): AutoLockSetting {
  let withWindows = false;
  try { withWindows = localStorage.getItem(AUTO_LOCK_WINDOWS_KEY) === "1"; } catch { /* Never, unless a delay is kept. */ }
  return normalizeAutoLock(readNumber(AUTO_LOCK_KEY, 15, AUTO_LOCK_ALLOWED_MINUTES), withWindows);
}

function writeAutoLock(setting: AutoLockSetting) {
  writeNumber(AUTO_LOCK_KEY, setting.minutes);
  try { localStorage.setItem(AUTO_LOCK_WINDOWS_KEY, setting.withWindows ? "1" : "0"); } catch { /* This session only. */ }
}

type Preferences = {
  /** Minutes without input before this window's own timer locks; 0 for none. */
  autoLockMinutes: number;
  /** The whole choice, as Settings shows it. */
  autoLock: AutoLockSetting;
  clipboardSeconds: number;
  setAutoLock: (value: AutoLockSetting) => void;
  setClipboardSeconds: (value: number) => void;
};

const PreferencesContext = createContext<Preferences | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [autoLock, setAutoLockState] = useState(readAutoLock);
  const [clipboardSeconds, setClipboard] = useState(() => readNumber(CLIPBOARD_KEY, 30, clipboardChoices));
  // The backend's auto-lock is authoritative (auto_lock.rs); this window keeps a copy for its own
  // timer. Older builds kept the value only here, so it moves to the backend once.
  useEffect(() => {
    let cancelled = false;
    api.autoLockStatus().then((status) => {
      if (cancelled) return;
      // Minutes only: the backend reads an older 0 as Never, as Settings described it.
      if (!status.saved) { void api.setAutoLock(readNumber(AUTO_LOCK_KEY, 15, AUTO_LOCK_ALLOWED_MINUTES)).catch(() => {}); return; }
      // A value this build doesn't list (set by a newer one) is left to the backend's timer.
      if (!AUTO_LOCK_ALLOWED_MINUTES.includes(status.minutes)) return;
      const next = normalizeAutoLock(status.minutes, status.withWindows);
      setAutoLockState((current) => current.minutes === next.minutes && current.withWindows === next.withWindows ? current : next);
      writeAutoLock(next);
    }).catch(() => { /* An older backend: this window's timer still locks. */ });
    return () => { cancelled = true; };
  }, []);
  const setAutoLock = useCallback((value: AutoLockSetting) => {
    const next = normalizeAutoLock(value.minutes, value.withWindows);
    setAutoLockState(next);
    writeAutoLock(next);
    void api.setAutoLock(next.minutes, next.withWindows).catch(() => {});
  }, []);
  const autoLockMinutes = autoLock.minutes;
  const setClipboardSeconds = useCallback((value: number) => { setClipboard(value); writeNumber(CLIPBOARD_KEY, value); }, []);
  useEffect(() => shareClipboardSeconds(clipboardSeconds), [clipboardSeconds]);
  const value = useMemo(() => ({ autoLockMinutes, autoLock, clipboardSeconds, setAutoLock, setClipboardSeconds }), [autoLockMinutes, autoLock, clipboardSeconds, setAutoLock, setClipboardSeconds]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): Preferences {
  const context = useContext(PreferencesContext);
  if (!context) throw new Error("usePreferences outside PreferencesProvider");
  return context;
}
