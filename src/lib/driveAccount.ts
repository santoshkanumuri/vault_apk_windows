// One Google account for Drive sync (spec drive-account phase 1): what the Google Drive card and the
// Devices & sync status card say about the group's account. Rust decides the state
// (src-tauri/src/drive_account.rs); this only picks the words, the same cases as Android.
import type { CloudStatus } from "./api";
import { driveAccountText as text } from "../text/drive-account.ts";

export type DriveAccountCard = {
  /** Not connected and the group syncs with an account: the card suggests it. */
  offer: { sub: string; point: string; connect: string; waiting: string } | null;
  /** Connected with another account than the group's. Shown instead of the sign-in banner. */
  differs: { title: string; body: string; action: string; hint: string } | null;
  /** Other devices use another account than the group's. */
  peers: { title: string; body: string } | null;
};

type Status = Pick<CloudStatus, "connected" | "account" | "driveAccount">;

export function driveAccountCard(status: Status): DriveAccountCard {
  const view = status.driveAccount;
  const expected = view?.expectedEmail ?? "";
  const group = view?.groupEmail ?? "";
  const differing = view?.differing ?? [];
  const offer = !status.connected && view?.state === "offer" && expected
    ? { sub: text.offerSub(expected), point: text.offerPoint(expected), connect: text.connectAccount(expected), waiting: text.waitingBody(expected) }
    : null;
  const differs = status.connected && view?.state === "differs" && group
    ? {
      title: text.differsTitle,
      body: text.differsBody(group),
      action: text.switchTo(expected || group),
      hint: view.managerName ? text.changeOnManager(status.account, view.managerName) : text.changeOnTheManager(status.account),
    }
    : null;
  const peers = !group || differing.length === 0 ? null
    : differing.length === 1
      ? { title: text.peerTitle(differing[0]), body: text.peerBody(group, differing[0]) }
      : { title: text.peersTitle(differing.length), body: text.peersBody(group) };
  return { offer, differs, peers };
}

/** The quiet line on the Devices & sync status card; "" when there is nothing to say. */
export function driveAccountNote(status: Status | null): string {
  const view = status?.driveAccount;
  if (!status?.connected || !view) return "";
  if (view.state === "differs") return text.differsNote;
  if (view.state !== "matches" || view.differing.length === 0) return "";
  return view.differing.length === 1 ? text.peerNote(view.differing[0]) : text.peersNote(view.differing.length);
}

/** The toast after Connect: names the group's account when one was expected, else `fallback`. */
export function connectedToast(before: Status | null, account: string, fallback: string): string {
  return before?.driveAccount?.expectedEmail ? text.connectedAsGroup(account) : fallback;
}
