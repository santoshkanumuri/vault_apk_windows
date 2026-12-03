// Import authenticator codes (authenticator_import.rs), with Android's checks and wording. The
// dialog keeps what it has read and sends all of it each time, so the review and the import match.

import { plural } from "./format.ts";
import { codeText, passwordImportText } from "../strings.ts";

/** One QR page or file the dialog read. Setup keys stay in these until the dialog closes. */
export type AuthenticatorSource =
  | { kind: "qr"; text: string }
  | { kind: "text"; text: string }
  | { kind: "oneAuth"; text: string; password: string };

export type AuthenticatorStatus = "new" | "alreadySaved" | "conflict";
/** Why an account wasn't imported (authenticator_import.rs `SkipReason`). */
export type SkipReason = "hotp" | "steam" | "otherType" | "notALink" | "setupKey" | "settings" | "name" | "unreadable";
/** An account that wasn't imported: its name, never its setup key, and why. */
export type SkippedAccount = { label: string; reason: SkipReason };

export type AuthenticatorReview = {
  pages: number;
  expected: number;
  items: Array<{ issuer: string; account: string; status: AuthenticatorStatus }>;
  new: number;
  alreadySaved: number;
  conflicts: number;
  /** Accounts that can't be imported, each with its reason (missing in older builds). */
  skipped?: SkippedAccount[];
};

export type AuthenticatorSummary = { added: number; alreadySaved: number; conflicts: number; skipped?: number };

/** Android reads export files up to 1 MiB. */
export const MAX_EXPORT_BYTES = 1_048_576;

/** Android `isEncryptedOneAuthExport`: a Zoho OneAuth export asks for its password first. */
export function isOneAuthExport(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) && (value as { format?: unknown }).format === "oneauth_04";
  } catch {
    return false;
  }
}

/** Android's heading: a file or a single QR is one complete batch, so it never says "1 of 1". */
export function reviewHeading(review: AuthenticatorReview): string {
  return review.expected === 1 ? codeText.accountsToImport : codeText.ofQrPagesScanned(review.pages, review.expected);
}

export function reviewLabel(item: AuthenticatorReview["items"][number]): string {
  const status = item.status === "new" ? "New" : item.status === "alreadySaved" ? passwordImportText.filterAlreadySaved : codeText.differentSetupKeySkipped;
  return `${item.issuer.trim() || item.account} · ${item.account} · ${status}`;
}

/** Android `importAuthenticatorAccounts`' message, and the toast tone it picks. */
export function importResult(summary: AuthenticatorSummary): { message: string; tone: "success" | "info" | "warning" } {
  const message = `Imported ${plural(summary.added, "authenticator account")}. ${summary.alreadySaved} already saved. ${plural(summary.conflicts, "conflict")} skipped.`;
  const tone = summary.conflicts > 0 ? "warning" : summary.added === 0 ? "info" : "success";
  return { message, tone };
}

/** A QR the camera or an image gave again adds nothing: the same page is already in the batch. */
export function alreadyRead(sources: readonly AuthenticatorSource[], source: AuthenticatorSource): boolean {
  return sources.some((known) => known.kind === source.kind && known.text === source.text);
}
