import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { call, usingDevMock } from "../lib/api";
import { useVault } from "./vault";

// "Most used" (src-tauri/src/item_usage.rs): this PC counts each fill and password copy of a login,
// and marks the few it uses most. Counts stay on this PC and never sync.

const EMPTY: ReadonlySet<string> = new Set();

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
    // A fill from the browser extension or auto-type, or a copy in this window.
    const stop = onItemUsageChanged(refresh);
    return () => { live = false; stop(); };
    // `entries`: an edit can move a login to another site, and a deleted login drops out.
  }, [unlocked, wanted, entries]);
  return ids;
}

/** One use of a login: its password was copied in the app. Best effort; the mark is only a hint. */
export function recordLoginUse(id: string) {
  call("record_login_use", { id }).catch(() => {});
}

function onItemUsageChanged(handler: () => void): () => void {
  if (usingDevMock) return () => {};
  const pending = listen("item-usage-changed", handler);
  return () => { void pending.then((unlisten) => unlisten()).catch(() => {}); };
}

function sameIds(current: ReadonlySet<string>, list: string[]): boolean {
  return current.size === list.length && list.every((id) => current.has(id));
}
