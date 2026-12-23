import { Eye, Fingerprint, KeyRound, Plus } from "lucide-react";
import { IconButton } from "../../components/Button";
import { useHelloAvailable } from "../../app/hooks";
import type { VaultEntry } from "../../lib/api";
import { pinLabel } from "../../lib/pins";
import { pinsText as text } from "../../text/pins";
import { usePins } from "./PinsProvider";
import "./pins.css";

/**
 * The PINs of a card or login among its fields: always four dots, Show (its dialog, which asks) and Copy
 * (the same check, so its icon is the card's security code's: the way it asks). `offerAdd`: a quiet Add PIN row while it has none.
 */
export function PinRows({ entry, offerAdd }: { entry: VaultEntry; offerAdd?: boolean }) {
  const { linkedTo, open, copy, add, loaded } = usePins();
  const hello = useHelloAvailable();
  const pins = linkedTo(entry);
  if (pins.length === 0) {
    if (!offerAdd || !loaded) return null;
    return (
      <div className="detail-field pin-add-row">
        <button type="button" className="link-button" onClick={() => add(entry.id)}><Plus aria-hidden="true" />{text.add}</button>
      </div>
    );
  }
  return <>{pins.map((pin) => {
    const label = pinLabel(pin.title, entry.title);
    return (
      <div key={pin.id} className="detail-field">
        <div className="detail-field-text">
          <span className="detail-label">{label}</span>
          <span className="detail-value mono is-masked" role="img" aria-label={text.hidden}>{text.masked}</span>
        </div>
        <div className="detail-actions">
          <IconButton label={text.showNamed(label)} icon={Eye} onClick={() => open(pin.id)} />
          <IconButton label={text.copyNamed(label)} icon={hello === false ? KeyRound : Fingerprint} onClick={() => copy(pin.id)} />
        </div>
      </div>
    );
  })}</>;
}
