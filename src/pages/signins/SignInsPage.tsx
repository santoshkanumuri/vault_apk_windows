import { useEffect, useMemo, useRef, useState } from "react";
import { KeyRound, LogIn, Pencil, SearchX, Trash2 } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { Avatar, EmptyState } from "../../components/Display";
import { Dialog } from "../../components/Dialog";
import { TextField } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useNow } from "../../app/hooks";
import { useRouteState, useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, onSignInsChanged, type SignIn, type SignInsState } from "../../lib/api";
import { cx, formatDateTime, plural, relativeTime } from "../../lib/format";
import { accountProblem, accountsOf, forLogin, groupBySite, providerName, providersOf } from "../../lib/signIns";
import { DropdownChip } from "../../components/DropdownChip";
import { TopbarTools } from "../../app/topbar";
import { revealFromSearch, useSearchTarget } from "../../app/searchTarget";
import { searchText } from "../../text/search";
import marks from "../../lib/sign-in-marks.json";
import "./signins.css";
import { ToggleRow } from "../../components/SettingsKit";
import { InfoButton } from "../../components/InfoButton";
import { settingsPagesText } from "../../text/settings-pages";
import { pagesCleanupText } from "../../text/pages-cleanup";
import "../pages-cleanup.css";
import { codeText, strings } from "../../strings";

type Mark = { title: string; hex: string; path?: string; letter?: string; squares?: string[] };
const MARKS = marks.marks as Record<string, Mark>;

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/**
 * The provider's mark (Simple Icons, CC0) or its letter, in its brand color. It only names the sign-in method.
 * `badge`: a round sign-in arrow on its lower right corner ("you signed in with this"), as in the browser
 * extension and on Android, so a row needs no "signed in with" words.
 */
export function ProviderMark({ provider, size = 28, badge = false }: { provider: string; size?: number; badge?: boolean }) {
  const mark = MARKS[provider];
  const hex = mark?.hex ?? "737373";
  const ink = luminance(hex) < 0.4 ? "#FFFFFF" : "#111111";
  return (
    <span className={cx("provider-mark", luminance(hex) < 0.02 && "is-dark", luminance(hex) > 0.85 && "is-light")} style={{ width: size, height: size, background: `#${hex}`, color: ink, fontSize: Math.round(size * 0.48) }} aria-hidden="true">
      {mark?.squares ? (
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} focusable="false">
          {mark.squares.map((color, index) => <rect key={index} x={index % 2 ? 12.5 : 0.5} y={index < 2 ? 0.5 : 12.5} width={11} height={11} fill={`#${color}`} />)}
        </svg>
      ) : mark?.path ? <svg viewBox="0 0 24 24" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} focusable="false"><path d={mark.path} fill={ink} /></svg> : (mark?.letter ?? providerName(provider).slice(0, 1))}
      {badge && (
        <span className="provider-badge" style={{ width: Math.max(10, Math.round(size * 0.5)), height: Math.max(10, Math.round(size * 0.5)) }}>
          <LogIn size={Math.round(Math.max(10, size * 0.5) * 0.7)} strokeWidth={3} aria-hidden="true" />
        </span>
      )}
    </span>
  );
}

/** Loads the list and reloads it when the extension remembers a new sign-in. */
export function useSignIns() {
  const [state, setState] = useState<SignInsState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const reload = useMemo(() => async () => {
    setLoading(true);
    try { setState(await api.signIns()); setError(null); } catch (failure) { setError(failure); } finally { setLoading(false); }
  }, []);
  useEffect(() => {
    void reload();
    return onSignInsChanged(() => void reload());
  }, [reload]);
  return { state, setState, error, loading, reload };
}

const NO_ACCOUNT = "\u0000none";

/**
 * Sign-ins: which "Continue with <provider>" and which account the user used on each site, as the
 * browser extension remembered them (with the user's OK). Grouped by site (registrable domain). The
 * provider and account filters sit in the topbar; finding a site is the search palette's (Ctrl+F),
 * which opens the site here.
 */
export function SignInsPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { entries } = useVault();
  const now = useNow(60_000);
  const { state, setState, error, loading, reload } = useSignIns();
  const [provider, setProvider] = useRouteState("provider", "");
  const [account, setAccount] = useRouteState("account", "");
  const [editing, setEditing] = useState<SignIn | null>(null);
  const [busy, setBusy] = useState(false);

  const items = state?.items ?? [];
  const groups = useMemo(() => groupBySite(items, { provider, account }), [items, provider, account]);
  const providers = providersOf(items);
  const accounts = accountsOf(items);
  const counts = useMemo(() => new Map(providers.map((id) => [id, items.filter((item) => item.provider === id).length])), [items, providers]);
  const unknownAccounts = items.some((item) => !item.account);
  const filtered = Boolean(provider || account);
  const shown = groups.reduce((sum, group) => sum + group.methods.length, 0);
  const list = useRef<HTMLUListElement>(null);
  const { id: site, done: siteShown } = useSearchTarget("signin");

  // A site the search palette opened: show it even when a filter here hides it, then bring it into view.
  useEffect(() => {
    if (!site || !state) return;
    if (!groups.some((group) => group.site === site) && filtered) { setProvider(""); setAccount(""); return; }
    siteShown();
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>("li.signin-site") ?? []).find((element) => element.dataset.site === site);
    if (row) revealFromSearch(row);
  }, [site, state, groups, filtered, siteShown, setProvider, setAccount]);

  const apply = async (task: () => Promise<SignInsState>, done?: string, failed = "Couldn't change the sign-in method.") => {
    setBusy(true);
    try { setState(await task()); if (done) toast.success(done); return true; } catch (failure) { toast.error(failure, failed); return false; } finally { setBusy(false); }
  };

  const remove = async (item: SignIn) => {
    const who = item.account ? ` (${item.account})` : "";
    if (!(await confirm({ title: codeText.forgetOn(providerName(item.provider), who, item.site), message: codeText.nuvoriStopsRemindingYouAboutIt, confirmLabel: codeText.forget, danger: true }))) return;
    await apply(() => api.deleteSignIn(item.id), codeText.signInMethodForgotten, codeText.couldnTForgetThisSignIn);
  };

  const loginTitle = (id: string) => entries.find((entry) => entry.id === id)?.title || "Login";

  return (
    <div className="page page-narrow signins-page">
      <p className="toolbar-text page-intro">
        {pagesCleanupText.signInsLine}
        <InfoButton topic={pagesCleanupText.signInsInfoTitle} title={pagesCleanupText.signInsInfoTitle}>{strings.whenYouSignInToA}</InfoButton>
      </p>
      {state && !state.enabled && (
        <StatusBanner kind="info" title={strings.rememberingSignInMethodsIsOff}
          action={<Button size="sm" busy={busy} onClick={() => void apply(() => api.setSignIns(true), codeText.signInMethodsOn)}>{strings.turnOn}</Button>}>{strings.theExtensionDoesnTWatchSign}</StatusBanner>
      )}
      {items.length > 0 && (
        <TopbarTools count={searchText.count(shown, items.length)}>
          {providers.length > 1 && (
            <DropdownChip label={searchText.provider} value={provider} onChange={setProvider}
              options={[{ value: "", label: searchText.allProviders }, ...providers.map((id) => ({ value: id as string, label: providerName(id), hint: String(counts.get(id) ?? 0) }))]} />
          )}
          <DropdownChip label={strings.account} value={account} onChange={setAccount}
            options={[{ value: "", label: strings.allAccounts }, ...accounts.map((value) => ({ value, label: value })), ...(unknownAccounts ? [{ value: NO_ACCOUNT, label: strings.accountNotKnown }] : [])]} />
        </TopbarTools>
      )}

      {loading && !state ? <div className="card card-padded center"><Spinner label={strings.loadingSignInMethods} /></div>
        : error && !state ? (
          <div className="card"><EmptyState icon={LogIn} title={strings.signInMethodsUnavailable} body="Nuvori couldn't read them from your vault. Try again; if it keeps failing, restart Nuvori."
            action={<Button onClick={() => void reload()}>{strings.tryAgain}</Button>} /></div>
        ) : items.length === 0 ? (
          <div className="card"><EmptyState icon={LogIn} title={strings.noSignInMethodsYet}
            body={pagesCleanupText.signInsEmpty} /></div>
        ) : groups.length === 0 ? (
          <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} body={searchText.noneMatch}
            action={filtered ? <Button onClick={() => { setProvider(""); setAccount(""); }}>{strings.clearFilters}</Button> : undefined} /></div>
        ) : (
          <>
            <ul className="signin-groups" aria-label={strings.signInMethodsBySite} ref={list}>
              {groups.map((group) => {
                const logins = state?.logins[group.site] ?? [];
                return (
                  <li key={group.site} className="card signin-site" data-site={group.site} tabIndex={-1}>
                    <div className="signin-site-head">
                      <Avatar title={group.site} site={group.site} size="sm" />
                      <h2 className="signin-site-name">{group.site}</h2>
                      {logins.length > 0 && (
                        <span className="signin-logins">
                          {logins.slice(0, 2).map((id) => (
                            <Button key={id} size="sm" variant="ghost" icon={KeyRound} onClick={() => void router.navigate({ page: "item", id })}>{loginTitle(id)}</Button>
                          ))}
                          {logins.length > 2 && <span className="muted">+{logins.length - 2}</span>}
                        </span>
                      )}
                    </div>
                    <ul className="signin-methods" aria-label={codeText.signInMethodsFor(group.site)}>
                      {group.methods.map((item) => (
                        <li key={item.id} className="signin-method">
                          <ProviderMark provider={item.provider} size={30} />
                          <span className="signin-text">
                            <span className="signin-title">{providerName(item.provider)}{item.account ? <span className="signin-account"> · {item.account}</span> : <span className="signin-unknown">{strings.accountNotKnown2}</span>}</span>
                            <span className="signin-meta">
                              Last used <time dateTime={new Date(item.lastUsedAt).toISOString()} title={formatDateTime(item.lastUsedAt)}>{relativeTime(item.lastUsedAt, now).replace(/^Just/, "just").replace(/^Yesterday/, "yesterday")}</time>
                              {" · "}{plural(item.useCount, "time")}
                            </span>
                          </span>
                          <span className="signin-actions">
                            <IconButton label={item.account ? codeText.editAccountForOn(providerName(item.provider), group.site) : codeText.addAccountForOn(providerName(item.provider), group.site)} icon={Pencil} onClick={() => setEditing(item)} disabled={busy} />
                            <IconButton label={codeText.forgetOn2(providerName(item.provider), group.site)} icon={Trash2} className="btn-danger-text" onClick={() => void remove(item)} disabled={busy} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      <p className="detail-meta">{strings.keptInYourEncryptedVaultOn}</p>
      <AccountDialog item={editing} busy={busy} onClose={() => setEditing(null)}
        onSave={async (value) => { if (editing && (await apply(() => api.editSignIn(editing.id, value), codeText.accountSaved, codeText.couldnTSaveTheAccount))) setEditing(null); }} />
    </div>
  );
}

function AccountDialog({ item, busy, onClose, onSave }: { item: SignIn | null; busy: boolean; onClose: () => void; onSave: (account: string) => Promise<void> }) {
  const [value, setValue] = useState("");
  useEffect(() => { if (item) setValue(item.account); }, [item]);
  const problem = accountProblem(value);
  return (
    <Dialog open={item !== null} title={item?.account ? codeText.editAccount : codeText.addAccount} description={item ? codeText.on(providerName(item.provider), item.site) : undefined} onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{strings.cancel}</Button>
        <Button variant="primary" busy={busy} disabled={problem !== null} onClick={() => void onSave(value)}>{strings.save}</Button>
      </>}>
      <form onSubmit={(event) => { event.preventDefault(); if (!problem) void onSave(value); }}>
        <TextField label={strings.account} value={value} onValue={setValue} maxLength={256} autoComplete="off" spellCheck={false} error={problem ?? undefined}
          hint={strings.theEmailAddressOrUserName} autoFocus />
      </form>
    </Dialog>
  );
}

/** A login's detail page: the sign-in methods remembered for its site. Nothing when there are none. */
export function LoginSignIns({ loginId }: { loginId: string }) {
  const router = useRouter();
  const { state } = useSignIns();
  const methods = forLogin(state, loginId);
  if (!methods.length) return null;
  return (
    <section className="card card-padded login-signins" aria-labelledby={`signins-${loginId}`}>
      <h2 id={`signins-${loginId}`} className="login-signins-title">{strings.alsoSignsInWith}</h2>
      <ul className="signin-methods">
        {methods.slice(0, 4).map((item) => (
          <li key={item.id} className="signin-method is-compact" aria-label={`Signed in with ${providerName(item.provider)}${item.account ? ` as ${item.account}` : ""}, last used ${relativeTime(item.lastUsedAt).toLowerCase()}`}>
            <ProviderMark provider={item.provider} size={24} badge />
            <span className="signin-text">
              <span className="signin-title">{item.account || providerName(item.provider)}</span>
              <span className="signin-meta">{codeText.lastUsed2(relativeTime(item.lastUsedAt).toLowerCase())}</span>
            </span>
          </li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" icon={LogIn} onClick={() => void router.navigate({ page: "signins" })}>{strings.allSignInMethods}</Button>
    </section>
  );
}

/** Settings: the switch next to Website icons. */
export function SignInsSettingRow() {
  const toast = useToast();
  const { state, setState } = useSignIns();
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  const change = async (enabled: boolean) => {
    setBusy(true);
    try { setState(await api.setSignIns(enabled)); toast.success(enabled ? codeText.signInMethodsOn : codeText.signInMethodsOff); }
    catch (failure) { toast.error(failure, codeText.couldnTChangeTheSetting); }
    finally { setBusy(false); }
  };
  return (
    <ToggleRow icon={LogIn} title={strings.rememberSignInMethods} description={settingsPagesText.signInsRow}
      info={{ title: strings.rememberSignInMethods, text: settingsPagesText.signInsInfo }}
      checked={state.enabled} disabled={busy} onChange={(value) => void change(value)} />
  );
}
