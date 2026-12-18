/**
 * Devices & sync: removed devices fold into one closed row under the active list. Kept out of
 * src/strings.ts to keep merges simple.
 */
export const deviceCleanupText = {
  removedDevices: (count: number) => `Removed devices (${count})`,
};
