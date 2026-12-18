import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { cx } from "../lib/format";
import { infoButtonText as t } from "../text/info-button";
import "./SettingsKit.css";

/** What an (i) button shows: a short title and a few sentences. */
export type InfoContent = { title: string; text: ReactNode; topic?: string };

const GAP = 6;
const EDGE = 8;
const WIDTH = 320;

type Place = { top: number; left: number; width: number };

/**
 * A small (i) button that opens a card with the longer explanation of a setting, so the row itself
 * keeps one short line. The card is not modal: Esc, a click outside, Tab or moving focus away closes
 * it, and Esc puts focus back on the button. It opens with focus on the card, so a screen reader
 * reads it, and is drawn in a portal (in the open dialog, if any) because settings cards clip what
 * overflows them.
 */
export function InfoButton({ topic, title, children, className }: { topic: string; title: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPlace(null);
    if (refocus) button.current?.focus();
  }, []);

  const show = () => {
    // A native modal dialog is in the top layer: a card outside it would sit under it, inert.
    setHost(button.current?.closest<HTMLElement>("dialog[open]") ?? document.body);
    setOpen(true);
  };

  // Below the button, or above it when there's no room below; never past the window's edges.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const anchor = button.current.getBoundingClientRect();
    const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
    const left = Math.min(Math.max(anchor.left + anchor.width / 2 - width / 2, EDGE), window.innerWidth - width - EDGE);
    const height = card.current?.offsetHeight ?? 0;
    const below = anchor.bottom + GAP;
    const top = below + height > window.innerHeight - EDGE && anchor.top - GAP - height >= EDGE ? anchor.top - GAP - height : below;
    setPlace({ top, left, width });
  }, [open, host]);

  useEffect(() => {
    if (open && place) card.current?.focus({ preventScroll: true });
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (button.current?.contains(target) || card.current?.contains(target)) return;
      close(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // First, before an open dialog or the page hears it.
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    // The card stays where it opened, so a scroll or resize would leave it beside the wrong row.
    const moved = (event: Event) => { if (!card.current?.contains(event.target as Node)) close(false); };
    const resized = () => close(false);
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("scroll", moved, true);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("mousedown", outside, true);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", resized);
    };
  }, [open, close]);

  // Tab leaves the card from its button, so the next Tab goes on from where the person was.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") close(true);
  };

  const label = t.label(topic);
  return (
    <>
      <button ref={button} type="button" className={cx("info-button", open && "is-open", className)} aria-label={label} title={label}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => (open ? close(false) : show())}>
        <Info aria-hidden="true" />
      </button>
      {open && host && createPortal(
        <div ref={card} id={id} className="info-popover" role="dialog" aria-labelledby={`${id}-title`} tabIndex={-1}
          style={place ? { top: place.top, left: place.left, width: place.width } : { visibility: "hidden", top: 0, left: 0, width: WIDTH }}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (next && (card.current?.contains(next) || button.current?.contains(next))) return;
            close(false);
          }}
          onClick={(event) => event.stopPropagation()}>
          <strong className="info-popover-title" id={`${id}-title`}>{title}</strong>
          <div className="info-popover-text">{children}</div>
        </div>,
        host
      )}
    </>
  );
}
