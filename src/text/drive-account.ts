// One Google account for Drive sync: the Google Drive card and a note on the Devices & sync status
// card (lib/driveAccount.ts). Emails appear only inside the app, never in a notification or the
// window title. The sentences Connect returns when it refuses an account live in Rust
// (src-tauri/src/drive_account.rs), like the other Connect errors.
import { lostText } from "./lost.ts";

export const driveAccountText = {
  // Not connected, and the group already syncs with an account.
  offerSub: (email: string) => `Use ${email} for sync, like your other devices.`,
  offerPoint: (email: string) => `Use ${email}, the account your other devices sync with.`,
  connectAccount: (email: string) => `Connect ${email}`,
  waitingBody: (email: string) => `Choose ${email} and allow Nuvori to use its own app folder. This card updates by itself.`,
  connectedAsGroup: (email: string) => `Google Drive connected as ${email}, the account your other devices use.`,

  // This PC uses another account than the group.
  chipDifferent: "Different account",
  differsTitle: "This PC uses a different Google account",
  differsBody: (group: string) =>
    `Your devices use ${group} for Google Drive sync, so changes from this PC don't reach them through Drive. Wi-Fi sync still works.`,
  switchTo: (group: string) => `Switch to ${group}`,
  changeOnManager: (own: string, manager: string) => `To use ${own} on every device instead, change it on ${manager}, the managing device. ${lostText.onThisPage}`,
  changeOnTheManager: (own: string) => `To use ${own} on every device instead, change it on the managing device. ${lostText.onThisPage}`,
  differsNote: "Drive sync can't reach your other devices: this PC uses a different Google account.",

  // Other devices use another account than the group.
  peerTitle: (name: string) => `${name} uses a different Google account`,
  peerBody: (group: string, name: string) =>
    `Drive sync works only when every device uses ${group}. On ${name}, open Devices & sync and switch to that account.`,
  peersTitle: (count: number) => `${count} devices use a different Google account`,
  peersBody: (group: string) =>
    `Drive sync works only when every device uses ${group}. On each of them, open Devices & sync and switch to that account.`,
  peerNote: (name: string) => `Drive sync can't reach ${name}: it uses a different Google account.`,
  peersNote: (count: number) => `Drive sync can't reach ${count} devices: they use a different Google account.`,
} as const;
