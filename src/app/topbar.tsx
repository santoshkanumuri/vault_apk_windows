import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./topbar.css";

/**
 * A list page's count, filters and Add button sit in the topbar beside its title, where the page's
 * own toolbar used to take a row or two (Shell.tsx draws the places; each page fills them with
 * TopbarTools, so the filters keep living with the list they filter).
 */
type Slots = {
  count: HTMLElement | null;
  tools: HTMLElement | null;
  title: string | null;
  setCount: (element: HTMLElement | null) => void;
  setTools: (element: HTMLElement | null) => void;
  setTitle: (title: string | null) => void;
};

const TopbarContext = createContext<Slots | null>(null);

export function TopbarProvider({ children }: { children: ReactNode }) {
  const [count, setCount] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const value = useMemo(() => ({ count, tools, title, setCount, setTools, setTitle }), [count, tools, title]);
  return <TopbarContext.Provider value={value}>{children}</TopbarContext.Provider>;
}

/** The topbar's title (the page's, or the list's beside an item on wide windows), and its count's place. */
export function TopbarTitle({ title }: { title: string }) {
  const slots = useContext(TopbarContext);
  return <>{slots?.title ?? title}<span className="topbar-count" ref={slots?.setCount} /></>;
}

/** Where a page's filters and Add button go, between the title and the topbar's own buttons. */
export function TopbarToolsSlot() {
  const slots = useContext(TopbarContext);
  return <div className="topbar-tools" ref={slots?.setTools} />;
}

/**
 * Draws a page's count beside the topbar's title ("Passwords 16", "4 of 16" while filtered) and its
 * filters and Add button after it. `title` replaces the topbar's title while this is shown: a list
 * beside an item's details keeps its own name there.
 */
export function TopbarTools({ count, title, children }: { count?: string; title?: string; children?: ReactNode }) {
  const slots = useContext(TopbarContext);
  const setTitle = slots?.setTitle;
  useEffect(() => {
    if (!setTitle || !title) return;
    setTitle(title);
    return () => setTitle(null);
  }, [setTitle, title]);
  if (!slots) return null;
  return <>
    {slots.count && count && createPortal(<><span className="sr-only">, </span>{count}</>, slots.count)}
    {slots.tools && children && createPortal(children, slots.tools)}
  </>;
}
