// What the add and edit form for logins, codes, questions and profiles checks, and what name it saves when the
// name is left empty. Kept apart from the page so it can be tested on its own. Nothing here changes what is stored:
// the form saves the same fields it always has.

import type { EntryDraft, EntryType } from "./api";
import type { Profile } from "./entries";
import { hostFromUrl } from "./format.ts";
import { needsName } from "./lock.ts";
import { setupKeyProblem } from "./setupKey.ts";

type Named = Pick<EntryDraft, "type" | "title" | "tertiaryValue" | "primaryValue">;

/** What a field is missing, or null when it's fine. The page turns each into words. */
export type ItemProblem = "name" | "nameOrSite" | "password" | "setupKey" | "setupKeyIncomplete" | "digits" | "period" | "question" | "answer" | "profileEmpty";
export type ItemProblems = Partial<Record<"title" | "primaryValue" | "secondaryValue" | "totpDigits" | "totpPeriod", ItemProblem>>;

/** The name a login gets from its website when the name is left empty: the site's host, without "www.". */
export function siteName(website: string): string {
  return hostFromUrl(website).toLowerCase();
}

/**
 * The name to save: what was typed, or for a login its site, or for a question the question itself. `saved`: the item as
 * it was when the form opened.
 */
export function nameToSave(draft: Named, saved?: Named): string {
  const typed = draft.title.trim();
  // A question that was named after itself goes by its new words; the old ones would stay in every list, also once it is locked.
  const follows = draft.type === "QUESTION" && saved !== undefined && typed === saved.title.trim() && needsName(saved) && draft.primaryValue.trim() !== saved.primaryValue.trim();
  if (typed && !follows) return typed;
  if (draft.type === "PASSWORD") return siteName(draft.tertiaryValue);
  if (draft.type === "QUESTION") return draft.primaryValue.trim().slice(0, 120).trimEnd();
  return "";
}

/**
 * The fields that stop a save, by the field they belong to. `savedKey` is the setup key the code already has: left
 * unchanged, it isn't checked again, so an older code with an unusual key can still be edited.
 */
export function checkItem(draft: EntryDraft, savedKey?: string): ItemProblems {
  const found: ItemProblems = {};
  const type: EntryType = draft.type;
  if (!nameToSave(draft)) found.title = type === "PASSWORD" ? "nameOrSite" : "name";
  if (type === "PASSWORD" && !draft.secondaryValue) found.secondaryValue = "password";
  if (type === "AUTHENTICATOR") {
    const keyProblem = savedKey && draft.secondaryValue === savedKey ? null : setupKeyProblem(draft.secondaryValue);
    if (keyProblem) found.secondaryValue = keyProblem === "incomplete" ? "setupKeyIncomplete" : "setupKey";
    if (!(draft.totpDigits >= 6 && draft.totpDigits <= 8)) found.totpDigits = "digits";
    if (!(draft.totpPeriod >= 1 && draft.totpPeriod <= 300)) found.totpPeriod = "period";
  }
  if (type === "QUESTION") {
    if (!draft.primaryValue.trim()) found.primaryValue = "question";
    if (!draft.secondaryValue) found.secondaryValue = "answer";
  }
  if (type === "AUTOFILL" && !profileHasDetail(draft.primaryValue)) found.primaryValue = "profileEmpty";
  return found;
}

/** True when a saved profile (JSON of its fields) has at least one field filled in. */
export function profileHasDetail(json: string): boolean {
  try {
    const parsed: unknown = JSON.parse(json);
    return Boolean(parsed && typeof parsed === "object" && Object.values(parsed).some((value) => typeof value === "string" && value.trim()));
  } catch {
    return false;
  }
}

/** True when a code uses settings other than the usual ones (SHA1, 6 digits, 30 seconds), so its settings start open. */
export function unusualCodeSettings(draft: Pick<EntryDraft, "totpAlgorithm" | "totpDigits" | "totpPeriod">): boolean {
  return draft.totpAlgorithm !== "SHA1" || draft.totpDigits !== 6 || draft.totpPeriod !== 30;
}

/** True when an item already has something under More details, so an edit starts with it open. */
export function hasMoreDetails(draft: Pick<EntryDraft, "type" | "notes" | "tags" | "groupIds" | "favorite" | "autofillOrigins">): boolean {
  return Boolean(draft.notes.trim() || draft.tags.trim() || draft.groupIds.length || draft.favorite || (draft.type === "PASSWORD" && (draft.autofillOrigins ?? "").trim()));
}

/** A profile's fields in the two groups the form shows them in. */
export const contactKeys: ReadonlyArray<keyof Profile> = ["name", "email", "phone", "birthDate"];
export const addressKeys: ReadonlyArray<keyof Profile> = ["address1", "address2", "unit", "city", "state", "postalCode", "country"];
