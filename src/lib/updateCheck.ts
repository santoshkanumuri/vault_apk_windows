/** "Check for updates" (update_check.rs). The backend compares the versions; this picks the line Settings shows. */
export type UpdateCheckStatus = {
  daily: boolean;
  /** Unix ms of GitHub's last answer; 0 = never. */
  checkedAt: number;
  /** The newer version GitHub named, or null when this copy is the newest or it never checked. */
  newer: string | null;
  current: string;
};

export type UpdateLine =
  | { kind: "error"; message: string }
  | { kind: "available"; version: string; current: string }
  | { kind: "upToDate"; version: string; checkedAt: number }
  | { kind: "never" };

/** A failed check shows its error until the next check; otherwise the last answer. */
export function updateLine(status: UpdateCheckStatus, error = ""): UpdateLine {
  if (error) return { kind: "error", message: error };
  if (status.newer) return { kind: "available", version: status.newer, current: status.current };
  if (status.checkedAt > 0) return { kind: "upToDate", version: status.current, checkedAt: status.checkedAt };
  return { kind: "never" };
}
