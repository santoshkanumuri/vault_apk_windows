// On-screen text about deleted passkeys in Recently deleted (passkey_trash.rs). Words that other
// items already use (days left, Undo, "Passkey deleted", "Delete for good") come from codeText in
// src/strings.ts.

/**
 * A deleted passkey stays in Recently deleted on this PC for 30 days, like other items
 * (TRASH_DAYS in lib/trash.ts; the Android app keeps them as long). Restore brings back the same
 * passkey, so it signs in to its site again, and it syncs back to the other devices.
 */
export const passkeyTrashText = {
  /** The kind in a Recently deleted row, and in "Passkey restored". */
  passkey: "Passkey",
  /** Passkeys page: the delete confirmation. */
  deleteMessage: (site: string, account: string) =>
    `You won't be able to sign in to ${site}${account ? ` as ${account}` : ""} with it unless you restore it. It will be removed from this PC and from paired devices on the next sync. This PC keeps a copy in Recently deleted for 30 days.`,
  restoreFailed: "Couldn't restore the passkey. Open Recently deleted.",
  noCopy: "The deleted passkey is no longer in Recently deleted.",
  /** Recently deleted: a kept passkey's row reads "Passkey · Alice · deleted 2 days ago · 28 days left". */
  deleted: "deleted",
  deletedElsewhere: "deleted on another device",
  restoreLabel: (site: string) => `Restore the passkey for ${site}`,
  forgetLabel: (site: string) => `Delete the passkey for ${site} for good`,
  forgetTitle: (site: string) => `Delete the passkey for ${site} for good?`,
  forgetMessage: (site: string, account: string) =>
    `This PC forgets its copy, so you can't restore it. If ${site} has no other way for you to sign in${account ? ` as ${account}` : ""}, you could lose access to that account. You can't undo this.`,
  forgetFailed: "Couldn't delete this passkey.",
  /** Recently deleted when it is empty. */
  emptyBody: (days: number) => `Deleted passwords, cards, codes, notes and passkeys stay here for ${days} days.`,
  /** Added to "Empty Recently deleted?" when passkeys are among the items. */
  emptyWarning: "That includes passkeys: if their sites have no other way for you to sign in, you could lose access to those accounts.",
  /** Under the Recently deleted list, in place of strings.keptOnThisPcOnlyPhotos, which said passkeys are not kept. */
  footnote: "Kept on this PC only. Photos are not kept; logins keep their previous passwords, and passkeys come back as they were.",
} as const;
