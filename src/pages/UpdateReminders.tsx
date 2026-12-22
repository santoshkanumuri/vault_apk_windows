import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CalendarClock, ExternalLink, Info, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsGroup, SettingsRow } from "../components/Display";
import { ActionRow, ToggleRow } from "../components/SettingsKit";
import { Spinner } from "../components/Spinner";
import { StatusBanner } from "../components/Status";
import { useBuildStatus } from "../app/hooks";
import { useRouter, type Route } from "../app/router";
import { useToast } from "../app/toast";
import { call, usingDevMock } from "../lib/api";
import { hasLastScreen } from "../lib/lastScreen";
import { humanError } from "../lib/errors";
import { relativeTime } from "../lib/format";
import type { UpdateCheckStatus } from "../lib/updateCheck";
import { githubCard, githubReminder, latestLine, parseSkipped, storeCard, type StoreUpdateStatus, type UpdateCard, type UpdateReminder } from "../lib/updateReminders";
import { updateRemindersText as text } from "../text/update-reminders";
import { pagesCleanupText as t } from "../text/pages-cleanup";
import { BrandMark } from "./Unlock";
import { newBrowserRoute, takeNewBrowser } from "./NewBrowser";
import { UpdateCheckRows } from "./UpdateCheck";
import "./UpdateReminders.css";
import "./pages-cleanup.css";

// Microsoft Store build (store_update.rs).
const storeStatus = () => call<StoreUpdateStatus>("store_update_status");
const checkStore = () => call<StoreUpdateStatus>("check_store_for_updates");
const setStoreAuto = (enabled: boolean) => call<StoreUpdateStatus>("set_store_update_auto", { enabled });
const takeStoreReminder = () => call<{ version: string | null; current: string } | null>("take_store_update_reminder");
const skipStoreUpdate = () => call<StoreUpdateStatus>("skip_store_update");
const openStorePage = () => call<void>("open_store_update_page");
/** store_update::EVENT: an automatic check changed what Settings shows. */
const STORE_EVENT = "store-update";

// Installer build: the opt-in GitHub check (update_check.rs), as it is.
const githubStatus = () => call<UpdateCheckStatus>("update_check_status");
const takeUpdateNotice = () => call<string | null>("take_update_notice");
const openReleasePage = () => call<void>("open_release_page");
/** update_check::EVENT: a daily check found a newer version. */
const GITHUB_EVENT = "update-available";
/** The installer build's skipped version, on this PC only. The GitHub check keeps no skip of its own. */
const SKIPPED_KEY = "nuvori.skippedUpdate";

/** How long Home waits after unlock for the reminder answer. The answer is local and quick. */
const WAIT_MS = 1500;

function readSkippedRelease(): string {
  try { return parseSkipped(localStorage.getItem(SKIPPED_KEY)); } catch { return ""; }
}

function skipRelease(version: string): boolean {
  try { localStorage.setItem(SKIPPED_KEY, version); return true; } catch { return false; }
}

/** The update to show once after unlock: from the Store, or else from the installer build's check. */
async function takeUpdateReminder(): Promise<UpdateReminder | null> {
  let store: Awaited<ReturnType<typeof takeStoreReminder>> | undefined;
  // The Store commands refuse in the installer build.
  try { store = await takeStoreReminder(); } catch { store = undefined; }
  if (store !== undefined) return store ? { source: "store", version: store.version, current: store.current } : null;
  const version = await takeUpdateNotice().catch(() => null);
  if (!version) return null;
  const current = await githubStatus().then((status) => status.current).catch(() => "");
  return githubReminder(version, current, readSkippedRelease());
}

export function reminderRoute(reminder: UpdateReminder): Route {
  return { page: "update-reminder", source: reminder.source, version: reminder.version, current: reminder.current };
}

/** The one screen after unlock: an update first; else a browser new on this PC (asked only then, so the two never stack). */
async function takeUnlockRoute(): Promise<Route | null> {
  const reminder = await takeUpdateReminder().catch(() => null);
  if (reminder) return reminderRoute(reminder);
  const browser = await takeNewBrowser();
  return browser ? newBrowserRoute(browser) : null;
}

/**
 * After unlock, before Home: asks once for an update to remind about and, when there is one,
 * opens the reminder in place of Home. Returns false until Home may show, so Home doesn't flash
 * first. Only an unlock headed for Home asks: one that opened a task (the lock screen's
 * forgot-password choice opens Settings) gets no reminder, and neither does a page in use when a
 * slow answer comes.
 */
export function useUpdateReminderAtUnlock(unlocked: boolean): boolean {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  // Unlock goes back to the page that was open, if any (App.tsx); the reminder waits for an
  // unlock that opens Home.
  const headedHome = () => routerRef.current.stack.length === 1 && routerRef.current.route.page === "home" && !hasLastScreen();
  // One question per unlock, also when React runs the effect twice in development.
  const asked = useRef<Promise<Route | null> | null>(null);
  const shown = useRef(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!unlocked) {
      asked.current = null;
      shown.current = false;
      setReady(false);
      return;
    }
    let live = true;
    const show = () => {
      if (!live) return;
      shown.current = true;
      setReady(true);
    };
    if (!asked.current && !headedHome()) {
      show();
      return () => { live = false; };
    }
    const timer = window.setTimeout(show, WAIT_MS);
    asked.current ??= takeUnlockRoute().catch(() => null);
    void asked.current
      .then(async (route) => {
        if (live && route && !shown.current && headedHome()) await routerRef.current.navigate(route, { replace: true });
      })
      .catch(() => undefined)
      .finally(() => {
        window.clearTimeout(timer);
        show();
      });
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [unlocked]);

  return ready;
}

/** The screen after unlock: what's waiting, Update and Not now. Either one goes on to Home. */
export function UpdateReminderPage({ source, version, current }: UpdateReminder) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const home = () => void router.root({ page: "home" });

  const update = async () => {
    setBusy(true);
    try {
      await (source === "store" ? openStorePage() : openReleasePage());
      home();
    } catch (failure) {
      toast.error(failure, source === "store" ? text.couldntOpenStore : text.couldntOpenRelease);
    } finally {
      setBusy(false);
    }
  };

  const body = source === "github" ? text.githubBody(version ?? "", current)
    : version ? text.storeBodyVersion(version, current) : text.storeBody(current);
  return (
    <div className="page page-narrow update-reminder">
      <section className="card update-reminder-card" aria-labelledby="update-reminder-title">
        <BrandMark size="lg" />
        <h2 id="update-reminder-title">{version ? text.readyVersion(version) : text.ready}</h2>
        <p className="update-reminder-body">{body}</p>
        <p>{source === "store" ? t.storeHow : t.githubHow}</p>
        <div className="update-reminder-actions">
          <Button variant="primary" icon={ExternalLink} busy={busy} onClick={() => void update()}>{text.update}</Button>
          <Button variant="ghost" onClick={home}>{text.notNow}</Button>
        </div>
        <p className="update-reminder-later">{t.later}</p>
      </section>
    </div>
  );
}

/** Loads a status and loads it again when the backend says an automatic check changed it. */
function useUpdateStatus<T>(load: () => Promise<T>, event: string): [T | null, (next: T) => void] {
  const [status, setStatus] = useState<T | null>(null);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let live = true;
    const reload = () => { loader.current().then((next) => { if (live) setStatus(next); }).catch(() => undefined); };
    reload();
    if (usingDevMock) return () => { live = false; };
    const pending = listen(event, reload);
    return () => {
      live = false;
      void pending.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [event]);
  return [status, setStatus];
}

/** The card at the top of Settings while an update is waiting: Update and Skip this version. */
export function UpdateSettingsCard({ storeBuild }: { storeBuild: boolean }) {
  return storeBuild ? <StoreUpdateCard /> : <GithubUpdateCard />;
}

function StoreUpdateCard() {
  const toast = useToast();
  const [status, setStatus] = useUpdateStatus(storeStatus, STORE_EVENT);
  const [skipping, setSkipping] = useState(false);

  const skip = async () => {
    setSkipping(true);
    try {
      setStatus(await skipStoreUpdate());
      toast.success(text.skippedToast);
    } catch (failure) {
      toast.error(failure, text.couldntSkip);
    } finally {
      setSkipping(false);
    }
  };

  const card = storeCard(status);
  return card && <UpdateCardBanner card={card} skipping={skipping} onSkip={() => void skip()} />;
}

function GithubUpdateCard() {
  const toast = useToast();
  const [status] = useUpdateStatus(githubStatus, GITHUB_EVENT);
  const [skipped, setSkipped] = useState(readSkippedRelease);

  const skip = (version: string) => {
    if (!skipRelease(version)) {
      toast.error(null, text.couldntSkip);
      return;
    }
    setSkipped(version);
    toast.success(text.skippedToast);
  };

  const card = githubCard(status, skipped);
  return card && <UpdateCardBanner card={card} onSkip={() => skip(card.version ?? "")} />;
}

function UpdateCardBanner({ card, skipping, onSkip }: { card: UpdateCard; skipping?: boolean; onSkip: () => void }) {
  const toast = useToast();
  const [opening, setOpening] = useState(false);

  const update = async () => {
    setOpening(true);
    try {
      await (card.source === "store" ? openStorePage() : openReleasePage());
    } catch (failure) {
      toast.error(failure, card.source === "store" ? text.couldntOpenStore : text.couldntOpenRelease);
    } finally {
      setOpening(false);
    }
  };

  return (
    <StatusBanner kind="info" className="update-card" title={card.version ? text.readyVersion(card.version) : text.ready}
      action={<span className="row-inline">
        <Button size="sm" variant="primary" icon={ExternalLink} busy={opening} onClick={() => void update()}>{text.update}</Button>
        <Button size="sm" variant="ghost" busy={skipping} onClick={onSkip}>{text.skip}</Button>
      </span>}>
      {card.source === "store" ? text.cardStore : text.cardGithub(card.version ?? "", card.current)}
    </StatusBanner>
  );
}

/** Settings > About: opens the Check for updates page. */
export function CheckForUpdatesRow({ storeBuild }: { storeBuild: boolean }) {
  const router = useRouter();
  return (
    <SettingsRow icon={RefreshCw} title={text.rowTitle} info={{ title: text.rowTitle, text: storeBuild ? text.rowStore : text.rowGithub }}
      onClick={() => void router.navigate({ page: "updates" })} />
  );
}

/**
 * Settings > About > Check for updates: the installed version, the latest version, when it was
 * last checked, Check now, Update and the automatic check. The installer build shows its GitHub
 * check here as it was in Settings.
 */
export function CheckForUpdatesPage() {
  const build = useBuildStatus(60_000).data;
  if (!build) return <div className="page page-narrow settings"><Spinner /></div>;
  return (
    <div className="page page-narrow settings">
      <SettingsGroup title={text.groupTitle} id="updates" info={build.storeBuild ? { title: t.storeInfoTitle, text: text.storeNote } : undefined}>
        <SettingsRow icon={Info} title={text.installed} description={text.installedLine(build.version, build.storeBuild)} />
        {build.storeBuild ? <StoreUpdateRows /> : <UpdateCheckRows />}
      </SettingsGroup>
    </div>
  );
}

function StoreUpdateRows() {
  const toast = useToast();
  const [status, setStatus] = useUpdateStatus(storeStatus, STORE_EVENT);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!status) return null;

  const check = async () => {
    setChecking(true);
    try {
      setStatus(await checkStore());
      setError("");
    } catch (failure) {
      setError(humanError(failure) || text.couldntCheck);
    } finally {
      setChecking(false);
    }
  };

  const update = async () => {
    setOpening(true);
    try {
      await openStorePage();
    } catch (failure) {
      toast.error(failure, text.couldntOpenStore);
    } finally {
      setOpening(false);
    }
  };

  const changeAuto = async (enabled: boolean) => {
    setBusy(true);
    try {
      const next = await setStoreAuto(enabled);
      setStatus(next);
      toast.success(next.auto ? text.autoOnToast : text.autoOffToast);
    } catch (failure) {
      toast.error(failure, text.couldntChange);
    } finally {
      setBusy(false);
    }
  };

  const latest = latestLine(status);
  const latestText = latest.kind === "waiting" ? (latest.version ? text.latestWaitingVersion(latest.version) : text.latestWaiting)
    : latest.kind === "latest" ? text.latestThis : text.latestNever;
  return (
    <>
      <SettingsRow icon={Sparkles} title={text.latest}
        description={<span aria-live="polite">{status.skipped ? `${latestText} ${text.skippedNote}` : latestText}</span>}
        control={status.available && <Button size="sm" variant="primary" icon={ExternalLink} busy={opening} onClick={() => void update()}>{text.update}</Button>} />
      <ActionRow icon={RefreshCw} title={text.checkNow} busy={checking} onClick={() => void check()}
        description={<span aria-live="polite">{status.checkedAt ? text.checkedAgo(relativeTime(status.checkedAt).toLowerCase()) : text.latestNever}</span>} />
      {error && <div className="group-banner"><StatusBanner kind="error">{error}</StatusBanner></div>}
      <ToggleRow icon={CalendarClock} title={text.autoTitle} description={t.storeAutoRow} info={{ title: text.autoTitle, text: t.storeAutoInfo }}
        checked={status.auto} disabled={busy} onChange={(value) => void changeAuto(value)} />
    </>
  );
}
