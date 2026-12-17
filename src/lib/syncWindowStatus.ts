// What the Sync page says about sync windows: when phones next check in, how the last window this
// PC dialed in went, and a note when Windows doesn't set its clock automatically. Pure, so it is
// tested with `npm test`; the times are formatted by the caller's functions.
import type { MemberDevice, SyncWindowStatus } from "./api";
import { syncWindowText } from "../strings.ts";

/** The phones in this sync group other than this PC: sync windows are for them. */
export function pairedPhones(devices: MemberDevice[]): MemberDevice[] {
  return devices.filter((device) => device.platform === "android" && device.status === "active" && !device.isThisDevice);
}

/** The names of the phones a window reached, in the order reached; other devices are left out. */
export function reachedPhoneNames(reached: string[], devices: MemberDevice[]): string[] {
  const phones = pairedPhones(devices);
  return [...new Set(reached.flatMap((id) => {
    const name = phones.find((device) => device.deviceId === id)?.name.trim();
    return name ? [name] : [];
  }))];
}

/** True when two times fall on the same local calendar day. */
export function sameLocalDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export type SyncWindowLines = { next: string | null; last: string | null; clockWarning: string | null };

/**
 * The lines to show, or nulls. Only while this PC syncs automatically and is paired with a phone;
 * a last window from before today shows its date as well. `syncsWhileLocked`: "Keep syncing while
 * Nuvori is locked" is on, so the next check doesn't ask to keep Nuvori unlocked.
 */
export function syncWindowLines(status: SyncWindowStatus | null, devices: MemberDevice[], automatic: boolean, now: number,
  formatTime: (ms: number) => string, formatDayAndTime: (ms: number) => string, syncsWhileLocked = false): SyncWindowLines {
  if (!status || !automatic || pairedPhones(devices).length === 0) return { next: null, last: null, clockWarning: null };
  const next = status.nextPhoneWindowMs !== null && status.nextPhoneWindowMs > now
    ? syncWindowText.nextCheck(formatTime(status.nextPhoneWindowMs), syncsWhileLocked) : null;
  const window = status.lastWindow;
  const last = window && window.startMs <= now
    ? syncWindowText.lastCheck(sameLocalDay(window.startMs, now) ? formatTime(window.startMs) : formatDayAndTime(window.startMs),
      reachedPhoneNames(window.reached, devices))
    : null;
  return { next, last, clockWarning: status.automaticTimeOff ? syncWindowText.clockWarning : null };
}

/** "3:47 PM", or "15:47", as the user's locale writes times. */
export function localTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "Dec 16, 11:32 PM", as the user's locale writes them. */
export function localDayAndTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
