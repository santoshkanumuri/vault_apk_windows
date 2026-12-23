// The Devices list's hint under a managing phone not seen for a while (lib/deviceList.ts). When that
// phone is lost or reset, this PC's ways on are under Lost and its name, on the same page (SYNC-2).
export const lostManagerText = {
  staleManager: (days: number) =>
    `Not seen for ${days} days. Only this phone can add or remove devices, so keep it, or move the managing role to another phone. If it's lost or reset, choose Lost and its name below.`,
} as const;
