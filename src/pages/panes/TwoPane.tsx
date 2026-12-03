import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { EmptyState, Kbd } from "../../components/Display";
import { routeKey, useRouter, type Route } from "../../app/router";
import { categories } from "../../lib/entries";
import { cx } from "../../lib/format";
import type { PaneKind, PaneLayout } from "../../lib/twoPane";
import { strings } from "../../strings";
import { quickSearchKeysText } from "../../text/quick-search-keys";
import { twoPaneText } from "../../text/two-pane";
import { CodesColumn, EntriesColumn, NotesColumn } from "./PaneColumns";
import type { ListApi } from "./PaneListbox";
import type { PaneController } from "./rowActions";

/**
 * A list beside the item it selected (PaneFrame.tsx). The pane shows the route on top of the list
 * route, keyed by that route, so a newly selected item starts with its secrets hidden again. The
 * list stays mounted, keeping its scroll and focus, while the selection changes.
 */
export function TwoPane({ layout, list, renderPage, enter }: { layout: PaneLayout; list: Route; renderPage: (route: Route) => ReactNode; enter: string }) {
  const { route, stack, navigate, setGuard, direction, highlight } = useRouter();
  // The page transition plays once, when the list opens, not each time the selection changes.
  const [enterClass] = useState(() => `enter-${enter}`);
  const pane = useRef<HTMLElement>(null);
  const listColumn = useRef<HTMLDivElement>(null);
  const listApi = useRef<ListApi | null>(null);
  const wantPaneFocus = useRef(false);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const listKey = routeKey(list);
  const shown = layout.listIndex < stack.length - 1 ? route : null;
  const paneKey = shown ? routeKey(shown) : "";

  const focusPane = useCallback(() => { pane.current?.focus({ preventScroll: true }); }, []);
  const focusList = useCallback((preferId?: string | null) => {
    if (listApi.current?.focus(preferId)) return;
    // No rows (an empty list or no matches): the filter box.
    listColumn.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, []);

  const detailRoute = useCallback((id: string): Route => layoutRef.current.kind === "notes" ? { page: "note", id } : { page: "item", id }, []);

  const select = useCallback(async (id: string, moveFocus = false) => {
    if (layoutRef.current.selectedId === id) {
      if (moveFocus) focusPane();
      return true;
    }
    wantPaneFocus.current = moveFocus;
    // Replaces what the pane shows, so Back goes to the list; an editor's unsaved changes are asked about first.
    const ok = await navigate(detailRoute(id), { above: listKey });
    if (!ok) wantPaneFocus.current = false;
    return ok;
  }, [navigate, detailRoute, listKey, focusPane]);

  const edit = useCallback(async (id: string) => {
    const current = layoutRef.current;
    if (current.selectedId === id && current.editing) { focusPane(); return; }
    if (current.selectedId !== id && !(await navigate(detailRoute(id), { above: listKey }))) return;
    const kind = current.kind;
    wantPaneFocus.current = true;
    // On top of the item's details, so saving or Cancel comes back to them.
    if (!(await navigate(kind === "notes" ? { page: "note-edit", id } : { page: "edit", id, category: kind }))) wantPaneFocus.current = false;
  }, [navigate, detailRoute, listKey, focusPane]);

  const closeIfShown = useCallback((id: string) => {
    const current = stackRef.current;
    const at = layoutRef.current.listIndex;
    if (at < 1 || !current.slice(at + 1).some((item) => "id" in item && item.id === id)) return;
    // The item is gone, so its editor's unsaved changes went with it.
    setGuard(null);
    void navigate(current[at], { above: routeKey(current[at - 1]) });
  }, [navigate, setGuard]);

  const controller = useMemo<PaneController>(() => ({ kind: layout.kind, selectedId: layout.selectedId, editing: layout.editing, select, edit, closeIfShown }),
    [layout.kind, layout.selectedId, layout.editing, select, edit, closeIfShown]);

  // Each item starts at the top of the pane; Back returns to where it was. Focus follows Enter into
  // the pane, and comes back to the list's row when Back empties the pane.
  const scrolls = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const element = pane.current;
    if (!element) return;
    const keys = new Set(stackRef.current.map(routeKey));
    for (const key of scrolls.current.keys()) if (!keys.has(key)) scrolls.current.delete(key);
    element.scrollTop = direction.current === "back" ? scrolls.current.get(paneKey) ?? 0 : 0;

    if (wantPaneFocus.current) {
      wantPaneFocus.current = false;
      focusPane();
      return;
    }
    const active = document.activeElement;
    const lost = !active || active === document.body;
    const inside = !!active && !!element.parentElement?.contains(active);
    if (shown) {
      if (lost) focusPane();
    } else if (lost || (direction.current === "back" && !inside)) {
      focusList(highlight);
    }
  }, [paneKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Esc in the pane goes back to the list, unless something in the pane uses it (a menu, a picker).
  const onPaneKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target.tagName === "SELECT" || document.querySelector("dialog[open]") || pane.current?.querySelector("[role=dialog]")) return;
    event.preventDefault();
    focusList(layoutRef.current.selectedId);
  };

  const columnProps = { listKey, controller, apiRef: listApi };
  return (
    <div className={cx("content-inner two-pane-inner", enterClass)}>
      <div className="two-pane">
        <div className="pane-list-column" ref={listColumn}>
          {layout.kind === "notes" ? <NotesColumn {...columnProps} />
            : layout.kind === "codes" ? <CodesColumn {...columnProps} />
            : <EntriesColumn category={layout.kind} {...columnProps} />}
        </div>
        <section ref={pane} className="pane-detail" tabIndex={-1} aria-label={layout.editing ? twoPaneText.editorPane : twoPaneText.detailsPane}
          onKeyDown={onPaneKeyDown} onScroll={(event) => { if (paneKey) scrolls.current.set(paneKey, event.currentTarget.scrollTop); }}>
          {shown ? <div key={paneKey} className="pane-page">{renderPage(shown)}</div> : <EmptyPane kind={layout.kind} />}
        </section>
      </div>
    </div>
  );
}

/** Before a row is chosen: what to do, and the list's keys. */
function EmptyPane({ kind }: { kind: PaneKind }) {
  const info = kind === "notes" ? { singular: "note", icon: FileText } : categories[kind];
  const keys: Array<[ReactNode, string]> = [
    [<><Kbd>↑</Kbd><Kbd>↓</Kbd></>, twoPaneText.keyMove],
    [<Kbd>{strings.enter}</Kbd>, twoPaneText.keyOpen],
    [<Kbd>{strings.esc}</Kbd>, twoPaneText.keyBack],
    ...(kind === "logins" ? [
      [<><Kbd>{strings.ctrl}</Kbd><Kbd>C</Kbd></>, twoPaneText.keyUsername],
      [<><Kbd>{strings.ctrl}</Kbd><Kbd>{quickSearchKeysText.shift}</Kbd><Kbd>C</Kbd></>, twoPaneText.keyPassword]
    ] as Array<[ReactNode, string]> : []),
    ...(kind === "logins" || kind === "codes" ? [[<><Kbd>{strings.ctrl}</Kbd><Kbd>T</Kbd></>, twoPaneText.keyCode]] as Array<[ReactNode, string]> : []),
    [<><Kbd>{quickSearchKeysText.shift}</Kbd><Kbd>F10</Kbd></>, twoPaneText.keyMenu]
  ];
  return (
    <div className="pane-empty">
      <EmptyState icon={info.icon} title={twoPaneText.selectTitle(info.singular)}
        body={<span className="pane-keys">{keys.map(([keyCaps, what]) => <span key={what} className="pane-key"><span className="pane-key-caps">{keyCaps}</span>{what}</span>)}</span>} />
    </div>
  );
}
