import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Lock, Plus, Search } from "lucide-react";
import { Button } from "../../components/Button";
import type { MenuClose } from "../../components/Menu";
import { InfoButton } from "../../components/InfoButton";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { TopbarTools } from "../../app/topbar";
import { useVault } from "../../app/vault";
import type { VaultEntry } from "../../lib/api";
import { groupPins, matchesPin, type PinWithLink } from "../../lib/pins";
import { isMenuKey } from "../../lib/twoPane";
import { strings } from "../../strings";
import { pinsText as text } from "../../text/pins";
import { AddButton } from "../items/Toolbar";
import { RowMenu, type MenuPoint } from "../panes/RowMenu";
import { HiddenSlots } from "./PinSlots";
import { PinMark, PinPlate, pinMenuItems } from "./PinParts";
import { SelectButton, SelectList, useSelecting } from "../lock/SelectList";
import { useLockCode } from "../lock/LockProvider";
import { lockText } from "../../text/lock";
import { usePins } from "./PinsProvider";
import "./pins.css";

/** With no more than this many, a search field is only in the way. */
const SEARCH_ABOVE = 8;

/**
 * Every PIN as a tile: a card's in the card's color, the others in their item's tint. None shows here; a right click
 * or Shift+F10 edits or deletes one without asking who it is, as neither shows it.
 */
export function PinsPage() {
  const { entries } = useVault();
  const { pins, loaded, loadError, waiting, reload, add } = usePins();
  const [query, setQuery] = useState("");
  const selecting = useSelecting();
  const groups = useMemo(() => groupPins(pins, entries), [pins, entries]);
  const searchable = pins.length > SEARCH_ABOVE;
  const wanted = searchable ? query : "";
  const cards = groups.cards.filter((item) => matchesPin(item, wanted));
  const others = groups.others.filter((item) => matchesPin(item, wanted));
  const shown = cards.length + others.length;
  // Two headings only when there are two kinds to tell apart.
  const headings = groups.cards.length > 0 && groups.others.length > 0;

  return (
    <div className="page pins-page">
      <TopbarTools count={pins.length ? (shown === pins.length ? String(pins.length) : text.countOf(shown, pins.length)) : undefined}>
        <InfoButton topic={text.infoTitle} title={text.infoTitle} className="topbar-push">{text.info}</InfoButton>
        <SelectButton selecting={selecting} show={shown > 0} />
        <AddButton label={text.add} onClick={() => add()} />
      </TopbarTools>
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : loadError && pins.length === 0 ? <StatusBanner kind="error" title={text.couldntLoad} action={<Button size="sm" onClick={() => void reload()}>{strings.tryAgain}</Button>} />
        : pins.length === 0 ? (
          <div className="pins-empty">
            <div aria-hidden="true"><HiddenSlots /></div>
            <strong>{text.empty}</strong>
            <p>{waiting || text.emptyBody}</p>
            {!waiting && <Button variant="primary" icon={Plus} onClick={() => add()}>{text.add}</Button>}
          </div>
        ) : (
          <>
            {searchable && (
              <div className="pins-search">
                <Search aria-hidden="true" />
                <input className="input" type="search" aria-label={text.search} placeholder={text.search} value={query} autoComplete="off" spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
              </div>
            )}
            {selecting.on ? <SelectList selecting={selecting} rows={[...cards, ...others].map(({ pin, linked }) => ({ item: { id: pin.id, type: "PIN", title: pin.title.trim() || text.untitled, locked: pin.locked === true },
              subtitle: linked && linked.title.trim() !== pin.title.trim() ? linked.title.trim() : "", leading: <span className="lock-pin-mark"><PinMark pin={pin} linked={linked} entries={entries} /></span> }))} />
              : <>
                {cards.length > 0 && <Tiles title={headings ? text.cards : null} items={cards} entries={entries} />}
                {others.length > 0 && <Tiles title={headings ? text.others : null} items={others} entries={entries} />}
              </>}
            {shown === 0 && <p className="pins-none" role="status">{text.noMatches}</p>}
          </>
        )}
    </div>
  );
}

function Tiles({ title, items, entries }: { title: string | null; items: PinWithLink<VaultEntry>[]; entries: VaultEntry[] }) {
  const { open, edit, remove, openLinked } = usePins();
  const { view, menuItem } = useLockCode();
  const locks = view?.state !== "off";
  const [menu, setMenu] = useState<{ id: string; tile: HTMLButtonElement; point: MenuPoint } | null>(null);
  /** When the Menu key or Shift+F10 opened the menu: the browser's own event for that key follows. */
  const keyMenuAt = useRef(-Infinity);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (!isMenuKey(event)) return;
    event.preventDefault();
    keyMenuAt.current = performance.now();
    const tile = event.currentTarget;
    const box = tile.getBoundingClientRect();
    setMenu({ id, tile, point: { x: box.left + 24, y: box.bottom - 6, flipY: box.top + 6 } });
  };
  const onContextMenu = (event: MouseEvent<HTMLButtonElement>, id: string) => {
    event.preventDefault();
    if (performance.now() - keyMenuAt.current < 1000) return;
    event.currentTarget.focus({ preventScroll: true });
    setMenu({ id, tile: event.currentTarget, point: { x: event.clientX, y: event.clientY } });
  };
  const closeMenu = (how: MenuClose | "away") => {
    // Back on the tile, before a chosen action runs: its dialog then returns the focus there too.
    if (how !== "away") menu?.tile.focus({ preventScroll: true });
    setMenu(null);
  };
  const chosen = menu ? items.find(({ pin }) => pin.id === menu.id) : undefined;

  return (
    <section className="pins-section" aria-label={title ?? text.title}>
      {title && <h2 className="group-caption">{title}</h2>}
      <ul className="pins-grid">
        {items.map(({ pin, linked }) => {
          const name = pin.title.trim() || text.untitled;
          const under = linked?.title.trim() ?? "";
          return (
            <li key={pin.id}>
              <button type="button" className="pin-tile" aria-label={text.tileLabel(pin.locked && locks ? lockText.lockedName(name) : name)} onClick={() => open(pin.id)}
                onKeyDown={(event) => onKeyDown(event, pin.id)} onContextMenu={(event) => onContextMenu(event, pin.id)}>
                <PinPlate pin={pin} linked={linked} entries={entries} />
                <span className="pin-tile-name" title={name}><span className="truncate">{name}</span>{pin.locked && locks && <Lock className="lock-mark" aria-hidden="true" />}</span>
                {/* An empty line keeps the tiles of a row level. */}
                <span className="pin-tile-under truncate">{under && under !== name ? under : "\u00a0"}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {menu && chosen && (
        <RowMenu label={text.tileMenu(chosen.pin.title.trim() || text.untitled)} point={menu.point} onClose={closeMenu}
          items={pinMenuItems(chosen.linked, { edit: () => edit(chosen.pin), openLinked: () => { if (chosen.linked) openLinked(chosen.linked); }, remove: () => void remove(chosen.pin) },
            menuItem({ id: chosen.pin.id, type: "PIN", title: chosen.pin.title.trim() || text.untitled, locked: chosen.pin.locked === true }))} />
      )}
    </section>
  );
}
