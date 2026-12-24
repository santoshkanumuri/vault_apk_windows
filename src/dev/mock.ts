// Development-only stand-in for the Tauri backend so the UI can be previewed in a plain browser
// (`npm run dev`, then open http://localhost:1420). Synthetic data only. Never bundled in production:
// it is reached solely through a branch guarded by `import.meta.env.DEV`.
import type { ActivityEvent, Appearance, AppSnapshot, BrowserStatus, BuildStatus, CloudStatus, EntryPhoto, LocalNote, MembershipStatus, PairingStatus, PasskeyRequest, PasskeySummary, QuickSearchStatus, SyncConflict, SyncStatus, VaultEntry, VaultGroup, VaultSyncSchedule } from "../lib/api";
import { MOCK_APPEARANCE_EVENT, MOCK_LOCKED_BY_TRIES } from "../lib/api";
import { appSiteGuess } from "../lib/appLogins";
import { coverLocked, isLockCommand, mockLock, mockLockHere, refuseLocked, seedLocks, mockBeforePairing } from "./mockLock";
import { mockMovePins, mockPinCount, mockPinFlags, mockPins, mockRestorePin, seedPins } from "./mockPins";

const now = Date.now();
const minutes = (n: number) => now - n * 60_000;
let nextId = 100;
const id = () => `mock-${nextId++}`;

type Draft = Partial<VaultEntry> & { type: VaultEntry["type"]; title: string };
const entry = (draft: Draft, age: number): VaultEntry => ({
  id: id(), primaryValue: "", secondaryValue: "", tertiaryValue: "", fourthValue: "", cardKind: "CREDIT", network: "", totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30,
  linkedAuthenticatorId: "", notes: "", tags: "", favorite: false, createdAt: minutes(age + 5000), updatedAt: minutes(age), groupIds: [], ...draft
});

const state = {
  vault: "locked" as AppSnapshot["vaultState"],
  hello: true,
  quickSearch: { enabled: true, preset: "ctrl-shift-space" },
  appearance: { accent: "green", surface: "sage", pendingSync: false } as Appearance,
  enrolled: true,
  scheduleEvery: 2 as VaultSyncSchedule["everyWindows"],
  deviceName: "This PC",
  revision: 1,
  entries: [
    entry({ type: "PASSWORD", title: "GitHub", primaryValue: "dev@example.com", secondaryValue: "correct-horse-battery", tertiaryValue: "https://github.com/login", favorite: true, tags: "work, code" }, 30),
    entry({ type: "PASSWORD", title: "Gmail", primaryValue: "someone@gmail.com", secondaryValue: "S3cure!mail-2026", tertiaryValue: "https://accounts.google.com", autofillOrigins: "https://mail.google.com\nhttps://myaccount.google.com" }, 120),
    entry({ type: "PASSWORD", title: "Café Münster", primaryValue: "guest", secondaryValue: "latte4ever", tertiaryValue: "https://cafe-muenster.de", notes: "Wi-Fi portal login" }, 600),
    entry({ type: "PASSWORD", title: "Netflix", primaryValue: "family@example.com", secondaryValue: "popcorn-night-42", tertiaryValue: "netflix.com" }, 2000),
    entry({ type: "PASSWORD", title: "hulu.com", primaryValue: "viewer@example.com", secondaryValue: "couch-time-9", tertiaryValue: "android://HMsJiG_cnrBs4KjclEzYvQp4qTr3qAsZnaXQIlpxvcmQPKdP8psjPWjzNLFIiffIAMwsRgrk_HbAciMA-gAutA==@com.hulu.plus/" }, 3000),
    entry({ type: "PASSWORD", title: "Netflix app", primaryValue: "family@example.com", secondaryValue: "popcorn-night-42", tertiaryValue: "android://GQqHx0Xjj0a@com.netflix.mediaclient/" }, 3100),
    entry({ type: "PASSWORD", title: "Bank of Example", primaryValue: "jdoe", secondaryValue: "vault-door-77", tertiaryValue: "https://online.bank.example", favorite: true, tags: "finance" }, 4000),
    // Two copies an import left behind, so "Check for duplicates" has something to find.
    entry({ type: "PASSWORD", title: "Netflix", primaryValue: "family@example.com", secondaryValue: "popcorn-night-42", tertiaryValue: "netflix.com" }, 1800),
    entry({ type: "PASSWORD", title: "Netflix", primaryValue: "family@example.com", secondaryValue: "popcorn-night-42", tertiaryValue: "netflix.com" }, 1700),
    ...Array.from({ length: 24 }, (_, i) => entry({ type: "PASSWORD", title: `Service ${String.fromCharCode(65 + i)}${i % 3 === 0 ? " Cloud" : ""}`, primaryValue: `user${i}@example.com`, secondaryValue: `pw-${i}-xyz`, tertiaryValue: `https://service${i}.example.com` }, 5000 + i * 90)),
    entry({ type: "CARD", title: "Travel card", primaryValue: "4111111111111111", secondaryValue: "J DOE", tertiaryValue: "08/29", fourthValue: "123", network: "Visa", favorite: true, color: 0xff315b8c }, 90),
    entry({ type: "CARD", title: "Groceries debit", primaryValue: "5555555555554444", secondaryValue: "J DOE", tertiaryValue: "11/27", fourthValue: "456", network: "Mastercard", cardKind: "DEBIT", color: 0xfff5ebdd }, 3000),
    entry({ type: "CARD", title: "Everyday credit", primaryValue: "378282246310005", secondaryValue: "JAMIE DOE", tertiaryValue: "03/28", fourthValue: "1234", network: "American Express", color: 0xff202020 }, 4000),
    entry({ type: "CARD", title: "Rewards", primaryValue: "5105105105105100", secondaryValue: "J DOE", tertiaryValue: "06/30", fourthValue: "789", network: "", color: 0xff7a1fa2 }, 5000),
    entry({ type: "CARD", title: "Home bills", primaryValue: "6074819900004939", secondaryValue: "J DOE", tertiaryValue: "01/29", fourthValue: "321", network: "RuPay", cardKind: "DEBIT", color: 0xffffffff }, 6000),
    entry({ type: "CARD", title: "Business", primaryValue: "3530111333300000", secondaryValue: "DOE TRADING", tertiaryValue: "10/27", fourthValue: "654", network: "JCB", color: 0xff0b1849 }, 7000),
    entry({ type: "CARD", title: "Shopping", primaryValue: "6011111111111117", secondaryValue: "J DOE", tertiaryValue: "12/28", fourthValue: "987", network: "", color: 0xffe4b028 }, 8000),
    entry({ type: "AUTHENTICATOR", title: "GitHub", primaryValue: "dev@example.com", secondaryValue: "JBSWY3DPEHPK3PXP" }, 50),
    entry({ type: "AUTHENTICATOR", title: "AWS root", primaryValue: "ops@example.com", secondaryValue: "GEZDGNBVGY3TQOJQ", favorite: true }, 500),
    entry({ type: "AUTHENTICATOR", title: "Dropbox", primaryValue: "me@example.com", secondaryValue: "MFRGGZDFMZTWQ2LK", totpDigits: 8 }, 900),
    entry({ type: "QUESTION", title: "Bank security question", primaryValue: "First pet's name?", secondaryValue: "Biscuit" }, 7000),
    entry({ type: "QUESTION", title: "Northbank", primaryValue: "First street you lived on?", secondaryValue: "Alder Row", notes: "Asked on the phone too." }, 7400),
    // Saved without a name, so its title is the question.
    entry({ type: "QUESTION", title: "Favorite teacher?", primaryValue: "Favorite teacher?", secondaryValue: "Ms. Okafor" }, 7600),
    entry({ type: "AUTOFILL", title: "Home", primaryValue: JSON.stringify({ name: "Jamie Doe", email: "jamie@example.com", phone: "+1 555 0100", address1: "1 Example Street", city: "Springfield", country: "US" }) }, 8000)
  ] as VaultEntry[],
  notes: [
    { id: id(), title: "Home Wi-Fi", body: "Network: Example-5G\nPassword is on the router sticker.", createdAt: minutes(9000), updatedAt: minutes(200), groupIds: [] },
    { id: id(), title: "Recovery steps", body: "1. Find the paper backup\n2. Restore on phone first", createdAt: minutes(20000), updatedAt: minutes(4000), groupIds: [] },
    { id: id(), title: "Letter to Sam", body: "Things I want to say before the move.\nStart with the summer at the lake.", createdAt: minutes(26000), updatedAt: minutes(500), groupIds: [], tags: "family" },
    { id: id(), title: "Packing list", body: "[x] Chargers\n[x] Adapters\n[ ] Rain jackets\n[ ] Passports from the blue folder", createdAt: minutes(12000), updatedAt: minutes(1500), groupIds: [] }
  ] as LocalNote[],
  groups: [
    { id: "g-work", name: "Work", notes: "", folderType: "PASSWORD" }, { id: "g-guides", name: "Guides", notes: "", folderType: "NOTE" },
    { id: "g-bank", name: "Bank of Example", notes: "Joint account. The customer number is on the back of the card.", folderType: "" },
    { id: "g-home", name: "Home", notes: "", folderType: "" }, { id: "g-streaming", name: "Streaming", notes: "", folderType: "" }, { id: "g-car", name: "Car", notes: "", folderType: "" }
  ] as VaultGroup[],
  passkeys: [{ id: id(), rpId: "github.com", username: "dev@example.com", displayName: "Dev", createdAt: minutes(30000) }] as PasskeySummary[],
  siteIcons: true,
  capturedIcons: {} as Record<string, string>,
  photos: new Map<string, EntryPhoto[]>(),
  sync: { lastSync: new Date(minutes(3)).toISOString(), waitingToApply: 0, conflicts: 0, phoneAddress: "192.168.1.24", automatic: true, running: false, message: "Sent 2 changes and received 1.", phase: "idle", progressDone: 0, progressTotal: 0, lastError: "", lastAttempt: new Date(minutes(1)).toISOString(), consecutiveFailures: 0, nextRetrySeconds: 0, wifiCheckSeconds: 60, driveCheckSeconds: 15, syncOnOpen: true, keepSyncingLocked: false } as SyncStatus,
  pairing: { stage: "", confirmation: "", message: "", invitation: "" } as PairingStatus,
  activity: [] as ActivityEvent[],
  passkeyRequests: [
    { at: minutes(12), create: false, site: "github.com", offered: true, reason: "" },
    { at: minutes(90), create: false, site: "bank.example", offered: false, reason: "No passkey for this site is saved on this PC" },
    { at: minutes(300), create: true, site: "shop.example", offered: false, reason: "Nuvori was locked, or the prompt was closed" }
  ] as PasskeyRequest[],
  conflicts: [] as SyncConflict[],
  removedNotice: null as MembershipStatus["removedNotice"],
  pendingLeave: false,
  managerLost: false,
  photos_waiting: 2,
  cloud: { available: true, connected: false, account: "", lastSync: "", lastError: "", connecting: false, needsSignIn: false, checkSeconds: 15 } as CloudStatus
};
state.entries[0].groupIds = ["g-work"];
// Two groups with something in them; Streaming and Car are empty, to try Add items on.
for (const [group, titles] of Object.entries({ "g-bank": ["Bank of Example", "Everyday credit", "Groceries debit", "Bank security question"], "g-home": ["Home Wi-Fi", "Home bills"] })) {
  for (const item of [...state.entries, ...state.notes]) if (titles.includes(item.title)) item.groupIds = [...item.groupIds, group];
}
// The GitHub login shows the GitHub code under it ("Linked code").
state.entries[0].linkedAuthenticatorId = state.entries.find((item) => item.type === "AUTHENTICATOR")?.id ?? "";
state.conflicts = [
  { id: "c-1", entityType: "entry", entityId: state.entries[1].id, title: state.entries[1].title, localUpdatedAt: minutes(42), remoteUpdatedAt: minutes(18), remoteDevice: "Pixel 8", summary: "Password changed on both devices" },
  { id: "c-2", entityType: "note", entityId: state.notes[0].id, title: state.notes[0].title, localUpdatedAt: minutes(300), remoteUpdatedAt: minutes(260), remoteDevice: "Pixel 8", summary: "Note text edited on both devices" }
];
state.sync.conflicts = state.conflicts.length;
seedPins(state.entries);
if (mockLockHere) state.enrolled = false;
seedLocks(state, ["Letter to Sam", "Northbank", "Front door"]);
// Preview the phone's master password change (master_password.rs) with ?switch in the URL: the new
// password is "new master password".
const mockSwitch = { pending: window.location.search.includes("switch") };
// Preview "Welcome back" (a vault from an earlier install, last used 9 days ago) with ?welcome in the URL.
const mockInstall = { welcomeBack: window.location.search.includes("welcome"), lastUsedAt: minutes(60 * 24 * 9 + 35) };
// Preview the prompt after unlocking with an easy master password (master_password_check.rs) with
// ?weakpassword. This PC is then not paired, as the prompt shows only there.
const mockWeakPassword = { prompt: window.location.search.includes("weakpassword") };
if (mockWeakPassword.prompt) state.enrolled = false;
// Sync status previews (lib/syncOverview.ts): ?wifidrive = Wi-Fi couldn't reach the devices but Google Drive
// delivered everything; ?uptodate = every device confirmed every change. Synthetic devices only.
// `?pcmanages` previews the background interval as the managing PC sees it; `?pcmanages&oldphone`
// with a device that needs an update first.
const scheduleManaged = window.location.search.includes("pcmanages");
const scheduleWaiting = window.location.search.includes("oldphone");
function vaultSyncSchedule(): VaultSyncSchedule {
  return {
    shared: state.enrolled, everyWindows: state.scheduleEvery, isManager: state.enrolled && scheduleManaged,
    canChange: state.enrolled && scheduleManaged && !scheduleWaiting, devicesNeedingUpdate: scheduleWaiting ? ["Pixel 8"] : [],
    managerName: state.enrolled && !scheduleManaged ? "Pixel 8" : null
  };
}

const syncScenario = window.location.search.includes("wifidrive") ? "wifidrive" : window.location.search.includes("uptodate") ? "uptodate" : "";
if (syncScenario) {
  state.conflicts = [];
  state.sync.conflicts = 0;
  state.photos_waiting = 0;
  state.cloud = { ...state.cloud, connected: true, account: "you@gmail.com", lastSync: new Date(minutes(1)).toISOString() };
}
if (syncScenario === "wifidrive") {
  state.sync = { ...state.sync, phase: "error", lastError: "No paired device answered on this Wi-Fi.", consecutiveFailures: 3, nextRetrySeconds: 120,
    lastSync: new Date(minutes(60 * 5)).toISOString(), lastAttempt: new Date(minutes(1)).toISOString(), message: "" };
}
// Preview the "removed from group" notice with ?removed in the URL.
if (window.location.search.includes("removed")) {
  state.enrolled = false;
  state.removedNotice = { by: "Pixel 8", at: minutes(60 * 26) };
}

/** A flat 32x32 SVG, as a data URL, standing in for a PNG the extension would save. */
const mockCapturedIcon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#e0457b"/><circle cx="16" cy="16" r="7" fill="#fff"/></svg>')}`;
state.capturedIcons = { "service1.example.com": mockCapturedIcon };
function siteIconsState() {
  requireUnlocked();
  return { enabled: state.siteIcons, icons: state.siteIcons ? { ...state.capturedIcons } : {} };
}

// Sign-in methods the extension remembered (sign_ins.rs). Synthetic sites and accounts only.
// Preview the empty page with ?nosignins, the error state with ?signinserror, and the setting off with ?signinsoff.
const signInRow = (site: string, provider: string, account: string, daysAgo: number, uses: number) =>
  ({ id: id(), site, provider, account, firstUsedAt: minutes(60 * 24 * (daysAgo + 40)), lastUsedAt: minutes(60 * 24 * daysAgo + 7), useCount: uses });
const mockSignIns = {
  enabled: !window.location.search.includes("signinsoff"),
  items: window.location.search.includes("nosignins") ? [] : [
    signInRow("vercel.example", "github", "octocat", 0, 41),
    signInRow("vercel.example", "google", "jamie@example.com", 12, 3),
    signInRow("figma.example", "google", "jamie@example.com", 1, 17),
    signInRow("shop.example", "apple", "x7k2m9qp4z@privaterelay.appleid.com", 3, 5),
    signInRow("notion.example", "microsoft", "jamie@work.example", 6, 9),
    signInRow("discord-bots.example", "discord", "", 9, 2),
    signInRow("jobs.example", "linkedin", "jamie@example.com", 30, 1),
    signInRow("forum.example", "x", "@jamie", 70, 4),
    signInRow("github.com", "google", "jamie@example.com", 2, 6),
  ],
};
function signInsState() {
  requireUnlocked();
  if (window.location.search.includes("signinserror")) throw "Could not read the sign-in methods.";
  const githubLogin = state.entries.find((entry) => entry.tertiaryValue.includes("github.com"));
  return { enabled: mockSignIns.enabled, items: mockSignIns.items.map((item) => ({ ...item })), logins: githubLogin ? { "github.com": [githubLogin.id] } : {} };
}

function log(level: ActivityEvent["level"], category: ActivityEvent["category"], message: string) {
  state.activity.unshift({ id: nextId++, at: Date.now(), level, category, message });
}
log("success", "sync", "Sync finished: sent 2, received 1");
log("info", "browser", "Filled a login on github.com");
log("success", "vault", "Vault unlocked");

// Like hello_window.rs: Windows Hello opens the vault only inside the master password window.
// Preview a closed window (the master password first) with ?passwordagain in the URL.
const mockHelloWindow = { intervalMs: 86_400_000, open: !window.location.search.includes("passwordagain") };
const mockHelloUnlock = () => !state.hello ? "off" as const : mockHelloWindow.intervalMs === 0 ? "everyUnlock" as const : mockHelloWindow.open ? "ready" as const : "password" as const;

function snapshot(): AppSnapshot {
  const count = (type: VaultEntry["type"]) => state.entries.filter((e) => e.type === type).length;
  return {
    vaultState: state.vault, helloEnabled: state.hello, helloUnlock: mockHelloUnlock(),
    masterPasswordIntervalMs: state.vault === "unlocked" ? mockHelloWindow.intervalMs : null,
    counts: { cards: count("CARD") + count("PASS"), logins: count("PASSWORD"), codes: count("AUTHENTICATOR"), questions: count("QUESTION"), autofill: count("AUTOFILL"), notes: state.notes.length, pins: mockPinCount() },
    pairedDevices: state.enrolled ? 2 : 0, enrolled: state.enrolled, pendingChanges: 3, revision: state.revision, chainState: "recorded",
    // Like install_marker.rs: only for a locked vault, and only until this install opens it.
    welcomeBack: state.vault === "locked" && mockInstall.welcomeBack, lastUsedAt: state.vault === "locked" ? mockInstall.lastUsedAt : 0,
    masterPasswordSwitch: state.vault === "unlocked" && state.enrolled && mockSwitch.pending ? { managerName: "Pixel 8" } : null
  };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const quickSearchPresets = [{ id: "ctrl-shift-space", label: "Ctrl+Shift+Space" }, { id: "ctrl-shift-l", label: "Ctrl+Shift+L" }];
/** The one-time line in Settings about a shortcut moved off a removed Ctrl+Alt preset: add ?moved to the URL. */
const previewMoved = typeof location !== "undefined" && location.search.includes("moved");
const mockMoved: { quickSearch: string | null; autoType: string | null } = { quickSearch: previewMoved ? "Ctrl+Alt+N" : null, autoType: previewMoved ? "Ctrl+Alt+A" : null };
const quickSearch = (): QuickSearchStatus => {
  const preset = quickSearchPresets.find((item) => item.id === state.quickSearch.preset) ?? quickSearchPresets[0];
  return { enabled: state.quickSearch.enabled, preset: preset.id, shortcut: preset.label, state: state.quickSearch.enabled ? "active" : "off", presets: quickSearchPresets, movedFrom: mockMoved.quickSearch };
};
const requireUnlocked = () => { if (state.vault !== "unlocked") throw "Unlock the vault first"; };
const appearanceId = /^[a-z][a-z0-9-]{0,31}$/;
/** Like the backend: saves the choice as pending, then "sends" it when unlocked and in a group. */
const setAppearance = (accent: unknown, surface: unknown): Appearance => {
  if (typeof accent !== "string" || typeof surface !== "string" || !appearanceId.test(accent) || !appearanceId.test(surface)) {
    throw "Unknown accent or background";
  }
  state.appearance = { accent, surface, pendingSync: !(state.vault === "unlocked" && state.enrolled) };
  window.dispatchEvent(new CustomEvent<Appearance>(MOCK_APPEARANCE_EVENT, { detail: { ...state.appearance } }));
  return { ...state.appearance };
};

// Previous passwords and Recently deleted (local_recovery.rs). Sample data: one login has history,
// and one item was deleted on the phone.
const mockHistory = new Map<string, Array<{ password: string; replacedAt: number }>>();
/** The restore dialog's chosen file, and whether its backup was opened. */
const mockRestore = { file: null as string | null, opened: false };
const mockTrash: Array<{ id: string; itemId: string; kind: "entry" | "note"; itemType: string; title: string; deletedAt: number; deletedElsewhere: boolean; expiresAt: number; data: unknown; reason?: "" | "join" | "removal" }> = [];
{
  const now = Date.now();
  const login = state.entries.find((e) => e.type === "PASSWORD");
  if (login) mockHistory.set(login.id, [
    { password: "Summer-Harbor-41", replacedAt: now - 12 * 86_400_000 },
    { password: "gh_old_pass_2025!", replacedAt: now - 140 * 86_400_000 },
  ]);
  const gone = { id: "trash-sample-entry", type: "PASSWORD", title: "Old forum account", primaryValue: "reader@example.com", secondaryValue: "forum-pass-1", tertiaryValue: "https://forum.example.net",
    fourthValue: "", notes: "", tags: "", favorite: false, groupIds: [], createdAt: now - 400 * 86_400_000, updatedAt: now - 3 * 86_400_000 };
  mockTrash.push({ id: "trash-sample", itemId: gone.id, kind: "entry", itemType: "PASSWORD", title: gone.title, deletedAt: now - 3 * 86_400_000, deletedElsewhere: true, expiresAt: now + 27 * 86_400_000, data: gone });
  // A paired device's change that had not applied when this PC was removed from the group (local_recovery.rs).
  const unapplied = { ...gone, id: "trash-removal-entry", title: "Team wiki", primaryValue: "me@example.com", tertiaryValue: "https://wiki.example.org" };
  mockTrash.push({ id: "trash-removal", itemId: unapplied.id, kind: "entry", itemType: "PASSWORD", title: unapplied.title, deletedAt: now - 86_400_000, deletedElsewhere: false, expiresAt: now + 29 * 86_400_000, data: unapplied, reason: "removal" });
}

type MockBrowser = { id: string; name: string; family: "chromium" | "firefox" | "unknown"; connected: boolean; askAtStart: boolean; lastSeen: number | null; registered: boolean };
const mockBrowsers: MockBrowser[] = [
  { id: "chrome", name: "Google Chrome", family: "chromium", connected: true, askAtStart: true, lastSeen: Date.now() - 3 * 60_000, registered: true },
  { id: "zen", name: "Zen", family: "firefox", connected: true, askAtStart: true, lastSeen: null, registered: true },
  { id: "vivaldi", name: "Vivaldi", family: "chromium", connected: false, askAtStart: true, lastSeen: null, registered: false },
  { id: "thorium", name: "Thorium Nightly", family: "unknown", connected: false, askAtStart: true, lastSeen: null, registered: false },
];
const mockAutoTypeState = { enabled: false, preset: "ctrl-shift-u", pressEnter: true };
const mockAutoLock = { minutes: 15, withWindows: true, saved: false };
/** "Allow screenshots of Nuvori" (screen_capture.rs); hidden from capture by default. */
const mockScreenCapture = { allowed: false, thisRunOnly: false };
const autoTypePresets = [{ id: "ctrl-alt-a", label: "Ctrl+Alt+A" }, { id: "ctrl-alt-k", label: "Ctrl+Alt+K" }, { id: "ctrl-shift-u", label: "Ctrl+Shift+U" }];
// Older versions also offered the Ctrl+Alt presets; the backend no longer does and moves a saved one to Ctrl+Shift+U (auto_type.rs).
const mockAutoType = () => ({ ...mockAutoTypeState, shortcut: autoTypePresets.find((p) => p.id === mockAutoTypeState.preset)?.label ?? "", state: mockAutoTypeState.enabled ? "active" : "off", presets: autoTypePresets.filter((p) => !p.id.startsWith("ctrl-alt-")), movedFrom: mockMoved.autoType });
let mockAutoTypeTarget: { title: string; app: string } | null = typeof location !== "undefined" && location.search.includes("autotype")
  ? { title: "Sign in to GitHub - GitHub Desktop", app: "GitHubDesktop.exe" } : null;
/** When the last Windows Hello or master password check for card security codes passed (card_code.rs). */
let mockCardCodeCheckedAt = 0;
/** The item list never carries a card's security code, only whether it has one. */
const withoutCardCode = (entry: VaultEntry): VaultEntry => entry.type === "CARD" ? { ...entry, fourthValue: "", hasSecurityCode: /\d/.test(entry.fourthValue) } : { ...entry };

export async function mockInvoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  await delay(command.startsWith("list") || command.endsWith("status") || command === "app_snapshot" || command === "read_locked_item" || command === "lock_code_view" ? 30 : 250);
  if (isLockCommand(command)) {
    requireUnlocked();
    return mockLock(command, args, state, lockHooks);
  }
  refuseLocked(command, args, state);
  return coverLocked(command, await run(command, args));
}

const lockHooks = { changed: () => { state.revision++; }, lockVault: () => { window.dispatchEvent(new Event(MOCK_LOCKED_BY_TRIES)); state.vault = "locked"; }, log: (message: string) => log("info", "security", message) };

async function run(command: string, args: Record<string, unknown>): Promise<unknown> {
  switch (command) {
    case "app_snapshot": return snapshot();
    case "hello_available": return mockPinFlags.hello;
    case "devices_without_item_type": return args.itemType === "PIN" ? [...mockPinFlags.waitingOn] : [];
    case "list_pins": case "save_pin": case "delete_pin": case "reveal_pin": case "copy_pin": case "hide_pin": case "protect_pin_screen":
      requireUnlocked();
      return mockPins(command, args, {
        changed: () => { state.revision++; }, lock: () => { state.vault = "locked"; },
        trash: ({ itemId, title, data }) => { mockTrash.unshift({ id: id(), itemId, kind: "entry", itemType: "PIN", title, deletedAt: Date.now(), deletedElsewhere: false, expiresAt: Date.now() + 30 * 86_400_000, data }); },
      });
    case "unlock_vault": case "create_vault":
      if (args.password === "wrong") { log("error", "security", "Unlock failed"); throw "Wrong password or damaged vault key."; }
      state.vault = "unlocked"; mockInstall.welcomeBack = false; mockHelloWindow.open = true; log("success", "vault", "Vault unlocked"); return snapshot();
    // A stand-in for the master password rule (master_password_rule.rs), which uses zxcvbn.
    case "check_master_password": {
      const password = String(args.password ?? "");
      if (password.length < 12) return { acceptable: false, score: 1, reason: "tooShort" };
      if (/^[a-z]+(19|20)\d\d\W*$/i.test(password)) return { acceptable: false, score: 2, reason: "wordAndYear" };
      return { acceptable: true, score: password.length >= 16 ? 4 : 3, reason: null };
    }
    case "master_password_prompt": {
      const show = mockWeakPassword.prompt && state.vault === "unlocked" && !state.enrolled;
      mockWeakPassword.prompt = false;
      return show;
    }
    case "unlock_hello":
      if (mockHelloUnlock() !== "ready") throw mockHelloWindow.intervalMs === 0 ? "Enter your master password. Nuvori asks for it at every unlock, as set in Settings." : "Enter your master password. Windows Hello works again after that.";
      state.vault = "unlocked"; mockInstall.welcomeBack = false; log("success", "vault", "Vault unlocked with Windows Hello"); return snapshot();
    case "enable_hello": state.hello = true; mockHelloWindow.open = true; log("success", "security", "Windows Hello turned on"); return snapshot();
    case "disable_hello": state.hello = false; log("info", "security", "Windows Hello turned off"); return snapshot();
    case "set_master_password_interval": {
      requireUnlocked();
      const next = Number(args.intervalMs);
      if (![0, 86_400_000, 604_800_000].includes(next)) throw "Choose every unlock, after 1 day or after 1 week.";
      if (next !== mockHelloWindow.intervalMs) { mockHelloWindow.intervalMs = next; mockHelloWindow.open = false; log("info", "security", "The master password interval changed"); }
      return snapshot();
    }
    case "lock_vault": state.vault = "locked"; log("info", "vault", "Vault locked"); return snapshot();
    case "stop_sharing": state.enrolled = false; log("info", "pairing", "Stopped sharing"); return snapshot();
    case "reset_vault": state.vault = "notConfigured"; state.enrolled = false; return snapshot();
    case "switch_master_password":
      requireUnlocked();
      if (!mockSwitch.pending) throw new Error("This PC already uses the phone's master password.");
      if (args.password !== "new master password") throw new Error("That isn't your phone's new master password.");
      mockSwitch.pending = false;
      log("success", "security", "Switched to the phone's new master password. Sync resumes");
      return snapshot();
    case "change_master_password":
      requireUnlocked();
      if (state.enrolled) throw new Error("Master password changes are unavailable on a paired PC. Paired devices keep your phone's master password: change it on your phone, and this PC asks for the new one. If you lost that phone, see Devices & sync.");
      if (String(args.replacement ?? "").length < 12) throw new Error("Use a new master password with at least 12 characters.");
      if (args.current === "wrong password") throw new Error("The current password is wrong.");
      log("success", "security", "Master password changed");
      return undefined;
    // Like forgot_password.rs: the paired rule, the Windows Hello window, then the prompt ("cancel" cancels it).
    case "set_master_password_with_hello":
      requireUnlocked();
      if (state.enrolled) throw new Error("Master password changes are unavailable on a paired PC. Paired devices keep your phone's master password: change it on your phone, and this PC asks for the new one. If you lost that phone, see Devices & sync.");
      if (mockHelloUnlock() !== "ready") throw new Error("Windows Hello can't stand in for your master password now. It does only for a while after the master password was last entered.");
      if (String(args.replacement ?? "").length < 12) throw new Error("Use a new master password with at least 12 characters.");
      if (String(args.replacement).startsWith("cancel")) throw "Windows Hello was canceled";
      log("success", "security", "Master password changed with Windows Hello");
      return undefined;
    // Like AppState::start_fresh in lib.rs: no password, the typed word, and only while locked.
    case "start_fresh":
      if (args.confirmation !== "RESET") throw "Type RESET to confirm.";
      if (state.vault === "unlocked") throw "The vault is unlocked in another window. Lock it first, or reset it in Settings.";
      state.vault = "notConfigured"; state.enrolled = false; state.hello = false; mockInstall.welcomeBack = false;
      state.entries = []; state.notes = []; state.groups = []; state.passkeys = []; state.conflicts = []; state.sync.conflicts = 0; state.removedNotice = null;
      log("warning", "security", "Started fresh on this PC: deleted the vault without its password");
      return snapshot();
    case "auto_lock_status": return { ...mockAutoLock };
    case "set_auto_lock": mockAutoLock.minutes = Number(args.minutes) || 0; mockAutoLock.withWindows = mockAutoLock.minutes > 0 || args.withWindows === true; mockAutoLock.saved = true; return { ...mockAutoLock };
    case "note_user_activity": return undefined;
    case "screen_capture_status": return { ...mockScreenCapture };
    case "set_screen_capture": mockScreenCapture.allowed = args.allowed === true; mockScreenCapture.thisRunOnly = false; log("info", "security", mockScreenCapture.allowed ? "Screenshots of Nuvori allowed" : "Nuvori hidden from screenshots again"); return { ...mockScreenCapture };
    case "quick_search_status": return quickSearch();
    case "set_quick_search":
      state.quickSearch = { enabled: args.enabled === true, preset: typeof args.preset === "string" ? args.preset : state.quickSearch.preset };
      mockMoved.quickSearch = null;
      return quickSearch();
    case "quick_search_notice_seen": mockMoved.quickSearch = null; return null;
    case "take_quick_search_request": return false;
    case "take_quick_search_window": return null;
    case "auto_type_status": return mockAutoType();
    case "set_auto_type":
      mockAutoTypeState.enabled = args.enabled === true;
      if (typeof args.preset === "string") mockAutoTypeState.preset = args.preset;
      if (typeof args.pressEnter === "boolean") mockAutoTypeState.pressEnter = args.pressEnter;
      mockMoved.autoType = null;
      return mockAutoType();
    case "auto_type_notice_seen": mockMoved.autoType = null; return null;
    // A recorded window, so the picker can be tried in the browser: add ?autotype to the URL.
    case "auto_type_pending": return mockAutoTypeTarget;
    case "auto_type_cancel": mockAutoTypeTarget = null; return null;
    case "auto_type_login": mockAutoTypeTarget = null; log("success", "items", "Auto-typed a login into GitHubDesktop.exe"); return null;
    case "get_appearance": return { ...state.appearance };
    case "set_appearance": return setAppearance(args.accent, args.surface);
    case "hide_main_window": case "show_main_window": case "notify_next_code_copied": case "close_unlock_prompt": case "approve_card_code": case "decline_card_code": return null;
    case "pending_card_code": return { id: "preview", title: "Travel card", card: "Visa · •••• 1111 · 12/29", site: "shop.example", helloAvailable: false };
    case "list_entries": requireUnlocked(); return state.entries.map(withoutCardCode);
    case "save_entry": {
      requireUnlocked();
      const { securityCodeChanged, hasSecurityCode: _has, ...draft } = args.entry as VaultEntry;
      // As card_code.rs: a saved card keeps its code unless the editor changed it.
      const before = state.entries.find((e) => e.id === draft.id);
      if (before?.type === "CARD" && !securityCodeChanged) draft.fourthValue = before.fourthValue;
      if (draft.type === "QUESTION") draft.network = before?.network ?? "";
      const saved = { ...draft, groupIds: draft.groupIds ?? before?.groupIds ?? [], id: draft.id ?? id(), createdAt: draft.createdAt ?? Date.now(), updatedAt: Date.now() };
      state.entries = [saved, ...state.entries.filter((e) => e.id !== saved.id)];
      state.revision++; log("success", "items", "Item saved"); return withoutCardCode(saved);
    }
    // CARD-1 (card_code.rs): a card's code needs a check within the last minute; any password but "wrong" passes.
    case "check_for_card_code":
      requireUnlocked();
      if (args.password === "wrong") { log("warning", "security", "Card security code check failed"); throw "Wrong password or damaged vault key."; }
      mockCardCodeCheckedAt = Date.now(); return null;
    case "reveal_card_security_code": case "copy_card_security_code": {
      requireUnlocked();
      if (Date.now() - mockCardCodeCheckedAt > 60_000) return { status: "needsCheck" };
      const code = (state.entries.find((e) => e.id === args.id && e.type === "CARD")?.fourthValue ?? "").replace(/\D/g, "");
      if (!code) return { status: "noCode" };
      return command === "copy_card_security_code" ? { status: "copied" } : { status: "shown", code };
    }
    case "delete_entry": {
      const gone = state.entries.find((e) => e.id === args.id);
      if (gone) mockTrash.unshift({ id: id(), itemId: gone.id, kind: "entry", itemType: gone.type, title: gone.title, deletedAt: Date.now(), deletedElsewhere: false, expiresAt: Date.now() + 30 * 86_400_000, data: gone });
      state.entries = state.entries.filter((e) => e.id !== args.id); state.revision++; log("info", "items", "Item deleted"); return null;
    }
    case "code_setup_link": {
      requireUnlocked();
      const link = String(args.link ?? "");
      if (!link.toLowerCase().startsWith("otpauth://totp/")) return null;
      return { issuer: "GitHub", account: "octocat", secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA1", digits: 6, period: 30 };
    }
    case "code_setup_screen": requireUnlocked(); throw "Reading the screen works in the Windows app only.";
    case "code_setup_clipboard": requireUnlocked(); return new ArrayBuffer(0);
    case "authenticators_preview": case "authenticators_import": {
      requireUnlocked();
      const sources = (args.sources ?? []) as Array<{ kind: string; text: string; password?: string }>;
      if (sources.some((source) => source.kind === "oneAuth" && source.password === "wrong")) throw "Couldn't decrypt this OneAuth export. Check its password and format.";
      if (sources.some((source) => !source.text.toLowerCase().startsWith("otpauth") && source.kind !== "oneAuth")) throw "Use a OneAuth oneauth_04 JSON export or a text file with one otpauth://totp link per line.";
      const migration = sources.filter((source) => source.text.startsWith("otpauth-migration://")).length;
      const expected = migration ? 2 : 1;
      if (command === "authenticators_import") {
        if (Math.min(sources.length, expected) < expected) throw "Scan the remaining QR pages to continue.";
        log("success", "items", "Imported authenticator codes: 2 added, 1 already saved, 0 skipped");
        return { added: 2, alreadySaved: 1, conflicts: 0 };
      }
      return { pages: Math.min(sources.length, expected), expected, new: 2, alreadySaved: 1, conflicts: 1, items: [
        { issuer: "Example", account: "me@example.com", status: "new" }, { issuer: "", account: "plain", status: "new" },
        { issuer: "GitHub", account: "dev@example.com", status: "alreadySaved" }, { issuer: "Dropbox", account: "me@example.com", status: "conflict" }] };
    }
    case "keepass_preview": case "keepass_import": {
      if (args.password === "wrong") throw "The password or key file is wrong for this KeePass database.";
      const summary = { logins: 42, codes: 5, notes: 3, groups: ["Banking", "Work", "Work / Servers"], inRecycleBin: 4, withoutContent: 1, attachments: 2, passkeys: 1, duplicates: 0, codesSkipped: 0 };
      if (command === "keepass_import") { log("success", "items", "Imported 40 logins, 5 codes and 3 notes from KeePass"); return { ...summary, logins: 40, duplicates: 2 }; }
      return summary;
    }
    case "passwords_preview": case "passwords_import": {
      requireUnlocked();
      if (!args.mapping) return { kind: "mapping", columns: [{ header: "site", sampleShape: "https://••••" }, { header: "email", sampleShape: "••••@••••" },
        { header: "login", sampleShape: "••••" }, { header: "secret", sampleShape: "Hidden" }], suggested: { title: null, website: "site", username: null, password: "secret", notes: null } };
      if (command === "passwords_import") {
        const choices = args.choices as { skipNew: number[]; useImported: number[] };
        log("success", "items", `Imported passwords: ${2 - choices.skipNew.length} added, ${choices.useImported.length} updated`);
        return { added: 2 - choices.skipNew.length, updated: choices.useImported.length, skippedExact: 1, skippedConflicts: 2 - choices.useImported.length, duplicateRows: 1 };
      }
      return { kind: "review", rows: 6, duplicateRows: 1, new: 2, alreadySaved: 1, passwordDiffers: 1, ambiguous: 1, token: "mock", items: [
        { row: 0, title: "Library", username: "reader@example.com", status: "new" }, { row: 1, title: "Forum", username: "poster", status: "new" },
        { row: 2, title: "GitHub", username: "dev@example.com", status: "alreadySaved" }, { row: 3, title: "Gmail", username: "someone@gmail.com", status: "passwordDiffers" },
        { row: 4, title: "Work portal", username: "jdoe", status: "ambiguous" }] };
    }
    case "previous_passwords": return mockHistory.get(String(args.entryId)) ?? [];
    case "clear_previous_passwords": mockHistory.delete(String(args.entryId)); return null;
    case "export_backup": {
      if (args.password === "wrong") { log("warning", "security", "Encrypted backup blocked: wrong password"); throw "Wrong password or damaged vault key."; }
      const items = state.entries.length + state.notes.length;
      log("success", "vault", `Encrypted backup saved with ${items} items and 0 photos`);
      return { fileName: `Nuvori backup ${String(args.today)}.pvault`, items, photos: 0 };
    }
    case "restore_choose_file": requireUnlocked(); mockRestore.file = "Nuvori backup 2026-11-20.pvault"; mockRestore.opened = false; return mockRestore.file;
    case "restore_open_backup": {
      requireUnlocked();
      if (!mockRestore.file) throw "Choose the backup file again.";
      if (args.password === "wrong") { log("warning", "vault", "A backup couldn't be opened to restore"); throw "Wrong password, or the backup is damaged."; }
      mockRestore.opened = true;
      log("info", "vault", "Opened a backup to restore");
      return { fileName: mockRestore.file, items: 3, codes: 1, folders: 1, photos: 0, passkeys: 0, sync: state.enrolled ? "member" : "none" };
    }
    case "restore_replace_vault": {
      requireUnlocked();
      if (!mockRestore.opened) throw "Open the backup again before replacing the vault.";
      if (args.password === "wrong") { log("warning", "security", "Restore blocked: wrong password"); throw "Wrong password or damaged vault key."; }
      mockRestore.file = null; mockRestore.opened = false;
      state.entries = state.entries.slice(0, 2);
      state.revision += 1;
      state.notes = state.notes.slice(0, 1);
      mockTrash.splice(0, mockTrash.length);
      if (state.enrolled) { state.enrolled = false; log("warning", "pairing", "Left the sync group on this PC to restore a backup"); }
      log("success", "vault", "Restored a backup with 3 items, 1 folders and 0 photos");
      return snapshot();
    }
    case "restore_cancel": mockRestore.file = null; mockRestore.opened = false; return null;
    case "list_trash": requireUnlocked(); return mockTrash.map(({ data, ...item }) => ({ ...item, locked: (data as LocalNote).locked === true || item.itemType === "QUESTION" && (data as VaultEntry).network === "LOCKED" }));
    case "restore_trashed": {
      const item = mockTrash.find((t) => t.id === args.id);
      if (!item) throw "That item no longer exists.";
      mockTrash.splice(mockTrash.indexOf(item), 1);
      if (item.kind === "note") {
        const note = { ...(item.data as LocalNote), id: id(), updatedAt: Date.now() };
        state.notes = [note, ...state.notes]; state.revision++; return { kind: "note", id: note.id, type: "NOTE" };
      }
      if (item.itemType === "PIN") { state.revision++; return mockRestorePin(item.data); }
      const entry = { ...(item.data as VaultEntry), id: id(), updatedAt: Date.now() };
      mockMovePins(item.itemId, entry.id);
      state.entries = [entry, ...state.entries]; state.revision++; return { kind: "entry", id: entry.id, type: entry.type };
    }
    case "forget_trashed": mockTrash.splice(mockTrash.findIndex((t) => t.id === args.id), 1); return null;
    case "empty_trash": mockTrash.length = 0; return null;
    case "list_entry_photos": return (state.photos.get(String(args.entryId)) ?? []).map((p) => ({ ...p, coverWaits: false }));
    case "show_cover_in_lists": return null;
    case "add_entry_photo": {
      const list = state.photos.get(String(args.entryId)) ?? [];
      const photoId = typeof args.photoId === "string" ? args.photoId : id();
      // As the app: a new photo is never the cover by itself.
      list.push({ id: photoId, mimeType: String(args.mimeType), dataUrl: `data:${args.mimeType};base64,${args.data}`, isCover: false });
      state.photos.set(String(args.entryId), list); return photoId;
    }
    case "replace_entry_photo":
      for (const [key, list] of state.photos) state.photos.set(key, list.map((p) => p.id === args.photoId
        ? { ...p, mimeType: String(args.mimeType), dataUrl: `data:${args.mimeType};base64,${args.data}` } : p));
      return null;
    case "delete_entry_photo": for (const [key, list] of state.photos) state.photos.set(key, list.filter((p) => p.id !== args.photoId)); return null;
    case "set_cover_photo":
      for (const [key, list] of state.photos) {
        if (!list.some((p) => p.id === args.photoId)) continue;
        state.photos.set(key, list.map((p) => ({ ...p, isCover: p.id === args.photoId })));
      }
      return null;
    // Covers in lists: the mock keeps no pictures, so the page makes them each time.
    case "list_cover_thumbnails": {
      requireUnlocked();
      const coverTypes = new Set(state.notes.map((n) => n.id).concat(state.entries.filter((e) => e.type === "AUTOFILL" || e.type === "QUESTION").map((e) => e.id)));
      return [...state.photos].flatMap(([entryId, list]) => coverTypes.has(entryId) ? list.filter((p) => p.isCover).map((p) => ({ entryId, photoId: p.id, thumb: null })) : []);
    }
    case "cover_photo_source": {
      for (const list of state.photos.values()) { const found = list.find((p) => p.id === args.photoId && p.isCover); if (found) return { dataUrl: found.dataUrl, size: found.dataUrl.length }; }
      return null;
    }
    case "save_cover_thumbnail": return false;
    case "list_notes": requireUnlocked(); return state.notes.map((n) => ({ ...n }));
    case "save_note": {
      const existing = state.notes.find((n) => n.id === args.id);
      const saved: LocalNote = { id: (args.id as string) ?? id(), title: String(args.title), body: String(args.body), groupIds: (args.groupIds as string[]) ?? existing?.groupIds ?? [], createdAt: existing?.createdAt ?? Date.now(), updatedAt: Date.now(), rich: typeof args.rich === "string" ? args.rich : existing?.rich ?? "",
        favorite: typeof args.favorite === "boolean" ? args.favorite : existing?.favorite ?? false, tags: typeof args.tags === "string" ? args.tags.trim() : existing?.tags ?? "", locked: existing?.locked === true };
      state.notes = [saved, ...state.notes.filter((n) => n.id !== saved.id)]; state.revision++; log("success", "items", "Note saved"); return saved;
    }
    case "open_note_link": return null;
    case "open_website": return null;
    // As app_websites.rs with a site that lists the app: the guessed site confirms every package it names.
    case "app_website": { const site = appSiteGuess(String(args.packageName)); return site ? `https://${site}` : null; }
    case "duplicate_entry": {
      // As item_copy.rs: no password, card number, cardholder, security code or answer.
      requireUnlocked();
      const source = state.entries.find((e) => e.id === args.id);
      if (!source) throw "That item no longer exists.";
      if (source.type === "AUTHENTICATOR") throw "Check the item fields and try again.";
      const copy: VaultEntry = { ...source, id: id(), title: `${source.title} copy`, primaryValue: source.type === "CARD" ? "" : source.primaryValue,
        secondaryValue: "", fourthValue: "", favorite: false, createdAt: Date.now(), updatedAt: Date.now(), groupIds: [...(source.groupIds ?? [])] };
      state.entries = [copy, ...state.entries]; state.revision++; log("success", "items", "Item saved"); return copy;
    }
    case "duplicate_note": {
      requireUnlocked();
      const source = state.notes.find((n) => n.id === args.id);
      if (!source) throw "That note no longer exists.";
      const copy: LocalNote = { ...source, id: id(), title: `${source.title} copy`, createdAt: Date.now(), updatedAt: Date.now(), groupIds: [...(source.groupIds ?? [])], favorite: false };
      state.notes = [copy, ...state.notes]; state.revision++; log("success", "items", "Note saved"); return copy;
    }
    case "delete_note": {
      const gone = state.notes.find((n) => n.id === args.id);
      if (gone) mockTrash.unshift({ id: id(), itemId: gone.id, kind: "note", itemType: "NOTE", title: gone.title, deletedAt: Date.now(), deletedElsewhere: false, expiresAt: Date.now() + 30 * 86_400_000, data: gone });
      state.notes = state.notes.filter((n) => n.id !== args.id); state.revision++; return null;
    }
    case "list_groups": requireUnlocked(); return state.groups.map((g) => ({ ...g }));
    case "save_group": {
      const saved: VaultGroup = { id: (args.id as string) ?? id(), name: String(args.name), notes: String(args.notes ?? ""), folderType: String(args.folderType ?? "") };
      state.groups = [...state.groups.filter((g) => g.id !== saved.id), saved]; state.revision++; log("success", "items", "Folder saved"); return saved;
    }
    case "delete_group": {
      state.groups = state.groups.filter((g) => g.id !== args.id);
      for (const item of [...state.entries, ...state.notes]) item.groupIds = item.groupIds.filter((group) => group !== args.id);
      state.revision++; return null;
    }
    // As vault.rs: membership only, so an item's "updated" date stays.
    case "set_group_items": {
      requireUnlocked();
      const groupId = String(args.groupId);
      const [add, remove] = [args.add as string[], args.remove as string[]];
      if (!state.groups.some((g) => g.id === groupId && !g.folderType)) throw "That group no longer exists.";
      for (const item of [...state.entries, ...state.notes]) {
        if (add.includes(item.id) && !item.groupIds.includes(groupId)) item.groupIds = [...item.groupIds, groupId];
        else if (remove.includes(item.id)) item.groupIds = item.groupIds.filter((group) => group !== groupId);
      }
      state.revision++; log("success", "items", "Group updated"); return null;
    }
    case "site_icons": return siteIconsState();
    case "set_site_icons": state.siteIcons = Boolean(args.enabled); if (!state.siteIcons) state.capturedIcons = {}; return siteIconsState();
    case "clear_site_icons": state.capturedIcons = {}; return siteIconsState();
    case "sign_ins": return signInsState();
    case "set_sign_ins": mockSignIns.enabled = Boolean(args.enabled); return signInsState();
    case "delete_sign_in": mockSignIns.items = mockSignIns.items.filter((item) => item.id !== args.id); return signInsState();
    case "edit_sign_in": {
      const item = mockSignIns.items.find((entry) => entry.id === args.id);
      if (!item) throw "This sign-in method was deleted.";
      item.account = typeof args.account === "string" ? args.account : "";
      return signInsState();
    }
    case "list_passkeys": return state.passkeys;
    case "passkey_login_ids": {
      // A simple copy of `browser::passkey_matches_login` for previews: same username, RP ID covers the host.
      const host = (url: string) => { try { return new URL(url.includes("://") ? url : `https://${url}`).hostname; } catch { return ""; } };
      return state.entries.filter((entry) => entry.type === "PASSWORD" && state.passkeys.some((passkey) => {
        const at = host(entry.tertiaryValue);
        return entry.primaryValue.trim() !== "" && entry.primaryValue.trim().toLowerCase() === passkey.username.trim().toLowerCase()
          && (at === passkey.rpId || at.endsWith(`.${passkey.rpId}`));
      })).map((entry) => entry.id);
    }
    case "delete_passkey": state.passkeys = state.passkeys.filter((p) => p.id !== args.id); return null;
    case "duplicate_passwords": {
      requireUnlocked();
      const sets = new Map<string, VaultEntry[]>();
      for (const item of state.entries.filter((candidate) => candidate.type === "PASSWORD")) {
        // The same comparison as duplicates.rs: the saved fields and the folders, nothing else.
        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, groupIds, ...fields } = item;
        const key = JSON.stringify([fields, [...groupIds].sort()]);
        sets.set(key, [...(sets.get(key) ?? []), item]);
      }
      return [...sets.values()].filter((copies) => copies.length > 1).map((copies) => {
        const [oldest, ...rest] = [...copies].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
        return { keep: oldest.id, remove: rest.map((item) => item.id) };
      });
    }
    case "delete_duplicate_passwords": {
      requireUnlocked();
      const chosen = new Set(((args.ids as string[] | undefined) ?? []));
      if (chosen.size === 0) return 0;
      state.entries = state.entries.filter((item) => !chosen.has(item.id));
      state.revision++;
      log("success", "items", `Deleted ${chosen.size} exact duplicate ${chosen.size === 1 ? "login" : "logins"}`);
      return chosen.size;
    }
    case "sync_status": requireUnlocked(); return { ...state.sync };
    case "configure_sync": state.sync.phoneAddress = String(args.address); state.sync.automatic = Boolean(args.automatic); return null;
    case "set_sync_schedule":
      if (args.wifiSeconds != null) state.sync.wifiCheckSeconds = Number(args.wifiSeconds);
      if (args.driveSeconds != null) { state.sync.driveCheckSeconds = Number(args.driveSeconds); state.cloud.checkSeconds = Number(args.driveSeconds); }
      return null;
    case "set_sync_on_open": state.sync.syncOnOpen = Boolean(args.enabled); return null;
    case "set_keep_syncing_locked": requireUnlocked(); state.sync.keepSyncingLocked = Boolean(args.enabled); return null;
    case "vault_sync_schedule": requireUnlocked(); return vaultSyncSchedule();
    case "sync_window_status": {
      requireUnlocked();
      // A window every 15 minutes, 7 minutes past; phones on their interval.
      const every = [1, 2, 4].includes(Number(args.everyWindows)) ? Number(args.everyWindows) : 1;
      const period = 15 * 60 * 1000, offset = 7 * 60 * 1000;
      const index = Math.floor((Date.now() - offset) / period) + 1;
      const joined = index + ((every - (index % every)) % every);
      return { nextPhoneWindowMs: joined * period + offset,
        lastWindow: { startMs: (index - 1) * period + offset, reached: ["dev-pixel"] }, automaticTimeOff: false };
    }
    case "set_vault_sync_schedule": {
      requireUnlocked();
      const every = Number(args.everyWindows);
      if (every !== 1 && every !== 2 && every !== 4) throw new Error("Choose 15 minutes, 30 minutes or 1 hour.");
      if (!vaultSyncSchedule().canChange) throw new Error(scheduleManaged ? "Update Nuvori on your other devices first." : "Your managing device sets this.");
      state.scheduleEvery = every as VaultSyncSchedule["everyWindows"];
      log("info", "sync", `Phones now check in every ${every * 15} minutes in the background`);
      return vaultSyncSchedule();
    }
    case "sync_now": {
      state.sync = { ...state.sync, running: true, phase: "connecting", progressDone: 0, progressTotal: 0, lastAttempt: new Date().toISOString() };
      log("progress", "sync", "Sync started");
      await delay(700); state.sync = { ...state.sync, phase: "sending", progressDone: 1, progressTotal: 3 };
      await delay(700); state.sync = { ...state.sync, phase: "receiving", progressDone: 2, progressTotal: 3 };
      await delay(700);
      if (String(args.address).startsWith("10.")) {
        state.sync = { ...state.sync, running: false, phase: "error", lastError: "Couldn't reach your phone at this address.", consecutiveFailures: state.sync.consecutiveFailures! + 1, nextRetrySeconds: 60 };
        log("error", "sync", "Sync failed: phone unreachable");
        throw "Connection refused (os error 10061)";
      }
      state.sync = { ...state.sync, running: false, phase: "done", progressDone: 3, progressTotal: 3, lastSync: new Date().toISOString(), lastError: "", consecutiveFailures: 0, nextRetrySeconds: 0, message: "Sent 1 change and received 0." };
      log("success", "sync", "Sync finished: sent 1, received 0");
      return { sent: 1, received: 0, waitingToApply: 0, conflicts: 0 };
    }
    case "pairing_status": return { ...state.pairing };
    case "start_pairing": case "start_reverse_pairing": {
      const refused = mockBeforePairing(args.currentPassword, state, lockHooks);
      if (refused) return refused;
      state.pairing = command === "start_reverse_pairing"
        ? { stage: "offering", confirmation: "", message: "Scan this QR on the managing Android phone within two minutes.", invitation: "nuvori-pair://v3/mock-invitation" }
        : { stage: "connecting", confirmation: "", message: "Connecting to the phone on this Wi-Fi network", invitation: "" };
      setTimeout(() => { state.pairing = { stage: "confirm", confirmation: "482 913", message: "Compare this code with the one on your phone. Confirm on both devices.", invitation: "" }; }, 2500);
      return { status: "done", count: 0 };
    }
    case "approve_pairing":
      state.pairing = { stage: "transferring", confirmation: "", message: "Receiving the encrypted vault copy", invitation: "" };
      // Like a join that kept this PC's items (join_match.rs): one item differs from the phone's.
      setTimeout(() => {
        const mine = { id: "join-copy-entry", type: "PASSWORD", title: "Mail", primaryValue: "jamie.doe@example.com", secondaryValue: "pc-only-pass-7", tertiaryValue: "https://mail.example.com",
          fourthValue: "", notes: "", tags: "", favorite: false, groupIds: [], createdAt: Date.now() - 90 * 86_400_000, updatedAt: Date.now() - 2 * 86_400_000 };
        if (!mockTrash.some((item) => item.itemId === mine.id)) mockTrash.unshift({ id: "trash-join", itemId: mine.id, kind: "entry", itemType: "PASSWORD", title: mine.title, deletedAt: Date.now(), deletedElsewhere: false, expiresAt: 0, data: mine, reason: "join" });
        state.pairing = { stage: "paired", confirmation: "", invitation: "", needsReview: 1,
          message: "Vault copied. Windows and Android now keep their own local copies. 12 items from this PC were already on your phone. 1 needs review: your phone's version is kept, and this PC's version is in Recently deleted. 3 new items from this PC were added." };
        state.enrolled = true;
      }, 2000);
      return null;
    case "cancel_pairing": state.pairing = { stage: "", confirmation: "", message: "", invitation: "" }; return null;
    case "activity_log": return state.activity.slice(0, Number(args.limit ?? 500));
    case "clear_activity_log": state.activity = []; return null;
    case "passkey_requests": return state.passkeyRequests;
    case "clear_passkey_requests": state.passkeyRequests = []; return null;
    case "list_conflicts": requireUnlocked(); return state.conflicts.map((c) => ({ ...c }));
    case "resolve_conflict": {
      state.conflicts = state.conflicts.filter((c) => c.id !== args.id);
      state.sync.conflicts = state.conflicts.length;
      state.revision++;
      log("success", "sync", `Conflict resolved (kept ${args.keep === "local" ? "this PC's" : "the phone's"} version)`);
      return snapshot();
    }
    // "On your devices": this PC changed the item a few minutes ago; the phone has it, the tablet hasn't reported.
    case "item_devices": requireUnlocked(); return state.enrolled ? { localId: "dev-pc", members: [{ deviceId: "dev-pixel", name: "Pixel 8", active: true }, { deviceId: "dev-pc", name: state.deviceName, active: true }, { deviceId: "dev-tab", name: "Galaxy Tab", active: true }], state: { "dev-pc": 1 }, changes: [{ deviceId: "dev-pc", sequence: 3, delete: false, version: { "dev-pc": 1 }, at: Date.now() - 4 * 60_000 }], applied: { "dev-pixel": { "dev-pc": 3 } } } : null;
    case "membership_status": {
      requireUnlocked();
      const status: MembershipStatus = {
        managerDeviceId: "dev-pixel", managerName: "Pixel 8", localDeviceId: "dev-pc",
        devices: state.enrolled ? [
          { deviceId: "dev-pixel", name: "Pixel 8", platform: "android", status: "active", isManager: true, isThisDevice: false,
            ...(syncScenario ? { lastSeen: minutes(2), counts: { checked: true, toSend: 0, toApplyHere: 0, receivedThere: 0, toReceiveHere: 0, unconfirmed: 0 } } : {}) },
          { deviceId: "dev-pc", name: state.deviceName, platform: "windows", status: "active", isManager: false, isThisDevice: true },
          { deviceId: "dev-tab", name: "Galaxy Tab", platform: "android", status: "active", isManager: false, isThisDevice: false,
            ...(syncScenario ? { lastSeen: minutes(40), counts: { checked: true, toSend: 0, toApplyHere: 0, receivedThere: 0, toReceiveHere: 0, unconfirmed: 0 } } : {}) },
          { deviceId: "dev-old", name: "Old phone", platform: "android", status: "removed", isManager: false, isThisDevice: false }
        ] : [],
        pendingTransferTo: state.enrolled && !syncScenario ? "dev-tab" : "", transferAccepted: false,
        removedNotice: state.removedNotice, pendingLeave: state.pendingLeave, managerLost: state.managerLost
      };
      return status;
    }
    case "rename_this_device": {
      requireUnlocked();
      const name = String(args.name ?? "").trim();
      if (!name || name.length > 40) throw new Error("Enter a device name of up to 40 characters.");
      state.deviceName = name;
      log("success", "pairing", "Renamed this PC");
      return mockInvoke("membership_status");
    }
    case "mark_manager_lost": {
      requireUnlocked();
      state.managerLost = Boolean(args.lost);
      log(state.managerLost ? "warning" : "info", "pairing", state.managerLost ? "Managing phone marked as lost" : "Managing phone trusted again");
      return mockInvoke("membership_status");
    }
    case "leave_group": state.enrolled = false; state.pendingLeave = true; log("info", "pairing", "Left the sync group; leave request queued for the managing device"); return snapshot();
    case "dismiss_removed_notice": state.removedNotice = null; return null;
    case "photo_sync_status": {
      const total = 3_400_000;
      const done = state.photos_waiting > 0 ? Math.min(total, ((Date.now() / 1000) % 20) / 20 * total) : total;
      return { waiting: state.photos_waiting, transferredBytes: Math.round(done), totalBytes: total };
    }
    case "list_browsers": return mockBrowsers.map((b) => ({ ...b }));
    case "set_browser": {
      const b = mockBrowsers.find((x) => x.id === args.id);
      if (!b) throw new Error("Unknown browser");
      if (b.family === "unknown" && (args.family === "chromium" || args.family === "firefox")) b.family = args.family;
      if (typeof args.askAtStart === "boolean") b.askAtStart = args.askAtStart;
      if (typeof args.connected === "boolean") {
        if (args.connected && b.family === "unknown") throw new Error("Choose what this browser is built on first.");
        b.connected = args.connected;
        b.registered = args.connected;
      }
      return mockBrowsers.map((x) => ({ ...x }));
    }
    case "connect_browsers": return { browsers: ["chrome", "edge"], changed: true };
    case "build_status": return { version: "2.1.9", storeBuild: true, installerBuildInstalled: true, passkeyProvider: "off" } satisfies BuildStatus;
    case "open_windows_settings": return undefined;
    case "start_at_sign_in_status": return { ...mockStartAtSignIn };
    case "set_start_at_sign_in": mockStartAtSignIn.state = args.enabled === true ? "on" : "off"; return { ...mockStartAtSignIn };
    case "cloud_status": return { ...state.cloud };
    case "cloud_connect": state.cloud = { ...state.cloud, connected: true, account: "you@gmail.com", lastSync: new Date().toISOString() }; return { ...state.cloud };
    case "cloud_cancel_connect": return undefined;
    case "cloud_disconnect": state.cloud = { ...state.cloud, connected: false, account: "", lastSync: "" }; return { ...state.cloud };
    case "browser_status": return { hosts: { chrome: true, brave: false, edge: true, firefox: false }, listening: true, lastRequestAt: minutes(4), lastAction: "Filled a login on github.com", requestsSinceUnlock: 3 } satisfies BrowserStatus;
    default: throw `Command ${command} not found`;
  }
}

/** "Start Nuvori when you sign in to Windows" (start_at_sign_in.rs); off by default. */
const mockStartAtSignIn: { state: "off" | "on" | "disabledByUser" | "disabledByPolicy" | "enabledByPolicy" } = { state: "off" };
