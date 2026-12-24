/** Text for copying a one-time code in its last moments (lib/totp.ts `codeToCopy`). */
export const copyCodeText = {
  nextCopied: "Next code copied. The current one was about to expire.",
  nextCopiedFor: (title: string) => `Next ${title} code copied. The current one was about to expire.`
} as const;
