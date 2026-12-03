/**
 * Update reminders: what the screen after unlock, the Settings card and the Check for updates
 * page show. The Microsoft Store build asks the Store (store_update.rs); the installer build
 * reuses its opt-in GitHub check (update_check.rs). The backends compare the versions.
 */
import type { UpdateCheckStatus } from "./updateCheck";

export type UpdateSource = "store" | "github";

/** store_update::Status */
export type StoreUpdateStatus = {
  /** The automatic check, once a day while Nuvori runs. On unless turned off. */
  auto: boolean;
  /** Unix ms of the Store's last answer for this copy; 0 = not checked yet. */
  checkedAt: number;
  current: string;
  /** The Store has an update for this copy. */
  available: boolean;
  /** Its version, when the Store named one. */
  version: string | null;
  /** Skipped on the Settings card. */
  skipped: boolean;
};

/** What the screen after unlock shows. `version` is null when the Store didn't name it. */
export type UpdateReminder = { source: UpdateSource; version: string | null; current: string };

/** The Settings card: an update is waiting and the user didn't skip it. */
export type UpdateCard = { source: UpdateSource; version: string | null; current: string };

export function storeCard(status: StoreUpdateStatus | null): UpdateCard | null {
  if (!status?.available || status.skipped) return null;
  return { source: "store", version: status.version, current: status.current };
}

/** Installer build: the newer version from the GitHub check, unless that version was skipped. */
export function githubCard(status: UpdateCheckStatus | null, skipped: string): UpdateCard | null {
  if (!status?.newer || status.newer === skipped) return null;
  return { source: "github", version: status.newer, current: status.current };
}

/** Installer build: the version the GitHub check told about once, unless it was skipped. */
export function githubReminder(version: string | null, current: string, skipped: string): UpdateReminder | null {
  if (!version || version === skipped) return null;
  return { source: "github", version, current };
}

export type LatestLine =
  | { kind: "waiting"; version: string | null }
  | { kind: "latest" }
  | { kind: "never" };

/** The "Latest version" row on the Check for updates page (Store build). */
export function latestLine(status: StoreUpdateStatus): LatestLine {
  if (status.available) return { kind: "waiting", version: status.version };
  if (status.checkedAt > 0) return { kind: "latest" };
  return { kind: "never" };
}

/** Reads a skipped version kept by the installer build's card. Anything odd counts as none. */
export function parseSkipped(value: string | null): string {
  return value && /^\d{1,9}(\.\d{1,9}){0,3}$/.test(value) ? value : "";
}
