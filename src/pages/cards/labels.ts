import type { VaultEntry } from "../../lib/api";
import { digitsOf, displayNetwork, expiryState, formatExpiry, networkWord, type Renewal } from "../../lib/cardRules";
import { cardsText as text } from "../../text/cards";

export const cardTitle = (card: Pick<VaultEntry, "title">) => card.title.trim() || text.untitled;
export const kindWord = (card: Pick<VaultEntry, "cardKind">) => (card.cardKind === "DEBIT" ? text.debit : text.credit).toLowerCase();
export const netWord = (card: Pick<VaultEntry, "network" | "primaryValue">) => networkWord(displayNetwork(card));
export const lastFour = (card: Pick<VaultEntry, "primaryValue">) => digitsOf(card.primaryValue).slice(-4);

/** A face's full status for screen readers, as concept A writes it. */
export function faceLabel(card: VaultEntry, now: number, renewal?: Renewal<VaultEntry> | null): string {
  let label = text.faceLabel(cardTitle(card), netWord(card), kindWord(card), lastFour(card));
  const state = expiryState(card.tertiaryValue, now);
  const expiry = formatExpiry(card.tertiaryValue);
  if (state === "expired") label += text.faceExpired(expiry);
  else if (state === "month") label += text.faceThisMonth;
  else if (expiry) label += text.faceExpires(expiry);
  if (renewal) label += text.faceReplacedBy(formatExpiry(renewal.card.tertiaryValue));
  if (card.favorite) label += text.faceFavorite;
  return label;
}

/** Why the rule picked this replacement. */
export function renewalReason(renewal: Renewal<VaultEntry>): string {
  const expiry = formatExpiry(renewal.card.tertiaryValue);
  return renewal.match === "number" ? text.renewalByNumber(expiry) : renewal.match === "last4" ? text.renewalByLast4(expiry) : text.renewalByTitle(expiry);
}
