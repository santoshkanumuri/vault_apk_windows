// "On your devices" under an item (rule `item-devices-v1`, the same as Android `ItemDevicesRules`; shared
// vectors `src-tauri/fixtures/item-devices-v1.json`). Display only: it reads what sync already stores
// (src-tauri/src/item_devices.rs) and sends nothing.
//
// The item's current state is explained by one held change whose record version EQUALS it, its witness
// (the change history cleanup and enrollment checkpoints always keep). Another active device has that
// change when its verified progress shows it applied the witness's author up to the witness's sequence.
// A device that never reported is "not checked yet", and when no held change explains the state the line
// says nothing, so it never claims what it can't know. Removed devices aren't counted; the watch isn't a
// sync member.
import { onYourDevicesText as text } from "../text/on-your-devices.ts";

type Counters = Record<string, number>;

/** What `item_devices` returns: the same shape as a vector case's input. */
export type ItemDeviceFacts = {
  localId: string;
  members: { deviceId: string; name: string; active: boolean }[];
  state: Counters | null;
  changes: { deviceId: string; sequence: number; delete: boolean; version: Counters; at: number }[];
  /** Per active peer that reported verified progress: the head it applied of each author. */
  applied: Record<string, Counters>;
};

export type Has = "yes" | "notYet" | "notChecked";

export type ItemDevices = {
  changedHere: boolean;
  /** The author's name when it isn't this device; null when the author is no member this device knows. */
  changedBy: string | null;
  at: number;
  /** The other active devices that matter, sorted by name ignoring case, then device ID (the author is left out: it has its own change). */
  devices: { deviceId: string; name: string; has: Has }[];
  has: string[];
  missing: string[];
  notChecked: string[];
  /** Every active device has it (true too when the author and this device are the only ones). */
  all: boolean;
  /** Info tone: a device has reported and doesn't have it yet. */
  waiting: boolean;
};

function sameVersion(left: Counters, right: Counters): boolean {
  return [...Object.keys(left), ...Object.keys(right)].every((key) => (left[key] ?? 0) === (right[key] ?? 0));
}

/** Names in order ignoring case, as Kotlin's `compareTo(ignoreCase = true)` orders them. */
function caseless(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a < b ? -1 : a > b ? 1 : 0;
}

const encoder = new TextEncoder();
function utf8Compare(left: string, right: string): number {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

/** The held upsert whose version equals `state`, the largest device ID (UTF-8 order) and then sequence on a tie. */
export function witness(state: Counters | null, changes: ItemDeviceFacts["changes"]): { deviceId: string; sequence: number; at: number } | null {
  if (!state) return null;
  let best: ItemDeviceFacts["changes"][number] | null = null;
  for (const change of changes) {
    if (change.delete || !sameVersion(change.version, state)) continue;
    if (!best || utf8Compare(change.deviceId, best.deviceId) > 0 || (change.deviceId === best.deviceId && change.sequence > best.sequence)) best = change;
  }
  return best ? { deviceId: best.deviceId, sequence: best.sequence, at: best.at } : null;
}

/** The line's facts, or null when there's nothing honest to say: no other active device, or no held change explains the state. */
export function itemDevices(facts: ItemDeviceFacts): ItemDevices | null {
  const active = facts.members.filter((member) => member.active && member.deviceId !== facts.localId);
  if (active.length === 0) return null;
  const found = witness(facts.state, facts.changes);
  if (!found) return null;
  const author = facts.members.find((member) => member.deviceId === found.deviceId);
  const devices = active.filter((member) => member.deviceId !== found.deviceId).map((member) => {
    const progress = facts.applied[member.deviceId];
    const has: Has = !progress ? "notChecked" : (progress[found.deviceId] ?? 0) >= found.sequence ? "yes" : "notYet";
    return { deviceId: member.deviceId, name: member.name, has };
  // Two devices with the same name keep one order on both apps.
  }).sort((left, right) => caseless(left.name, right.name) || utf8Compare(left.deviceId, right.deviceId));
  const named = (kind: Has) => devices.filter((device) => device.has === kind).map((device) => device.name);
  const here = found.deviceId === facts.localId;
  return {
    changedHere: here,
    changedBy: here ? null : author?.name ?? null,
    at: found.at,
    devices,
    has: named("yes"),
    missing: named("notYet"),
    notChecked: named("notChecked"),
    all: devices.every((device) => device.has === "yes"),
    waiting: devices.some((device) => device.has === "notYet"),
  };
}

/** One name, two joined with "and", or a count from three. */
function names(list: string[]): string {
  return list.length === 1 ? list[0] : list.length === 2 ? text.two(list[0], list[1]) : text.devices(list.length);
}

/**
 * The device part of the line: "on all your devices" when every active device has it and there are none or
 * at least three to name; otherwise who has it, who hasn't yet and who wasn't checked, in that order.
 */
export function devicesClause(result: ItemDevices): string {
  if (result.all && (result.devices.length === 0 || result.devices.length >= 3)) return text.allDevices;
  const parts: string[] = [];
  if (result.has.length) parts.push(text.on(names(result.has)));
  if (result.missing.length) parts.push(text.notYet(names(result.missing), result.missing.length));
  if (result.notChecked.length) parts.push(text.notChecked(names(result.notChecked)));
  return parts.join(" · ");
}

/** "4 min ago", "3 h ago", or "on 20 Dec" (with the year when it isn't this year), to read inside the line. */
export function changedWhen(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return text.justNow;
  if (seconds < 3600) return text.minutesAgo(Math.floor(seconds / 60));
  if (seconds < 86_400) return text.hoursAgo(Math.floor(seconds / 3600));
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return text.onDate(new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" }));
}

/** The whole line: "Changed here 4 min ago · on Laptop and Tablet". */
export function itemDevicesLine(result: ItemDevices, now: number): string {
  const when = changedWhen(result.at, now);
  const changed = result.changedHere ? text.changedHere(when) : result.changedBy ? text.changedOn(result.changedBy, when) : text.changedElsewhere(when);
  return `${changed} · ${devicesClause(result)}`;
}
