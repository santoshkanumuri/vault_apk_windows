import { useEffect, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { call, usingDevMock } from "../lib/api";
import { useVault } from "./vault";

// "Most used" (src-tauri/src/item_usage.rs): each device counts each fill and password copy of a
// login. The counts sync (item_usage_sync.rs, protocol "item-usage-v1"), so the flame, the order
// and the counts add up the uses of every device.

const EMPTY: ReadonlySet<string> = new Set();
const NO_COUNTS: ReadonlyMap<string, UseCount> = new Map();

/** How often a login was used: on every device together, on this PC, and its use score now. */
export type UseCount = { total: number; here: number; score: number };

/** The ids of the logins that carry the "Most used" mark. Empty while locked, when unknown, or when not `wanted`. */
export function useMostUsedLogins(wanted = true): ReadonlySet<string> {
  const { unlocked, entries } = useVault();
  const [ids, setIds] = useState<ReadonlySet<string>>(EMPTY);
  useEffect(() => {
    if (!unlocked || !wanted) { setIds(EMPTY); return; }
    let live = true;
    const refresh = () => {
      call<string[]>("most_used_logins")
        .then((list) => { if (live) setIds((current) => sameIds(current, list) ? current : new Set(list)); })
        .catch(() => { if (live) setIds(EMPTY); });
    };
    refresh();
    // A fill from the browser extension or auto-type, a copy in this window, or another device's counts.
    const stop = onItemUsageChanged(refresh);
    return () => { live = false; stop(); };
    // `entries`: an edit can move a login to another site, and a deleted login drops out.
  }, [unlocked, wanted, entries]);
  return ids;
}

/** Each used login's counts, by id. Empty while locked, when unknown, or when not `wanted`. */
export function useUseCounts(wanted = true): ReadonlyMap<string, UseCount> {
  const { unlocked, entries } = useVault();
  const [counts, setCounts] = useState<ReadonlyMap<string, UseCount>>(NO_COUNTS);
  useEffect(() => {
    if (!unlocked || !wanted) { setCounts(NO_COUNTS); return; }
    let live = true;
    const refresh = () => {
      call<Record<string, UseCount>>("use_counts")
        .then((byId) => { if (live) setCounts(new Map(Object.entries(byId ?? {}))); })
        .catch(() => { if (live) setCounts(NO_COUNTS); });
    };
    refresh();
    const stop = onItemUsageChanged(refresh);
    return () => { live = false; stop(); };
  }, [unlocked, wanted, entries]);
  return counts;
}

/** One use of a login: its password was copied in the app. Best effort; the mark is only a hint. */
export function recordLoginUse(id: string) {
  call("record_login_use", { id }).catch(() => {});
}

/** "Reset use counts": every device starts again at 0. */
export function resetUseCounts(): Promise<void> {
  return call("reset_use_counts");
}

// "Show use counts": per PC, never synced. It hides only the numbers, never the flame or the order.
const SHOW_KEY = "nuvori.useCounts.show";
const listeners = new Set<() => void>();

export function showUseCounts(): boolean {
  try { return localStorage.getItem(SHOW_KEY) !== "false"; } catch { return true; }
}

export function setShowUseCounts(show: boolean) {
  try { localStorage.setItem(SHOW_KEY, String(show)); } catch { /* Not remembered. */ }
  for (const listener of listeners) listener();
}

export function useShowUseCounts(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, showUseCounts);
}

function onItemUsageChanged(handler: () => void): () => void {
  if (usingDevMock) return () => {};
  const pending = listen("item-usage-changed", handler);
  return () => { void pending.then((unlisten) => unlisten()).catch(() => {}); };
}

function sameIds(current: ReadonlySet<string>, list: string[]): boolean {
  return current.size === list.length && list.every((id) => current.has(id));
}
