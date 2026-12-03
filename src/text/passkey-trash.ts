// On-screen text about deleted passkeys and Recently deleted. Kept out of src/strings.ts to keep merges simple.

/**
 * A deleted passkey stays in Recently deleted on this PC for 30 days, like other items
 * (TRASH_DAYS in lib/trash.ts; the Android app keeps them as long). Restore brings back the same
 * passkey, so it signs in to its site again, and it syncs back to the other devices.
 */
export const passkeyTrashText = {
  /** The kind in a Recently deleted row, and in "Passkey restored". */
  passkey: "Passkey",
  /** Codes page: the delete confirmation. */
  deleteMessage: (site: string, account: string) =>
    `You won't be able to sign in to ${site}${account ? ` as ${account}` : ""} with it unless you restore it. It will be removed from this PC and from paired devices on the next sync. This PC keeps a copy in Recently deleted for 30 days.`,
  passkeyDeleted: "Passkey deleted",
  undo: "Undo",
  restored: "Passkey restored",
  restoreFailed: "Couldn't restore the passkey. Open Recently deleted.",
  noCopy: "The deleted passkey is no longer in Recently deleted.",
  /** Recently deleted: a kept passkey's row reads "Passkey · Alice · deleted 2 days ago · 28 days left". */
  deleted: "deleted",
  deletedElsewhere: "deleted on another device",
  lastDay: "Deleted for good tomorrow",
  daysLeft: (days: number) => `${days} days left`,
  restoreLabel: (site: string) => `Restore the passkey for ${site}`,
  forgetLabel: (site: string) => `Delete the passkey for ${site} for good`,
  forgetTitle: (site: string) => `Delete the passkey for ${site} for good?`,
  forgetMessage: (site: string, account: string) =>
    `This PC forgets its copy, so you can't restore it. If ${site} has no other way for you to sign in${account ? ` as ${account}` : ""}, you could lose access to that account. You can't undo this.`,
  forgetConfirm: "Delete for good",
  forgetFailed: "Couldn't delete this passkey.",
  /** Under the Recently deleted list (it used to say that passkeys are not kept). */
  footnote: "Kept on this PC only. Photos are not kept; logins keep their previous passwords, and passkeys come back as they were.",
} as const;
