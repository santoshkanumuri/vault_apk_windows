import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ExternalLink, Eye, EyeOff, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "../components/Button";
import { Avatar, EmptyState, SettingsRow } from "../components/Display";
import { InfoButton } from "../components/InfoButton";
import { iconHints } from "../lib/siteIcons";
import { ListRow } from "../components/ListRow";
import { Spinner } from "../components/Spinner";
import { StatusBanner } from "../components/Status";
import { useRouter } from "../app/router";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { call, type VaultEntry } from "../lib/api";
import { humanError } from "../lib/errors";
import { hostFromUrl, relativeTime } from "../lib/format";
import { healthView, IGNORED_KEY, parseIgnored, setIgnored, type HealthLogin, type HealthReason, type HealthReport, type OldLogin } from "../lib/passwordHealth";
import { passwordHealthText as text } from "../text/password-health";
import { settingsPagesText } from "../text/settings-pages";
import "./PasswordHealth.css";

/**
 * Password health (PWD-1): reused, weak and old passwords. The vault works the lists out on this PC
 * (password_health.rs) and sends ids, titles, sites and dates, never a password. Nothing goes to the
 * network. "Ignore" is kept on this PC only, by login id.
 */
const healthApi = {
  check: () => call<HealthReport>("password_health"),
  /** "Also used by N other logins" for the password being typed in the login editor. */
  reuseCount: (id: string | undefined, title: string, website: string, password: string) =>
    call<number>("password_reuse_count", { id: id ?? null, title, website, password }),
  /** Opens the login's own saved website; the vault looks the address up by id. */
  openWebsite: (id: string) => call<void>("open_login_website", { id }),
};

function readIgnored(): string[] {
  try { return parseIgnored(localStorage.getItem(IGNORED_KEY)); } catch { return []; }
}

function writeIgnored(ids: string[]) {
  try { localStorage.setItem(IGNORED_KEY, JSON.stringify(ids)); } catch { /* Kept for this session only. */ }
}

/** Settings > Password tools: the way in to the page, next to the other password checks. */
export function PasswordHealthSettingsRow() {
  const router = useRouter();
  return <SettingsRow icon={ShieldCheck} title={text.settingsRowTitle} description={settingsPagesText.healthRow} onClick={() => void router.navigate({ page: "health" })} />;
}

/** The Ctrl+K palette's command for the page. */
export function passwordHealthCommand(run: () => void) {
  return { id: "health", title: text.title, hint: text.paletteHint, icon: ShieldCheck, keywords: text.paletteKeywords, run };
}

export function PasswordHealthPage() {
  const { entries, unlocked, snapshot } = useVault();
  const router = useRouter();
  const toast = useToast();
  const [report, setReport] = useState<HealthReport | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [ignored, setIgnoredIds] = useState<string[]>(readIgnored);

  // Checked again whenever the vault changes (an edit here, a sync), so a fixed login leaves the
  // lists. Locking drops the result: the vault closes this page, and nothing here outlives it.
  useEffect(() => {
    if (!unlocked) { setReport(null); return; }
    let current = true;
    healthApi.check().then(
      (next) => { if (current) { setReport(next); setError(""); } },
      (failure) => { if (current) setError(humanError(failure, text.couldntCheck)); });
    return () => { current = false; };
  }, [unlocked, snapshot.revision, attempt]);

  const ignoredSet = useMemo(() => new Set(ignored), [ignored]);
  const vaultLogins = useMemo(() => entries.filter((entry) => entry.type === "PASSWORD"), [entries]);
  const view = useMemo(() => report ? healthView(report, ignoredSet, vaultLogins) : null, [report, ignoredSet, vaultLogins]);
  const named = useMemo(() => new Map((report?.logins ?? []).map((login) => [login.id, login] as const)), [report]);
  const known = useMemo(() => new Map(entries.map((entry) => [entry.id, entry] as const)), [entries]);

  const changeIgnored = (id: string, ignore: boolean) => setIgnoredIds((current) => {
    const next = setIgnored(current, id, ignore);
    writeIgnored(next);
    return next;
  });

  const ignore = (login: HealthLogin, section: string) => {
    changeIgnored(login.id, true);
    toast.success(text.ignoredToast(login.title || text.untitled), { action: { label: text.undo, run: () => changeIgnored(login.id, false) } });
    // The row leaves every list; keep the keyboard in the list it was in.
    window.requestAnimationFrame(() => (document.getElementById(section) ?? document.getElementById("health-ignored"))?.focus());
  };

  const stopIgnoring = (id: string) => {
    changeIgnored(id, false);
    // The row moves back to its lists; keep the keyboard on this list, or the first list if it closed.
    window.requestAnimationFrame(() => (document.getElementById("health-ignored") ?? document.getElementById("health-reused"))?.focus());
  };

  const openWebsite = (login: HealthLogin) => {
    healthApi.openWebsite(login.id).catch((failure) => toast.error(failure, text.couldntOpen));
  };

  const row = (login: HealthLogin | undefined, section: string, extra?: string) => login && (
    <HealthRow key={login.id} login={login} entry={known.get(login.id)} extra={extra}
      onOpen={() => void router.navigate({ page: "item", id: login.id })}
      actions={<>
        {login.canOpen && (
          <Button size="sm" variant="ghost" icon={ExternalLink} aria-label={text.changePasswordLabel(login.title || text.untitled, login.site)}
            title={text.changePasswordLabel(login.title || text.untitled, login.site)} onClick={() => openWebsite(login)}>{text.changePassword}</Button>
        )}
        <Button size="sm" variant="ghost" icon={EyeOff} aria-label={text.ignoreLabel(login.title || text.untitled)} title={text.ignoreLabel(login.title || text.untitled)}
          onClick={() => ignore(login, section)}>{text.ignore}</Button>
      </>} />
  );

  const allClear = view !== null && view.counts.reused + view.counts.weak + view.counts.old === 0;
  // An empty list says so, unless it is empty because of logins ignored on this PC.
  const none = (reason: HealthReason, empty: string) => view?.ignored.some((row) => row.reasons.includes(reason)) ? text.noneButIgnored : empty;

  return (
    <div className="page page-narrow health">
      <p className="health-intro">{text.intro}</p>
      {error && (
        <StatusBanner kind="error" action={<Button size="sm" onClick={() => setAttempt((count) => count + 1)}>{text.tryAgain}</Button>}>{error}</StatusBanner>
      )}
      {!report ? (!error && <div className="card card-padded center"><Spinner label={text.checking} /></div>)
        : report.checked === 0 && view?.ignored.length === 0 ? <div className="card"><EmptyState icon={ShieldCheck} title={text.noLogins} /></div>
        : view && <>
          {allClear ? <div className="card"><EmptyState icon={ShieldCheck} title={text.allGoodTitle}
            body={view.ignored.some((row) => row.reasons.length > 0) ? text.allGoodButIgnored : text.allGoodBody} /></div> : <>
            <StatusBanner kind="warning" title={text.attention(view.attention)}>{text.attentionBody}</StatusBanner>
            <HealthSection id="health-reused" title={text.reusedTitle} about={text.reusedAbout} count={view.counts.reused} none={none("reused", text.noneReused)}>
              {view.reused.map((group) => (
                <div key={group.id} className="card health-group">
                  <p className="health-group-title">
                    {text.reusedGroup(group.total)}{group.ignored > 0 ? ` · ${text.reusedGroupIgnored(group.ignored)}` : ""}
                  </p>
                  <ul className="list" aria-label={text.reusedGroup(group.total)}>
                    {group.logins.map((id) => row(named.get(id), "health-reused"))}
                  </ul>
                </div>
              ))}
            </HealthSection>
            <HealthSection id="health-weak" title={text.weakTitle} about={text.weakAbout} count={view.counts.weak} none={none("weak", text.noneWeak)}>
              {view.weak.length > 0 && <ul className="card list" aria-label={text.weakTitle}>{view.weak.map((id) => row(named.get(id), "health-weak"))}</ul>}
            </HealthSection>
            <HealthSection id="health-old" title={text.oldTitle} about={text.oldAbout} count={view.counts.old} none={none("old", text.noneOld)}>
              {view.old.length > 0 && <ul className="card list" aria-label={text.oldTitle}>{view.old.map((login) => row(named.get(login.id), "health-old", age(login)))}</ul>}
            </HealthSection>
          </>}
          {view.ignored.length > 0 && (
            <HealthSection id="health-ignored" title={text.ignoredTitle} about={text.ignoredAbout} count={view.ignored.length} none="" quiet>
              <ul className="card list" aria-label={text.ignoredTitle}>
                {view.ignored.map(({ id, reasons }) => {
                  const entry = known.get(id);
                  // A login with nothing to fix isn't in the report: draw it from the vault's list.
                  const login = named.get(id) ?? (entry && { id, title: entry.title, site: hostFromUrl(entry.tertiaryValue), canOpen: false });
                  if (!login) return null;
                  return (
                    <HealthRow key={id} login={login} entry={entry} extra={reasons.length ? reasonsText(reasons) : text.noIssues} subtitleExtraOnly
                      onOpen={() => void router.navigate({ page: "item", id })}
                      actions={<Button size="sm" variant="ghost" icon={Eye} aria-label={text.stopIgnoringLabel(login.title || text.untitled)}
                        title={text.stopIgnoringLabel(login.title || text.untitled)} onClick={() => stopIgnoring(id)}>{text.stopIgnoring}</Button>} />
                  );
                })}
              </ul>
            </HealthSection>
          )}
          <p className="detail-meta">{text.checked(report.checked)}</p>
        </>}
    </div>
  );
}

function age(login: OldLogin): string {
  const when = relativeTime(login.changedAt);
  return login.changed ? text.changedOn(when) : text.addedOn(when);
}

function reasonsText(reasons: HealthReason[]): string {
  return reasons.map((reason) => text.reasons[reason]).join(" · ");
}

function HealthSection({ id, title, about, count, none, quiet, children }: {
  id: string; title: string; about: string; count: number; none: string; quiet?: boolean; children?: ReactNode;
}) {
  return (
    <section className="health-section" aria-labelledby={id}>
      <div className="health-section-head">
        <h2 id={id} tabIndex={-1}>{title}</h2>
        {count > 0 && <span className={quiet ? "health-count is-quiet" : "health-count"}>{count}</span>}
        <InfoButton topic={title} title={title}>{about}</InfoButton>
      </div>
      {count === 0 && none ? <p className="card health-none">{none}</p> : children}
    </section>
  );
}

/** One login: opens it, and shows its username and site, never its password. */
function HealthRow({ login, entry, extra, subtitleExtraOnly, onOpen, actions }: {
  login: HealthLogin; entry: VaultEntry | undefined; extra?: string; subtitleExtraOnly?: boolean; onOpen: () => void; actions: ReactNode;
}) {
  const { highlight } = useRouter();
  const title = entry?.title || login.title || text.untitled;
  const subtitle = (subtitleExtraOnly ? [extra] : [entry?.primaryValue, login.site, extra]).filter(Boolean).join(" · ");
  return (
    <ListRow id={login.id} title={title} subtitle={subtitle || undefined} chevron={false} highlighted={highlight === login.id}
      leading={<Avatar title={title} site={(entry && iconHints(entry, []).site) || login.site || undefined} />}
      openLabel={text.openLogin(title)} onOpen={onOpen}
      trailing={<span className="health-actions">{actions}</span>} />
  );
}

/**
 * The login editor's "Also used by N other logins", for the password being typed. The vault
 * counts it (same rule as the page), a moment after typing stops.
 */
export function PasswordReuseHint({ id, title, website, password }: { id?: string; title: string; website: string; password: string }) {
  const { unlocked, snapshot } = useVault();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!password || !unlocked) { setCount(0); return; }
    let current = true;
    const timer = window.setTimeout(() => {
      healthApi.reuseCount(id, title, website, password).then(
        (next) => { if (current) setCount(next); },
        () => { if (current) setCount(0); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [id, title, website, password, unlocked, snapshot.revision]);
  if (!password || count === 0) return null;
  return (
    <p className="health-reuse-hint" role="status">
      <TriangleAlert aria-hidden="true" />
      <span>{text.alsoUsedBy(count)}</span>
    </p>
  );
}
