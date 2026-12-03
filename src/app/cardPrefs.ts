// Per-device choices on the Cards screen, never synced (concept A, CARD-3). The two about cards are
// kept like recent.ts: by card id and the time of the choice only (no card field: no number, name,
// expiry or code).
// - "Kept for records": an expired card the user wants to keep. Home stops reminding about it. The
//   choice holds only while the card's expiry had already passed when it was made
//   (cardRules.keptStillHolds), so a renewed card is reminded about again.
// - "Not the replacement": a pair of cards the renewal rule linked wrongly (cardRules.pairKey).
// - Spread or stacked: how the wallet shows each group of cards (stacked unless the user spread them).
// If this PC's storage refuses a write, the choice isn't remembered and the screen stays as it was.
import { keptStillHolds, pairKey } from "../lib/cardRules";

const KEPT_KEY = "nuvori.cards.keptForRecords";
const UNLINKED_KEY = "nuvori.cards.notReplacement";
const SPREAD_KEY = "nuvori.cards.spread";
const MAX_UNLINKED = 200;

type CardRef = { id: string; tertiaryValue: string };

function readKept(): Record<string, number> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
  } catch {
    return {};
  }
}

function writeKept(kept: Record<string, number>) {
  try { localStorage.setItem(KEPT_KEY, JSON.stringify(kept)); } catch { /* Not remembered. */ }
}

/** True when the user kept this expired card for records and it hasn't been renewed since. */
export function isKeptForRecords(card: CardRef): boolean {
  const keptAt = readKept()[card.id];
  return keptAt !== undefined && keptStillHolds(card.tertiaryValue, keptAt);
}

export function keepForRecords(card: Pick<CardRef, "id">) {
  writeKept({ ...readKept(), [card.id]: Date.now() });
}

export function stopKeeping(id: string) {
  const kept = readKept();
  if (!(id in kept)) return;
  delete kept[id];
  writeKept(kept);
}

/** Pairs the user said aren't a renewal, as cardRules.pairKey(oldId, newId). */
export function readUnlinked(): Set<string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(UNLINKED_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

function writeUnlinked(pairs: Set<string>) {
  try { localStorage.setItem(UNLINKED_KEY, JSON.stringify([...pairs].slice(-MAX_UNLINKED))); } catch { /* Not remembered. */ }
}

export function unlinkRenewal(oldId: string, newId: string) {
  const pairs = readUnlinked();
  pairs.add(pairKey(oldId, newId));
  writeUnlinked(pairs);
}

export function relinkRenewal(oldId: string, newId: string) {
  const pairs = readUnlinked();
  if (pairs.delete(pairKey(oldId, newId))) writeUnlinked(pairs);
}

/** True when the user last spread the wallet's stacks out on this PC. Stacked is the default. */
export function readSpread(): boolean {
  try {
    return localStorage.getItem(SPREAD_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSpread(spread: boolean) {
  try {
    if (spread) localStorage.setItem(SPREAD_KEY, "1");
    else localStorage.removeItem(SPREAD_KEY);
  } catch { /* Not remembered. */ }
}
