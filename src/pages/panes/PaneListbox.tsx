import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type MutableRefObject } from "react";
import { Fingerprint, Star } from "lucide-react";
import { IconButton } from "../../components/Button";
import { useNewIds } from "../../components/ListRow";
import type { MenuClose } from "../../components/Menu";
import { markUsed } from "../../app/recent";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import type { VaultEntry } from "../../lib/api";
import { cx } from "../../lib/format";
import { paletteCopyFor, paletteCopyTarget, type PaletteCopy } from "../../lib/paletteKeys";
import { isMenuKey, nextRowIndex, tabStopIndex } from "../../lib/twoPane";
import { strings } from "../../strings";
import { quickSearchKeysText } from "../../text/quick-search-keys";
import { lockText } from "../../text/lock";
import { twoPaneText } from "../../text/two-pane";
import { useEntryActions } from "../items/actions";
import { LockedLine } from "../lock/LockMark";
import { useLockCode } from "../lock/LockProvider";
import { useRowMenu, type PaneController, type PaneRow } from "./rowActions";
import { MostUsedMark } from "../../components/MostUsedMark";
import { mostUsedText } from "../../text/most-used";
import { RowMenu, type MenuPoint } from "./RowMenu";

/** What the pane next to the list can ask of it: put the focus back on a row. */
export type ListApi = { focus: (preferId?: string | null) => boolean };

/** How long the selection waits after the arrow keys stop before the pane opens the row. */
const FOLLOW_MS = 200;

function textSelected(): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.toString() !== "";
}

/**
 * A two-pane list (TwoPane.tsx) as one tab stop with a roving focus, announced as a list box of
 * options. Up, Down, Home and End move; the pane follows after a moment, unless it holds an editor.
 * Enter opens the row in the pane and moves there; Space opens it and stays. Ctrl+C, Ctrl+Shift+C
 * and Ctrl+T copy from the focused row, as in quick search; right-click, Shift+F10 and the Menu key
 * open its menu.
 */
export function PaneListbox({ rows, label, listKey, controller, apiRef }: { rows: PaneRow[]; label: string; listKey: string; controller: PaneController; apiRef: MutableRefObject<ListApi | null> }) {
  const { entries } = useVault();
  const { routeState, highlight } = useRouter();
  const toast = useToast();
  const actionsFor = useEntryActions();
  const menuItemsFor = useRowMenu(controller);
  const { quietly, want } = useLockCode();
  const listbox = useRef<HTMLUListElement>(null);
  const baseId = useId();
  // Stable while the same rows show (a code list re-renders every second for its live values).
  const idKey = rows.map((row) => row.id).join("\n");
  const ids = useMemo(() => (idKey ? idKey.split("\n") : []), [idKey]);
  const fresh = useNewIds(ids);

  // The row that keeps the tab stop, remembered with the list's filters so reopening the list
  // comes back to it.
  const focusKey = `${listKey}:paneFocus`;
  const [focused, setFocused] = useState<{ id: string; index: number } | null>(() => (routeState.current.get(focusKey) as { id: string; index: number } | undefined) ?? null);
  const remember = useCallback((next: { id: string; index: number }) => {
    routeState.current.set(focusKey, next);
    setFocused((current) => current && current.id === next.id && current.index === next.index ? current : next);
  }, [routeState, focusKey]);
  const stop = tabStopIndex(ids, focused, controller.selectedId);

  const [menu, setMenu] = useState<{ id: string; point: MenuPoint } | null>(null);
  const follow = useRef<number | undefined>(undefined);
  const keyMenuAt = useRef(0);
  const hadFocus = useRef(false);

  const rowElement = useCallback((id: string) => listbox.current?.querySelector<HTMLElement>(`[data-pane-row="${CSS.escape(id)}"]`) ?? null, []);

  const focusRow = useCallback((index: number) => {
    const row = rows[index];
    if (!row) return false;
    remember({ id: row.id, index });
    const element = rowElement(row.id);
    if (!element) return false;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "nearest" });
    return true;
  }, [rows, remember, rowElement]);

  useLayoutEffect(() => {
    apiRef.current = {
      focus: (preferId) => {
        const preferred = preferId ? ids.indexOf(preferId) : -1;
        return focusRow(preferred >= 0 ? preferred : stop);
      }
    };
  });
  useEffect(() => () => { apiRef.current = null; window.clearTimeout(follow.current); }, [apiRef]);

  // A focused row that went away (deleted, or gone after a sync) leaves the focus on the page:
  // put it on the row now in its place, so the keyboard stays in the list.
  useEffect(() => {
    const active = document.activeElement;
    if (!hadFocus.current || (active && active !== document.body)) return;
    // Still there: the focus left the list on purpose.
    if (focused && ids.includes(focused.id)) return;
    if (stop >= 0) focusRow(stop);
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close a menu whose row went away.
  useEffect(() => { if (menu && !ids.includes(menu.id)) setMenu(null); }, [ids, menu]);

  const cancelFollow = () => { window.clearTimeout(follow.current); follow.current = undefined; };
  const scheduleFollow = (id: string) => {
    cancelFollow();
    if (controller.editing) return;
    follow.current = window.setTimeout(() => {
      follow.current = undefined;
      // Only while the focus is still on that row and nothing else is open.
      if (document.activeElement !== rowElement(id) || document.querySelector("dialog[open]")) return;
      // A locked item shows closed then: its keypad would jump up under someone who only moves through the list.
      quietly(id);
      void controller.select(id);
    }, FOLLOW_MS);
  };
  /** Enter, Space and a click choose the row, also the one the pane shows already: a locked item asks for its code. */
  const choose = (id: string, focusPane = false) => {
    cancelFollow();
    const again = controller.selectedId === id;
    if (!again) quietly("");
    void controller.select(id, focusPane);
    if (again) want(id);
  };

  // The same keys and targets as quick search (lib/paletteKeys.ts).
  const copyFrom = (copy: PaletteCopy, entry: VaultEntry) => {
    const target = paletteCopyTarget(copy, entry, entries);
    const action = target ? actionsFor(target.entry).find((item) => item.key === target.action) : undefined;
    if (!action) { toast.warning(quickSearchKeysText.nothingToCopy[copy]); return; }
    markUsed(entry.id);
    void action.run();
  };

  const openMenuUnder = (id: string, element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    setMenu({ id, point: { x: box.left + 24, y: box.bottom - 6, flipY: box.top + 6 } });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const element = (event.target as HTMLElement).closest<HTMLElement>("[data-pane-row]");
    if (!element || !listbox.current?.contains(element)) return;
    const index = ids.indexOf(element.dataset.paneRow ?? "");
    const row = rows[index];
    if (!row) return;
    if (isMenuKey(event)) {
      event.preventDefault();
      cancelFollow();
      keyMenuAt.current = performance.now();
      openMenuUnder(row.id, element);
      return;
    }
    if (row.entry) {
      const copy = paletteCopyFor(event, textSelected());
      if (copy) { event.preventDefault(); copyFrom(copy, row.entry); return; }
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const next = nextRowIndex(event.key, index, rows.length);
    if (next !== null) {
      event.preventDefault();
      focusRow(next);
      scheduleFollow(rows[next].id);
      return;
    }
    // Enter and Space on a row; a copy button that has the focus after a click keeps its own.
    if (event.target !== element) return;
    if (event.key === "Enter") { event.preventDefault(); choose(row.id, true); }
    else if (event.key === " ") { event.preventDefault(); choose(row.id); }
  };

  const onContextMenu = (event: MouseEvent<HTMLUListElement>) => {
    const element = (event.target as HTMLElement).closest<HTMLElement>("[data-pane-row]");
    if (!element) return;
    event.preventDefault();
    // The Menu key sends its own context menu event after the key press opened the menu.
    if (performance.now() - keyMenuAt.current < 1000) return;
    const id = element.dataset.paneRow ?? "";
    const index = ids.indexOf(id);
    if (index < 0) return;
    cancelFollow();
    remember({ id, index });
    element.focus({ preventScroll: true });
    setMenu({ id, point: { x: event.clientX, y: event.clientY } });
  };

  const closeMenu = (how: MenuClose | "away") => {
    const id = menu?.id;
    setMenu(null);
    // Back on the row, before a chosen action runs (its dialog then returns the focus there too).
    if (how !== "away" && id) rowElement(id)?.focus({ preventScroll: true });
  };

  const menuRow = menu ? rows.find((row) => row.id === menu.id) : undefined;

  return (
    <>
      <ul ref={listbox} role="listbox" aria-label={label} className="card list pane-listbox" onKeyDown={onKeyDown} onContextMenu={onContextMenu}
        onFocus={() => { hadFocus.current = true; }}
        // A row removed while focused sends no blur to say where the focus went, so only a move
        // to another element counts as leaving.
        onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) hadFocus.current = false; }}>
        {rows.map((row, index) => {
          const selected = row.id === controller.selectedId;
          const subtitleId = `${baseId}-${index}`;
          const actions = row.entry ? actionsFor(row.entry).slice(0, 2) : [];
          return (
            <Fragment key={row.id}>
            {/* A group's caption (a note list's "Pinned"); each row of the group says so in its own label. */}
            {row.caption && <li className="pane-group-caption" role="presentation" aria-hidden="true">{row.caption}</li>}
            <li role="option" aria-selected={selected} tabIndex={index === stop ? 0 : -1} data-pane-row={row.id}
              aria-label={row.label ?? [row.title, row.favorite ? strings.favorite : "", row.passkey ? strings.passkeySaved : "", row.mostUsed ? mostUsedText.mostUsed : "", row.entry?.covered ? lockText.locked : ""].filter(Boolean).join(", ")}
              aria-describedby={row.subtitle || row.preview ? subtitleId : undefined}
              className={cx("list-row pane-row", selected && "is-selected", highlight === row.id && "is-highlighted", fresh.has(row.id) && "is-entering", row.urgent && "is-urgent")}
              onFocus={() => remember({ id: row.id, index })}
              onClick={() => choose(row.id)}>
              {row.avatar}
              <span className="list-row-text">
                <span className="list-row-title">
                  <span className="truncate">{row.title}</span>
                  {row.favorite && <Star className="fav-star" aria-hidden="true" />}
                  {row.passkey && <span className="passkey-mark" title={strings.aPasskeyForThisAccountIs}><Fingerprint aria-hidden="true" /></span>}
                  {row.mostUsed && <MostUsedMark labelled={false} />}
                </span>
                {row.entry?.covered ? <span className="list-row-subtitle"><LockedLine /></span>
                  : row.preview ? <span className="list-row-subtitle list-row-preview" id={subtitleId}>{row.preview}</span>
                  : row.subtitle && <span className="list-row-subtitle truncate" id={subtitleId}>{row.subtitle}</span>}
              </span>
              {row.trailing}
              {actions.length > 0 && (
                <span className={cx("list-row-actions", controller.kind === "codes" && "always")}>
                  {actions.map((action) => (
                    <IconButton key={action.key} label={quickSearchKeysText.actionFor(action.label, row.title)} icon={action.icon} size="sm" tabIndex={-1}
                      // A click copies without taking the focus from the row the keyboard is on.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => { event.stopPropagation(); if (row.entry) markUsed(row.entry.id); void action.run(); }} />
                  ))}
                </span>
              )}
            </li>
            </Fragment>
          );
        })}
      </ul>
      {menu && menuRow && <RowMenu label={twoPaneText.menuLabel(menuRow.title)} items={menuItemsFor(menuRow)} point={menu.point} onClose={closeMenu} />}
    </>
  );
}
