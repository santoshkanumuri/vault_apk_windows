import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MenuPopup, type MenuClose, type MenuItem } from "../../components/Menu";
import { menuPosition } from "../../lib/twoPane";
import "./panes.css";

export type MenuPoint = { x: number; y: number; flipY?: number };

/**
 * A list row's context menu: the app's menu (components/Menu.tsx) at the pointer, or under the row
 * for Shift+F10 and the Menu key. It sits on the page's body, so a scrolling list can't clip it.
 * A click elsewhere, the mouse wheel, a resize or leaving the window closes it.
 */
export function RowMenu({ label, items, point, onClose }: { label: string; items: MenuItem[]; point: MenuPoint; onClose: (how: MenuClose | "away") => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  // Measured before the first paint, so the menu never shows outside the window.
  useLayoutEffect(() => {
    const element = layer.current;
    if (element) setPosition(menuPosition(point, element.offsetWidth, element.offsetHeight, window.innerWidth, window.innerHeight));
  }, [point]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: MouseEvent) => { if (!layer.current?.contains(event.target as Node)) close.current("away"); };
    const away = () => close.current("away");
    document.addEventListener("mousedown", outside, true);
    window.addEventListener("wheel", away, { passive: true });
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("mousedown", outside, true);
      window.removeEventListener("wheel", away);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, []);

  return createPortal(
    <div ref={layer} className="row-menu-layer" style={position ?? { left: point.x, top: point.y }}
      // The Menu key's own context menu event lands here once focus is in the menu: no browser menu on top.
      onContextMenu={(event) => event.preventDefault()}
      // Tab closes the menu and goes back to the row, rather than past the end of the page.
      onKeyDownCapture={(event) => { if (event.key === "Tab") event.preventDefault(); }}>
      <MenuPopup label={label} items={items} className="menu row-menu" onClose={(how) => close.current(how)} />
    </div>,
    document.body
  );
}
