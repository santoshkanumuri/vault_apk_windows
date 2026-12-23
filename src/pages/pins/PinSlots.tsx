import { useRef, useState, type CSSProperties, type KeyboardEvent, type SyntheticEvent } from "react";
import { cx } from "../../lib/format";
import { PIN_LIMITS, slotRows, spokenCharacter } from "../../lib/pins";
import { pinsText as text } from "../../text/pins";
import "./pins.css";

/**
 * For `onCopy` and `onCut` around a PIN's characters. Ctrl+C would put them on the ordinary clipboard, with its
 * history and cloud sync, and nothing would clear them; Copy PIN asks and clears (src-tauri/src/pins.rs).
 */
export const keepOffClipboard = (event: SyntheticEvent) => event.preventDefault();

const perRow = (count: number) => ({ "--n": count }) as CSSProperties;

/** A hidden PIN: always four slots, so its length isn't given away. */
export function HiddenSlots() {
  const count = PIN_LIMITS.maskedSlots;
  return (
    <div className="pin-slots" style={perRow(count)} role="img" aria-label={text.hidden}>
      <div className="pin-slots-row">{Array.from({ length: count }, (_, index) => <span key={index} className="pin-slot"><i /></span>)}</div>
    </div>
  );
}

/**
 * A shown PIN, one slot per character. One tab stop: the arrow keys move from slot to slot, and a screen
 * reader reads the one it is on. Nothing reads the PIN out by itself. A value longer than any PIN saved here
 * (another device's, or a backup's) shows whole, as text.
 */
export function ShownSlots({ characters, onCard }: { characters: readonly string[]; onCard?: boolean }) {
  const [at, setAt] = useState(0);
  const group = useRef<HTMLDivElement>(null);
  if (characters.length > PIN_LIMITS.pinMax) {
    return <p className={cx("pin-long mono", onCard && "is-on-card")} tabIndex={0} dir="ltr">{characters.join("")}</p>;
  }
  const rows = slotRows(characters);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = characters.length - 1;
    const next = event.key === "ArrowRight" ? Math.min(last, at + 1) : event.key === "ArrowLeft" ? Math.max(0, at - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (next === null) return;
    event.preventDefault();
    setAt(next);
    group.current?.querySelector<HTMLElement>(`[data-slot="${next}"]`)?.focus();
  };
  let index = -1;
  return (
    <div ref={group} className={cx("pin-slots is-shown", onCard && "is-on-card")} style={perRow(rows[0].length)} role="group" aria-label={text.shownGroup} dir="ltr" onKeyDown={onKeyDown}>
      {rows.map((row, line) => (
        <div key={line} className="pin-slots-row">
          {row.map((character) => {
            index++;
            const slot = index;
            return (
              <span key={slot} data-slot={slot} className="pin-slot" style={{ "--i": slot } as CSSProperties} role="img" aria-label={spokenCharacter(character)}
                tabIndex={slot === at ? 0 : -1} onFocus={() => setAt(slot)}>{character}</span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * The slots under the editor's field. `peek`: the character just typed, which shows for a moment. `saved`: an
 * edited PIN's own four dots, until something is typed. Drawing only: the field above them is what is read.
 */
export function TypedSlots({ value, shown, peek, saved, selected }: { value: string; shown: boolean; peek: number | null; saved: boolean; selected: boolean }) {
  const characters = [...value];
  const least = PIN_LIMITS.maskedSlots;
  const count = Math.max(least, Math.min(PIN_LIMITS.pinMax, characters.length));
  const rows = count <= 8 ? [count] : [8, count - 8];
  let index = -1;
  return (
    <div className={cx("pin-slots is-typed", saved && "is-saved", selected && "is-selected")} style={perRow(Math.min(8, count))} aria-hidden="true">
      {rows.map((length, line) => (
        <div key={line} className="pin-slots-row">
          {Array.from({ length }, () => {
            index++;
            const slot = index;
            const character = characters[slot];
            return (
              <span key={slot} className={cx("pin-slot", character === undefined && !saved && "is-empty", slot === characters.length && "is-next")}>
                {character === undefined ? saved && <i /> : shown || slot === peek ? character : <i />}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}
