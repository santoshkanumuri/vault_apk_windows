import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Button } from "../../components/Button";
import { InfoButton } from "../../components/InfoButton";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { TopbarTools } from "../../app/topbar";
import { useVault } from "../../app/vault";
import type { VaultEntry } from "../../lib/api";
import { groupPins, matchesPin, type PinWithLink } from "../../lib/pins";
import { strings } from "../../strings";
import { pinsText as text } from "../../text/pins";
import { AddButton } from "../items/Toolbar";
import { HiddenSlots } from "./PinSlots";
import { PinPlate } from "./PinParts";
import { usePins } from "./PinsProvider";
import "./pins.css";

/** With no more than this many, a search field is only in the way. */
const SEARCH_ABOVE = 8;

/** Every PIN as a tile: a card's in the card's color, the others in their item's tint. None shows here. */
export function PinsPage() {
  const { entries } = useVault();
  const { pins, loaded, loadError, waiting, reload, add } = usePins();
  const [query, setQuery] = useState("");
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
            {cards.length > 0 && <Tiles title={headings ? text.cards : null} items={cards} entries={entries} />}
            {others.length > 0 && <Tiles title={headings ? text.others : null} items={others} entries={entries} />}
            {shown === 0 && <p className="pins-none" role="status">{text.noMatches}</p>}
          </>
        )}
    </div>
  );
}

function Tiles({ title, items, entries }: { title: string | null; items: PinWithLink<VaultEntry>[]; entries: VaultEntry[] }) {
  const { open } = usePins();
  return (
    <section className="pins-section" aria-label={title ?? text.title}>
      {title && <h2 className="group-caption">{title}</h2>}
      <ul className="pins-grid">
        {items.map(({ pin, linked }) => {
          const name = pin.title.trim() || text.untitled;
          const under = linked?.title.trim() ?? "";
          return (
            <li key={pin.id}>
              <button type="button" className="pin-tile" aria-label={text.tileLabel(name)} onClick={() => open(pin.id)}>
                <PinPlate pin={pin} linked={linked} entries={entries} />
                <span className="pin-tile-name truncate">{name}</span>
                {/* An empty line keeps the tiles of a row level. */}
                <span className="pin-tile-under truncate">{under && under !== name ? under : "\u00a0"}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
