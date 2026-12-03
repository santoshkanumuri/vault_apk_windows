// The card rules behind the Cards screen (CARD-2, CARD-3): the network from the number, with RuPay,
// the Luhn check, expiry states, and which saved card renewed an expired one. Everything here is
// derived from fields every card already stores and syncs; nothing new is saved. No imports, so the
// Node tests load this file directly.

export type NetworkKey = "visa" | "mastercard" | "amex" | "rupay" | "discover" | "jcb" | "unionpay" | "diners" | "other";

/** The card fields these rules read. A VaultEntry has all of them. */
export type CardFields = {
  id: string;
  title: string;
  /** The card number. */
  primaryValue: string;
  /** The name on the card. */
  secondaryValue: string;
  /** The expiry, as typed ("08/29"). */
  tertiaryValue: string;
  network: string;
  updatedAt?: number;
};

export const digitsOf = (text: string | null | undefined): string => String(text ?? "").replace(/\D/g, "");

/** The Luhn check digit test. Some store and UnionPay cards fail it, so a failure only warns. */
export function luhnValid(number: string): boolean {
  const digits = digitsOf(number);
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index--) {
    let digit = Number(digits[index]);
    if (double) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/**
 * The network from the number's first digits, or "" while too few digits are typed to tell.
 * RuPay shares prefixes with Discover, so it is checked first: 60 except 6011, 652150 to 653149,
 * 508, 81 and 82 (CARD-2). The rest follow cardNetwork() in lib/cardFace.ts.
 */
export function detectNetwork(number: string): string {
  const digits = digitsOf(number);
  if (!digits) return "";
  const first = (count: number) => (digits.length >= count ? Number(digits.slice(0, count)) : -1);
  const two = first(2), three = first(3), four = first(4), six = first(6);
  if (digits[0] === "4") return "Visa";
  if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) return "Mastercard";
  if (two === 34 || two === 37) return "American Express";
  if (two === 60) return four === -1 ? "" : four === 6011 ? "Discover" : "RuPay";
  if (two === 65) return six === -1 ? "" : six >= 652150 && six <= 653149 ? "RuPay" : "Discover";
  if (three === 508 || two === 81 || two === 82) return "RuPay";
  if ((three >= 644 && three <= 649) || (six >= 622126 && six <= 622925)) return "Discover";
  if (four >= 3528 && four <= 3589) return "JCB";
  if (two === 62) return "UnionPay";
  if ((three >= 300 && three <= 305) || two === 36 || two === 38 || two === 39) return "Diners Club";
  return "";
}

const NETWORK_KEYS: Record<string, NetworkKey> = {
  visa: "visa", mastercard: "mastercard", americanexpress: "amex", amex: "amex", rupay: "rupay", discover: "discover",
  jcb: "jcb", unionpay: "unionpay", chinaunionpay: "unionpay", dinersclub: "diners", diners: "diners",
};

/** A network name, as saved or detected, reduced to one of the known networks. */
export function networkKey(name: string): NetworkKey {
  return NETWORK_KEYS[String(name ?? "").toLowerCase().replace(/[\s-]/g, "")] ?? "other";
}

const NETWORK_WORDS: Record<NetworkKey, string> = {
  visa: "Visa", mastercard: "Mastercard", amex: "Amex", rupay: "RuPay", discover: "Discover", jcb: "JCB",
  unionpay: "UnionPay", diners: "Diners", other: "",
};

/** The saved network, or the one the number shows when none is saved. */
export function displayNetwork(card: Pick<CardFields, "network" | "primaryValue">): string {
  return card.network.trim() || detectNetwork(card.primaryValue);
}

/** The short word for a network on a face or in a label ("Amex"), the saved text for any other network, or "". */
export function networkWord(network: string): string {
  const key = networkKey(network);
  return key === "other" ? network.trim() : NETWORK_WORDS[key];
}

/** Amex prints a four-digit code on the front; the others print three digits on the back. */
export function securityCodeLength(network: string): 3 | 4 {
  return networkKey(network) === "amex" ? 4 : 3;
}

export type Expiry = { month: number; year: number; valid: boolean };

/**
 * The expiry as typed: MM/YY, M/YY, MM/YYYY (with "/", "-", "." or a space) or MMYY, as CARD-2
 * proposes for every surface. A two-digit year is in the 2000s. Null when it can't be read; valid is
 * false for a month outside 1 to 12.
 */
export function parseExpiry(text: string): Expiry | null {
  const value = String(text ?? "").trim();
  let month: number, year: number;
  const split = /^(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})$/.exec(value);
  if (split) { month = Number(split[1]); year = Number(split[2]); }
  else if (/^\d{4}$/.test(value)) { month = Number(value.slice(0, 2)); year = Number(value.slice(2)); }
  else return null;
  if (year < 100) year += 2000;
  return { month, year, valid: month >= 1 && month <= 12 };
}

/** The last millisecond of the expiry month in this PC's time zone: a card works through that month. */
export function expiryEnd(expiry: Expiry): number {
  const first = new Date(2000, 0, 1);
  first.setFullYear(expiry.year, expiry.month, 1);
  return first.getTime() - 1;
}

export const SOON_DAYS = 90;
const SOON_MS = SOON_DAYS * 24 * 60 * 60 * 1000;

/** expired; month (ends this calendar month); soon (within 90 days, as cardExpiryKind); ok; or unknown. */
export type ExpiryState = "expired" | "month" | "soon" | "ok" | "unknown";

export function expiryState(text: string, now: number): ExpiryState {
  const expiry = parseExpiry(text);
  if (!expiry?.valid) return "unknown";
  const end = expiryEnd(expiry);
  if (end < now) return "expired";
  const today = new Date(now);
  if (expiry.year === today.getFullYear() && expiry.month === today.getMonth() + 1) return "month";
  return end - now <= SOON_MS ? "soon" : "ok";
}

/** The screen's three groups. A card whose expiry can't be read stays In use. */
export type CardGroup = "use" | "soon" | "expired";

export function cardGroup(text: string, now: number): CardGroup {
  const state = expiryState(text, now);
  return state === "expired" ? "expired" : state === "month" || state === "soon" ? "soon" : "use";
}

/**
 * "Kept for records" stores only when the user chose it. The choice holds while the card's expiry
 * had already passed at that time, so a renewed card (a later expiry) is reminded about again.
 */
export function keptStillHolds(text: string, keptAt: number): boolean {
  const expiry = parseExpiry(text);
  return expiry?.valid === true && expiryEnd(expiry) <= keptAt;
}

/** "08/29" for any readable expiry, otherwise the text as saved. */
export function formatExpiry(text: string): string {
  const expiry = parseExpiry(text);
  return expiry?.valid ? `${String(expiry.month).padStart(2, "0")}/${String(expiry.year % 100).padStart(2, "0")}` : String(text ?? "").trim();
}

/** The expiry field while typing: digits only, with the "/" added after the month ("8/" becomes "08/"). */
export function typeExpiry(value: string): string {
  const oneDigitMonth = /^\s*\d\s*[/\-. ]/.test(value);
  const digits = ((oneDigitMonth ? "0" : "") + digitsOf(value)).slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

/** A card number in its usual groups: 4-6-5 for 15 digits (Amex), otherwise blocks of four. */
export function groupDigits(digits: string, amex = digits.length === 15): string {
  const sizes = amex ? [4, 6, 5] : Array.from({ length: Math.ceil(digits.length / 4) }, () => 4);
  const groups: string[] = [];
  let at = 0;
  for (const size of sizes) {
    if (at >= digits.length) break;
    groups.push(digits.slice(at, at + size));
    at += size;
  }
  if (at < digits.length) groups.push(digits.slice(at));
  return groups.join(" ");
}

/** The masked number for a face: hidden digits as dots in their groups, then the last four. */
export function maskedParts(number: string): { dots: string; last: string } {
  const digits = digitsOf(number);
  if (digits.length < 4) return { dots: "•••• •••• •••• ", last: (digits + "••••").slice(0, 4) };
  const grouped = groupDigits("•".repeat(digits.length - 4) + digits.slice(-4), digits.length === 15);
  return { dots: grouped.slice(0, -4), last: grouped.slice(-4) };
}

const normalize = (text: string) => String(text ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Known networks compare by key ("Amex" is "American Express"); any other by its normalized name. */
function networkIdentity(card: CardFields): string {
  const network = displayNetwork(card);
  const key = networkKey(network);
  return key === "other" ? `other:${normalize(network)}` : key;
}

/** How a renewal was matched, strongest first. */
export type RenewalMatch = "number" | "last4" | "title";
export type Renewal<T extends CardFields> = { card: T; match: RenewalMatch };

/** The per-device "Not the replacement" record for one pair of cards. */
export const pairKey = (oldId: string, newId: string) => `${oldId}>${newId}`;

const MATCH_SCORE: Record<RenewalMatch, number> = { number: 3, last4: 2, title: 1 };

/**
 * The card that renewed an expired or expiring card. A candidate is still valid, expires after it,
 * has the same network and the same name on the card (normalized), and shares the full number
 * (score 3), the last four digits (2) or the card name (1). The highest score wins, then the later
 * expiry, then the later edit. A pair the user marked "Not the replacement" is skipped.
 */
export function renewalOf<T extends CardFields>(card: T, all: readonly T[], now: number, unlinked: ReadonlySet<string> = new Set()): Renewal<T> | null {
  if (cardGroup(card.tertiaryValue, now) === "use") return null;
  const expiry = parseExpiry(card.tertiaryValue);
  if (!expiry?.valid) return null;
  const end = expiryEnd(expiry);
  const digits = digitsOf(card.primaryValue);
  const network = networkIdentity(card);
  const holder = normalize(card.secondaryValue);
  const title = normalize(card.title);
  let best: { card: T; match: RenewalMatch; end: number } | null = null;
  for (const other of all) {
    if (other.id === card.id || unlinked.has(pairKey(card.id, other.id))) continue;
    const otherExpiry = parseExpiry(other.tertiaryValue);
    if (!otherExpiry?.valid || cardGroup(other.tertiaryValue, now) === "expired") continue;
    const otherEnd = expiryEnd(otherExpiry);
    if (otherEnd <= end || networkIdentity(other) !== network || normalize(other.secondaryValue) !== holder) continue;
    const otherDigits = digitsOf(other.primaryValue);
    const match: RenewalMatch | null = digits.length >= 4 && otherDigits === digits ? "number"
      : digits.length >= 4 && otherDigits.length >= 4 && otherDigits.slice(-4) === digits.slice(-4) ? "last4"
      : title && normalize(other.title) === title ? "title" : null;
    if (!match) continue;
    const better = !best || MATCH_SCORE[match] > MATCH_SCORE[best.match]
      || (MATCH_SCORE[match] === MATCH_SCORE[best.match] && (otherEnd > best.end
        || (otherEnd === best.end && ((other.updatedAt ?? 0) > (best.card.updatedAt ?? 0)
          || ((other.updatedAt ?? 0) === (best.card.updatedAt ?? 0) && other.id < best.card.id)))));
    if (better) best = { card: other, match, end: otherEnd };
  }
  return best ? { card: best.card, match: best.match } : null;
}

/** Every renewal in a wallet, keyed by the old card's id. */
export function renewalMap<T extends CardFields>(all: readonly T[], now: number, unlinked: ReadonlySet<string> = new Set()): Map<string, Renewal<T>> {
  const map = new Map<string, Renewal<T>>();
  for (const card of all) {
    const renewal = renewalOf(card, all, now, unlinked);
    if (renewal) map.set(card.id, renewal);
  }
  return map;
}

/** The cards a card renewed, newest expiry first. */
export function replacedBy<T extends CardFields>(newId: string, all: readonly T[], renewals: ReadonlyMap<string, Renewal<T>>): T[] {
  return all.filter((card) => renewals.get(card.id)?.card.id === newId)
    .sort((a, b) => expiryEndOf(b) - expiryEndOf(a));
}

function expiryEndOf(card: CardFields): number {
  const expiry = parseExpiry(card.tertiaryValue);
  return expiry?.valid ? expiryEnd(expiry) : 0;
}

/**
 * The one card the screen's calm line names: the most recently expired card with no renewal that
 * isn't kept for records, otherwise the next card to expire with no renewal. Null when all is well.
 */
export function attentionCard<T extends CardFields>(all: readonly T[], now: number, renewals: ReadonlyMap<string, Renewal<T>>, kept: (card: T) => boolean): { card: T; state: "expired" | "month" | "soon" } | null {
  const open = all.filter((card) => !renewals.has(card.id));
  const expired = open.filter((card) => cardGroup(card.tertiaryValue, now) === "expired" && !kept(card))
    .sort((a, b) => expiryEndOf(b) - expiryEndOf(a) || a.title.localeCompare(b.title));
  if (expired.length) return { card: expired[0], state: "expired" };
  const soon = open.filter((card) => cardGroup(card.tertiaryValue, now) === "soon")
    .sort((a, b) => expiryEndOf(a) - expiryEndOf(b) || a.title.localeCompare(b.title));
  if (soon.length) return { card: soon[0], state: expiryState(soon[0].tertiaryValue, now) === "month" ? "month" : "soon" };
  return null;
}

/** The toolbar filter: the card name, network, name on card or last four digits. */
export function cardMatches(card: CardFields, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const network = displayNetwork(card);
  return [card.title, network, networkWord(network), card.secondaryValue, digitsOf(card.primaryValue).slice(-4)]
    .some((value) => String(value ?? "").toLowerCase().includes(needle));
}
