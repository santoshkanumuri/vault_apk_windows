import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { SearchContext, type SearchApi, type SearchScope } from "./search";
import { HideCovers } from "./covers";
import { Activity, ArchiveRestore, ArrowLeft, BookOpen, Clock3, CircleHelp, CreditCard, Ellipsis, FileText, Fingerprint, House, KeyRound, Layers, LockKeyhole, LogIn, MonitorSmartphone, Moon, Search, Settings, Sun, UserRound, type LucideIcon } from "lucide-react";
import { IconButton } from "../components/Button";
import { api, onQuickSearch, type AutoTypeTarget } from "../lib/api";
import { Kbd } from "../components/Display";
import { BrandMark } from "../pages/Unlock";
import { HomePage } from "../pages/Home";
import { ItemsListPage } from "../pages/items/ItemsList";
import { CardsPage } from "../pages/cards/CardsPage";
import { ItemDetailPage } from "../pages/items/ItemDetail";
import { ItemEditorPage } from "../pages/items/ItemEditor";
import { CardEditorPage } from "../pages/cards/CardEditorPage";
import { CodesPage } from "../pages/codes/CodesPage";
import { PinsPage } from "../pages/pins/PinsPage";
import { KeypadIcon } from "../pages/pins/PinParts";
import { usePins } from "../pages/pins/PinsProvider";
import { pinsText } from "../text/pins";
import { PasskeysPage } from "../pages/passkeys/PasskeysPage";
import { SignInsPage } from "../pages/signins/SignInsPage";
import { LockGate } from "../pages/lock/LockGate";
import { NoteDetailPage, NoteEditorPage, NotesListPage } from "../pages/notes/Notes";
import { GroupsPage } from "../pages/groups/GroupsPage";
import { GroupPage } from "../pages/groups/GroupPage";
import { SyncPage } from "../pages/sync/SyncPage";
import { ConflictsPage } from "../pages/sync/ConflictsPage";
import { HelpPage } from "../pages/Help";
import { helpText } from "../lib/help";
import { SettingsPage } from "../pages/SettingsPage";
import { ActivityPage } from "../pages/ActivityPage";
import { MorePage } from "../pages/MorePage";
import { TrashPage } from "../pages/TrashPage";
import { BackupsPage } from "../pages/Backups";
import { CheckForUpdatesPage, UpdateReminderPage } from "../pages/UpdateReminders";
import { updateRemindersText } from "../text/update-reminders";
import { NewBrowserPage } from "../pages/NewBrowser";
import { newBrowserText } from "../text/new-browser";
import { codeText, driveBackupText } from "../strings";
import { AutoTypePicker } from "../components/AutoTypePicker";
import { MasterPasswordSwitchPrompt } from "../pages/sync/MasterPasswordSwitch";
import { WeakMasterPasswordPrompt } from "../pages/MasterPasswordCheck";
import { RecoveryKitNotice } from "../pages/RecoveryKit";
import { SearchPalette } from "../pages/SearchPalette";
import { PaneFrame } from "../pages/panes/PaneFrame";
import { PasswordHealthPage } from "../pages/PasswordHealth";
import { passwordHealthText } from "../text/password-health";
import { categories, categoryForType, type Category } from "../lib/entries";
import { cx } from "../lib/format";
import { useLock } from "./hooks";
import { saveLastScreen } from "../lib/lastScreen";
import { isTransient, routeKey, useRouter, type Route } from "./router";
import { settingsTitle } from "../lib/settingsSections";
import { usePreferences } from "./settings";
import { useTheme } from "./theme";
import { useToast } from "./toast";
import { useVault } from "./vault";
import { TopbarProvider, TopbarTitle, TopbarToolsSlot } from "./topbar";
import { groupsText } from "../text/groups";
import { searchText } from "../text/search";
import { strings } from "../strings";

type NavItem = { id: string; label: string; icon: LucideIcon; route: Route };

const primaryNav: NavItem[] = [
  { id: "home", label: codeText.home, icon: House, route: { page: "home" } },
  { id: "cards", label: codeText.cards, icon: CreditCard, route: { page: "list", category: "cards" } },
  { id: "logins", label: codeText.passwords, icon: KeyRound, route: { page: "list", category: "logins" } },
  { id: "codes", label: strings.codes, icon: Clock3, route: { page: "codes" } },
  { id: "pins", label: pinsText.title, icon: KeypadIcon, route: { page: "pins" } },
  { id: "notes", label: strings.notes, icon: FileText, route: { page: "notes" } },
  { id: "questions", label: codeText.questions, icon: CircleHelp, route: { page: "list", category: "questions" } },
  { id: "autofill", label: codeText.autofill, icon: UserRound, route: { page: "list", category: "autofill" } },
  { id: "signins", label: "Sign-ins", icon: LogIn, route: { page: "signins" } },
  { id: "passkeys", label: strings.passkeys, icon: Fingerprint, route: { page: "passkeys" } },
  { id: "groups", label: groupsText.title, icon: Layers, route: { page: "groups" } }
];
const secondaryNav: NavItem[] = [
  { id: "sync", label: codeText.devicesSync, icon: MonitorSmartphone, route: { page: "sync" } },
  { id: "activity", label: strings.activity, icon: Activity, route: { page: "activity" } },
  { id: "trash", label: strings.recentlyDeleted, icon: ArchiveRestore, route: { page: "trash" } },
  { id: "settings", label: strings.settings, icon: Settings, route: { page: "settings" } },
  { id: "help", label: helpText.title, icon: BookOpen, route: { page: "help" } }
];
const bottomNav: NavItem[] = [
  primaryNav[0], primaryNav[1], primaryNav[2], primaryNav.find((item) => item.id === "codes") ?? primaryNav[3],
  { id: "more", label: codeText.more, icon: Ellipsis, route: { page: "more" } }
];


/** Which nav entry is "current" for any route, including details and editors. */
function sectionFor(route: Route, entryCategory: (id: string) => Category | undefined): string {
  switch (route.page) {
    case "list": return route.category;
    case "codes": return "codes";
    case "item": return entryCategory(route.id) ?? "home";
    case "edit": return route.category;
    case "notes": case "note": case "note-edit": return "notes";
    case "group": return "groups";
    case "conflicts": return "sync";
    case "updates": return "settings";
    case "update-reminder": case "new-browser": return "home";
    default: return route.page;
  }
}

export function Shell() {
  const router = useRouter();
  const { route, canGoBack, back, scrollElement, scrollPositions, direction, highlight } = router;
  const { entries } = useVault();
  const { resolved, toggle } = useTheme();
  const toast = useToast();
  const lock = useLock();
  const { add: addPin } = usePins();
  const { autoLockMinutes } = usePreferences();
  const [searchOpen, setSearchOpen] = useState(false);
  // The quick search shortcut opened the palette from another app: a copy hides the window again.
  const [searchFromShortcut, setSearchFromShortcut] = useState(false);
  // The window in front at that key press, for the palette's "For Steam" group. Memory only, and
  // dropped when the palette closes (lib/paletteWindow.ts).
  const [searchWindow, setSearchWindow] = useState<AutoTypeTarget | null>(null);
  // Ctrl+K searches everything, Ctrl+F the page it's pressed on (pages/SearchPalette.tsx).
  const [searchScope, setSearchScope] = useState<SearchScope>("all");
  // A tag chip opens the palette with the tag typed in.
  const [searchQuery, setSearchQuery] = useState("");
  const key = routeKey(route);
  const entryCategory = useCallback((id: string) => {
    const entry = entries.find((item) => item.id === id);
    return entry ? categoryForType(entry.type) : undefined;
  }, [entries]);
  const section = sectionFor(route, entryCategory);
  const bottomSection = bottomNav.some((item) => item.id === section) ? section : "more";

  const openSearch = useCallback((scope: SearchScope = "all", query = "") => { setSearchScope(scope); setSearchQuery(query); setSearchWindow(null); setSearchOpen(true); }, []);
  const searchApi = useMemo<SearchApi>(() => ({ open: openSearch, scope: searchScope, query: searchQuery }), [openSearch, searchScope, searchQuery]);

  // The system-wide quick search shortcut. The app only tells us it was pressed recently (the
  // window is unlocked here, so the lock was never bypassed). Pressed again with the palette open,
  // it hides the window.
  const searchOpenRef = useRef(false);
  searchOpenRef.current = searchOpen;
  useEffect(() => {
    const handle = async (hadFocus: boolean) => {
      const requested = await api.takeQuickSearchRequest().catch(() => false);
      if (!requested) return;
      const front = await api.takeQuickSearchWindow().catch(() => null);
      if (hadFocus && searchOpenRef.current) {
        setSearchOpen(false);
        setSearchFromShortcut(false);
        setSearchWindow(null);
        void api.hideMainWindow().catch(() => {});
      } else if (!document.querySelector("dialog[open]")) {
        setSearchFromShortcut(!hadFocus);
        setSearchWindow(hadFocus ? null : front);
        setSearchScope("all");
        setSearchQuery("");
        setSearchOpen(true);
      } else if (!hadFocus && searchOpenRef.current) { setSearchFromShortcut(true); setSearchWindow(front); }
    };
    void handle(false);
    return onQuickSearch((hadFocus) => void handle(hadFocus));
  }, []);
  const toggleTheme = () => {
    const next = toggle();
    toast.success(next === "dark" ? codeText.darkThemeOn : codeText.lightThemeOn);
  };

  // Restore scroll per route: back/root navigation returns to the saved position, forward starts at the top.
  useLayoutEffect(() => {
    const element = scrollElement.current;
    if (!element) return;
    const saved = scrollPositions.current.get(key);
    const target = direction.current !== "forward" && saved !== undefined ? saved : 0;
    element.scrollTop = target;
    const frame = window.requestAnimationFrame(() => {
      if (Math.abs(element.scrollTop - target) > 1) element.scrollTop = target;
      if (direction.current === "back" && highlight) {
        const row = element.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(highlight)}"]`);
        if (row) {
          const box = row.getBoundingClientRect();
          const view = element.getBoundingClientRect();
          if (box.top < view.top || box.bottom > view.bottom) row.scrollIntoView({ block: "nearest" });
          row.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
          return;
        }
      }
      // Keep the focus a new page set itself (an editor's first field); otherwise start at the page.
      if (direction.current !== "back" && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Global shortcuts: search, lock, new item, back.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const dialogOpen = document.querySelector("dialog[open]") !== null;
      const ctrl = event.ctrlKey || event.metaKey;
      const lowerKey = event.key.toLowerCase();
      if (ctrl && !event.shiftKey && !event.altKey && (lowerKey === "k" || lowerKey === "f")) {
        event.preventDefault();
        if (!dialogOpen) openSearch(lowerKey === "f" ? "page" : "all");
        return;
      }
      if (ctrl && lowerKey === "l") { event.preventDefault(); void lock(); return; }
      if (dialogOpen) return;
      if (ctrl && lowerKey === "n") {
        event.preventDefault();
        // On the groups' pages, their own handler makes a group (pages/groups/GroupDialog.tsx).
        if (section === "notes") void router.navigate({ page: "note-edit" });
        else if (section === "pins") addPin();
        else if (section in categories) void router.navigate({ page: "edit", category: section as Category });
        else void router.navigate({ page: "edit", category: "logins" });
        return;
      }
      if (event.altKey && event.key === "ArrowLeft") { event.preventDefault(); void back(); return; }
      if (event.key === "Escape" && isTransient(route)) {
        const target = event.target as HTMLElement | null;
        // Let an open <select> or a field that handles Esc itself go first.
        if (event.defaultPrevented || target?.tagName === "SELECT") return;
        event.preventDefault();
        void back();
      }
    };
    const onMouse = (event: MouseEvent) => {
      if (event.button === 3) { event.preventDefault(); if (!document.querySelector("dialog[open]")) void back(); }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mouseup", onMouse); };
  }, [route, section, back, lock, router, openSearch, addPin]);

  // Remember the open page, so unlock and reopening from the tray come back to it. This page is
  // only mounted while the vault is unlocked, so a lock never saves Home over it.
  useEffect(() => { saveLastScreen(router.stack); }, [router.stack]);

  // Auto-lock after inactivity.
  useEffect(() => {
    if (!autoLockMinutes) return;
    let last = Date.now();
    const bump = () => { last = Date.now(); };
    const events = ["mousemove", "mousedown", "keydown", "wheel", "touchstart", "focus"] as const;
    events.forEach((name) => window.addEventListener(name, bump, { passive: true }));
    const timer = window.setInterval(() => {
      if (Date.now() - last >= autoLockMinutes * 60_000) void lock({ force: true, reason: codeText.lockedAfterInactivity });
    }, 10_000);
    return () => { events.forEach((name) => window.removeEventListener(name, bump)); window.clearInterval(timer); };
  }, [autoLockMinutes, lock]);

  const title = useRouteTitle(route);

  // Icon-rail labels. The rail's nav scrolls on short windows, which would clip CSS ::after tooltips,
  // so one fixed-position tooltip follows the hovered or keyboard-focused item instead.
  const [railTip, setRailTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const showRailTip = (event: SyntheticEvent) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>(".nav-item[data-tooltip]");
    if (!item || (event.type === "focus" && !item.matches(":focus-visible"))) { setRailTip(null); return; }
    const rect = item.getBoundingClientRect();
    const next = { text: item.dataset.tooltip ?? "", top: rect.top + rect.height / 2, left: rect.right + 10 };
    setRailTip((current) => current && current.text === next.text && current.top === next.top && current.left === next.left ? current : next);
  };
  const hideRailTip = () => setRailTip(null);

  const navButton = (item: NavItem, current: string, variant: "side" | "bottom") => (
    <button key={item.id} type="button" className={cx(variant === "side" ? "nav-item" : "bottom-item", current === item.id && "is-active")} aria-current={current === item.id ? "page" : undefined}
      data-tooltip={variant === "side" ? item.label : undefined} onClick={() => void router.root(item.route)}>
      <item.icon aria-hidden="true" />
      <span className="nav-label">{item.label}</span>
    </button>
  );

  return (
    <SearchContext.Provider value={searchApi}>
      <div className="shell">
        <a className="skip-link" href="#main-content">{strings.skipToContent}</a>
        <aside className="sidebar" aria-label={strings.primary} onMouseOver={showRailTip} onMouseLeave={hideRailTip} onFocus={showRailTip} onBlur={hideRailTip}>
          <div className="sidebar-brand">
            <BrandMark />
            <span className="nav-label brand-text"><strong>{strings.nuvori}</strong><span>{strings.yoursByDesign}</span></span>
          </div>
          <nav className="nav" aria-label={strings.vault} onScroll={hideRailTip}>
            {primaryNav.map((item) => navButton(item, section, "side"))}
            <div className="nav-divider" role="separator" />
            {secondaryNav.map((item) => navButton(item, section, "side"))}
          </nav>
          <div className="sidebar-footer">
            <button type="button" className="nav-item" data-tooltip={resolved === "dark" ? codeText.lightTheme : codeText.darkTheme} onClick={toggleTheme} aria-label={resolved === "dark" ? codeText.switchToLightTheme : codeText.switchToDarkTheme}>
              {resolved === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
              <span className="nav-label">{resolved === "dark" ? codeText.lightTheme : codeText.darkTheme}</span>
            </button>
            <button type="button" className="nav-item" data-tooltip={codeText.lockCtrlL} onClick={() => void lock()}>
              <LockKeyhole aria-hidden="true" />
              <span className="nav-label">{strings.lockVault}</span>
            </button>
          </div>
        </aside>
        {railTip && <div className="rail-tooltip" aria-hidden="true" style={{ top: railTip.top, left: railTip.left }}>{railTip.text}</div>}

        <TopbarProvider>
          <div className="main-column">
            <header className="topbar">
              {canGoBack && <IconButton label={strings.back} icon={ArrowLeft} onClick={() => void back()} className="back-button" />}
              {!canGoBack && <span className="topbar-brand"><BrandMark /></span>}
              <h1 className="topbar-title truncate"><TopbarTitle title={title} /></h1>
              <TopbarToolsSlot />
              <div className="topbar-actions">
                <button type="button" className="search-trigger" onClick={() => openSearch()} aria-label={strings.searchCtrlK} aria-keyshortcuts="Control+K">
                  <Search aria-hidden="true" />
                  <span className="search-trigger-label">{strings.search}</span>
                  <span className="search-trigger-keys"><Kbd>{strings.ctrl}</Kbd><Kbd>{strings.k}</Kbd></span>
                </button>
                <IconButton className="narrow-only" label={resolved === "dark" ? codeText.switchToLightTheme : codeText.switchToDarkTheme} icon={resolved === "dark" ? Sun : Moon} onClick={toggleTheme} />
                <IconButton className="narrow-only" label={strings.lockVault} icon={LockKeyhole} onClick={() => void lock()} />
              </div>
            </header>
            <main id="main-content" className="content" ref={(element) => { scrollElement.current = element; }} tabIndex={-1}>
              <PaneFrame routeKey={key} enter={direction.current} renderPage={(shown) => <PageFor route={shown} />} />
            </main>
          </div>
        </TopbarProvider>

        <nav className="bottom-nav" aria-label={strings.quickNavigation}>
          {bottomNav.map((item) => navButton(item, bottomSection, "bottom"))}
          {/* Below 760 px the topbar's search button moves here, to the bar's right end. */}
          <button type="button" className="bottom-item bottom-search" onClick={() => openSearch()} aria-label={searchText.everything} aria-keyshortcuts="Control+K">
            <Search aria-hidden="true" />
            <span className="nav-label">{strings.search}</span>
          </button>
        </nav>
      </div>
      <AutoTypePicker />
      <MasterPasswordSwitchPrompt />
      <WeakMasterPasswordPrompt />
      <RecoveryKitNotice />
      {/* Opened over another app, quick search shows no covers: every item keeps its letter. */}
      <HideCovers hidden={searchFromShortcut}>
        <SearchPalette open={searchOpen} hideAfterCopy={searchFromShortcut} fromWindow={searchWindow} onClose={() => { setSearchOpen(false); setSearchFromShortcut(false); setSearchWindow(null); }} />
      </HideCovers>
    </SearchContext.Provider>
  );
}

function PageFor({ route }: { route: Route }): ReactNode {
  switch (route.page) {
    case "home": return <HomePage />;
    case "list": return route.category === "cards" ? <CardsPage card={route.card} /> : <ItemsListPage category={route.category} />;
    case "codes": return <CodesPage />;
    case "pins": return <PinsPage />;
    case "passkeys": return <PasskeysPage />;
    case "signins": return <SignInsPage />;
    // A locked item is behind its lock code on every way here (pages/lock/LockGate.tsx).
    case "item": return <LockGate key={route.id} id={route.id} kind="entry"><ItemDetailPage id={route.id} /></LockGate>;
    case "edit": return route.category === "cards" ? <CardEditorPage id={route.id} /> : <LockGate key={route.id} id={route.id} kind="entry" editor><ItemEditorPage id={route.id} category={route.category} /></LockGate>;
    case "notes": return <NotesListPage />;
    case "note": return <LockGate key={route.id} id={route.id} kind="note"><NoteDetailPage id={route.id} /></LockGate>;
    case "note-edit": return <LockGate key={route.id} id={route.id} kind="note" editor><NoteEditorPage id={route.id} from={route.from} /></LockGate>;
    case "groups": return <GroupsPage create={route.create} />;
    case "group": return <GroupPage id={route.id} add={route.add} />;
    case "sync": return <SyncPage lost={route.lost} />;
    case "conflicts": return <ConflictsPage />;
    case "backups": return <BackupsPage />;
    case "settings": return <SettingsPage section={route.section} />;
    case "activity": return <ActivityPage />;
    case "trash": return <TrashPage />;
    case "help": return <HelpPage />;
    case "more": return <MorePage />;
    case "health": return <PasswordHealthPage />;
    case "updates": return <CheckForUpdatesPage />;
    case "update-reminder": return <UpdateReminderPage source={route.source} version={route.version} current={route.current} />;
    case "new-browser": return <NewBrowserPage id={route.id} name={route.name} store={route.store} />;
  }
}

function useRouteTitle(route: Route): string {
  const { entries, notes } = useVault();
  switch (route.page) {
    case "home": return "Home";
    case "list": return categories[route.category].label;
    case "codes": return "Codes";
    case "pins": return pinsText.title;
    case "passkeys": return strings.passkeys;
    case "signins": return "Sign-ins";
    case "item": {
      const entry = entries.find((item) => item.id === route.id);
      return entry ? categories[categoryForType(entry.type)].label.replace(/s$/, "") : "Item";
    }
    case "edit": {
      const info = categories[route.category];
      return route.id ? `Edit ${info.singular}` : `New ${info.singular}`;
    }
    case "notes": return "Notes";
    case "note": return notes.some((note) => note.id === route.id) ? "Note" : "Note";
    case "note-edit": return route.id ? codeText.editNote : codeText.newNote;
    case "groups": return groupsText.title;
    case "group": return groupsText.pageTitle;
    case "sync": return codeText.devicesSync;
    case "conflicts": return strings.needsReview;
    case "backups": return driveBackupText.pageTitle;
    case "settings": return settingsTitle(route.section);
    case "activity": return "Activity";
    case "trash": return strings.recentlyDeleted;
    case "help": return helpText.title;
    case "more": return "More";
    case "health": return passwordHealthText.title;
    case "updates": return updateRemindersText.pageTitle;
    case "update-reminder": return updateRemindersText.screenTitle;
    case "new-browser": return newBrowserText.screenTitle;
  }
}
