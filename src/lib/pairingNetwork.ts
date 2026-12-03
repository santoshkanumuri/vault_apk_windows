// When the pairing card suggests the phone's hotspot (SYNC-6a): only after a join that failed because
// the phone never answered, which the backend tells apart from every other failure
// (`EnrollmentError::phone_unreachable` in enrollment.rs). Kept apart from the page so the rule can be
// tested without a browser.
import type { PairingStatus } from "./api";

export function suggestsHotspot(status: PairingStatus | null | undefined): boolean {
  return status?.stage === "failed" && status.phoneUnreachable === true;
}
