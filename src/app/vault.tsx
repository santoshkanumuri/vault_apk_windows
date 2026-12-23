import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, onVaultChanged, onVaultLockedByTries, type AppSnapshot, type LocalNote, type VaultEntry, type VaultGroup } from "../lib/api";

export const fallbackSnapshot: AppSnapshot = {
  vaultState: "notConfigured",
  helloEnabled: false,
  counts: { cards: 0, logins: 0, codes: 0, questions: 0, autofill: 0, notes: 0 },
  pairedDevices: 0,
  enrolled: false,
  pendingChanges: 0,
  revision: 0,
  chainState: "empty",
  welcomeBack: false,
  lastUsedAt: 0,
  masterPasswordSwitch: null
};

type VaultValue = {
  ready: boolean;
  snapshot: AppSnapshot;
  unlocked: boolean;
  /** It locked by itself, after five wrong master passwords in a row. Until it is unlocked. */
  lockedByTries: boolean;
  entries: VaultEntry[];
  notes: LocalNote[];
  groups: VaultGroup[];
  /** Logins with a passkey for the same account, for the passkey mark. */
  passkeyIds: ReadonlySet<string>;
  loaded: boolean;
  loadError: string;
  setSnapshot: (snapshot: AppSnapshot) => void;
  /** Re-read snapshot and lists after a change. */
  refresh: () => Promise<void>;
  /** Apply a saved entry immediately, before the full refresh lands. */
  upsertEntry: (entry: VaultEntry) => void;
  removeEntry: (id: string) => void;
  upsertNote: (note: LocalNote) => void;
  removeNote: (id: string) => void;
  upsertGroup: (group: VaultGroup) => void;
  /** Show a saved change of a group's items (api.setGroupItems) at once. Refresh after it. */
  applyGroupItems: (groupId: string, add: readonly string[], remove: readonly string[]) => void;
};

const VaultContext = createContext<VaultValue | null>(null);

export function VaultProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [snapshot, setSnapshotState] = useState<AppSnapshot>(fallbackSnapshot);
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [notes, setNotes] = useState<LocalNote[]>([]);
  const [groups, setGroups] = useState<VaultGroup[]>([]);
  const [passkeyIds, setPasskeyIds] = useState<ReadonlySet<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [lockedByTries, setLockedByTries] = useState(false);
  const unlocked = snapshot.vaultState === "unlocked";
  const loadToken = useRef(0);

  const setSnapshot = useCallback((next: AppSnapshot) => {
    setSnapshotState((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
  }, []);

  useEffect(() => {
    api.snapshot().then(setSnapshot).catch(() => setSnapshot(fallbackSnapshot)).finally(() => setReady(true));
  }, [setSnapshot]);

  // The unlock window and the tray can open or lock the vault while this window is hidden.
  useEffect(() => onVaultChanged(() => {
    api.snapshot().then(setSnapshot).catch(() => { /* The next change or poll catches up. */ });
  }), [setSnapshot]);

  // Whoever mistyped reads why Nuvori locked on the page it shows then.
  useEffect(() => onVaultLockedByTries(() => setLockedByTries(true)), []);
  useEffect(() => unlocked ? undefined : () => setLockedByTries(false), [unlocked]);

  const loadLists = useCallback(async () => {
    const token = ++loadToken.current;
    try {
      const [nextEntries, nextNotes, nextGroups, nextPasskeyIds] = await Promise.all([api.listEntries(), api.listNotes(), api.listGroups(),
        // The mark is only a hint: if it fails, the lists still load without it.
        api.passkeyLoginIds().catch(() => [] as string[])]);
      if (token !== loadToken.current) return;
      setEntries(nextEntries);
      setNotes(nextNotes);
      setGroups(nextGroups);
      setPasskeyIds(new Set(nextPasskeyIds));
      setLoadError("");
    } catch (error) {
      if (token === loadToken.current) setLoadError(String(error));
    } finally {
      if (token === loadToken.current) setLoaded(true);
    }
  }, []);

  // Load lists when the vault opens and whenever its revision changes (local edits or sync).
  useEffect(() => {
    if (!unlocked) {
      loadToken.current++;
      setEntries([]); setNotes([]); setGroups([]); setPasskeyIds(new Set()); setLoaded(false);
      return;
    }
    void loadLists();
  }, [unlocked, snapshot.revision, loadLists]);

  // Poll for changes made by sync or the browser extension.
  useEffect(() => {
    if (!unlocked) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      api.snapshot().then(setSnapshot).catch(() => { /* Keep the current view during a temporary IPC failure. */ });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [unlocked, setSnapshot]);

  const refresh = useCallback(async () => {
    try { setSnapshot(await api.snapshot()); } catch { /* Lists still refresh below. */ }
    await loadLists();
  }, [loadLists, setSnapshot]);

  const upsertEntry = useCallback((entry: VaultEntry) => setEntries((current) => [entry, ...current.filter((item) => item.id !== entry.id)]), []);
  const removeEntry = useCallback((id: string) => setEntries((current) => current.filter((item) => item.id !== id)), []);
  const upsertNote = useCallback((note: LocalNote) => setNotes((current) => [note, ...current.filter((item) => item.id !== note.id)]), []);
  const removeNote = useCallback((id: string) => setNotes((current) => current.filter((item) => item.id !== id)), []);
  // Both make a load already on its way out of date: it read the lists before the change. The refresh after reads them again.
  const upsertGroup = useCallback((group: VaultGroup) => {
    loadToken.current++;
    setGroups((current) => [...current.filter((item) => item.id !== group.id), group]);
  }, []);
  const applyGroupItems = useCallback((groupId: string, add: readonly string[], remove: readonly string[]) => {
    loadToken.current++;
    const added = new Set(add);
    const removed = new Set(remove);
    const change = <T extends { id: string; groupIds: string[] }>(item: T): T => {
      const ids = item.groupIds ?? [];
      if (added.has(item.id) && !ids.includes(groupId)) return { ...item, groupIds: [...ids, groupId] };
      return removed.has(item.id) && ids.includes(groupId) ? { ...item, groupIds: ids.filter((id) => id !== groupId) } : item;
    };
    setEntries((current) => current.map(change));
    setNotes((current) => current.map(change));
  }, []);

  const value = useMemo<VaultValue>(() => ({
    ready, snapshot, unlocked, lockedByTries, entries, notes, groups, passkeyIds, loaded, loadError, setSnapshot, refresh, upsertEntry, removeEntry, upsertNote, removeNote, upsertGroup, applyGroupItems
  }), [ready, snapshot, unlocked, lockedByTries, entries, notes, groups, passkeyIds, loaded, loadError, setSnapshot, refresh, upsertEntry, removeEntry, upsertNote, removeNote, upsertGroup, applyGroupItems]);

  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>;
}

export function useVault(): VaultValue {
  const context = useContext(VaultContext);
  if (!context) throw new Error("useVault outside VaultProvider");
  return context;
}
