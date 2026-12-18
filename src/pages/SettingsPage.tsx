import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Activity, Clipboard, CloudUpload, CornerDownLeft, DatabaseBackup, FileKey, FileUp, Fingerprint, Flame, Globe, Info, Keyboard, KeyRound, LogOut, Monitor, Moon, Package, Palette, PlugZap, Puzzle, RefreshCw, RotateCcw, ShieldCheck, Sun, Timer, Trash2, Unplug } from "lucide-react";
import { KeepassImportDialog } from "./KeepassImport";
import { PasswordImportDialog } from "./PasswordImport";
import { accountText, codeText, driveBackupText, passwordImportText, strings } from "../strings";
import { Button } from "../components/Button";
import { SettingsGroup, SettingsRow } from "../components/Display";
import { Dialog } from "../components/Dialog";
import { ActionRow, ChoiceSelect, DangerRow, RowWarning, SelectRow, ToggleRow } from "../components/SettingsKit";
import { ExtensionDeveloperNote, GetExtensionLine, GetExtensionRow, InstallExtensionStep } from "./GetExtension";
import { resetUseCounts, setShowUseCounts, useShowUseCounts } from "../app/mostUsed";
import { mostUsedText } from "../text/most-used";
import { CheckForUpdatesRow } from "./UpdateReminders";
import { PasswordField, Segmented, TextField, Toggle } from "../components/Field";
import { StatusBanner, StatusChip, type StatusKind } from "../components/Status";
import { useConfirm } from "../app/confirm";
import { useBrowserStatus, useBuildStatus, useMembership, useSyncStatus } from "../app/hooks";
import { PendingLeaveChip, useLeaveGroup } from "./sync/Membership";
import { StartAtSignInRow } from "./StartAtSignInRow";
import { DuplicateLoginsRow } from "./DuplicatePasswords";
import { useRouter } from "../app/router";
import { ScreenCaptureRow } from "./ScreenCaptureRow";
import { RecoveryKitRows } from "./RecoveryKit";
import { clipboardChoices, usePreferences } from "../app/settings";
import { AUTO_LOCK_CHOICES, choiceFor, settingFor, type AutoLockChoice } from "../lib/autoLock";
import { autoLockText } from "../text/auto-lock";
import { AccentPicker, AppearancePreview, SurfacePicker } from "../components/AppearancePicker";
import { capInterval, confirmsFirst, DAY_MS, WEEK_MS } from "../lib/helloWindow";
import { DEFAULT_ACCENT, DEFAULT_SURFACE, useTheme, type ThemePreference } from "../app/theme";
import { OnlyShortcutInUse, ShortcutMovedNotice } from "./ShortcutNotice";
import { useToast } from "../app/toast";
import { useSiteIconsSetting } from "../app/siteIcons";
import { SignInsSettingRow } from "./signins/SignInsPage";
import { AuthenticatorImportRow } from "./AuthenticatorImport";
import { PlainExportRows } from "./PlainExport";
import { RestoreBackupRow } from "./RestoreBackup";
import { useVault } from "../app/vault";
import { api, type Browser, type BrowserFamily, type BrowserStatus, type DriveBackupStatus, type PasskeyProviderState, type AutoTypeStatus, type QuickSearchStatus } from "../lib/api";
import { localDate } from "../lib/backupFile";
import { driveBackupIndicator } from "../lib/driveBackup";
import { humanError } from "../lib/errors";
import { relativeTime } from "../lib/format";
import { managerLabel } from "../lib/deviceList";
import { offerExtension } from "../lib/extensionStores";
import { resolveSettingsSection, type SettingsRequest } from "../lib/settingsSections";
import { browserIndicator } from "../lib/syncState";
import { FORGOT_SECTION } from "../lib/forgotPassword";
import { ForgotPasswordDialog, useForgotPasswordDialog } from "./ForgotPassword";
import { forgotPasswordText } from "../text/forgot-password";
import { MasterPasswordMeter, masterPasswordRefusal, useChangePasswordRequest, useMasterPasswordVerdict } from "./MasterPasswordCheck";
import { PasswordHealthSettingsRow } from "./PasswordHealth";
import { SettingsHome } from "./SettingsHome";
import { browserExtensionText } from "../text/browser-extension";
import { settingsPagesText as t } from "../text/settings-pages";

/**
 * Settings: a list of pages (SettingsHome.tsx), each opened by its `section` name
 * (lib/settingsSections.ts). An old section name opens the page that holds its rows now, scrolled
 * to the row, and carries out its one-time request (Change master password, Make a new kit).
 */
export function SettingsPage({ section }: { section?: string }) {
  const target = resolveSettingsSection(section);

  useEffect(() => {
    if (!target.anchor) return;
    const timer = window.setTimeout(() => document.getElementById(`settings-${target.anchor}`)?.scrollIntoView({ block: "start" }), 50);
    return () => window.clearTimeout(timer);
  }, [target.anchor]);

  switch (target.page) {
    case null: return <SettingsHome />;
    case "lock": return <LockSettings request={target.request} />;
    case "kit": return <Subpage><RecoveryKitRows request={target.request === "recovery-kit"} /></Subpage>;
    case "autofill": return <Subpage><BrowserSection><AutoTypeGroup /></BrowserSection></Subpage>;
    case "passkeys": return <PasskeysSettings />;
    case "backup": return <Subpage><SettingsGroup><DriveBackupRow /><BackupRow /><RestoreBackupRow /></SettingsGroup></Subpage>;
    case "import": return <ImportSettings />;
    case "export": return <Subpage><SettingsGroup><PlainExportRows /></SettingsGroup></Subpage>;
    case "tools": return <Subpage><SettingsGroup><PasswordHealthSettingsRow /><DuplicateLoginsRow /></SettingsGroup></Subpage>;
    case "appearance": return <AppearanceSettings />;
    case "general": return <GeneralSettings />;
    case "about": return <AboutSettings />;
  }
}

function Subpage({ children }: { children: ReactNode }) {
  return <div className="page page-narrow settings">{children}</div>;
}

/** Security > Lock & unlock: how the vault opens, when it locks, and what may leave it. */
function LockSettings({ request }: { request?: SettingsRequest }) {
  const { autoLock, setAutoLock, clipboardSeconds, setClipboardSeconds } = usePreferences();
  const toast = useToast();
  const autoLockChoice = choiceFor(autoLock);
  const autoLockOptions = AUTO_LOCK_CHOICES.map((choice) => ({
    value: choice,
    label: choice === "never" ? autoLockText.choiceNever : choice === "windows" ? autoLockText.choiceWindows : autoLockText.choiceDelay(Number(choice)),
  }));
  const clipboardOptions = clipboardChoices.map((value) => ({ value: value as number, label: value === 0 ? codeText.never : `${value} s` }));

  const changeAutoLock = (choice: AutoLockChoice) => {
    const value = settingFor(choice);
    if (!value) return;
    setAutoLock(value);
    toast.success(value.minutes ? autoLockText.toastDelay(value.minutes) : value.withWindows ? autoLockText.toastWindows : autoLockText.toastNever);
  };

  const changeClipboard = (value: number) => {
    setClipboardSeconds(value);
    toast.success(value ? codeText.clipboardClearsAfterSWhileNuvori(value) : codeText.clipboardClearingOff);
  };

  return (
    <Subpage>
      <SettingsGroup title={t.groupUnlock}>
        <HelloRow />
        <ChangePasswordRow forgot={request === "forgot-password"} change={request === "change-master-password"} />
        <KeepSyncingWhileLockedRow />
      </SettingsGroup>
      <SettingsGroup title={t.groupLocking}>
        {/* Never keeps a short warning in view. */}
        <SelectRow icon={Timer} title={strings.autoLock} value={autoLockChoice} options={autoLockOptions} onChange={changeAutoLock}
          description={autoLockChoice === "never" ? <RowWarning>{t.autoLockNever}</RowWarning> : undefined}
          info={{ title: strings.autoLock, text: t.autoLockInfo }} />
      </SettingsGroup>
      <SettingsGroup title={t.groupPrivacy}>
        <SelectRow icon={Clipboard} title={strings.clearCopiedSecrets} value={clipboardSeconds} options={clipboardOptions} onChange={changeClipboard}
          info={{ title: strings.clearCopiedSecrets, text: t.clipboardInfo }} />
        <ScreenCaptureRow />
      </SettingsGroup>
    </Subpage>
  );
}

/** Data > Backup & restore. */
function DriveBackupRow() {
  const router = useRouter();
  const [status, setStatus] = useState<DriveBackupStatus | null>(null);
  useEffect(() => {
    let live = true;
    api.driveBackupStatus().then((next) => { if (live) setStatus(next); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const indicator = status ? driveBackupIndicator(status) : null;
  return (
    <SettingsRow icon={CloudUpload} title={driveBackupText.cardTitle} value={indicator ? <StatusChip kind={indicator.kind} label={indicator.label} /> : undefined}
      onClick={() => void router.navigate({ page: "backups" })} />
  );
}

/** Export encrypted backup (backup_export.rs): a .pvault file that Nuvori for Android restores. */
function BackupRow() {
  const toast = useToast();
  const [dialog, setDialog] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const close = () => { setDialog(false); setPassword(""); setError(""); };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) { setError(driveBackupText.enterPassword); return; }
    setBusy(true); setError("");
    try {
      const saved = await api.exportBackup(password, localDate());
      setPassword("");
      if (!saved) return;
      setDialog(false);
      toast.success(codeText.backupSavedAs(saved.fileName));
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, codeText.couldnTCreateTheBackup));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ActionRow icon={DatabaseBackup} title={strings.exportEncryptedBackup} description={t.exportBackupRow}
        info={{ title: strings.exportEncryptedBackup, text: t.exportBackupInfo }} onClick={() => { setError(""); setDialog(true); }} />
      <Dialog open={dialog} onClose={close} title={strings.protectBackup} locked={busy}
        description={strings.thisBackupWillAlwaysRequireThe}
        footer={<>
          <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
          <Button variant="primary" type="submit" form="backup-form" icon={DatabaseBackup} busy={busy}>{strings.saveBackup}</Button>
        </>}>
        <form id="backup-form" className="form-stack" onSubmit={(event) => void save(event)}>
          {error && <StatusBanner kind="error">{error}</StatusBanner>}
          <PasswordField label={strings.currentMasterPassword} value={password} onValue={setPassword} autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
          <p className="field-hint">{strings.aCloudFolderMayUploadThe}</p>
        </form>
      </Dialog>
    </>
  );
}

/** Data > Import: rows that open the import dialogs. */
function ImportSettings() {
  const [keepass, setKeepass] = useState(false);
  const [passwordImport, setPasswordImport] = useState(false);
  return (
    <Subpage>
      <SettingsGroup>
        <ActionRow icon={FileUp} title={passwordImportText.title} description={passwordImportText.row} onClick={() => setPasswordImport(true)} />
        <ActionRow icon={FileKey} title={strings.importFromKeepass} description={t.keepassRow} onClick={() => setKeepass(true)} />
        <AuthenticatorImportRow />
      </SettingsGroup>
      <KeepassImportDialog open={keepass} onClose={() => setKeepass(false)} />
      <PasswordImportDialog open={passwordImport} onClose={() => setPasswordImport(false)} />
    </Subpage>
  );
}

/** Autofill & passkeys > Passkeys: whether Windows offers Nuvori's passkeys, and the list of them. */
function PasskeysSettings() {
  const router = useRouter();
  const build = useBuildStatus(4000).data;
  return (
    <Subpage>
      <SettingsGroup>
        {build && <PasskeyProviderRow state={build.passkeyProvider} />}
        <SettingsRow icon={Fingerprint} title={t.savedPasskeys} onClick={() => void router.navigate({ page: "passkeys" })} />
      </SettingsGroup>
    </Subpage>
  );
}

/** App > Appearance: theme, colors and website icons. */
function AppearanceSettings() {
  const { preference, setPreference, resolved, accent, surface, pendingSync, setAppearance } = useTheme();
  const { snapshot } = useVault();
  const toast = useToast();

  const changeTheme = (value: ThemePreference) => {
    setPreference(value);
    toast.success(value === "system" ? codeText.themeFollowsWindows : `${value === "dark" ? "Dark" : "Light"} theme on`);
  };

  const changeAppearance = (nextAccent: string, nextSurface: string) => {
    setAppearance(nextAccent, nextSurface).catch((failure) => toast.error(failure, codeText.couldnTSaveTheColors));
  };

  return (
    <Subpage>
      <SettingsGroup>
        <SettingsRow icon={Palette} title={strings.theme}
          control={<Segmented label={strings.theme} size="sm" value={preference} onChange={changeTheme} options={[{ value: "system", label: codeText.system, icon: Monitor }, { value: "light", label: codeText.light, icon: Sun }, { value: "dark", label: codeText.dark, icon: Moon }]} />} />
      </SettingsGroup>
      {/* Colors are saved on this PC first; until the other devices have them, (i) says when they will. */}
      <SettingsGroup title={t.colorsInfoTitle} info={pendingSync && snapshot.enrolled ? { title: t.colorsInfoTitle, text: strings.savedOnThisPcYourOther } : undefined}>
        <div className="appearance-picker" id="settings-colors">
          <div>
            <div className="appearance-label">{strings.accentColor}</div>
            <AccentPicker value={accent} onSelect={(id) => changeAppearance(id, surface)} />
          </div>
          <div>
            <div className="appearance-label">{strings.background}</div>
            <SurfacePicker value={surface} accent={accent} mode={resolved} onSelect={(id) => changeAppearance(accent, id)} />
          </div>
          <AppearancePreview />
        </div>
        {(accent !== DEFAULT_ACCENT || surface !== DEFAULT_SURFACE) && (
          <ActionRow icon={RotateCcw} title={strings.resetToNuvoriGreen} onClick={() => changeAppearance(DEFAULT_ACCENT, DEFAULT_SURFACE)} />
        )}
      </SettingsGroup>
      <SettingsGroup>
        <SiteIconsRows />
      </SettingsGroup>
    </Subpage>
  );
}

/** App > General: starting with Windows, the search shortcut, the activity log and use counts; the resets last, in red. */
function GeneralSettings() {
  const router = useRouter();
  return (
    <Subpage>
      <SettingsGroup>
        <StartAtSignInRow />
        <QuickSearchRow />
        <SettingsRow icon={Activity} title={strings.activityLog} onClick={() => void router.navigate({ page: "activity" })} />
        <ShowUseCountsRow />
      </SettingsGroup>
      <SettingsGroup title={t.groupReset} id="settings-danger">
        <ResetUseCountsRow />
        <ResetVaultRow />
      </SettingsGroup>
    </Subpage>
  );
}

/** App > About: version, updates and how the vault is protected. */
function AboutSettings() {
  const build = useBuildStatus(4000).data;
  const protects = <><p>{strings.yourVaultIsEncryptedWithA}</p><p>{strings.theBrowserExtensionNeverSeesYour}</p></>;
  return (
    <Subpage>
      <SettingsGroup>
        <SettingsRow icon={Info} title={strings.nuvoriForWindows} description={build ? t.buildLine(build.version, build.storeBuild) : undefined} />
        {build?.storeBuild && build.installerBuildInstalled && <InstallerBuildRow />}
        {build && <CheckForUpdatesRow storeBuild={build.storeBuild} />}
        <SettingsRow icon={ShieldCheck} title={t.protects} info={{ title: t.protects, text: protects }} />
      </SettingsGroup>
    </Subpage>
  );
}

function HelloRow() {
  const { snapshot, setSnapshot } = useVault();
  const toast = useToast();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [dialog, setDialog] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { api.helloAvailable().then(setAvailable).catch(() => setAvailable(false)); }, []);

  const disable = async () => {
    setBusy(true);
    try {
      setSnapshot(await api.disableHello());
      toast.success(codeText.windowsHelloUnlockOff);
    } catch (failure) {
      toast.error(failure, codeText.couldnTTurnOffWindowsHello);
    } finally {
      setBusy(false);
    }
  };

  const enable = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) { setError(driveBackupText.enterPassword); return; }
    setBusy(true); setError("");
    try {
      const next = await api.enableHello(password);
      setPassword("");
      setDialog(false);
      setSnapshot(next);
      toast.success(codeText.windowsHelloIsReadyForYour);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, codeText.windowsHelloCouldnTBeSet));
    } finally {
      setBusy(false);
    }
  };

  // Why the switch can't turn on stays in view.
  const description = available === false && !snapshot.helloEnabled ? codeText.setUpAPinFaceOr : t.hello;

  return (
    <>
      <ToggleRow icon={ShieldCheck} title={strings.windowsHello} description={description} info={{ title: strings.windowsHello, text: t.helloInfo }}
        checked={snapshot.helloEnabled} disabled={busy || (!snapshot.helloEnabled && !available)}
        onChange={(on) => { if (on) { setError(""); setDialog(true); } else void disable(); }} />
      {snapshot.helloEnabled && <MasterPasswordAgainRow />}
      <Dialog open={dialog} onClose={() => { setDialog(false); setPassword(""); }} title={strings.turnOnWindowsHello} locked={busy}
        description={strings.confirmYourMasterPasswordWindowsWill}
        footer={<>
          <Button variant="ghost" onClick={() => { setDialog(false); setPassword(""); }} disabled={busy}>{strings.cancel}</Button>
          <Button variant="primary" type="submit" form="hello-form" busy={busy}>{strings.turnOn}</Button>
        </>}>
        <form id="hello-form" className="form-stack" onSubmit={(event) => void enable(event)}>
          {error && <StatusBanner kind="error">{error}</StatusBanner>}
          <PasswordField label={strings.masterPassword} value={password} onValue={setPassword} autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus />
        </form>
      </Dialog>
    </>
  );
}

/**
 * Change master password (Android Settings > Change master password). The vault stays unlocked:
 * only the key file changes (`change_master_password`). New passwords follow the create-vault rules.
 * "Don't remember it?" sets one with Windows Hello instead (ForgotPassword.tsx); `forgot` opens it
 * after the lock screen's Windows Hello choice. `change` opens it from the prompt after unlocking with
 * a master password that fails the rule (MasterPasswordCheck.tsx).
 */
function ChangePasswordRow({ forgot = false, change = false }: { forgot?: boolean; change?: boolean }) {
  const { snapshot } = useVault();
  const membership = useMembership();
  const toast = useToast();
  const [forgotOpen, setForgotOpen] = useForgotPasswordDialog(forgot, membership);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [replacement, setReplacement] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const verdict = useMasterPasswordVerdict(replacement);
  const mismatch = confirmation !== "" && confirmation !== replacement && confirmation.length >= replacement.length;
  useChangePasswordRequest(change && !snapshot.enrolled, setOpen);

  const close = () => { if (busy) return; setOpen(false); setCurrent(""); setReplacement(""); setConfirmation(""); setError(""); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!current) { setError(accountText.enterCurrent); return; }
    if (replacement.length < 12) { setError(accountText.tooShort); return; }
    if (replacement !== confirmation) { setError(accountText.passwordsDontMatch); return; }
    if (replacement === current) { setError(accountText.sameAsCurrent); return; }
    setBusy(true); setError("");
    try {
      const refusal = await masterPasswordRefusal(replacement);
      if (refusal) { setError(refusal); return; }
      await api.changeMasterPassword(current, replacement);
      setOpen(false); setCurrent(""); setReplacement(""); setConfirmation("");
      toast.success(accountText.changed);
    } catch (failure) {
      setCurrent("");
      setError(humanError(failure, accountText.failed));
    } finally {
      setBusy(false);
    }
  };

  const phone = managerLabel(membership.data?.managerName);
  return (
    <>
      {/* A paired PC's password changes on the phone: the row says where, (i) says the rest. */}
      {snapshot.enrolled
        ? <SettingsRow icon={KeyRound} title={accountText.changeMasterPassword} id={`settings-${FORGOT_SECTION}`} description={t.changePaired(phone)}
            info={{ title: accountText.changeMasterPassword, text: t.changePairedInfo(phone) }} />
        : <SettingsRow icon={KeyRound} title={accountText.changeMasterPassword} id={`settings-${FORGOT_SECTION}`} trailing="none" onClick={() => setOpen(true)} />}
      <Dialog open={open} onClose={close} title={accountText.changeMasterPassword} locked={busy}
        footer={<>
          <Button variant="ghost" onClick={close} disabled={busy}>{strings.cancel}</Button>
          <Button variant="primary" type="submit" form="change-password-form" busy={busy}
            disabled={!current || replacement.length < 12 || replacement !== confirmation || verdict.current?.acceptable === false}>{accountText.changePassword}</Button>
        </>}>
        <form id="change-password-form" className="form-stack" onSubmit={(event) => void submit(event)}>
          {error && <StatusBanner kind="error">{error}</StatusBanner>}
          {busy && <StatusBanner kind="info">{accountText.changing}</StatusBanner>}
          <PasswordField label={accountText.currentPassword} value={current} onValue={(value) => { setCurrent(value); setError(""); }}
            autoComplete="current-password" capsLockWarning disabled={busy} data-autofocus
            trailing={<button type="button" className="link-button" disabled={busy} onClick={() => { close(); setForgotOpen(true); }}>{forgotPasswordText.dontRemember}</button>} />
          <PasswordField label={accountText.newPassword} value={replacement} onValue={(value) => { setReplacement(value); setError(""); }}
            autoComplete="new-password" capsLockWarning disabled={busy} />
          <MasterPasswordMeter verdict={verdict.shown} />
          <PasswordField label={accountText.confirmNewPassword} value={confirmation} onValue={(value) => { setConfirmation(value); setError(""); }}
            autoComplete="new-password" disabled={busy} error={mismatch ? accountText.passwordsDontMatch : undefined} />
          <StatusBanner kind="warning">{accountText.cantReset}</StatusBanner>
          {snapshot.helloEnabled && <p className="muted">{accountText.hello}</p>}
        </form>
      </Dialog>
      <ForgotPasswordDialog open={forgotOpen} onClose={() => setForgotOpen(false)} managerName={membership.data?.managerName} />
    </>
  );
}

/**
 * "Keep syncing while Nuvori is locked", the same setting as on the Devices & sync page. A security
 * trade-off, so its warning stays in view while it's on. Only on a paired PC whose app has it.
 */
function KeepSyncingWhileLockedRow() {
  const { snapshot } = useVault();
  const toast = useToast();
  const sync = useSyncStatus(10000);
  const [busy, setBusy] = useState(false);
  const on = sync.data?.keepSyncingLocked;
  if (!snapshot.enrolled || on === undefined) return null;

  const change = async (enabled: boolean) => {
    setBusy(true);
    try {
      await api.setKeepSyncingLocked(enabled);
      toast.success(enabled ? codeText.syncsWhileLocked : codeText.stopsSyncingWhileLocked);
      await sync.reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTChangeThisSetting);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ToggleRow icon={RefreshCw} title={strings.keepSyncingWhileLocked} description={on ? <RowWarning>{t.keepSyncingWarning}</RowWarning> : undefined}
      info={{ title: strings.keepSyncingWhileLocked, text: strings.keepSyncingWhileLockedDescription }}
      checked={on} disabled={busy} onChange={(value) => void change(value)} />
  );
}

/**
 * "Ask for the master password" (hello_window.rs, Android Settings > Security): how long
 * Windows Hello may open the vault after the master password. Only while Windows Hello is on.
 */
function MasterPasswordAgainRow() {
  const { snapshot, setSnapshot } = useVault();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const current = capInterval(snapshot.masterPasswordIntervalMs);
  const choices = [{ value: 0, label: strings.everyUnlock }, { value: DAY_MS, label: strings.after1Day }, { value: WEEK_MS, label: strings.after1Week }];

  const change = async (next: number) => {
    if (next === current) return;
    // As on Android, a longer window is confirmed first.
    if (confirmsFirst(current, next) && !(await confirm({ title: strings.askForTheMasterPasswordLess, message: `${strings.youLlTypeYourMasterPassword} ${strings.forUpTo7DaysAnyone}`, confirmLabel: strings.askAfter1Week }))) return;
    setBusy(true);
    try {
      setSnapshot(await api.setMasterPasswordInterval(next));
      toast.success(strings.savedYourNextUnlockAsksFor);
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveTheSetting);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SelectRow icon={KeyRound} title={t.askAgainTitle} value={current} options={choices} disabled={busy} onChange={(value) => void change(value)}
      info={{ title: t.askAgainTitle, text: t.askAgainInfo }} />
  );
}

/** A shortcut another app owns, with another one to pick: stays in view. */
function ShortcutInUse({ shortcut }: { shortcut: string }) {
  return <span className="row-inline"><StatusChip kind="warning" label={strings.inUseByAnotherApp} /><span className="muted">{codeText.pickAnotherShortcutOrCloseThe(shortcut)}</span></span>;
}

/** Auto-type (auto_type.rs): off until turned on here. Its own group on Autofill & browser. */
function AutoTypeGroup() {
  const toast = useToast();
  const [status, setStatus] = useState<AutoTypeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.autoTypeStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  if (!status) return null;

  const change = async (enabled: boolean, preset?: string, pressEnter?: boolean) => {
    setBusy(true);
    try {
      const next = await api.setAutoType(enabled, preset, pressEnter);
      setStatus(next);
      if (next.state === "inUse") toast.error(codeText.isInUseByAnotherApp(next.shortcut));
      else if (pressEnter === undefined) toast.success(next.enabled ? `Auto-type: ${next.shortcut}` : codeText.autoTypeOff);
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setBusy(false);
    }
  };

  const description = status.state !== "inUse" ? t.autoTypeRow
    : status.presets.length < 2 ? <OnlyShortcutInUse shortcut={status.shortcut} />
    : <ShortcutInUse shortcut={status.shortcut} />;
  const presets = status.presets.map((preset) => ({ value: preset.id, label: preset.label }));
  return (
    <SettingsGroup title={t.groupDesktopApps}>
      <ToggleRow icon={Keyboard} title={strings.autoType} description={description} info={{ title: strings.autoType, text: t.autoTypeInfo(status.shortcut) }}
        checked={status.enabled} disabled={busy} onChange={(on) => void change(on)}
        extra={status.enabled && status.presets.length > 1 && <ChoiceSelect label={strings.autoTypeShortcut} value={status.preset} disabled={busy} options={presets} onChange={(preset) => void change(true, preset)} />}>
        {status.movedFrom && <ShortcutMovedNotice from={status.movedFrom} to={status.shortcut} onShown={api.autoTypeNoticeSeen} />}
      </ToggleRow>
      {status.enabled && <ToggleRow icon={CornerDownLeft} title={strings.pressEnterAfterTyping} description={t.pressEnterRow}
        info={{ title: strings.pressEnterAfterTyping, text: t.pressEnterInfo }}
        checked={status.pressEnter} disabled={busy} onChange={(on) => void change(true, undefined, on)} />}
    </SettingsGroup>
  );
}

/** "Show use counts" (this PC only, src/app/mostUsed.ts). */
function ShowUseCountsRow() {
  const show = useShowUseCounts();
  return (
    <ToggleRow icon={Flame} title={mostUsedText.showUseCounts} description={t.useCountsRow} info={{ title: mostUsedText.showUseCounts, text: t.useCountsInfo }}
      checked={show} onChange={setShowUseCounts} />
  );
}

/** "Reset use counts" (every device, src/app/mostUsed.ts), after the confirm dialog. */
function ResetUseCountsRow() {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const reset = async () => {
    if (!(await confirm({ title: mostUsedText.resetConfirmTitle, message: mostUsedText.resetConfirmMessage, confirmLabel: mostUsedText.reset, danger: true }))) return;
    setBusy(true);
    try { await resetUseCounts(); toast.success(mostUsedText.resetDone); } catch (failure) { toast.error(failure, mostUsedText.couldNotReset); } finally { setBusy(false); }
  };
  return <DangerRow icon={RotateCcw} title={mostUsedText.resetUseCounts} description={t.resetUseCountsRow} busy={busy} onClick={() => void reset()} />;
}

function SiteIconsRows() {
  const toast = useToast();
  const { enabled, apply } = useSiteIconsSetting();
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<Parameters<typeof apply>[0]>, done: string) => {
    setBusy(true);
    try { apply(await task()); toast.success(done); } catch (failure) { toast.error(failure, codeText.couldnTChangeWebsiteIcons); } finally { setBusy(false); }
  };
  return (
    <>
      <ToggleRow icon={Globe} title={strings.websiteIcons} info={{ title: t.websiteIconsInfoTitle, text: codeText.logosForPopularSitesAreBuilt }}
        checked={enabled} disabled={busy} onChange={(value) => void run(() => api.setSiteIcons(value), value ? codeText.websiteIconsOn : codeText.websiteIconsOff)} />
      {enabled && <ActionRow icon={Trash2} title={strings.removeSavedIcons} disabled={busy} onClick={() => void run(() => api.clearSiteIcons(), codeText.savedIconsRemoved)} />}
    </>
  );
}

function QuickSearchRow() {
  const toast = useToast();
  const [status, setStatus] = useState<QuickSearchStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.quickSearchStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  if (!status) return null;

  const change = async (enabled: boolean, preset?: string) => {
    setBusy(true);
    try {
      const next = await api.setQuickSearch(enabled, preset);
      setStatus(next);
      if (next.state === "inUse") toast.error(codeText.isInUseByAnotherApp(next.shortcut));
      else toast.success(next.enabled ? codeText.quickSearch(next.shortcut) : codeText.quickSearchShortcutOff);
    } catch (error) {
      toast.error(humanError(error));
    } finally {
      setBusy(false);
    }
  };

  const presets = status.presets.map((preset) => ({ value: preset.id, label: preset.label }));
  return (
    <ToggleRow icon={Keyboard} title={strings.quickSearchShortcut} description={status.state === "inUse" ? <ShortcutInUse shortcut={status.shortcut} /> : t.quickSearchRow}
      info={{ title: strings.quickSearchShortcut, text: t.quickSearchInfo(status.shortcut) }}
      checked={status.enabled} disabled={busy} onChange={(on) => void change(on)}
      extra={status.enabled && <ChoiceSelect label={strings.quickSearchShortcut} value={status.preset} disabled={busy} options={presets} onChange={(preset) => void change(true, preset)} />}>
      {status.movedFrom && <ShortcutMovedNotice from={status.movedFrom} to={status.shortcut} onShown={api.quickSearchNoticeSeen} />}
    </ToggleRow>
  );
}

/** One short line per state (none when the chip says it); the status chip stays, and (i) holds the rest. */
const PROVIDER_TEXT: Record<PasskeyProviderState, { description?: string; info: string; chip?: [StatusKind, string] }> = {
  on: { info: t.passkeysInfo, chip: ["success", t.on] },
  off: { description: t.passkeysOff, info: t.passkeysInfo },
  notRegistered: { description: t.passkeysNotRegistered, info: t.passkeysNotRegisteredInfo, chip: ["error", codeText.notAvailable] },
  unsupported: { description: t.passkeysUnsupported, info: codeText.thisVersionOfWindowsCanT, chip: ["neutral", codeText.notAvailable] },
  installerBuild: { description: t.passkeysInstallerBuild, info: t.passkeysInstallerBuildInfo, chip: ["neutral", codeText.storeBuildOnly] },
};

function PasskeyProviderRow({ state }: { state: PasskeyProviderState }) {
  const toast = useToast();
  const text = PROVIDER_TEXT[state];
  const open = async () => {
    try {
      await api.openWindowsSettings("passkeys");
      toast.info(codeText.turnOnNuvoriUnderPasskeyManagers2);
    } catch (failure) {
      toast.error(failure, codeText.couldnTOpenWindowsSettings);
    }
  };
  const info = { title: strings.passkeysInWindows, text: text.info };
  // Off: the row opens Windows Settings, where Nuvori is turned on.
  if (state === "off") return <SettingsRow icon={KeyRound} title={strings.passkeysInWindows} description={text.description} info={info} value={t.off} trailing="external" onClick={() => void open()} />;
  return <SettingsRow icon={KeyRound} title={strings.passkeysInWindows} description={text.description} info={info} control={text.chip && <StatusChip kind={text.chip[0]} label={text.chip[1]} />} />;
}

/** Store build only: the MSI or setup EXE build is installed too. Its data-loss warning stays in view. */
function InstallerBuildRow() {
  const toast = useToast();
  const open = async () => {
    try {
      await api.openWindowsSettings("apps");
    } catch (failure) {
      toast.error(failure, codeText.couldnTOpenWindowsSettings);
    }
  };
  return (
    <SettingsRow icon={Package} title={strings.installerBuildAlsoInstalled} description={<RowWarning>{t.installerBuildWarning}</RowWarning>}
      info={{ title: strings.installerBuildAlsoInstalled, text: t.installerBuildInfo }} value={strings.installedApps} trailing="external" onClick={() => void open()} />
  );
}

/** One row per detected browser. Renders nothing when the backend has no `list_browsers` (older build). */
/** `onAvailable` tells the section whether this list replaces the older Chrome/Edge/Brave chips. */
function BrowsersList({ reloadKey, onAvailable }: { reloadKey: number; onAvailable: (available: boolean) => void }) {
  const toast = useToast();
  const [browsers, setBrowsers] = useState<Browser[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    api.listBrowsers()
      .then((list) => { setBrowsers(list); onAvailable(list.length > 0); })
      .catch(() => { setBrowsers(null); onAvailable(false); });
  }, [reloadKey, onAvailable]);
  if (!browsers || !browsers.length) return null;

  const change = async (browser: Browser, patch: { connected?: boolean; askAtStart?: boolean; family?: BrowserFamily }) => {
    const before = browsers;
    setBusy(browser.id);
    setBrowsers(before.map((item) => item.id === browser.id ? { ...item, ...patch } : item)); // optimistic
    try {
      setBrowsers(await api.setBrowser(browser.id, patch));
      if (patch.connected !== undefined) toast.success(patch.connected ? codeText.connectedRestartItToUseThe(browser.name) : codeText.disconnected(browser.name));
    } catch (failure) {
      setBrowsers(before);
      toast.error(failure, codeText.couldnTChange(browser.name));
    } finally {
      setBusy(null);
    }
  };

  const families = [{ value: "", label: strings.builtOn }, { value: "chromium", label: strings.builtOnChromium }, { value: "firefox", label: strings.builtOnFirefox }];
  const offers = browsers.some((browser) => offerExtension(browser));
  const info = { title: t.browsersInfoTitle, text: <><p>{strings.restartABrowserAfterYouConnect}</p>{offers && <p>{browserExtensionText.opensInDefaultBrowser}</p>}</> };
  return (
    <SettingsGroup title={t.groupBrowsers} info={info}>
      {browsers.map((browser) => {
        const unknown = browser.family === "unknown";
        const status = !browser.connected ? codeText.notConnected : browser.lastSeen ? `Used ${relativeTime(browser.lastSeen).toLowerCase()}` : codeText.connectedNotUsedYet;
        const off = busy === browser.id;
        // A browser Nuvori doesn't know yet is connected only once its kind is picked.
        return (
          <SettingsRow key={browser.id} icon={Globe} title={browser.name} description={status}
            onRowClick={unknown || off ? undefined : () => void change(browser, { connected: !browser.connected })}
            control={<span className="row-inline">
              {unknown && <ChoiceSelect label={codeText.isBuiltOn(browser.name)} value="" options={families} disabled={off}
                onChange={(value) => { if (value) void change(browser, { family: value as BrowserFamily }); }} />}
              <Toggle label={codeText.connect(browser.name)} checked={browser.connected} disabled={off || unknown} onChange={(on) => void change(browser, { connected: on })} />
            </span>}>
            {browser.connected && <div className="browser-ask">
              <span id={`ask-${browser.id}`}>{strings.askForThePasswordWhenIt}</span>
              <Toggle label={codeText.askInWhenItStarts(browser.name)} checked={browser.askAtStart} disabled={off} onChange={(on) => void change(browser, { askAtStart: on })} />
            </div>}
            <GetExtensionLine browser={browser} />
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}

const BROWSER_NAMES: Record<string, string> = { chrome: "Chrome", edge: "Edge", brave: "Brave" };

/**
 * Autofill & browser: the extension's connection and sign-in memory, the browsers, `children`
 * (auto-type), then what helps when filling doesn't work.
 */
function BrowserSection({ children }: { children?: ReactNode }) {
  const { snapshot } = useVault();
  const toast = useToast();
  const [connecting, setConnecting] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const browser = useBrowserStatus(4000);
  const status: BrowserStatus | null = browser.data;
  const indicator = browserIndicator(snapshot, status, Boolean(browser.error));
  const hosts: Array<[keyof BrowserStatus["hosts"], string]> = [["chrome", "Chrome"], ["edge", "Edge"], ["brave", "Brave"]];
  // The Browsers list (newer apps) shows every browser; the old chips stay for older backends only.
  const [browserListShown, setBrowserListShown] = useState(false);
  const connect = async () => {
    setConnecting(true);
    try {
      const report = await api.connectBrowsers();
      const names = report.browsers.map((name) => BROWSER_NAMES[name] ?? name).join(", ");
      if (!report.browsers.length) toast.info(codeText.noChromeEdgeOrBraveWas);
      else if (report.changed) toast.success(codeText.connectedRestartTheBrowserToUse(names));
      else toast.success(codeText.alreadyConnected(names));
      await browser.reload?.();
      setReloadKey((key) => key + 1);
    } catch (failure) {
      toast.error(failure, codeText.couldnTConnectTheBrowsers);
    } finally {
      setConnecting(false);
    }
  };

  return (
    <>
      <SettingsGroup title={t.groupExtension} id="settings-browser">
        {/* The chip says whether Nuvori listens; a line only when the status can't be read. */}
        <SettingsRow icon={Puzzle} title={strings.connection} description={browser.error ? codeText.statusIsUnavailableInThisVersion : undefined}
          control={<StatusChip kind={indicator.kind} label={indicator.label} />} />
        {!browserListShown && <GetExtensionRow />}
        <SignInsSettingRow />
      </SettingsGroup>
      <BrowsersList reloadKey={reloadKey} onAvailable={setBrowserListShown} />
      {children}
      <SettingsGroup title={t.groupTroubleshooting}>
        <ActionRow icon={PlugZap} title={t.reconnectTitle} info={{ title: t.reconnectTitle, text: strings.letsTheNuvoriExtensionReachThis }}
          busy={connecting} onClick={() => void connect()} />
        {status && (
          <div className="settings-detail">
            {!browserListShown && <div className="chip-row" aria-label={strings.registeredBrowsers}>
              {hosts.map(([key, label]) => <StatusChip key={key} kind={status.hosts[key] ? "success" : "neutral"} label={`${label}${status.hosts[key] ? "" : " · not set up"}`} />)}
            </div>}
            <dl className="facts">
              <div><dt>{strings.lastContact}</dt><dd>{status.lastRequestAt ? relativeTime(status.lastRequestAt) : codeText.never}</dd></div>
              {status.lastAction && <div><dt>{strings.lastAction}</dt><dd>{status.lastAction}</dd></div>}
              <div><dt>{strings.requestsSinceUnlock}</dt><dd>{status.requestsSinceUnlock}</dd></div>
            </dl>
          </div>
        )}
        <details className="settings-detail guide">
          <summary>{strings.setUpTheExtension}</summary>
          <ol className="how-list">
            <InstallExtensionStep />
            <li>Nuvori connects the browsers when it starts. If a browser above shows <strong>{strings.notSetUp}</strong>, choose <strong>{t.reconnectTitle}</strong>.</li>
            <li>{strings.restartTheBrowserKeepNuvoriOpen}</li>
          </ol>
          <ExtensionDeveloperNote />
        </details>
      </SettingsGroup>
    </>
  );
}

/** Deletes this PC's vault after the master password and typing RESET. Last on General, in red. */
function ResetVaultRow() {
  const { setSnapshot } = useVault();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");

  const closeReset = () => { setResetOpen(false); setPassword(""); setTyped(""); setError(""); };

  const reset = async (event: FormEvent) => {
    event.preventDefault();
    if (typed !== "RESET") { setError(codeText.typeResetExactlyToConfirm); return; }
    if (!password) { setError(driveBackupText.enterPassword); return; }
    setBusy(true); setError("");
    try {
      const next = await api.resetVault(password);
      closeReset();
      router.reset();
      setSnapshot(next);
      toast.success(strings.thisPcSVaultWasDeleted);
    } catch (failure) {
      setPassword("");
      setError(humanError(failure, codeText.couldnTResetTheVault));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DangerRow icon={RotateCcw} title={strings.resetThisPcSVault} description={t.resetVaultRow} onClick={() => setResetOpen(true)} />
      <Dialog open={resetOpen} onClose={closeReset} title={strings.resetThisPcSVault2} locked={busy} size="sm"
        description={strings.thisCanTBeUndoneOn}
        footer={<>
          <Button variant="ghost" onClick={closeReset} disabled={busy}>{strings.cancel}</Button>
          <Button variant="danger" type="submit" form="reset-form" icon={LogOut} busy={busy} disabled={typed !== "RESET" || !password}>{strings.deleteThisPcSVault}</Button>
        </>}>
        <form id="reset-form" className="form-stack" onSubmit={(event) => void reset(event)}>
          {error && <StatusBanner kind="error">{error}</StatusBanner>}
          <PasswordField label={strings.masterPassword} value={password} onValue={setPassword} autoComplete="current-password" disabled={busy} data-autofocus />
          <TextField label={strings.typeResetToConfirm} value={typed} onValue={setTyped} autoComplete="off" spellCheck={false} disabled={busy} />
        </form>
      </Dialog>
    </>
  );
}

/**
 * The Danger zone. The Devices & sync page shows it with `stopOnly` (leave the sync group);
 * without it, it also holds Reset this PC's vault, which Settings shows under General > Reset.
 */
export function DangerZone({ resetOnly, stopOnly }: { resetOnly?: boolean; stopOnly?: boolean } = {}) {
  const { snapshot } = useVault();
  const membership = useMembership();
  const leave = useLeaveGroup(membership.data?.managerName);

  return (
    <SettingsGroup title={strings.dangerZone} id={stopOnly ? undefined : "settings-danger"}>
      {snapshot.enrolled && !resetOnly && <SettingsRow icon={Unplug} title={strings.leaveGroup} description={strings.stopSyncingKeepThisPcS} danger control={<Button size="sm" variant="ghost" className="btn-danger-text" onClick={() => void leave.run(() => membership.reload())} busy={leave.busy}>{strings.leaveGroup}</Button>} />}
      {!snapshot.enrolled && !resetOnly && membership.data?.pendingLeave && <SettingsRow icon={Unplug} title={strings.leftTheSyncGroup} description={strings.yourPhoneIsToldTheNext} control={<PendingLeaveChip membership={membership.data} />} />}
      {!stopOnly && <ResetVaultRow />}
      {leave.dialog}
    </SettingsGroup>
  );
}
