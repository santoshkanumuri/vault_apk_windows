import { useMemo, useRef, type ReactNode } from "react";
import { useMediaQuery } from "../../app/hooks";
import { routeKey, useRouter, type Route } from "../../app/router";
import { useVault } from "../../app/vault";
import { cx } from "../../lib/format";
import { isEditorRoute, paneLayout, twoPaneQuery } from "../../lib/twoPane";
import { TwoPane } from "./TwoPane";
import "./panes.css";

/**
 * The content area (Shell.tsx). From 1100px wide, the logins, codes, questions, autofill and notes
 * lists show beside the item's details or editor (lib/twoPane.ts); below that, and for every other
 * page, one page at a time, as before. An open editor keeps the layout it opened in through a
 * resize, so snapping the window to half the screen doesn't drop what is being typed.
 */
export function PaneFrame({ routeKey: key, enter, renderPage }: { routeKey: string; enter: string; renderPage: (route: Route) => ReactNode }) {
  const { route, stack } = useRouter();
  const { entries } = useVault();
  const wideNow = useMediaQuery(twoPaneQuery);
  const kept = useRef({ key, wide: wideNow });
  if (kept.current.key !== key || !isEditorRoute(route)) kept.current = { key, wide: wideNow };
  const wide = kept.current.wide;

  const types = useMemo(() => new Map<string, string>(entries.map((entry) => [entry.id, entry.type])), [entries]);
  const layout = useMemo(() => (wide ? paneLayout(stack, (id) => types.get(id)) : null), [wide, stack, types]);

  if (!layout) {
    return <div className={cx("content-inner", `enter-${enter}`)} key={key}>{renderPage(route)}</div>;
  }
  const list = stack[layout.listIndex];
  return <TwoPane key={`panes:${routeKey(list)}`} layout={layout} list={list} renderPage={renderPage} enter={enter} />;
}
