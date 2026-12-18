import { useEffect, useRef } from "react";
import { Info } from "lucide-react";
import { InfoButton } from "../components/InfoButton";
import { StatusChip } from "../components/Status";
import { strings } from "../strings";
import { settingsPagesText } from "../text/settings-pages";
import { shortcutPresetsText } from "../text/shortcut-presets";

/**
 * The line under a shortcut row in Settings after an update moved it off a removed Ctrl+Alt
 * preset (auto_type.rs, quick_search.rs). Shown once: the backend forgets the move once the line
 * has been on screen, and the row keeps showing it until Settings closes.
 */
export function ShortcutMovedNotice({ from, to, onShown }: { from: string; to: string; onShown: () => Promise<void> }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const element = line.current;
    if (!element) return;
    // Settings can open scrolled to a later section, so wait until the line is in view.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      onShown().catch(() => undefined);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <p className="shortcut-moved-notice" ref={line}>
      <Info aria-hidden="true" /><span>{settingsPagesText.shortcutMoved(to)}</span>
      <InfoButton topic={settingsPagesText.shortcutMovedInfoTitle} title={settingsPagesText.shortcutMovedInfoTitle}>{shortcutPresetsText.movedOffCtrlAlt(from, to)}</InfoButton>
    </p>
  );
}

/** The "in use" description for a shortcut row that has no other key to pick. */
export function OnlyShortcutInUse({ shortcut }: { shortcut: string }) {
  return <span className="row-inline"><StatusChip kind="warning" label={strings.inUseByAnotherApp} /><span className="muted">{shortcutPresetsText.onlyShortcutInUse(shortcut)}</span></span>;
}
