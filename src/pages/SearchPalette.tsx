import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Activity, ArrowRight, CircleHelp, CornerDownLeft, FileText, House, LockKeyhole, MonitorSmartphone, Plus, Search, Settings, type LucideIcon } from "lucide-react";
import { Avatar, Highlighted, Kbd } from "../components/Display";
import { IconButton } from "../components/Button";
import { useLock } from "../app/hooks";
import { useRouter, type Route } from "../app/router";
import { useVault } from "../app/vault";
import { api, type EntryType } from "../lib/api";
import { categories, categoryOrder, typeLabel } from "../lib/entries";
import { iconHints } from "../lib/siteIcons";
import { paletteCopyFor, paletteCopyTarget } from "../lib/paletteKeys";
import { useToast } from "../app/toast";
import { quickSearchKeysText } from "../text/quick-search-keys";
import { cx } from "../lib/format";
import { buildIndex, fold, highlight, searchDocs, tokenize, type SearchDoc } from "../lib/search";
import { useEntryActions, type QuickAction } from "./items/actions";
import { codeText, driveBackupText, strings } from "../strings";
import { CloudUpload } from "lucide-react";
import { passwordHealthCommand } from "./PasswordHealth";

type Command = { id: string; title: string; hint: string; icon: LucideIcon; keywords: string; run: () => void };
type Result =
  | { kind: "doc"; key: string; doc: SearchDoc; actions: QuickAction[] }
  | { kind: "command"; key: string; command: Command };

const groupOrder: Array<EntryType | "NOTE" | "COMMAND"> = ["PASSWORD", "CARD", "AUTHENTICATOR", "QUESTION", "AUTOFILL", "NOTE", "COMMAND"];
const groupTitle = (group: EntryType | "NOTE" | "COMMAND") => group === "NOTE" ? "Notes" : group === "COMMAND" ? codeText.goTo : categories[categoryOrder.find((key) => categories[key].type === group)!].label;
const groupIcon = (group: EntryType | "NOTE" | "COMMAND"): LucideIcon => group === "NOTE" ? FileText : group === "COMMAND" ? ArrowRight : categories[categoryOrder.find((key) => categories[key].type === group)!].icon;

/**
 * `hideAfterCopy`: the quick search shortcut opened the palette from another app, so a copy hides
 * the window again and that app gets the keyboard back (Shell.tsx).
 */
export function SearchPalette({ open, onClose, hideAfterCopy = false }: { open: boolean; onClose: () => void; hideAfterCopy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { entries, notes } = useVault();
  const router = useRouter();
  const lock = useLock();
  const actionsFor = useEntryActions();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      setQuery("");
      setActive(0);
      window.setTimeout(() => input.current?.focus(), 0);
    } else if (!open && dialog.open) dialog.close();
  }, [open]);

  const go = (route: Route) => { onClose(); void router.navigate(route); };
  const goRoot = (route: Route) => { onClose(); void router.root(route); };

  const commands = useMemo<Command[]>(() => [
    { id: "home", title: codeText.home, hint: codeText.dashboard, icon: House, keywords: "home dashboard", run: () => goRoot({ page: "home" }) },
    ...categoryOrder.map((key) => ({ id: key, title: categories[key].label, hint: codeText.openList, icon: categories[key].icon, keywords: `${categories[key].label} ${categories[key].singular}${key === "logins" ? " logins login" : ""}`, run: () => goRoot(key === "codes" ? { page: "codes" } : { page: "list", category: key }) })),
    { id: "notes", title: strings.notes, hint: codeText.openList, icon: FileText, keywords: "notes", run: () => goRoot({ page: "notes" }) },
    ...categoryOrder.map((key) => ({ id: `new-${key}`, title: codeText.new2(categories[key].singular), hint: codeText.create, icon: Plus, keywords: `new add create ${categories[key].singular}`, run: () => go({ page: "edit", category: key }) })),
    { id: "new-note", title: codeText.newNote, hint: codeText.create, icon: Plus, keywords: "new add create note", run: () => go({ page: "note-edit" }) },
    { id: "backups", title: driveBackupText.pageTitle, hint: driveBackupText.cardTitle, icon: CloudUpload, keywords: "backup backups drive google cloud restore copy", run: () => goRoot({ page: "backups" }) },
    { id: "sync", title: codeText.devicesSync, hint: codeText.phoneSyncAndPairing, icon: MonitorSmartphone, keywords: "sync phone devices pair pairing", run: () => goRoot({ page: "sync" }) },
    { id: "activity", title: strings.activity, hint: codeText.recentEvents, icon: Activity, keywords: "activity log logs history events", run: () => goRoot({ page: "activity" }) },
    { id: "settings", title: strings.settings, hint: codeText.themeSecurityExtension, icon: Settings, keywords: "settings preferences theme dark light hello extension browser", run: () => goRoot({ page: "settings" }) },
    { id: "help", title: codeText.help, hint: codeText.howThisAppWorks, icon: CircleHelp, keywords: "help how faq question guide support", run: () => goRoot({ page: "help" }) },
    { id: "lock", title: strings.lockVault, hint: "Ctrl+L", icon: LockKeyhole, keywords: "lock", run: () => { onClose(); void lock(); } }
  ], [router, lock]); // eslint-disable-line react-hooks/exhaustive-deps

  const docs = useMemo(() => open ? buildIndex(entries, notes) : [], [open, entries, notes]);
  const tokens = useMemo(() => tokenize(query), [query]);

  const groups = useMemo(() => {
    const results: Array<{ group: EntryType | "NOTE" | "COMMAND"; items: Result[] }> = [];
    if (!tokens.length) {
      const recent = [...docs].sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt).slice(0, 6);
      if (recent.length) results.push({ group: "PASSWORD", items: recent.map((doc) => ({ kind: "doc", key: `${doc.kind}:${doc.id}`, doc, actions: doc.kind === "entry" ? actionsFor(doc.entry) : [] })) });
      results.push({ group: "COMMAND", items: commands.slice(0, 7).map((command) => ({ kind: "command", key: `cmd:${command.id}`, command })) });
      return results;
    }
    const found = searchDocs(docs, query, 50);
    const byGroup = new Map<EntryType | "NOTE" | "COMMAND", Result[]>();
    for (const { doc } of found) {
      const group = doc.kind === "note" ? "NOTE" : doc.entry.type;
      const bucket = byGroup.get(group) ?? [];
      bucket.push({ kind: "doc", key: `${doc.kind}:${doc.id}`, doc, actions: doc.kind === "entry" ? actionsFor(doc.entry) : [] });
      byGroup.set(group, bucket);
    }
    const matchingCommands = [...commands, passwordHealthCommand(() => goRoot({ page: "health" }))].filter((command) => tokens.every((token) => fold(`${command.title} ${command.keywords}`).includes(token))).slice(0, 5);
    if (matchingCommands.length) byGroup.set("COMMAND", matchingCommands.map((command) => ({ kind: "command", key: `cmd:${command.id}`, command })));
    // Order groups by their best result so the strongest match is on top.
    const orderOf = (group: EntryType | "NOTE" | "COMMAND") => {
      if (group === "COMMAND") return found.length ? 1000 : -1;
      const index = found.findIndex(({ doc }) => (doc.kind === "note" ? "NOTE" : doc.entry.type) === group);
      return index < 0 ? 999 : index;
    };
    for (const group of [...groupOrder].sort((a, b) => orderOf(a) - orderOf(b))) {
      const items = byGroup.get(group);
      if (items?.length) results.push({ group, items });
    }
    return results;
  }, [docs, query, tokens, commands, actionsFor]);

  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (result: Result | undefined) => {
    if (!result) return;
    if (result.kind === "command") { result.command.run(); return; }
    go(result.doc.kind === "note" ? { page: "note", id: result.doc.id } : { page: "item", id: result.doc.id });
  };

  // Every copy here runs the item's own copy action (items/actions.tsx), so it keeps the copy
  // buttons' clipboard protections. The backend clears a copied secret without the window, and
  // the window hides only once the copy is done, so the clipboard write still has focus.
  const copyAndClose = (action: QuickAction) => {
    const copied = action.run();
    onClose();
    if (hideAfterCopy) void copied.then((done) => { if (done) void api.hideMainWindow().catch(() => {}); });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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
      // Ctrl+Enter runs the first quick action (e.g. copy password) without opening the item.
      if ((event.ctrlKey || event.metaKey) && result?.kind === "doc" && result.actions.length) {
        const primary = ["password", "code", "answer", "number", "email"].map((key) => result.actions.find((action) => action.key === key)).find(Boolean) ?? result.actions[0];
        copyAndClose(primary);
        return;
      }
      choose(result);
    }
  };

  let index = -1;
  return (
    <dialog ref={ref} className="palette" aria-label={strings.search} onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === ref.current) onClose(); }}>
      {open && <div className="palette-surface">
        <div className="palette-input">
          <Search aria-hidden="true" />
          <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls="palette-results" aria-activedescendant={flat[active] ? `palette-${active}` : undefined}
            aria-label={strings.searchYourVault} placeholder={strings.searchPasswordsCardsCodesNotes2} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} spellCheck={false} autoComplete="off" />
          <Kbd>{strings.esc}</Kbd>
        </div>
        <div className="palette-results" id="palette-results" role="listbox" ref={list} aria-label={strings.results}>
          {tokens.length > 0 && flat.length === 0 && <p className="palette-empty">{codeText.noResultsForSearchMatchesTitles(query)}</p>}
          {groups.map(({ group, items }) => {
            const GroupIcon = groupIcon(group);
            return (
              <div key={group} className="palette-group" role="group" aria-label={!tokens.length && group === "PASSWORD" ? codeText.recent : groupTitle(group)}>
                <div className="palette-group-title"><GroupIcon aria-hidden="true" />{!tokens.length && group === "PASSWORD" ? codeText.favoritesAndRecent : groupTitle(group)}</div>
                {items.map((result) => {
                  index++;
                  const current = index;
                  const selected = current === active;
                  if (result.kind === "command") {
                    const Icon = result.command.icon;
                    return (
                      <div key={result.key} id={`palette-${current}`} data-index={current} role="option" aria-selected={selected} className={cx("palette-item", selected && "is-active")} onMouseMove={() => setActive(current)} onClick={() => choose(result)}>
                        <span className="palette-icon"><Icon aria-hidden="true" /></span>
                        <span className="palette-text"><span className="palette-title"><Highlighted segments={highlight(result.command.title, tokens)} /></span><span className="palette-subtitle">{result.command.hint}</span></span>
                        {selected && <CornerDownLeft className="palette-enter" aria-hidden="true" />}
                      </div>
                    );
                  }
                  const { doc } = result;
                  return (
                    <div key={result.key} id={`palette-${current}`} data-index={current} role="option" aria-selected={selected} className={cx("palette-item", selected && "is-active")} onMouseMove={() => setActive(current)} onClick={() => choose(result)}>
                      <Avatar title={doc.title || "?"} size="sm" icon={doc.kind === "note" ? FileText : undefined} {...(doc.kind === "entry" ? iconHints(doc.entry, entries) : {})} />
                      <span className="palette-text">
                        <span className="palette-title"><Highlighted segments={highlight(doc.title || "Untitled", tokens)} /></span>
                        <span className="palette-subtitle">{doc.kind === "entry" && !tokens.length ? `${typeLabel(doc.entry.type)} · ` : ""}<Highlighted segments={highlight(doc.subtitle, tokens)} /></span>
                      </span>
                      <span className="palette-actions">
                        {result.actions.map((action) => (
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
        <div className="palette-footer">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
          <span><Kbd>{strings.enter}</Kbd> open</span>
          <span><Kbd>{strings.ctrl}</Kbd><Kbd>{strings.enter}</Kbd> copy secret</span>
          <span><Kbd>{strings.ctrl}</Kbd><Kbd>C</Kbd> {quickSearchKeysText.username}</span>
          <span><Kbd>{strings.ctrl}</Kbd><Kbd>{quickSearchKeysText.shift}</Kbd><Kbd>C</Kbd> {quickSearchKeysText.password}</span>
          <span><Kbd>{strings.ctrl}</Kbd><Kbd>T</Kbd> {quickSearchKeysText.code}</span>
        </div>
      </div>}
    </dialog>
  );
}
