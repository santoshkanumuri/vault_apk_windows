import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Lock, LockOpen } from "lucide-react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { TextField } from "../../components/Field";
import type { MenuItem } from "../../components/Menu";
import { useConfirm } from "../../app/confirm";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api } from "../../lib/api";
import { asksFor, isItemLocked, needsName, type LockItem, type LockView } from "../../lib/lock";
import { lockApi, onLockedItemsClosed, type LockAnswer, type LockKey, type OpenedItem } from "../../lib/lockApi";
import { lockText as text } from "../../text/lock";
import { LockDialog } from "./LockDialog";

type Named = { id: string; title: string };
type Opened = { item: OpenedItem | null };

type LockValue = {
  /** Null until it is read, and when that failed. */
  view: LockView | null;
  reload: () => Promise<LockView | null>;
  /** The locked item that is open, by the backend's word. One at a time. */
  openId: string | null;
  /** How often the backend closed what was open: the window was hidden, or the code changed. */
  closings: number;
  /** Opens a locked item: at once when it is open already, else with the keypad. Null when it stays closed. */
  open: (item: Named) => Promise<Opened | null>;
  /** The item stays open while someone holds it; the last one to let go closes it. */
  hold: (id: string) => () => void;
  /** Its content is gone from the backend: another device locked or changed it. */
  closed: (id: string) => void;
  /** Runs an action on an item that has to be open for it (Delete, Duplicate), asking first when it is `locked`. */
  withOpen: <T>(item: Named, locked: boolean, run: () => Promise<T>) => Promise<T | undefined>;
  /** Locks items, which needs no code. Explains it instead while it can't, and offers a name to a question without one. True when they are locked. */
  lock: (items: readonly LockItem[]) => Promise<boolean>;
  /** Takes locks off, after one check for all of them. */
  unlock: (items: readonly LockItem[]) => Promise<boolean>;
  /** "Lock this note" or "Remove lock", for an item's menu. */
  menuItem: (item: LockItem, before?: () => void) => MenuItem;
  /** The next page of this item shows it closed, without the keypad: someone only moves through a list. */
  quietly: (id: string) => void;
  isQuiet: (id: string) => boolean;
  /** Someone chose the item again: a closed page asks. */
  wanted: { id: string; count: number };
  want: (id: string) => void;
};

type Asking = { key: number; about: string; title: string; run: (key: LockKey) => Promise<LockAnswer>; answer: (answer: LockAnswer | null) => void; result: Promise<LockAnswer | null> };
type Notice = { title: string; line: string; info?: string; settings?: boolean };

const LockContext = createContext<LockValue | null>(null);

/**
 * The lock code for every page: what is known of it, the keypad, and which locked item is open. Mounted only while the
 * vault is unlocked (App.tsx), so a lock takes the keypad and everything opened away at once. The backend decides
 * (lock_commands.rs); this only follows it, and holds no item's content.
 */
export function LockProvider({ children }: { children: ReactNode }) {
  const { snapshot, entries, refresh, upsertEntry } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [view, setView] = useState<LockView | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [closings, setClosings] = useState(0);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [naming, setNaming] = useState<{ id: string; answer: (name: string | null) => void } | null>(null);
  const [wanted, setWanted] = useState({ id: "", count: 0 });
  const openRef = useRef<string | null>(null);
  const viewRef = useRef<LockView | null>(null);
  const askingRef = useRef<Asking | null>(null);
  const holders = useRef(new Map<string, number>());
  const quiet = useRef("");
  const loads = useRef(0);
  const keys = useRef(0);

  const setOpen = useCallback((id: string | null) => { openRef.current = id; setOpenId(id); }, []);

  const reload = useCallback(async () => {
    const mine = ++loads.current;
    const next = await lockApi.view().catch(() => null);
    if (mine === loads.current) { viewRef.current = next; setView(next); }
    return next;
  }, []);
  // The vault's revision counts changes of the lock code too.
  useEffect(() => { void reload(); }, [snapshot.revision, snapshot.enrolled, reload]);

  // Out of sight means closed: the backend says so when the window is minimized or hidden, and the page sees it as well.
  useEffect(() => {
    const close = () => {
      if (openRef.current === null) return;
      setOpen(null);
      setClosings((count) => count + 1);
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") return;
      if (openRef.current) void lockApi.close(openRef.current).catch(() => undefined);
      close();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const off = onLockedItemsClosed(close);
    return () => { document.removeEventListener("visibilitychange", onVisibility); off(); };
  }, [setOpen]);
  useEffect(() => () => { loads.current++; if (openRef.current) void lockApi.close(openRef.current).catch(() => undefined); openRef.current = null; }, []);

  const ask = useCallback((about: string, title: string, run: (key: LockKey) => Promise<LockAnswer>): Promise<LockAnswer | null> => {
    const current = askingRef.current;
    // The same question twice is one question; another one takes its place.
    if (current?.about === about) return current.result;
    current?.answer(null);
    let answer!: (answer: LockAnswer | null) => void;
    const result = new Promise<LockAnswer | null>((resolve) => { answer = resolve; });
    const next: Asking = { key: ++keys.current, about, title, run, result, answer: (value) => {
      if (askingRef.current === next) { askingRef.current = null; setAsking(null); }
      answer(value);
      // Wrong tries, and whether the code works again.
      void reload();
    } };
    askingRef.current = next;
    setAsking(next);
    return result;
  }, [reload]);

  const open = useCallback(async ({ id, title }: Named): Promise<Opened | null> => {
    if (asksFor(true, viewRef.current) === "nothing") return { item: null };
    if (openRef.current === id) {
      try {
        const answer = await lockApi.open(id);
        if (answer.status === "open" && openRef.current === id) return { item: answer.item };
      } catch (failure) {
        if (!isItemLocked(failure)) throw failure;
      }
      if (openRef.current === id) setOpen(null);
    }
    const about = `open:${id}`;
    const answer = await ask(about, title, async (key) => {
      const got = await lockApi.open(id, key);
      // Left while the code was checked: what the backend opened just now closes again.
      if (got.status === "open" && askingRef.current?.about !== about) void lockApi.close(id).catch(() => undefined);
      return got;
    });
    if (answer?.status !== "open") return null;
    setOpen(id);
    return { item: answer.item };
  }, [ask, setOpen]);

  const letGo = useCallback((id: string) => {
    if (openRef.current !== id || (holders.current.get(id) ?? 0) > 0) return;
    setOpen(null);
    void lockApi.close(id).catch(() => undefined);
  }, [setOpen]);
  const hold = useCallback((id: string) => {
    holders.current.set(id, (holders.current.get(id) ?? 0) + 1);
    return () => {
      const left = (holders.current.get(id) ?? 1) - 1;
      if (left > 0) holders.current.set(id, left); else holders.current.delete(id);
      // Later, not now: its editor may be taking over from its page.
      window.setTimeout(() => letGo(id), 0);
    };
  }, [letGo]);
  const closed = useCallback((id: string) => { if (openRef.current === id) setOpen(null); }, [setOpen]);

  const withOpen = useCallback(async <T,>(item: Named, locked: boolean, run: () => Promise<T>): Promise<T | undefined> => {
    if (!locked) return run();
    if (!(await open(item))) return undefined;
    const done = hold(item.id);
    try { return await run(); } finally { done(); }
  }, [open, hold]);

  /** Why nothing can be locked now, said in a dialog. */
  const explain = useCallback((now: LockView | null): boolean => {
    if (!now) return false;
    if (now.state !== "on") {
      const off = now.state === "off";
      setNotice(now.manages ? { title: text.offTitle, line: off ? text.offHere : text.unknownHere, settings: true }
        : { title: text.offTitle, line: off ? text.offElsewhere(now.managerName) : `${text.unknownNote} ${text.unknownElsewhere(now.managerName)}` });
      return true;
    }
    if (now.waiting) { setNotice({ title: text.waitTitle, line: now.waiting, info: text.waitInfo }); return true; }
    return false;
  }, []);

  const lock = useCallback(async (items: readonly LockItem[]): Promise<boolean> => {
    if (items.length === 0 || explain(await reload())) return false;
    const nameless = entries.filter((entry) => needsName(entry) && items.some((item) => item.id === entry.id));
    if (nameless.length === 1) {
      const [entry] = nameless;
      const name = await new Promise<string | null>((answer) => setNaming({ id: entry.id, answer }));
      setNaming(null);
      if (name === null) return false;
      try {
        if (name) upsertEntry(await api.saveEntry({ ...entry, title: name }));
      } catch (failure) {
        toast.error(failure, text.failed);
        return false;
      }
    } else if (nameless.length > 1 && !(await confirm({ title: text.nameTitleMany, message: text.namesText(nameless.length), confirmLabel: text.nameSkipMany }))) return false;
    try {
      const count = await lockApi.lock(items.map((item) => item.id));
      if (openRef.current && items.some((item) => item.id === openRef.current)) setOpen(null);
      toast.success(text.done(Math.max(1, count)));
      void refresh();
      return true;
    } catch (failure) {
      if (!explain(await reload())) toast.error(failure, text.failed);
      return false;
    }
  }, [entries, explain, reload, confirm, upsertEntry, refresh, toast, setOpen]);

  const unlock = useCallback(async (items: readonly LockItem[]): Promise<boolean> => {
    if (items.length === 0) return false;
    const ids = items.map((item) => item.id);
    let answer: LockAnswer | null = null;
    try {
      if (viewRef.current?.state === "off" || ids.length === 1 && ids[0] === openRef.current) answer = await lockApi.removeLocks(ids);
    } catch (failure) {
      if (!isItemLocked(failure)) { toast.error(failure, text.failed); return false; }
    }
    const removed = (count: number) => { toast.success(text.removed(Math.max(1, count))); void refresh(); };
    const about = `remove:${ids.join()}`;
    answer ??= await ask(about, text.removeQuestion(ids.length), async (key) => {
      const got = await lockApi.removeLocks(ids, key);
      // Left while the code was checked, and it was right: say what happened.
      if (got.status === "done" && askingRef.current?.about !== about) removed(got.count);
      return got;
    });
    if (answer?.status !== "done") return false;
    removed(answer.count);
    return true;
  }, [ask, refresh, toast]);

  const menuItem = useCallback((item: LockItem, before?: () => void): MenuItem => ({
    key: "lock", label: item.locked ? text.remove : text.lockThis[item.type], icon: item.locked ? LockOpen : Lock,
    onSelect: () => { before?.(); void (item.locked ? unlock([item]) : lock([item])); },
  }), [lock, unlock]);

  const quietly = useCallback((id: string) => { quiet.current = id; }, []);
  const isQuiet = useCallback((id: string) => quiet.current === id, []);
  const want = useCallback((id: string) => { quiet.current = ""; setWanted((current) => ({ id, count: current.count + 1 })); }, []);

  const value = useMemo<LockValue>(() => ({ view, reload, openId, closings, open, hold, closed, withOpen, lock, unlock, menuItem, quietly, isQuiet, wanted, want }),
    [view, reload, openId, closings, open, hold, closed, withOpen, lock, unlock, menuItem, quietly, isQuiet, wanted, want]);
  const noticeDone = () => setNotice(null);

  return (
    <LockContext.Provider value={value}>
      {children}
      {asking && <LockDialog key={asking.key} title={asking.title} view={view} run={asking.run} onPassed={asking.answer} onCancel={() => asking.answer(null)} onVaultLocked={() => { asking.answer(null); void refresh(); }} />}
      {naming && <NameDialog key={naming.id} onName={naming.answer} />}
      {notice && (
        <Dialog open title={notice.title} description={notice.line} onClose={noticeDone}
          footer={notice.settings
            ? <><Button variant="ghost" onClick={noticeDone}>{text.cancel}</Button><Button variant="primary" onClick={() => { noticeDone(); void router.navigate({ page: "settings", section: "lock-code" }); }}>{text.openSettings}</Button></>
            : <Button variant="primary" onClick={noticeDone}>{text.ok}</Button>}>
          {notice.info && <p className="muted">{notice.info}</p>}
        </Dialog>
      )}
    </LockContext.Provider>
  );
}

/** A name for a question that has none, before it is locked: its question would be hidden, and nothing else tells it apart. */
function NameDialog({ onName }: { onName: (name: string | null) => void }) {
  const [name, setName] = useState("");
  const submit = (event: FormEvent) => { event.preventDefault(); if (name.trim()) onName(name.trim()); };
  return (
    <Dialog open title={text.nameTitle} description={text.nameText} onClose={() => onName(null)}
      footer={<>
        <Button variant="ghost" onClick={() => onName("")}>{text.nameSkip}</Button>
        <Button variant="primary" type="submit" form="lock-name" disabled={!name.trim()}>{text.nameSave}</Button>
      </>}>
      <form id="lock-name" onSubmit={submit} noValidate>
        <TextField label={text.nameLabel} value={name} onValue={setName} placeholder={text.namePlaceholder} maxLength={300} autoComplete="off" />
      </form>
    </Dialog>
  );
}

export function useLockCode(): LockValue {
  const context = useContext(LockContext);
  if (!context) throw new Error("useLockCode outside LockProvider");
  return context;
}
