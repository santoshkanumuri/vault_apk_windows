// The questions and answers on the Help page (pages/Help.tsx), the Windows counterpart of Android's
// in-app help (`ui/HelpUi.kt`). Android keeps its help text with the page rather than in its string
// resources, and this follows it: strings.ts holds the labels a screen shows, and this is a page of
// prose about how this app behaves. Every answer describes what Nuvori for Windows does today, and
// most carry a shortcut to the screen that does it, so an answer ends somewhere useful.
import type { Route } from "../app/router";
import { fold, tokenize } from "./text.ts";
import { recoveryKitHelp as kit } from "../text/recovery-kit.ts";

export type HelpTopic = {
  /** The heading this question appears under. Topics of one section stay together, in this order. */
  section: string;
  question: string;
  answer: string;
  /** The screen that carries the answer out. */
  go?: { label: string; route: Route };
};

/** The Help page's own labels. */
export const helpText = {
  title: "Help",
  intro: "How this PC's vault, its shortcuts and sync with your phone work. Open a question for the steps.",
  row: "Unlocking, filling, sync and passkeys",
  search: "Search help",
} as const;

const SYNC: Route = { page: "sync" };
/** Settings pages (lib/settingsSections.ts). */
const LOCK: Route = { page: "settings", section: "lock" };
const KIT: Route = { page: "settings", section: "kit" };
const AUTOFILL: Route = { page: "settings", section: "autofill" };
const PASSKEYS: Route = { page: "settings", section: "passkeys" };
const GENERAL: Route = { page: "settings", section: "general" };

export const helpTopics: HelpTopic[] = [
  {
    section: "Getting started",
    question: "How do I add this PC to my phone's vault?",
    answer:
      "Create and unlock a vault on this PC first. Then put both devices on the same Wi-Fi and open Devices & sync. Either scan the QR your phone shows, or choose to show a QR for your phone to scan. Enter your phone vault's master password, then check that both screens show the same code before you confirm. This PC receives an encrypted copy and keeps any items it already had; items your phone already has are not added twice.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Getting started",
    question: "Why does pairing ask for my phone's master password?",
    answer:
      "Your vault's key comes from that password, so this PC needs it to read the copy your phone sends. Devices that share a vault share the master password, and from then on this PC unlocks with it. The password itself never goes over the network: pairing proves both devices know it without sending it.",
  },
  {
    section: "Getting started",
    question: "Can I use Nuvori on this PC without a phone?",
    answer:
      "Yes. This PC keeps its own encrypted vault, and everything except sync works without pairing. You can pair later, and this PC keeps the items it already has when it does.",
  },
  {
    section: "Getting started",
    question: "Does Nuvori work without an internet connection?",
    answer:
      "Your vault is on this PC, so unlocking, searching, editing and filling all work offline. Only sync needs a connection: your local Wi-Fi for a direct exchange with your phone, or your own Google Drive when the devices are apart.",
  },
  {
    section: "Finding and filling",
    question: "How do I find an item quickly?",
    answer:
      "Press Ctrl+K inside Nuvori to search every item and note by name, website, username or card digits. To reach the same search from any other app, turn on the quick search shortcut in Settings under General and pick the key combination you want. A locked vault asks for your password first.",
    go: { label: "Open General settings", route: GENERAL },
  },
  {
    section: "Finding and filling",
    question: "How do I fill a login in my browser?",
    answer:
      "Install the Nuvori Password Fill extension, then open Settings, choose Autofill & browser, and choose Reconnect all browsers. Restart the browser afterwards and keep Nuvori open and unlocked. The extension never sees your master password or the whole vault: it receives one login at a time, and only after you pick it.",
    go: { label: "Open extension settings", route: AUTOFILL },
  },
  {
    section: "Finding and filling",
    question: "Can Nuvori fill a login in a desktop app?",
    answer:
      "Yes, with auto-type. Turn it on in Settings under Autofill & browser and choose a shortcut. Put the cursor in the app's sign-in box, press that shortcut, and pick a login: Nuvori types it into that window only. Turn on Press Enter after typing if you want it to sign in straight away.",
    go: { label: "Open autofill settings", route: AUTOFILL },
  },
  {
    section: "Finding and filling",
    question: "Where are my authenticator codes?",
    answer:
      "Open Codes. Each code counts down to the next one, and the ring beside it shows how long that one lasts. Copy a code from the list, or from the item it belongs to.",
    go: { label: "Open Codes", route: { page: "codes" } },
  },
  {
    section: "Finding and filling",
    question: "What is the Sign-ins list for?",
    answer:
      "It remembers which “Continue with” account you used on each site, so you know whether you signed in with Google, Apple or a password before you try. The browser extension adds to it as you sign in.",
    go: { label: "Open Sign-ins", route: { page: "signins" } },
  },
  {
    section: "Locking and unlocking",
    question: "How do I lock Nuvori right now?",
    answer: "Press Ctrl+L, or choose Lock vault at the bottom of the sidebar, or on the More page in a narrow window. Locking clears the vault from this PC's memory; nothing is lost.",
  },
  {
    section: "Locking and unlocking",
    question: "Can I unlock with my PIN, face or fingerprint?",
    answer:
      "Yes, if Windows Hello is set up in Windows Settings. Turn on Windows Hello in Settings under Lock & unlock and confirm your master password once. After that the unlock screen offers Hello, and your master password still works and is still needed whenever Windows can't check it's you. Nuvori asks for your master password again after the time set under Ask for the master password, 1 day unless you change it. Nuvori never stores the password: Windows Hello releases the vault's key only after your PIN, face or fingerprint, and only on this Windows account.",
    go: { label: "Open Lock & unlock", route: LOCK },
  },
  {
    section: "Locking and unlocking",
    question: "Can I lock single notes, questions or PINs with a code?",
    answer:
      "Yes, with a lock code of 4 or 6 digits, in Settings under Lock code. Then choose Lock in an item's menu, or Select in a list to lock several. Lists and search show a locked item's name only, and opening it asks for the code each time, on a keypad whose digits change places. It locks again when you leave it or the window is minimized. After five wrong codes, or if you forget it, your master password opens it. The code is the same on all your devices, and the managing device sets it. Logins, passkeys, cards and sign-in codes can't be locked, because autofill and the browser extension use them.",
    go: { label: "Open Lock code", route: { page: "settings", section: "lock-code" } },
  },
  {
    section: "Locking and unlocking",
    question: "When does Nuvori lock itself?",
    answer:
      "After the time you choose for auto-lock, from 1 minute to 8 hours, measured from your last mouse or keyboard activity, and also whenever Windows locks or the PC goes to sleep. Choose When Windows locks to lock only then. Choose Never to leave it unlocked, also when Windows locks or sleeps, until you lock it yourself, quit Nuvori or restart the PC. Closing the window doesn't lock it: Nuvori keeps running in the tray, and opens again on the page you left.",
    go: { label: "Open Lock & unlock", route: LOCK },
  },
  {
    section: "Locking and unlocking",
    question: "Can a screenshot or screen share show my passwords?",
    answer:
      "Not by default. Nuvori's windows show as blank in screenshots, screen recordings, screen sharing in apps like Teams or Zoom, and Windows Recall, so a revealed password or card stays off them. The browser extension's popup is part of your browser, so it isn't hidden. To take a screenshot for yourself or let someone help you remotely, turn on Allow screenshots of Nuvori in Settings under Lock & unlock, and turn it off again when you're done. If you reach this PC only through a remote-access app that shows Nuvori blank, quit Nuvori from the tray and start nuvori.exe again with --allow-screencapture after it: capture is allowed until Nuvori closes, and nothing is saved. This works in the installer build, not the Microsoft Store build. Someone looking at your screen, or a camera pointed at it, can still see what you show.",
    go: { label: "Open Lock & unlock", route: LOCK },
  },
  {
    section: "Locking and unlocking",
    question: "Does a copied password stay on the clipboard?",
    answer:
      "Only as long as you allow. Clear copied secrets in Settings under Lock & unlock clears a copied password, code or card number after the seconds you choose, while Nuvori is open. With it off, what you copied stays until you copy something else.",
    go: { label: "Open Lock & unlock", route: LOCK },
  },
  {
    section: "Locking and unlocking",
    question: "I forgot my master password. What now?",
    answer:
      "Nuvori can't recover it: the vault's key comes from that password and nobody else holds it. You may still be able to set a new one: if Windows Hello is on, it unlocks this PC without the password until Nuvori asks for it again, 1 day after you last typed it unless you changed that in Settings. If this PC isn't paired, choose Forgot the password or starting over? on the unlock screen, then Unlock with Windows Hello, and set a new master password. If it's already unlocked, open Change master password under Lock & unlock in Settings and choose Don't remember it? there. If this PC is paired, your devices share one master password and only your managing phone or tablet can set a new one: choose Forgot it? on its lock screen while fingerprint or face unlock still works there. Unlock this PC with Windows Hello while it still can, and it asks for the new password at the next sync. If you lost that phone, choose Lost and its name in Devices & sync: another phone can take over, or this PC can leave the group and set its own. A backup opens only with the master password it was made with, or with your Recovery Kit if this PC had one then. If none of this works, choose Forgot the password or starting over? on the unlock screen, then Start fresh on this PC and type RESET. That deletes this PC's vault without its password, and items that are only on this PC are lost. Pairing again asks for your phone's master password.",
    go: { label: "Open Lock & unlock", route: LOCK },
  },
  { section: kit.section, question: kit.whatQuestion, answer: kit.whatAnswer, go: { label: "Open Recovery Kit", route: KIT } },
  { section: kit.section, question: kit.forgotQuestion, answer: kit.forgotAnswer },
  { section: kit.section, question: kit.backupQuestion, answer: kit.backupAnswer, go: { label: kit.backupsLabel, route: { page: "backups" } } },
  { section: kit.section, question: kit.phishingQuestion, answer: kit.phishingAnswer, go: { label: "Open Recovery Kit", route: KIT } },
  {
    section: "Passkeys",
    question: "How do I sign in with a passkey saved in Nuvori?",
    answer:
      "On Windows 11, open Settings in Nuvori, choose Passkeys and look at Passkeys in Windows. If it offers to turn on, choose it: Windows asks once, under Passkey managers. After that, pick Nuvori when a site asks for a passkey. This needs the Microsoft Store build; your passkeys still sync either way.",
    go: { label: "Open passkey settings", route: PASSKEYS },
  },
  {
    section: "Passkeys",
    question: "Why wasn't Nuvori offered for a passkey?",
    answer:
      "Windows decides which managers a site's prompt shows. Check Passkeys in Windows in Settings under Passkeys: it says whether Windows accepted Nuvori, whether this Windows version supports passkey managers at all, and whether this is the Store build. A locked vault, or a site with no passkey saved on this PC, also leaves Nuvori with nothing to offer.",
    go: { label: "Open passkey settings", route: PASSKEYS },
  },
  {
    section: "Sync with your phone",
    question: "What do the sync words on the Devices & sync page mean?",
    answer:
      "Syncing changes means the devices are exchanging encrypted changes right now. Changes waiting to apply means this PC has received changes it will apply once you unlock. Up to date on a device card means that device has confirmed your latest change. Not checked yet means this PC has not reached it since it started.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "Can this PC sync when it isn't on my phone's Wi-Fi?",
    answer:
      "Yes, through your own Google Drive. Connect it on the Devices & sync page and sign in to the same Google account on each device. Every change is encrypted on this PC before it is uploaded, into a hidden Nuvori folder that can't see your other Drive files.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "What's the difference between Google Drive sync and Google Drive backup?",
    answer:
      "Sync carries each change between paired devices through your Drive when they aren't on the same Wi-Fi, so it only helps while another device still has your vault. Backup saves a whole encrypted copy of this PC's vault in your Drive on the schedule you choose, paired or not. It runs while this PC is unlocked, and a missed one runs at the next unlock. Open Settings, choose Backup & restore, then Google Drive backup to turn it on. A backup opens only with the master password it was made with, or with your Recovery Kit if this PC had one then, and the Backups page shows which one. Nuvori for Android restores it: when you set up Nuvori on a phone, choose Restore a backup and sign in to the same Google account.",
    go: { label: "Open Backups", route: { page: "backups" } },
  },
  {
    section: "Sync with your phone",
    question: "Why can't this PC add or remove devices?",
    answer:
      "Only the managing device signs those changes, and that is a phone or tablet. This PC can sync edits, but invitations and removals happen on the managing phone. If a device is listed as removed here, your phone removed it and this PC was told at the next sync. If you lost the managing phone, choose Lost and its name in Devices & sync.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "I lost or reset my phone. What now?",
    answer:
      "If the lost phone wasn't your managing device, open Devices & sync on the phone or tablet that is, and tap Remove and the lost phone's name. You don't need to change anything on this PC. If it was your managing device, this PC keeps your items and keeps working, and you have two ways on. The first is another phone or tablet. If one still has your vault, mark the old phone as lost there and tap Make this the managing device. If not, set up Nuvori on the new phone with this PC's master password and choose New vault, or Restore a backup to start from a Google Drive backup. Either way, tap Create QR in that device's Devices & sync. On this PC, open Devices & sync, choose Lost and the old phone's name, then Mark as lost, and pair with that device: this PC keeps its items, with no duplicates, and the phone gets them. Items that differ are kept as conflicts for you to review. The second way is this PC alone: choose Leave the group instead. Every item stays, and you change this PC's master password and Google account here from then on. You can still pair a new phone later, with no duplicates. How often phones check in the background may start again at 15 minutes; the device that manages next sets it. If you find the old phone again, open Devices & sync there, tap Start a separate group on this device instead, then Scan QR of the device that manages now. Changes that never left the old phone are lost unless a backup has them.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "How do I move to a new phone?",
    answer:
      "Keep the old phone until this PC lists the new one under Devices on the Devices & sync page. Set up Nuvori on the new phone, choose Join an existing vault and use the same master password. On your managing device, which may be the old phone, open Devices & sync and tap Create QR, scan it with the new phone, and check that both show the same code. If the old phone manages your devices, move that role to the new one: on the old phone, tap Offer to and the new phone's name under Managing role, sync both phones, tap Accept managing role on the new phone, sync both again, and tap Complete transfer on the old phone. This PC doesn't need pairing again: it syncs with the new phone over Wi-Fi, or through Google Drive once the new phone connects it too. Turn on Google Drive backup on the new phone under Backup & restore. Last, on the old phone, tap Leave the group and choose Leave and empty this device.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "What does “changes need review” mean?",
    answer:
      "Two devices changed the same item before they could sync, so Nuvori kept both versions and asks you to choose. Open the review list, compare the two, and pick the one to keep. Nothing is discarded until you choose.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "Nothing is syncing. What should I check?",
    answer:
      "Put both devices on the same Wi-Fi, unlock Nuvori on each, and choose Sync now. Some guest and work networks stop devices from reaching each other; if yours does, connect Google Drive instead, or enter the other device's local IP address under Optional device address.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Sync with your phone",
    question: "How do I stop syncing this PC?",
    answer:
      "Open Devices & sync and choose Leave group under Danger zone. You can keep this PC's items or start with an empty vault. Your phone is told the next time the devices reach each other, and your other devices are not touched. If this PC pairs again later, its items are matched with the ones already there, with no duplicates. If your phone is lost, choose Lost and its name on the Devices & sync page: it shows your ways on.",
    go: { label: "Open Devices & sync", route: SYNC },
  },
  {
    section: "Your items",
    question: "I deleted an item by mistake. Can I get it back?",
    answer:
      "Yes, for 30 days. Open Recently deleted and restore it. It comes back as a new item, in the folders and groups that still exist, with its previous passwords, and your other devices get it at the next sync. Its photos are not kept, so add those again.",
    go: { label: "Open Recently deleted", route: { page: "trash" } },
  },
  {
    section: "Your items",
    question: "Where do I keep the PIN of a card, an app or a door?",
    answer:
      "Open PINs and choose Add PIN. Give it a name, and link it to a card or login if it belongs to one: it then shows on that item's page too. A PIN stays hidden until you show or copy it, and each time Nuvori asks for Windows Hello or your master password, even while the vault is unlocked. It hides again after 15 seconds and leaves the clipboard within 30. PINs sync to your own devices and are in encrypted backups. They never fill, never go to the browser extension, and aren't in CSV exports.",
    go: { label: "Open PINs", route: { page: "pins" } },
  },
  {
    section: "Your items",
    question: "How do I back up my vault and restore it?",
    answer:
      "Open Settings, choose Backup & restore, then Export encrypted backup. The .pvault file opens with your master password at the time, on this PC or in Nuvori for Android. To bring one back, choose Restore from backup. It shows what the backup holds and offers to save this vault first, then replaces everything in this vault once you confirm with your master password. A paired PC leaves its sync group first, so the old items can't sync back.",
    go: { label: "Open Backup & restore", route: { page: "settings", section: "backup" } },
  },
  {
    section: "Your items",
    question: "Can I bring in logins from another password manager?",
    answer:
      "Open Settings, choose Import, then Import from KeePass. It reads a KeePassXC or KeePass database (.kdbx) and brings in logins, codes and notes. You see what it found before anything is saved. Import passwords there reads a browser's or another manager's CSV export.",
    go: { label: "Open Import", route: { page: "settings", section: "import" } },
  },
  {
    section: "Your items",
    question: "Why do some items show a logo and others a letter?",
    answer:
      "Logos for popular sites are built in. For anything else, the browser extension adds a site's icon the first time you sign in there, fetched from that site without cookies, and sync shares it with your other devices. Turn Website icons off in Settings under Appearance to show first letters only.",
    go: { label: "Open Appearance", route: { page: "settings", section: "appearance" } },
  },
  {
    section: "This PC",
    question: "Can I change the theme and colors?",
    answer:
      "Open Settings and choose Appearance. The theme follows Windows unless you pick light or dark yourself, and you can choose an accent and a background. Colors are saved on this PC and reach your other devices after each has synced once.",
    go: { label: "Open Appearance", route: { page: "settings", section: "appearance" } },
  },
  {
    section: "This PC",
    question: "What does the activity list show?",
    answer:
      "Recent unlocks, saves, syncs and browser requests from this PC, so you can see what happened while you were away. It never includes passwords, usernames or item names, and it stays on this PC.",
    go: { label: "Open Activity", route: { page: "activity" } },
  },
  {
    section: "This PC",
    question: "Where is my vault kept, and who can read it?",
    answer:
      "On this PC, encrypted with a key derived from your master password. Your phone keeps its own copy. Changes travel over your Wi-Fi, or through your own Google Drive if you connect it, encrypted on this PC before they leave it.",
    go: { label: "Open About", route: { page: "settings", section: "about" } },
  },
  {
    section: "This PC",
    question: "How do I remove Nuvori's vault from this PC?",
    answer:
      "Open Settings, choose General, then Reset this PC's vault, and confirm with your master password. That deletes this PC's vault, items, photos and device identity. Your other devices keep their copies, and you can pair this PC again afterwards.",
    go: { label: "Open General settings", route: { page: "settings", section: "danger" } },
  },
];

/** The sections, in the order their first question appears. */
export function helpSections(topics: HelpTopic[] = helpTopics): string[] {
  const seen: string[] = [];
  for (const topic of topics) if (!seen.includes(topic.section)) seen.push(topic.section);
  return seen;
}

/**
 * The questions a search matches, in their own order. Every word typed has to appear somewhere in
 * the question, the answer or the section heading, so more words narrow the list. Accents and case
 * are ignored, as in the vault's own search.
 */
export function searchHelp(query: string, topics: HelpTopic[] = helpTopics): HelpTopic[] {
  const words = tokenize(query);
  if (!words.length) return topics;
  return topics.filter((topic) => {
    const haystack = fold(`${topic.section} ${topic.question} ${topic.answer}`);
    return words.every((word) => haystack.includes(word));
  });
}
