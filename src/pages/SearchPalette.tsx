import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Activity, AppWindow, ArrowRight, CircleHelp, Clock3, CornerDownLeft, FileText, Fingerprint, House, Layers, Lock, LockKeyhole, LogIn, MonitorSmartphone, Plus, Search, Settings, X, type LucideIcon } from "lucide-react";
import { Avatar, Highlighted, Kbd } from "../components/Display";
import { IconButton } from "../components/Button";
import { useLock } from "../app/hooks";
import { readRecent } from "../app/recent";
import { useRouter, type Route } from "../app/router";
import { useSearchQuery, useSearchScope } from "../app/search";
import { showFromSearch } from "../app/searchTarget";
import { useVault } from "../app/vault";
import { api, type PasskeySummary, type SignIn } from "../lib/api";
import { categories, categoryOrder, typeLabel, type Category } from "../lib/entries";
import { helpTopics } from "../lib/help";
import { iconHints } from "../lib/siteIcons";
import { coverHint } from "../lib/covers";
import { paletteCopyFor, paletteCopyTarget } from "../lib/paletteKeys";
import { providerName } from "../lib/signIns";
import { useToast } from "../app/toast";
import { quickSearchKeysText } from "../text/quick-search-keys";
import { p2ScreensText as p2 } from "../text/p2-screens";
import { InfoButton } from "../components/InfoButton";
import { searchText } from "../text/search";
import { cx } from "../lib/format";
import { buildIndex, fold, highlight, scoreDoc, tokenize, type SearchDoc } from "../lib/search";
import { arrange, entryResultType, groupPlaces, helpPlaces, pageScope, passkeyPlaces, recentlyOpened, scoreFields, settingsPlaces, signInPlaces, type PageScope, type Place, type ResultType } from "../lib/searchEverything";
import { useEntryActions, type QuickAction } from "./items/actions";
import { codeText, driveBackupText, strings } from "../strings";
import { CloudUpload, Pin, Star } from "lucide-react";
import { notebookText } from "../text/notebook";
import { useMostUsedLogins } from "../app/mostUsed";
import { MostUsedMark } from "../components/MostUsedMark";
import { PaletteCode } from "./search/PaletteCode";
import { groupsByName, membersByGroup, groupItems } from "../lib/groups";
import { GroupMark, countLineOf } from "./groups/GroupMark";
import { groupsText } from "../text/groups";
import { passwordHealthCommand } from "./PasswordHealth";
import { itemsForWindow, windowName, type PaletteWindow } from "../lib/paletteWindow";
import { paletteWindowText } from "../text/palette-window";
import { linkedItem } from "../lib/pins";
import { pinPlaces } from "../lib/searchEverything";
import { pinsText } from "../text/pins";
import { KeypadIcon, PinMark } from "./pins/PinParts";
import { LockedLine } from "./lock/LockMark";
import { useLockCode } from "./lock/LockProvider";
import { lockText } from "../text/lock";
import { usePins } from "./pins/PinsProvider";
import "./SearchPalette.css";
import "./p2-screens.css";

type Command = { id: string; title: string; hint: string; icon: LucideIcon; keywords: string; run: () => void };
type Result =
  | { kind: "doc"; key: string; type: ResultType; score: number; updatedAt: number; marks?: number; doc: SearchDoc }
  | { kind: "place"; key: string; type: ResultType; score: number; place: Place }
  | { kind: "command"; key: string; type: ResultType; score: number; command: Command };
type Group = { key: string; title: string; icon: LucideIcon; total?: number; items: Result[] };

const CATEGORY_OF: Partial<Record<ResultType, Category>> = { passwords: "logins", cards: "cards", codes: "codes", questions: "questions", autofill: "autofill" };
const OTHER_GROUPS: Partial<Record<ResultType, { title: string; icon: LucideIcon }>> = {
  pins: { title: searchText.pins, icon: KeypadIcon },
  notes: { title: searchText.notes, icon: FileText },
  groups: { title: groupsText.title, icon: Layers },
  passkeys: { title: searchText.passkeys, icon: Fingerprint },
  signins: { title: searchText.signIns, icon: LogIn },
  settings: { title: searchText.settings, icon: Settings },
  help: { title: searchText.help, icon: CircleHelp },
  goto: { title: searchText.goTo, icon: ArrowRight },
};
const groupTitle = (type: ResultType) => { const category = CATEGORY_OF[type]; return category ? categories[category].label : OTHER_GROUPS[type]?.title ?? ""; };
const groupIcon = (type: ResultType): LucideIcon => { const category = CATEGORY_OF[type]; return category ? categories[category].icon : OTHER_GROUPS[type]?.icon ?? Search; };
const placeIcon = (place: Place): LucideIcon => place.type === "pins" ? KeypadIcon : place.type === "passkeys" ? Fingerprint : place.type === "signins" ? LogIn : place.type === "help" ? CircleHelp : Settings;

/**
 * Search everything: the vault's items and notes, passkeys, remembered sign-in methods, Settings and
 * Help. Ctrl+K searches everything; Ctrl+F the page it was pressed on, shown as an "In <page>" chip
 * that a click (or Backspace in an empty field) takes away. The page's own group comes first either
 * way, and type chips narrow a search to one group. Matching, grouping and order are in
 * lib/searchEverything.ts.
 *
 * `hideAfterCopy`: the quick search shortcut opened the palette from another app, so a copy hides
 * the window again and that app gets the keyboard back (Shell.tsx).
 *
 * `fromWindow`: that app's window (title and app name) at the key press. With nothing typed, its
 * logins and codes show first as "For Steam" (lib/paletteWindow.ts). Shell drops it on close.
 */
export function SearchPalette({ open, onClose, hideAfterCopy = false, fromWindow = null }: { open: boolean; onClose: () => void; hideAfterCopy?: boolean; fromWindow?: PaletteWindow | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { entries, notes, groups: folders, passkeyIds } = useVault();
  const router = useRouter();
  const askedScope = useSearchScope();
  const askedQuery = useSearchQuery();
  const lock = useLock();
  const actionsFor = useEntryActions();
  const toast = useToast();
  const { pins, open: openPin, add: addPin } = usePins();
  const { view: lockView } = useLockCode();
  const locks = lockView !== null && lockView.state !== "off";
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // The page the palette opened on, whether the search is narrowed to it, and the type chip that's on.
  const [page, setPage] = useState<PageScope | null>(null);
  const [scoped, setScoped] = useState(false);
  const [show, setShow] = useState<ResultType | "all">("all");
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [signIns, setSignIns] = useState<SignIn[]>([]);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      const here = pageScope(router.route, (id) => entries.find((entry) => entry.id === id)?.type);
      setPage(here);
      setScoped(askedScope === "page" && here !== null);
      setShow("all");
      setQuery(askedQuery);
      setActive(0);
      setAnnouncement("");
      dialog.showModal();
      window.setTimeout(() => input.current?.focus(), 0);
    } else if (!open && dialog.open) dialog.close();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Passkeys and sign-in methods aren't in the vault's snapshot; read them each time search opens.
  useEffect(() => {
    if (!open) return;
    let current = true;
    void api.listPasskeys().then((found) => { if (current) setPasskeys(found); }, () => { if (current) setPasskeys([]); });
    void api.signIns().then((state) => { if (current) setSignIns(state.items); }, () => { if (current) setSignIns([]); });
    return () => { current = false; };
  }, [open]);

  const go = (route: Route) => { onClose(); void router.navigate(route); };
  const goRoot = (route: Route) => { onClose(); void router.root(route); };

  const commands = useMemo<Command[]>(() => [
    { id: "home", title: codeText.home, hint: codeText.dashboard, icon: House, keywords: "home dashboard", run: () => goRoot({ page: "home" }) },
    ...categoryOrder.map((key) => ({ id: key, title: categories[key].label, hint: codeText.openList, icon: categories[key].icon, keywords: `${categories[key].label} ${categories[key].singular}${key === "logins" ? " logins login" : ""}`, run: () => goRoot(key === "codes" ? { page: "codes" } : { page: "list", category: key }) })),
    { id: "notes", title: strings.notes, hint: codeText.openList, icon: FileText, keywords: "notes", run: () => goRoot({ page: "notes" }) },
    { id: "pins", title: pinsText.title, hint: codeText.openList, icon: KeypadIcon, keywords: "pins pin", run: () => goRoot({ page: "pins" }) },
    { id: "new-pin", title: pinsText.add, hint: codeText.create, icon: Plus, keywords: "new add create pin", run: () => { onClose(); addPin(); } },
    { id: "signins", title: searchText.signIns, hint: codeText.openList, icon: LogIn, keywords: "sign-ins sign in signin continue with providers", run: () => goRoot({ page: "signins" }) },
    { id: "groups", title: groupsText.title, hint: codeText.openList, icon: Layers, keywords: "groups group together", run: () => goRoot({ page: "groups" }) },
    ...categoryOrder.map((key) => ({ id: `new-${key}`, title: codeText.new2(categories[key].singular), hint: codeText.create, icon: Plus, keywords: `new add create ${categories[key].singular}`, run: () => go({ page: "edit", category: key }) })),
    { id: "new-note", title: codeText.newNote, hint: codeText.create, icon: Plus, keywords: "new add create note", run: () => go({ page: "note-edit" }) },
    { id: "new-group", title: groupsText.newGroup, hint: codeText.create, icon: Plus, keywords: "new add create group", run: () => goRoot({ page: "groups", create: true }) },
    { id: "backups", title: driveBackupText.pageTitle, hint: driveBackupText.cardTitle, icon: CloudUpload, keywords: "backup backups drive google cloud restore copy", run: () => goRoot({ page: "backups" }) },
    { id: "sync", title: codeText.devicesSync, hint: codeText.phoneSyncAndPairing, icon: MonitorSmartphone, keywords: "sync phone devices pair pairing", run: () => goRoot({ page: "sync" }) },
    { id: "activity", title: strings.activity, hint: codeText.recentEvents, icon: Activity, keywords: "activity log logs history events", run: () => goRoot({ page: "activity" }) },
    { id: "settings", title: strings.settings, hint: codeText.themeSecurityExtension, icon: Settings, keywords: "settings preferences theme dark light hello extension browser", run: () => goRoot({ page: "settings" }) },
    { id: "help", title: codeText.help, hint: codeText.howThisAppWorks, icon: CircleHelp, keywords: "help how faq question guide support", run: () => goRoot({ page: "help" }) },
    { id: "lock", title: strings.lockVault, hint: "Ctrl+L", icon: LockKeyhole, keywords: "lock", run: () => { onClose(); void lock(); } }
  ], [router, lock, addPin]); // eslint-disable-line react-hooks/exhaustive-deps

  const docs = useMemo(() => open ? buildIndex(entries, notes, folders) : [], [open, entries, notes, folders]);
  // Logins rank and show as in every list: a star, then the flame, then a passkey.
  const mostUsed = useMostUsedLogins(open);
  const isLogin = (doc: SearchDoc) => doc.kind === "entry" && doc.entry.type === "PASSWORD";
  const marksOf = (doc: SearchDoc) => isLogin(doc) ? (mostUsed.has(doc.id) ? 2 : 0) + (passkeyIds.has(doc.id) ? 1 : 0) : 0;
  const members = useMemo(() => membersByGroup(open ? groupItems(entries, notes) : []), [open, entries, notes]);
  const places = useMemo(() => open ? [...groupPlaces(groupsByName(folders).map((group) => ({ ...group, summary: countLineOf(members.get(group.id) ?? []) }))), ...passkeyPlaces(passkeys), ...signInPlaces(signIns, providerName), ...settingsPlaces(), ...helpPlaces(helpTopics)] : [], [open, passkeys, signIns, folders, members]);
  const tokens = useMemo(() => tokenize(query), [query]);
  // Names only, which is all this window has of a PIN.
  const pinNames = useMemo(() => open ? pinPlaces(pins.map((pin) => ({ id: pin.id, title: pin.title, linked: linkedItem(pin, entries)?.title.trim() ?? "" }))) : [], [open, pins, entries]);
  const scope = scoped && page ? page.types : null;
  const pageName = page ? groupTitle(page.type) : "";
  /** The same inside a sentence. "PINs" keeps its capitals. */
  const pageWord = page?.type === "pins" ? pageName : pageName.toLowerCase();

  const { shownGroups, chips, total, chipOn } = useMemo(() => {
    const docType = (doc: SearchDoc): ResultType | null => doc.kind === "note" ? "notes" : entryResultType(doc.entry.type);
    if (!tokens.length) {
      // Nothing typed: what was opened lately (in this page's groups when narrowed), and where to go.
      const recent = recentlyOpened(docs, readRecent()).filter((doc) => { const type = docType(doc); return type !== null && (!scope || scope.includes(type)); });
      const fallback = scope ? [] : [...docs].sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt).slice(0, 6);
      // "For Steam": the app the shortcut was pressed in, first. Its rows aren't repeated below.
      const forWindow = !scope && fromWindow ? itemsForWindow(entries, fromWindow) : [];
      const windowDocs = forWindow.flatMap((entry) => docs.find((doc) => doc.kind === "entry" && doc.id === entry.id) ?? []);
      const inWindow = new Set(windowDocs.map((doc) => doc.id));
      const toResult = (doc: SearchDoc): Result => ({ kind: "doc", key: `${doc.kind}:${doc.id}`, type: docType(doc) ?? "passwords", score: 0, updatedAt: doc.updatedAt, doc });
      const items = (recent.length ? recent : fallback).filter((doc) => !inWindow.has(doc.id)).map(toResult);
      const groups: Group[] = [];
      if (windowDocs.length && fromWindow) {
        const name = windowName(fromWindow, forWindow[0]);
        groups.push({ key: "window", title: name ? paletteWindowText.forWindow(name) : paletteWindowText.forThisWindow, icon: AppWindow, items: windowDocs.map((doc) => ({ ...toResult(doc), marks: marksOf(doc) })) });
      }
      if (items.length) groups.push({ key: "recent", title: recent.length ? searchText.recentlyOpened : codeText.favoritesAndRecent, icon: Clock3, items });
      if (!scope) groups.push({ key: "goto", title: searchText.goTo, icon: ArrowRight, items: commands.slice(0, 8).map((command): Result => ({ kind: "command", key: `cmd:${command.id}`, type: "goto", score: 0, command })) });
      return { shownGroups: groups, chips: [], total: 0, chipOn: "all" as const };
    }
    const hits: Result[] = [];
    for (const doc of docs) {
      const type = docType(doc);
      const score = type ? scoreDoc(doc, tokens) : 0;
      if (type && score > 0) hits.push({ kind: "doc", key: `${doc.kind}:${doc.id}`, type, score, updatedAt: doc.updatedAt, marks: marksOf(doc), doc });
    }
    for (const place of [...pinNames, ...places]) {
      const score = scoreFields(place.fields, tokens, place.title);
      if (score > 0) hits.push({ kind: "place", key: place.key, type: place.type, score, place });
    }
    for (const command of [...commands, passwordHealthCommand(() => goRoot({ page: "health" }))]) {
      if (tokens.every((token) => fold(`${command.title} ${command.keywords}`).includes(token))) hits.push({ kind: "command", key: `cmd:${command.id}`, type: "goto", score: 0, command });
    }
    const arranged = arrange(hits, { first: page?.types, scope, show });
    return {
      shownGroups: arranged.groups.map((group): Group => ({ key: group.type, title: groupTitle(group.type), icon: groupIcon(group.type), total: group.total, items: group.type === "goto" ? group.items.slice(0, 5) : group.items })),
      chips: arranged.chips, total: arranged.total, chipOn: arranged.show,
    };
  }, [docs, places, pinNames, tokens, commands, page, scope, show, mostUsed, passkeyIds, fromWindow]); // eslint-disable-line react-hooks/exhaustive-deps

  const flat = useMemo(() => shownGroups.flatMap((group) => group.items), [shownGroups]);
  // Only the rows on screen get their copy buttons.
  const actions = useMemo(() => new Map(flat.map((result) => [result.key, result.kind === "doc" && result.doc.kind === "entry" ? actionsFor(result.doc.entry) : []])), [flat, actionsFor]);
  useEffect(() => { setActive(0); }, [query, scoped, show]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // The count, read out once typing pauses rather than on every key.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setAnnouncement(!tokens.length ? (scope ? searchText.typeToSearchIn(pageWord) : "") : !total ? searchText.noResultsAnnounced : scope ? searchText.resultsIn(total, pageWord) : searchText.results(total));
    }, 450);
    return () => window.clearTimeout(timer);
  }, [open, tokens.length, total, scope, pageWord]);

  const refocus = () => input.current?.focus({ preventScroll: true });
  const widen = () => { setScoped(false); setShow("all"); refocus(); };
  const narrow = () => { if (page) { setScoped(true); setShow("all"); } refocus(); };

  const openPlace = (place: Place) => {
    const target = place.target;
    switch (target.kind) {
      case "passkey": showFromSearch("passkey", target.id); goRoot({ page: "passkeys" }); break;
      // Its own dialog, which asks as always. Nothing here can show or copy it.
      case "pin": onClose(); openPin(target.id); break;
      case "signin": showFromSearch("signin", target.site); goRoot({ page: "signins" }); break;
      case "group": go({ page: "group", id: target.id }); break;
      case "help": showFromSearch("help", target.question); goRoot({ page: "help" }); break;
      case "settings": goRoot(target.page === "settings" ? { page: "settings", section: target.section } : { page: target.page }); break;
    }
  };

  const choose = (result: Result | undefined) => {
    if (!result) return;
    if (result.kind === "command") { result.command.run(); return; }
    if (result.kind === "place") { openPlace(result.place); return; }
    const { doc } = result;
    if (doc.kind === "note") go({ page: "note", id: doc.id });
    else if (doc.entry.type === "CARD" || doc.entry.type === "PASS") go({ page: "list", category: "cards", card: doc.id });
    else go({ page: "item", id: doc.id });
  };

  // Every copy here runs the item's own copy action (items/actions.tsx), so it keeps the copy
  // buttons' clipboard protections. The backend clears a copied secret without the window, and
  // the window hides only once the copy is done, so the clipboard write still has focus.
  const copyAndClose = (action: QuickAction) => {
    let nextCode = false;
    const copied = action.run(() => { nextCode = true; });
    onClose();
    if (hideAfterCopy) void copied.then((done) => {
      if (!done) return;
      void api.hideMainWindow().catch(() => {});
      // The toast hides with the window, so a Windows notification says that the next code was copied.
      if (nextCode) void api.notifyNextCodeCopied().catch(() => {});
    });
  };

  // Ctrl+F narrows to the page search opened on, Ctrl+K widens to everything, wherever focus is in here.
  const onDialogKey = (event: KeyboardEvent<HTMLDialogElement>) => {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || (key !== "f" && key !== "k")) return;
    event.preventDefault();
    if (key === "f") narrow(); else widen();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const ctrl = event.ctrlKey || event.metaKey;
    if (event.key === "Backspace" && scoped && !query) {
      event.preventDefault();
      widen();
      return;
    }
    // Ctrl+C username, Ctrl+Shift+C password, Ctrl+T one-time code (lib/paletteKeys.ts).
    const copy = paletteCopyFor(event, event.currentTarget.selectionStart !== event.currentTarget.selectionEnd);
    if (copy) {
      const result = flat[active];
      if (result?.kind !== "doc" || result.doc.kind !== "entry") return;
      event.preventDefault();
      const target = paletteCopyTarget(copy, result.doc.entry, entries);
      const action = target && actionsFor(target.entry).find((item) => item.key === target.action);
      if (action) copyAndClose(action);
      else toast.warning(quickSearchKeysText.nothingToCopy[copy]);
      return;
    }
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(flat.length - 1, index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
    else if (event.key === "Enter") {
      event.preventDefault();
      const result = flat[active];
      const rowActions = result ? actions.get(result.key) ?? [] : [];
      // Ctrl+Enter runs the first quick action (e.g. copy password) without opening the item.
      if (ctrl && rowActions.length) {
        const primary = ["password", "code", "answer", "number", "email"].map((name) => rowActions.find((action) => action.key === name)).find(Boolean) ?? rowActions[0];
        copyAndClose(primary);
        return;
      }
      choose(result);
    }
  };

  const placeholder = scope ? searchText.placeholderIn(pageWord) : searchText.placeholder;
  let index = -1;
  return (
    <dialog ref={ref} className="palette" aria-label={searchText.everything} onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === ref.current) onClose(); }} onKeyDown={onDialogKey}>
      {open && <div className="palette-surface">
        <div className="palette-input">
          <Search aria-hidden="true" />
          <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls="palette-results" aria-activedescendant={flat[active] ? `palette-${active}` : undefined}
            aria-label={placeholder} aria-keyshortcuts="Control+F Control+K" placeholder={placeholder} value={query} onChange={(event) => { setQuery(event.target.value); setShow("all"); }} onKeyDown={onKeyDown} spellCheck={false} autoComplete="off" />
          {scope && (
            <button type="button" className="palette-scope" aria-label={searchText.widenScope(pageWord)} onClick={widen}>
              <span>{searchText.scopeChip(pageName)}</span>
              <X aria-hidden="true" />
            </button>
          )}
          <Kbd>{strings.esc}</Kbd>
        </div>
        {chips.length > 1 && (!scope || scope.length > 1) && (
          <div className="palette-types" role="group" aria-label={searchText.typesLabel}>
            {chips.map((chip) => (
              <button key={chip.type} type="button" className="palette-type" aria-pressed={chipOn === chip.type} onClick={() => { setShow(chip.type); refocus(); }}>
                {chip.type === "all" ? searchText.allChip : groupTitle(chip.type)} <span className="palette-type-count">{chip.count}</span>
              </button>
            ))}
          </div>
        )}
        <div className="palette-results" id="palette-results" role="listbox" ref={list} aria-label={strings.results}>
          {tokens.length > 0 && flat.length === 0 && (
            <p className="palette-empty">
              {scope ? <>{searchText.noResultsIn(query, pageWord)} <button type="button" className="link-button" onClick={widen}>{searchText.searchEverythingInstead}</button></> : searchText.noResults(query)}
              {locks && lockView.lockedItems > 0 && <span className="palette-empty-note">{lockText.searchNote}</span>}
            </p>
          )}
          {!tokens.length && scope && flat.length === 0 && <p className="palette-empty">{searchText.typeToSearchIn(pageWord)}</p>}
          {shownGroups.map((group) => {
            const GroupIcon = group.icon;
            return (
              <div key={group.key} className="palette-group" role="group" aria-label={group.total !== undefined ? `${group.title}, ${group.total}` : group.title}>
                <div className="palette-group-title" aria-hidden="true">
                  <GroupIcon aria-hidden="true" />{group.title}
                  {group.total !== undefined && group.total > group.items.length && <span className="palette-group-count">{searchText.count(group.items.length, group.total)}</span>}
                </div>
                {group.items.map((result) => {
                  index++;
                  const current = index;
                  const selected = current === active;
                  const rowProps = { id: `palette-${current}`, "data-index": current, role: "option", "aria-selected": selected, className: cx("palette-item", selected && "is-active"), onMouseMove: () => setActive(current), onClick: () => choose(result) };
                  if (result.kind === "command" || result.kind === "place") {
                    const pinId = result.kind === "place" && result.place.target.kind === "pin" ? result.place.target.id : "";
                    const pin = pinId ? pins.find((item) => item.id === pinId) : undefined;
                    const Icon = result.kind === "command" ? result.command.icon : placeIcon(result.place);
                    const title = result.kind === "command" ? result.command.title : result.place.title;
                    const hint = result.kind === "command" ? result.command.hint : result.place.subtitle;
                    return (
                      <div key={result.key} {...rowProps}>
                        {pin ? <span className="palette-pin"><PinMark pin={pin} linked={linkedItem(pin, entries)} entries={entries} size="sm" /></span>
                          : result.kind === "place" && result.place.target.kind === "group" ? <GroupMark items={members.get(result.place.target.id) ?? []} entries={entries} size="sm" />
                          : <span className="palette-icon"><Icon aria-hidden="true" /></span>}
                        <span className="palette-text"><span className="palette-title"><span className="truncate"><Highlighted segments={highlight(title, tokens)} /></span>{pin?.locked && locks && <Lock className="lock-mark" aria-label={lockText.locked} />}</span><span className="palette-subtitle">{result.kind === "place" ? <Highlighted segments={highlight(hint, tokens)} /> : hint}</span></span>
                        {selected && <CornerDownLeft className="palette-enter" aria-hidden="true" />}
                      </div>
                    );
                  }
                  const { doc } = result;
                  const rowActions = actions.get(result.key) ?? [];
                  return (
                    <div key={result.key} {...rowProps}>
                      <Avatar title={doc.title || "?"} size="sm" icon={doc.kind === "note" ? FileText : undefined} {...(doc.kind === "entry" ? { ...iconHints(doc.entry, entries), ...coverHint(doc.entry) } : { coverOf: doc.id })} />
                      <span className="palette-text">
                        <span className="palette-title"><span className="truncate"><Highlighted segments={highlight(doc.title || "Untitled", tokens)} /></span>
                          {doc.favorite && (doc.kind === "note" ? <Pin className="note-pin-mark is-small" aria-label={notebookText.pinned} /> : <Star className="fav-star" aria-label={strings.favorite} />)}
                          {isLogin(doc) && passkeyIds.has(doc.id) && <span className="passkey-mark" title={strings.aPasskeyForThisAccountIs}><Fingerprint aria-label={strings.passkeySaved} /></span>}
                          {isLogin(doc) && mostUsed.has(doc.id) && <MostUsedMark />}
                        </span>
                        {(doc.kind === "entry" ? doc.entry : doc.note).covered ? <span className="palette-subtitle"><LockedLine /></span>
                          : doc.kind === "entry" && doc.entry.type === "AUTHENTICATOR"
                          ? <PaletteCode entry={doc.entry} account={doc.subtitle ? <Highlighted segments={highlight(doc.subtitle, tokens)} /> : null} focusable={selected}
                              onCopy={() => { const action = rowActions.find((item) => item.key === "code"); if (action) copyAndClose(action); }} />
                          : <span className="palette-subtitle">{doc.kind === "entry" && !tokens.length ? `${typeLabel(doc.entry.type)} · ` : ""}<Highlighted segments={highlight(doc.subtitle, tokens)} /></span>}
                      </span>
                      <span className="palette-actions">
                        {rowActions.map((action) => (
                          <IconButton key={action.key} label={quickSearchKeysText.actionFor(action.label, doc.title)} icon={action.icon} size="sm" tabIndex={selected ? 0 : -1}
                            onClick={(event) => { event.stopPropagation(); copyAndClose(action); }} />
                        ))}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="sr-only" role="status" aria-live="polite">{announcement}</div>
        <div className="palette-footer">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> {p2.keyMove}</span>
          <span><Kbd>{strings.enter}</Kbd> {p2.keyOpen}</span>
          {page && (scope
            ? <span><Kbd>{strings.ctrl}</Kbd><Kbd>{strings.k}</Kbd> {searchText.keyEverything}</span>
            : <span><Kbd>{strings.ctrl}</Kbd><Kbd>F</Kbd> {searchText.keyThisPage}</span>)}
          {/* The copy keys are behind (i), so the footer stays one short line. */}
          <span className="palette-keys-more">
            {p2.keysTitle}
            <InfoButton topic={p2.keysTitle} title={p2.keysTitle}>
              <ul className="p2-keys">
                <li><Kbd>{strings.ctrl}</Kbd><Kbd>{strings.enter}</Kbd> {p2.keyCopySecret}</li>
                <li><Kbd>{strings.ctrl}</Kbd><Kbd>C</Kbd> {p2.keyCopyUsername}</li>
                <li><Kbd>{strings.ctrl}</Kbd><Kbd>{quickSearchKeysText.shift}</Kbd><Kbd>C</Kbd> {p2.keyCopyPassword}</li>
                <li><Kbd>{strings.ctrl}</Kbd><Kbd>T</Kbd> {p2.keyCopyCode}</li>
              </ul>
            </InfoButton>
          </span>
        </div>
      </div>}
    </dialog>
  );
}
