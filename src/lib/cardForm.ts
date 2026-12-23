// The add and edit card form: its draft, what stops Save, what only asks for a second Save, the name a card gets
// when none is typed, and what Save writes. Plain logic, tested in cardForm.test.mjs. The saved fields are the
// same ones the old forms wrote, so stored items and sync stay as they were.
import type { EntryDraft, EntrySave, VaultEntry, VaultGroup } from "./api";
import { defaultCardColor } from "./cardColors.ts";
import { detectNetwork, digitsOf, expiryEnd, formatExpiry, luhnValid, networkWord, parseExpiry } from "./cardRules.ts";
import { idsToSave } from "./groups.ts";

/** Fewer digits than this is not a card number. Card numbers have 12 to 19 digits. */
export const MIN_DIGITS = 12;

type Kind = EntryDraft["cardKind"];

/** What the user can change. Compared with `start` for "has anything been typed". */
export type CardFields = {
  title: string; number: string; kind: Kind; typedNetwork: string | null; holder: string; expiry: string; code: string;
  color: number; notes: string; tags: string; groupIds: string[]; favorite: boolean;
};

/** The form's state. The page or panel keeps it, so it survives a layout switch. */
export type CardDraft = CardFields & {
  /** Set when editing a saved card. */
  id?: string;
  /** Editing a card whose security code is saved. The list never carries the code itself. */
  hasSavedCode: boolean;
  /** Editing: the user typed, cleared or showed the code, so Save replaces the saved one. */
  codeChanged: boolean;
  /** Editing: the saved code was shown into the field, so clearing it removes it. */
  codeShown: boolean;
  /** The Network field is open even though the number shows the network. */
  changingNetwork: boolean;
  moreColors: boolean;
  /** "More details" (notes, tags, groups, favorite) is open. */
  moreOpen: boolean;
  /** Save was selected once: missing fields are named from then on. */
  attempted: boolean;
  /** The warnings the user saw and saved past, as a key. */
  acked: string | null;
  start: CardFields;
};

/** What "The number changed" carries over from an old card into a new one. */
export type CardPrefill = Partial<Pick<EntryDraft, "title" | "secondaryValue" | "cardKind" | "color" | "groupIds" | "notes" | "tags">>;

const formState = { hasSavedCode: false, codeChanged: false, codeShown: false, changingNetwork: false, moreColors: false, attempted: false, acked: null };

export function newCardDraft(prefill: CardPrefill | null, otherColors: number[]): CardDraft {
  const start: CardFields = {
    title: prefill?.title ?? "", number: "", kind: prefill?.cardKind ?? "CREDIT", typedNetwork: null, holder: prefill?.secondaryValue ?? "",
    expiry: "", code: "", color: prefill?.color ?? defaultCardColor(otherColors), notes: prefill?.notes ?? "", tags: prefill?.tags ?? "",
    groupIds: [...(prefill?.groupIds ?? [])], favorite: false,
  };
  return { ...start, groupIds: [...start.groupIds], ...formState, moreOpen: false, start };
}

/** A saved card, ready to edit. A saved network that the number shows anyway follows the number. */
export function editCardDraft(entry: VaultEntry, otherColors: number[]): CardDraft {
  const number = digitsOf(entry.primaryValue);
  const saved = entry.network.trim();
  const start: CardFields = {
    title: entry.title, number, kind: entry.cardKind, typedNetwork: saved && saved !== detectNetwork(number) ? saved : null,
    holder: entry.secondaryValue, expiry: formatExpiry(entry.tertiaryValue), code: "", color: entry.color ?? defaultCardColor(otherColors),
    notes: entry.notes, tags: entry.tags, groupIds: [...(entry.groupIds ?? [])], favorite: entry.favorite,
  };
  return {
    ...start, groupIds: [...start.groupIds], ...formState, id: entry.id, hasSavedCode: entry.hasSecurityCode === true,
    moreOpen: Boolean(entry.notes.trim() || entry.tags.trim() || start.groupIds.length), start,
  };
}

export function isCardDirty(draft: CardDraft): boolean {
  const { start } = draft;
  return draft.title !== start.title || draft.number !== start.number || draft.kind !== start.kind || draft.typedNetwork !== start.typedNetwork
    || draft.holder !== start.holder || draft.expiry !== start.expiry || draft.code !== start.code || draft.codeChanged || draft.color !== start.color
    || draft.notes !== start.notes || draft.tags !== start.tags || draft.groupIds.join() !== start.groupIds.join() || draft.favorite !== start.favorite;
}

/**
 * A typed security code: digits only, at most 4. While editing, an empty field keeps the saved code unless the
 * saved code was shown first, so clearing a shown code removes it.
 */
export function typeCode(draft: Pick<CardDraft, "id" | "codeShown">, value: string): Pick<CardDraft, "code" | "codeChanged"> {
  const code = value.replace(/\D/g, "").slice(0, 4);
  return { code, codeChanged: draft.id !== undefined && (draft.codeShown || code !== "") };
}

/** The network the card is saved with: the one typed, or the one the number shows. */
export const draftNetwork = (draft: Pick<CardFields, "typedNetwork" | "number">) => draft.typedNetwork ?? detectNetwork(draft.number);

export type NumberProblem = "empty" | "short";
export type ExpiryProblem = "month" | "format";
export type CardWarning = "number" | "expiry";

export type FormChecks = {
  /** These stop Save. */
  number: NumberProblem | null;
  expiry: ExpiryProblem | null;
  /** Named once; a second Save keeps the card as typed. */
  warnings: CardWarning[];
};

/** The month the typed expiry names, once two digits are in, or null. */
function typedMonth(expiry: string): number | null {
  const value = expiry.trim();
  const head = value.includes("/") ? value.slice(0, value.indexOf("/")) : value.slice(0, 2);
  return /^\d{2}$/.test(head) ? Number(head) : null;
}

/**
 * Checks the number and the expiry. A saved card's number or expiry that the user didn't touch is never named,
 * so an older card with a short number can still be renamed.
 */
export function checkCard(draft: Pick<CardDraft, "number" | "expiry" | "attempted" | "id" | "start">, now: number): FormChecks {
  const digits = digitsOf(draft.number);
  const parsed = parseExpiry(draft.expiry);
  const month = typedMonth(draft.expiry);
  const numberKept = draft.id !== undefined && draft.number === draft.start.number;
  const expiryKept = draft.id !== undefined && draft.expiry === draft.start.expiry;
  const number: NumberProblem | null = !draft.attempted || numberKept ? null : digits.length === 0 ? "empty" : digits.length < MIN_DIGITS ? "short" : null;
  const expiry: ExpiryProblem | null = expiryKept ? null : month !== null && (month < 1 || month > 12) ? "month"
    : draft.attempted && draft.expiry.trim() !== "" && !parsed?.valid ? "format" : null;
  const warnings: CardWarning[] = [];
  if (!numberKept && digits.length >= MIN_DIGITS && !luhnValid(digits)) warnings.push("number");
  if (!expiryKept && parsed?.valid && expiryEnd(parsed) < now) warnings.push("expiry");
  return { number, expiry, warnings };
}

/** True when the checks stop Save. */
export const hasProblems = (checks: FormChecks) => checks.number !== null || checks.expiry !== null;

/**
 * The name a card gets when Card name is left empty: the network's short word and the last four digits, as
 * "Visa ending 4242", or "Card ending 4242" without a network. Null before four digits are in.
 */
export function suggestedName(network: string, number: string, words: { withNetwork: (network: string, last4: string) => string; plain: (last4: string) => string }): string | null {
  const digits = digitsOf(number);
  if (digits.length < 4) return null;
  const word = networkWord(network);
  return word ? words.withNetwork(word, digits.slice(-4)) : words.plain(digits.slice(-4));
}

/**
 * The Network field shows when the user chose to change it, typed a network, or the number is long enough to
 * show one and didn't. Otherwise a one-line summary of the detected network stands in for it.
 */
export function networkFieldOpen(draft: Pick<CardDraft, "changingNetwork" | "typedNetwork" | "number">): boolean {
  if (draft.changingNetwork || draft.typedNetwork !== null) return true;
  const digits = digitsOf(draft.number);
  return digits.length >= 6 && detectNetwork(digits) === "";
}

/**
 * What Save writes. A new card from the draft alone; an edit keeps everything else on the saved entry, and keeps
 * the saved number and expiry exactly as stored when the user didn't change them. The security code goes only
 * when typed: an edit sends it with `securityCodeChanged`, and an empty code with no flag keeps the saved one.
 * `groups` are all of the vault's (idsToSave).
 */
export function cardToSave(draft: CardDraft, base: EntryDraft, title: string, groups: readonly VaultGroup[]): EntrySave {
  const editing = draft.id !== undefined;
  const save: EntrySave = {
    ...base, title, cardKind: draft.kind, secondaryValue: draft.holder, network: draftNetwork(draft).trim(), color: draft.color,
    notes: draft.notes, tags: draft.tags, favorite: draft.favorite,
    groupIds: idsToSave({ start: draft.start.groupIds, draft: draft.groupIds, latest: editing ? base.groupIds : undefined, groups, type: "CARD" }),
    primaryValue: editing && draft.number === draft.start.number ? base.primaryValue : draft.number,
    tertiaryValue: editing && draft.expiry === draft.start.expiry ? base.tertiaryValue : draft.expiry,
    fourthValue: editing ? (draft.codeChanged ? draft.code : "") : draft.code,
  };
  delete save.securityCodeChanged;
  if (editing ? draft.codeChanged : draft.code !== "") save.securityCodeChanged = true;
  return save;
}
