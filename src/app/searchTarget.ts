import { useCallback, useSyncExternalStore } from "react";

/**
 * What a search result asked the page it opened to show: a passkey on Passkeys, a site on Sign-ins or an
 * answer on Help. Those pages have no route for one thing, so the palette leaves the request here,
 * opens the page, and the page scrolls to it and takes it (pages/SearchPalette.tsx). A request no page
 * takes within a few seconds (the page couldn't load it) is dropped, so it can't surprise someone later.
 */
export type SearchTargetKind = "passkey" | "signin" | "help";
type Target = { kind: SearchTargetKind; id: string; at: number };

const STALE_MS = 5000;
let current: Target | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => current;

export function showFromSearch(kind: SearchTargetKind, id: string) {
  current = { kind, id, at: Date.now() };
  notify();
}

/** The id a search asked this page to show, until `done` is called. */
export function useSearchTarget(kind: SearchTargetKind): { id: string | null; done: () => void } {
  const target = useSyncExternalStore(subscribe, snapshot);
  const fresh = target && target.kind === kind && Date.now() - target.at < STALE_MS ? target : null;
  const done = useCallback(() => {
    if (current && current.kind === kind) { current = null; notify(); }
  }, [kind]);
  return { id: fresh?.id ?? null, done };
}

/**
 * Brings a row a search opened into view and moves focus to it, after the page's own scroll
 * restoring (Shell.tsx) has run, and marks it for a moment as a list does when coming back to a row.
 */
export function revealFromSearch(element: HTMLElement) {
  window.setTimeout(() => {
    element.scrollIntoView({ block: "center" });
    element.focus({ preventScroll: true });
    element.classList.add("is-search-target");
    window.setTimeout(() => element.classList.remove("is-search-target"), 1800);
  }, 60);
}
