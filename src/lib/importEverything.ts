// What a password or code import keeps besides logins (password_import.rs, authenticator_import.rs):
// the review's counts and the wording of skipped accounts, kept here so it can be tested without the UI.
import { importEverythingText as text } from "../text/import-everything.ts";
import type { SkippedAccount, SkipReason } from "./authenticatorImport.ts";

export type NotImported = {
  notes: number; identities: number; other: number; withoutPassword: number; passkeys: number; cardsWithoutNumber: number;
};
export type CardStatus = "new" | "alreadySaved";
export type CardReviewItem = { row: number; title: string; label: string; status: CardStatus };

/** The review fields beside the logins. Older builds' reviews lack them, so each may be missing. */
export type ReviewExtras = {
  codes?: number; codesForSavedLogins?: number; codesOnTheirOwn?: number; codesInNotes?: number;
  folders?: number; favorites?: number; linkedWebsites?: number;
  cards?: CardReviewItem[]; newCards?: number; cardsAlreadySaved?: number; notImported?: NotImported;
};


/** "Also imported: 23 2FA codes, 4 folders as tags, 12 cards." or "" when there is nothing else. */
export function extrasLine(review: ReviewExtras): string {
  const parts = [
    review.codes ? text.codes(review.codes) : "",
    review.folders ? text.folders(review.folders) : "",
    review.newCards ? text.cards(review.newCards) : "",
    review.favorites ? text.favorites(review.favorites) : "",
    review.linkedWebsites ? text.linkedWebsites(review.linkedWebsites) : "",
  ].filter(Boolean);
  return parts.length ? text.alsoImported(parts) : "";
}

/** The notes under the counts: codes for saved logins, codes on their own, codes kept in notes. */
export function codeNotes(review: ReviewExtras): string[] {
  return [
    review.codesForSavedLogins ? text.codesForSavedLogins(review.codesForSavedLogins) : "",
    review.codesOnTheirOwn ? text.codesOnTheirOwn(review.codesOnTheirOwn) : "",
    review.codesInNotes ? text.codesInNotes(review.codesInNotes) : "",
  ].filter(Boolean);
}

/** "Not imported: 3 notes, 1 passkey." or "" when everything is imported. */
export function notImportedLine(counts: NotImported | undefined): string {
  if (!counts) return "";
  const parts = [
    counts.notes ? text.notes(counts.notes) : "",
    counts.identities ? text.identities(counts.identities) : "",
    counts.passkeys ? text.passkeys(counts.passkeys) : "",
    counts.withoutPassword ? text.withoutPassword(counts.withoutPassword) : "",
    counts.cardsWithoutNumber ? text.cardsWithoutNumber(counts.cardsWithoutNumber) : "",
    counts.other ? text.otherItems(counts.other) : "",
  ].filter(Boolean);
  return parts.length ? text.notImported(parts) : "";
}

/** A login's marks in the review: its code, and the further websites it will fill on. */
export function loginMarks(item: { code?: boolean; websites?: string[] }): string[] {
  return [item.code ? text.codeMark : "", item.websites?.length ? text.alsoFillsOn(item.websites) : ""].filter(Boolean);
}

/** New cards the user unticked, for the import's choices. */
export function skippedCards(cards: readonly CardReviewItem[] | undefined, unticked: ReadonlySet<number>): number[] {
  return (cards ?? []).filter((card) => card.status === "new" && unticked.has(card.row)).map((card) => card.row);
}

/** What the password import added besides logins, for the message after it; "" when nothing. */
export function extrasResult(summary: { codes?: number; cards?: number; codesSkipped?: number }): string {
  const added = (summary.codes ?? 0) + (summary.cards ?? 0) > 0 ? text.resultExtras(summary.codes ?? 0, summary.cards ?? 0) : "";
  return [added, summary.codesSkipped ? text.resultCodesSkipped(summary.codesSkipped) : ""].filter(Boolean).join(" ");
}

const reasons: Record<SkipReason, string> = {
  hotp: text.skippedHotp, steam: text.skippedSteam, otherType: text.skippedOtherType, notALink: text.skippedNotALink,
  setupKey: text.skippedSetupKey, settings: text.skippedSettings, name: text.skippedName, unreadable: text.skippedUnreadable,
};

/** "Bank: me · HOTP isn't supported" */
export function skippedLabel(item: SkippedAccount): string {
  return `${item.label} · ${reasons[item.reason] ?? text.skippedUnreadable}`;
}

/** The message after a code import, with the accounts that couldn't be imported; a skip makes it a warning. */
export function withSkipped(result: { message: string; tone: "success" | "info" | "warning" }, skipped: number | undefined) {
  if (!skipped) return result;
  return { message: `${result.message} ${text.resultSkipped(skipped)}`, tone: "warning" as const };
}
