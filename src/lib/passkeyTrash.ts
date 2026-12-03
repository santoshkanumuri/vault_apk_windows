// Passkeys in Recently deleted (src-tauri/src/passkey_trash.rs): which rows are kept passkeys and
// how a row reads. Kept apart from the page so the rules can be tested without a browser.

import { relativeTime } from "./format.ts";
import { codeText } from "../strings.ts";
import { passkeyTrashText as text } from "../text/passkey-trash.ts";

/** `kind` of a kept passkey in Recently deleted. Its `itemId` is the credential ID, its `title` the site. */
export const PASSKEY_KIND = "passkey";

type Row = { kind: string; itemId: string };
type KeptPasskey = { account?: string; deletedElsewhere: boolean };

export function isKeptPasskey(item: { kind: string }): boolean {
  return item.kind === PASSKEY_KIND;
}

/** The copy Recently deleted keeps of passkey `credentialId`. There is at most one per passkey. */
export function keptCopyOf<T extends Row>(items: readonly T[], credentialId: string): T | undefined {
  return items.find((item) => item.kind === PASSKEY_KIND && item.itemId === credentialId);
}

/** The start of a row's second line, before when it was deleted: "Passkey · Alice · deleted ". */
export function keptPasskeyMeta(item: KeptPasskey): string {
  const deleted = item.deletedElsewhere ? text.deletedElsewhere : text.deleted;
  return [text.passkey, item.account, `${deleted} `].filter(Boolean).join(" · ");
}

/** When it was deleted, in the row's lower case: "just now", "2 days ago", "yesterday". */
export function deletedWhen(deletedAt: number, now: number): string {
  return relativeTime(deletedAt, now).replace(/^Just/, "just").replace(/^Yesterday/, "yesterday");
}

/** How long Recently deleted still keeps it, in whole days rounded up, as for other items. */
export function daysLeftText(expiresAt: number, now: number): string {
  const days = Math.max(0, Math.ceil((expiresAt - now) / 86_400_000));
  return days <= 1 ? codeText.deletedForGoodTomorrow : codeText.daysLeft(days);
}
