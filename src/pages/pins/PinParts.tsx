import type { ReactNode } from "react";
import { Car, CreditCard, DoorClosed, House, KeyRound, Landmark, Laptop, LockKeyhole, Pencil, Smartphone, Trash2, Tv, createLucideIcon, type LucideIcon } from "lucide-react";
import { Avatar } from "../../components/Display";
import type { MenuItem } from "../../components/Menu";
import type { VaultEntry } from "../../lib/api";
import { cardLast4, cx, hashIndex } from "../../lib/format";
import { displayNetwork, networkKey } from "../../lib/cardRules";
import { DEFAULT_CARD_COLOR, inkFor, needsOutline } from "../../lib/cardColors";
import { PIN_LIMITS, pinIcon, type PinIcon, type PinItem } from "../../lib/pins";
import { iconHints } from "../../lib/siteIcons";
import { pinsText as text } from "../../text/pins";
import { NetworkMark, faceStyle } from "../cards/WalletFace";
import "../cards/cards.css";
import "./pins.css";

/** The keypad: PINs in the sidebar, in search and on a PIN whose name says nothing more. */
export const KeypadIcon: LucideIcon = createLucideIcon("keypad", [
  ["rect", { x: "4", y: "2", width: "16", height: "20", rx: "3", key: "frame" }],
  ["path", { d: "M8.5 7h.01M12 7h.01M15.5 7h.01M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 15h.01M12 15h.01M15.5 15h.01M12 18.5h.01", key: "keys" }],
]);
const SimIcon: LucideIcon = createLucideIcon("sim", [
  ["path", { d: "M6 2h8l5 5v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V3a1 1 0 0 1 1-1z", key: "card" }],
  ["rect", { x: "8.5", y: "11", width: "7", height: "7", rx: "1", key: "chip" }],
  ["path", { d: "M12 11v7M8.5 14.5h7", key: "contacts" }],
]);
const ICONS: Record<PinIcon, LucideIcon> = {
  door: DoorClosed, phone: Smartphone, sim: SimIcon, lock: LockKeyhole, bank: Landmark, tv: Tv, car: Car, computer: Laptop, home: House,
};

/** What can be done with a PIN without seeing it: its dialog's menu, and a tile's. Delete comes last, in red. */
export function pinMenuItems(linked: VaultEntry | null, run: { edit: () => void; openLinked: () => void; remove: () => void }, lock: MenuItem): MenuItem[] {
  const card = linked?.type === "CARD";
  return [
    { key: "edit", label: text.edit, icon: Pencil, onSelect: run.edit },
    ...(linked ? [{ key: "open", label: card ? text.openCard : text.openLogin, icon: card ? CreditCard : KeyRound, onSelect: run.openLinked }] : []),
    lock,
    { key: "delete", label: text.delete, icon: Trash2, danger: true, onSelect: run.remove },
  ];
}

/** A PIN's own tile: its login's logo, a drawing from its name, a brand the app knows, else the keypad. */
export function PinMark({ pin, linked, entries, size = "md" }: { pin: PinItem; linked: VaultEntry | null; entries: VaultEntry[]; size?: "sm" | "md" | "lg" }) {
  return linked ? <LinkedMark entry={linked} entries={entries} size={size} /> : <NamedPinMark title={pin.title} size={size} />;
}

/** The same by its name alone: a PIN that isn't linked, or one in Recently deleted. */
export function NamedPinMark({ title, size = "md" }: { title: string; size?: "sm" | "md" | "lg" }) {
  const icon = pinIcon(title);
  return icon ? <Avatar title={title} size={size} icon={ICONS[icon]} /> : <Avatar title={title} size={size} brand={title} icon={KeypadIcon} />;
}

/** The mark of a card or a login: a small face in the card's color, or the login's logo. */
export function LinkedMark({ entry, entries, size = "md" }: { entry: VaultEntry; entries: VaultEntry[]; size?: "sm" | "md" | "lg" }) {
  if (entry.type === "CARD") return <span className={cx("pin-mini-card", needsOutline(entry.color ?? DEFAULT_CARD_COLOR) && "is-outlined")} style={faceStyle(entry.color)} aria-hidden="true" />;
  return <Avatar title={entry.title} size={size} {...iconHints(entry, entries)} />;
}

/** Four small hidden slots, whatever the PIN's length. */
function PlateSlots() {
  return <span className="pin-plate-slots">{Array.from({ length: PIN_LIMITS.maskedSlots }, (_, index) => <i key={index} />)}</span>;
}

/** The plate of a PIN tile: the linked card's own color and texture, or a calm tint with the item's tile. */
export function PinPlate({ pin, linked, entries }: { pin: PinItem; linked: VaultEntry | null; entries: VaultEntry[] }) {
  if (linked?.type === "CARD") {
    const color = linked.color ?? DEFAULT_CARD_COLOR;
    const network = displayNetwork(linked);
    const last4 = cardLast4(linked.primaryValue);
    return (
      <span className={cx("wf pin-plate", needsOutline(color) && "is-outlined")} style={faceStyle(color)} aria-hidden="true">
        <span className="wf-body pin-plate-body" data-net={networkKey(network)}>
          <span className="wf-art" />
          <span className="pin-plate-top">
            <span className="mono pin-plate-last">{last4 ? `\u2022\u2022 ${last4}` : ""}</span>
            <span className="wf-network"><NetworkMark network={network} ink={inkFor(color)} /></span>
          </span>
          <PlateSlots />
        </span>
      </span>
    );
  }
  // The tint its avatar has everywhere else, by the same name.
  const tint = hashIndex((linked?.title ?? pin.title).toLocaleLowerCase(), 6);
  return (
    <span className={cx("wf pin-plate is-tint", `tint-${tint}`)} aria-hidden="true">
      <span className="wf-body pin-plate-body">
        <span className="pin-plate-grid" />
        <span className="pin-plate-top"><PinMark pin={pin} linked={linked} entries={entries} /></span>
        <PlateSlots />
      </span>
    </span>
  );
}

/** The plain back of a linked card, in its color. Only the slots of a shown PIN are ever on it. */
export function PinCardBack({ card, children }: { card: VaultEntry; children: ReactNode }) {
  const color = card.color ?? DEFAULT_CARD_COLOR;
  return (
    <div className={cx("wf", "wf-lg", "wf-back", needsOutline(color) && "is-outlined")} style={faceStyle(color)}>
      <span className="wf-body pin-back-body" data-net={networkKey(displayNetwork(card))}>
        <span className="wf-art" aria-hidden="true" />
        <span className="wf-stripe" aria-hidden="true" />
        {children}
      </span>
    </div>
  );
}
