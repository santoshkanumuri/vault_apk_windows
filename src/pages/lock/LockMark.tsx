import { Lock, LockOpen } from "lucide-react";
import { lockText as text } from "../../text/lock";
import "./lock.css";

/** In place of a locked item's own second line: a lock and "Locked". Nothing of the item is in the list to show. */
export function LockedLine() {
  return <span className="locked-line"><Lock aria-hidden="true" />{text.locked}</span>;
}

/** The green tile with a lock at the top of the keypad and of a closed item. */
export function LockTile() {
  return <span className="lock-tile" aria-hidden="true"><Lock /></span>;
}

/** On an open item's page. */
export function LocksAgain() {
  return <p className="lock-again"><LockOpen aria-hidden="true" />{text.againChip}</p>;
}
