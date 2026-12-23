import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { useConfirm } from "../../app/confirm";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type VaultEntry } from "../../lib/api";
import { PIN_TYPE, linkedItem, pinsLinkedTo, pinsWaitingLine, type PinItem } from "../../lib/pins";
import { pinsApi } from "../../lib/pinsApi";
import { restoreDeleted } from "../../lib/trash";
import { pinsText as text } from "../../text/pins";
import { PinDialog } from "./PinDialog";
import { PinEditor } from "./PinEditor";

type PinsValue = {
  /** Names and links only. */
  pins: PinItem[];
  loaded: boolean;
  loadError: string;
  /** Why adding waits for a paired device's update; "" when it doesn't, null while it isn't known. */
  waiting: string | null;
  reload: () => Promise<void>;
  /** The PIN's dialog, which asks at once. */
  open: (id: string) => void;
  /** The same, to copy it without showing it. */
  copy: (id: string) => void;
  /** Its editor and its delete question. Neither shows the PIN, so neither asks who it is. */
  edit: (pin: PinItem) => void;
  remove: (pin: PinItem) => Promise<void>;
  /** The page of its card or login. */
  openLinked: (item: VaultEntry) => void;
  /** Adds a PIN, linked to `linkedId` when given; explains it instead while adding waits. */
  add: (linkedId?: string) => void;
  /** An item's PINs, in the order its page lists them. */
  linkedTo: (item: { id: string; title: string }) => PinItem[];
};

type Host = { key: number } & (
  | { kind: "pin"; id: string; copyFirst: boolean }
  | { kind: "edit"; id: string | null; linkedId: string }
  | { kind: "waiting"; line: string }
);

const PinsContext = createContext<PinsValue | null>(null);

/**
 * The names of the vault's PINs and the dialogs for one of them, for every page. Mounted only while the
 * vault is unlocked (App.tsx), so a lock takes an open dialog, and what it holds, away at once.
 */
export function PinsProvider({ children }: { children: ReactNode }) {
  const { snapshot, entries, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [pins, setPins] = useState<PinItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [waiting, setWaiting] = useState<string | null>(null);
  const [host, setHost] = useState<Host | null>(null);
  const loads = useRef(0);
  const hosts = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++loads.current;
    try {
      const next = await pinsApi.list();
      if (mine !== loads.current) return;
      setPins(next);
      setLoadError("");
    } catch (failure) {
      if (mine === loads.current) setLoadError(String(failure));
    } finally {
      if (mine === loads.current) setLoaded(true);
    }
  }, []);

  const askWaiting = useCallback(async () => {
    const line = pinsWaitingLine(await api.devicesWithoutItemType(PIN_TYPE)) ?? "";
    setWaiting(line);
    return line;
  }, []);

  // Changes here and from sync; a sync may also have brought the news that a device was updated.
  useEffect(() => { void reload(); void askWaiting().catch(() => setWaiting(null)); }, [snapshot.revision, snapshot.enrolled, reload, askWaiting]);
  useEffect(() => () => { loads.current++; }, []);

  const show = useCallback((next: { kind: "pin"; id: string; copyFirst: boolean } | { kind: "edit"; id: string | null; linkedId: string } | { kind: "waiting"; line: string }) => {
    setHost({ ...next, key: ++hosts.current });
  }, []);
  const close = useCallback(() => setHost(null), []);
  const changed = useCallback(async () => { await reload(); await refresh(); }, [reload, refresh]);

  const open = useCallback((id: string) => show({ kind: "pin", id, copyFirst: false }), [show]);
  const copy = useCallback((id: string) => show({ kind: "pin", id, copyFirst: true }), [show]);
  const edit = useCallback((pin: PinItem) => show({ kind: "edit", id: pin.id, linkedId: pin.linkedId }), [show]);
  const openLinked = useCallback((item: VaultEntry) => {
    close();
    void router.navigate(item.type === "CARD" ? { page: "list", category: "cards", card: item.id } : { page: "item", id: item.id });
  }, [close, router]);
  const add = useCallback((linkedId = "") => {
    // Asked again when it isn't known or adding waits. The save checks once more, whatever this says.
    const known = waiting === "" ? Promise.resolve("") : askWaiting();
    void known.then((line) => show(line ? { kind: "waiting", line } : { kind: "edit", id: null, linkedId }), (failure: unknown) => { toast.error(failure, text.couldntSave); });
  }, [waiting, askWaiting, show, toast]);
  const linkedTo = useCallback((item: { id: string; title: string }) => pinsLinkedTo(pins, item), [pins]);

  const remove = useCallback(async (pin: PinItem) => {
    if (!(await confirm({ title: text.deleteTitle(pin.title.trim() || text.untitled), message: text.deleteMessage, confirmLabel: text.delete, danger: true }))) return;
    try {
      await pinsApi.delete(pin.id);
    } catch (failure) {
      toast.error(failure, text.couldntDelete);
      return;
    }
    close();
    toast.success(text.deleted, {
      action: {
        label: text.undo,
        run: async () => {
          try {
            await restoreDeleted(pin.id);
            toast.success(text.restored);
            await changed();
          } catch (failure) {
            toast.error(failure, text.couldntRestore);
          }
        },
      },
    });
    await changed();
  }, [confirm, toast, close, changed]);

  const value = useMemo<PinsValue>(() => ({ pins, loaded, loadError, waiting, reload, open, copy, edit, remove, openLinked, add, linkedTo }), [pins, loaded, loadError, waiting, reload, open, copy, edit, remove, openLinked, add, linkedTo]);

  const hosted = host && host.kind !== "waiting" && host.id ? pins.find((pin) => pin.id === host.id) ?? null : null;
  // Deleted on another device while its dialog was open.
  const gone = loaded && host !== null && host.kind !== "waiting" && host.id !== null && !hosted;
  useEffect(() => { if (gone) close(); }, [gone, close]);
  const linked = hosted ? linkedItem(hosted, entries) : null;

  return (
    <PinsContext.Provider value={value}>
      {children}
      {host?.kind === "pin" && hosted && (
        <PinDialog key={host.key} pin={hosted} linked={linked} entries={entries} copyFirst={host.copyFirst} onClose={close}
          onEdit={() => edit(hosted)} onOpenLinked={() => { if (linked) openLinked(linked); }} onDelete={() => void remove(hosted)} onLocked={() => void refresh()} />
      )}
      {host?.kind === "edit" && (host.id === null || hosted) && (
        <PinEditor key={host.key} pin={hosted} linkedId={host.linkedId} entries={entries} onClose={close} onSaved={() => { close(); void changed(); }} />
      )}
      {host?.kind === "waiting" && (
        <Dialog key={host.key} open title={text.waitTitle} description={host.line} onClose={close} footer={<Button variant="primary" onClick={close}>{text.gotIt}</Button>}>
          <p className="muted">{text.waitInfo}</p>
        </Dialog>
      )}
    </PinsContext.Provider>
  );
}

export function usePins(): PinsValue {
  const context = useContext(PinsContext);
  if (!context) throw new Error("usePins outside PinsProvider");
  return context;
}
