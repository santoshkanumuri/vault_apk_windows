import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { CircleCheck, CircleX, Clock3, Copy, Fingerprint, KeyRound, LayoutGrid, Plus, Rows3, SearchX, Star, TriangleAlert } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { EmptyState } from "../../components/Display";
import { Segmented } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { StatusChip } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useHelloAvailable, useMediaQuery, useNow } from "../../app/hooks";
import { markUsed } from "../../app/recent";
import { routeKey, useRouteState, useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { isKeptForRecords, keepForRecords, readUnlinked, relinkRenewal, stopKeeping, unlinkRenewal } from "../../app/cardPrefs";
import type { VaultEntry, VaultGroup } from "../../lib/api";
import { DEFAULT_CARD_COLOR } from "../../lib/cardColors";
import { attentionCard, cardGroup, cardMatches, expiryState, formatExpiry, replacedBy, renewalMap } from "../../lib/cardRules";
import { foldersFor, sortItems, type SortMode } from "../../lib/entries";
import { cx } from "../../lib/format";
import { cardsText as text } from "../../text/cards";
import { FolderDialog } from "../FolderDialog";
import { useEntryActions } from "../items/actions";
import { useUnsavedGuard } from "../items/ItemEditor";
import { FilterInput, FolderPicker, SortPicker } from "../items/Toolbar";
import { AddCardPanel, isAddDirty, newAddDraft, type AddDraft, type AddPrefill } from "./AddCardPanel";
import { CardPanel, RENEW_EXPIRY_ID } from "./CardPanel";
import { cardTitle, faceLabel, kindWord, lastFour, netWord, renewalReason } from "./labels";
import { useCardCodeAccess, useCodeMoment } from "./SecurityCodeGate";
import { WalletFace } from "./WalletFace";
import "./cards.css";

type Density = "faces" | "compact";

/**
 * Like useRouteState, but restored only when coming back (from the editor or the item page), so the
 * panel is closed whenever Cards is opened afresh.
 */
function useReturnState<T>(name: string, initial: T): [T, (value: T) => void] {
  const { route, routeState, direction } = useRouter();
  const key = `${routeKey(route)}:${name}`;
  const [value, setValue] = useState<T>(() => (direction.current === "back" && routeState.current.has(key) ? routeState.current.get(key) as T : initial));
  const set = useCallback((next: T) => { routeState.current.set(key, next); setValue(next); }, [key, routeState]);
  return [value, set];
}
type Focus = () => HTMLElement | null | undefined;

// A Home reminder opens its card once per visit, not again when coming back from the editor.
const openedRoutes = new WeakSet<object>();

const isTextEntry = (target: EventTarget | null) => target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable=true]");
const NAV_KEYS = ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End"];

/**
 * The Cards screen, concept A "a calm wallet": true-proportion faces grouped In use, Expiring soon
 * and Expired, each expired card pointing to its renewal, and a panel beside the gallery (an
 * overlay below 760 px) where the security code shows on the card's back.
 */
export function CardsPage({ card: openCard }: { card?: string }) {
  const { entries, groups, loaded } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const now = useNow(60_000);
  const overlay = useMediaQuery("(max-width: 759px)");
  const access = useCardCodeAccess();
  const helloAvailable = useHelloAvailable();
  const actionsFor = useEntryActions();
  const [filter, setFilter] = useRouteState("filter", "");
  const [folderId, setFolderId] = useRouteState("folder", "");
  const [sort, setSort] = useRouteState<SortMode>("sort", "recent");
  const [density, setDensity] = useRouteState<Density>("density", "faces");
  const [selectedId, setSelectedId] = useReturnState<string | null>("selected", null);
  const [detailOpen, setDetailOpen] = useReturnState("panel", false);
  const [addDraft, setAddDraft] = useState<AddDraft | null>(null);
  const [prefsVersion, setPrefsVersion] = useState(0);
  const [renewRequest, setRenewRequest] = useState<{ id: string; n: number } | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [roving, setRoving] = useState("");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);
  const [message, setMessage] = useState("");
  const titleId = useId();
  const galleryRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDialogElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<Focus | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);

  const cards = useMemo(() => entries.filter((entry) => entry.type === "CARD"), [entries]);
  const unlinked = useMemo(() => readUnlinked(), [prefsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const renewals = useMemo(() => renewalMap(cards, now, unlinked), [cards, now, unlinked]);
  const kept = useMemo(() => new Set(cards.filter((card) => isKeptForRecords(card)).map((card) => card.id)), [cards, prefsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const folders = foldersFor(groups, "CARD");
  const visible = useMemo(() => sortItems(cards.filter((card) => (!folderId || card.groupIds?.includes(folderId)) && cardMatches(card, filter)), sort), [cards, folderId, filter, sort]);
  const selected = selectedId ? cards.find((card) => card.id === selectedId) : undefined;
  const adding = addDraft !== null;
  const panelMode = adding ? "add" : detailOpen && selected ? "detail" : null;
  useUnsavedGuard(addDraft !== null && isAddDirty(addDraft));

  const announce = useCallback((next: string) => {
    setMessage("");
    window.setTimeout(() => setMessage(next), 30);
  }, []);
  const code = useCodeMoment(panelMode === "detail" ? selectedId : null, access, announce, helloAvailable);

  const flash = useCallback((id: string) => {
    window.clearTimeout(flashTimer.current);
    setFlashId(id);
    flashTimer.current = window.setTimeout(() => setFlashId(null), 1800);
  }, []);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  const navFor = useCallback((id: string) => `${density === "compact" ? "row" : "face"}:${id}`, [density]);
  const galleryItem = (nav: string) => galleryRef.current?.querySelector<HTMLElement>(`[data-nav="${CSS.escape(nav)}"]`);
  const panelTitle = () => document.getElementById(titleId);

  // Focus moves after the screen has drawn what it moves to.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const element = target();
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
  });

  const leaveAdd = useCallback(async () => {
    if (!addDraft || !isAddDirty(addDraft)) return true;
    return confirm({ title: text.discardTitle, message: text.discardBody, confirmLabel: text.discard, cancelLabel: text.keepEditing, danger: true });
  }, [addDraft, confirm]);

  const openDetail = useCallback(async (id: string, options: { focus?: "panel" | "renew" | "face"; quiet?: boolean } = {}) => {
    if (!(await leaveAdd())) return false;
    const card = cards.find((item) => item.id === id);
    if (!card) return false;
    setAddDraft(null);
    setSelectedId(id);
    setDetailOpen(true);
    markUsed(id);
    if (options.focus === "renew") pendingFocus.current = () => document.getElementById(RENEW_EXPIRY_ID) ?? panelTitle();
    else if (options.focus === "panel" || overlay) pendingFocus.current = panelTitle;
    else if (options.focus === "face") pendingFocus.current = () => galleryItem(navFor(id));
    if (!options.quiet) announce(text.announceDetails(cardTitle(card)));
    return true;
  }, [leaveAdd, cards, setSelectedId, setDetailOpen, overlay, announce, navFor]); // eslint-disable-line react-hooks/exhaustive-deps

  const closePanel = useCallback(async () => {
    if (!(await leaveAdd())) return;
    const back = !adding && selectedId ? navFor(selectedId) : null;
    setAddDraft(null);
    setDetailOpen(false);
    if (back) setRoving(back);
    pendingFocus.current = () => (back ? galleryItem(back) : null) ?? addButtonRef.current ?? galleryRef.current?.querySelector<HTMLElement>(".cw-slot");
  }, [leaveAdd, adding, selectedId, navFor, setDetailOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const openAdd = useCallback(async (prefill: AddPrefill | null = null) => {
    if (!(await leaveAdd())) return;
    setAddDraft(newAddDraft(prefill, cards.map((card) => card.color ?? DEFAULT_CARD_COLOR)));
    pendingFocus.current = () => document.querySelector<HTMLElement>(".cw-add input");
  }, [leaveAdd, cards]);
  const updateDraft = useCallback((change: Partial<AddDraft> | ((draft: AddDraft) => Partial<AddDraft>)) => {
    setAddDraft((draft) => draft ? { ...draft, ...(typeof change === "function" ? change(draft) : change) } : draft);
  }, []);

  const requestRenew = (id: string) => {
    setRenewRequest((last) => ({ id, n: (last?.n ?? 0) + 1 }));
    void openDetail(id, { focus: "renew", quiet: true });
  };

  // Opened from a Home reminder: show that card.
  useEffect(() => {
    if (!openCard || openedRoutes.has(router.route) || !loaded) return;
    openedRoutes.add(router.route);
    if (cards.some((card) => card.id === openCard)) {
      setRoving(navFor(openCard));
      void openDetail(openCard, { focus: overlay ? "panel" : "face", quiet: true });
    }
  }, [openCard, router.route, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const copyNumber = (entry: VaultEntry) => {
    markUsed(entry.id);
    void actionsFor(entry).find((action) => action.key === "number")?.run();
  };
  const copyCode = async (entry: VaultEntry) => {
    // The panel opens so the card can flip while the check runs.
    if (!(panelMode === "detail" && selectedId === entry.id) && !(await openDetail(entry.id, { quiet: true }))) return;
    markUsed(entry.id);
    void code.request(entry, true);
  };

  // Ctrl+C copies the number, Ctrl+Shift+C the security code (concept A's one keymap; never Ctrl+Alt).
  // Esc cancels a check, then hides the code, then closes the panel. Other dialogs keep their keys.
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = (event: KeyboardEvent) => {
    if ([...document.querySelectorAll("dialog[open]")].some((dialog) => dialog !== sheetRef.current)) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && !event.altKey && event.key.toLowerCase() === "c" && !isTextEntry(target) && !window.getSelection()?.toString()) {
      const onCard = target?.closest<HTMLElement>("[data-card]")?.dataset.card;
      const inPanel = target?.closest(".cw-panel, .cw-sheet") && panelMode === "detail" ? selectedId : null;
      const entry = cards.find((card) => card.id === (onCard ?? inPanel));
      if (entry) {
        event.preventDefault();
        if (event.shiftKey) void copyCode(entry);
        else copyNumber(entry);
        return;
      }
    }
    if (event.key === "Escape" && !event.defaultPrevented && target?.tagName !== "SELECT") {
      if (code.escape()) { event.preventDefault(); return; }
      if (panelMode) { event.preventDefault(); void closePanel(); }
    }
  };
  // Ctrl+N adds a card here, in the panel, instead of opening the old editor.
  const openAddRef = useRef(openAdd);
  openAddRef.current = openAdd;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyHandler.current(event);
    const onNew = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "n") return;
      if ([...document.querySelectorAll("dialog[open]")].some((dialog) => dialog !== sheetRef.current)) return;
      event.preventDefault();
      event.stopPropagation();
      void openAddRef.current();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onNew, true);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keydown", onNew, true); };
  }, []);

  // The gallery is one Tab stop. Arrows, Home and End move between cards, and the panel beside follows.
  const onGalleryKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = event.target as HTMLElement;
    if (!current.classList.contains("cw-nav") || !NAV_KEYS.includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const items = [...(galleryRef.current?.querySelectorAll<HTMLElement>(".cw-nav") ?? [])].filter((item) => item.getClientRects().length > 0);
    const index = items.indexOf(current);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowRight") next = items[index + 1];
    else if (event.key === "ArrowLeft") next = items[index - 1];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items[items.length - 1];
    else {
      const box = current.getBoundingClientRect();
      const middle = box.left + box.width / 2;
      const down = event.key === "ArrowDown";
      const candidates = items.filter((item) => { const other = item.getBoundingClientRect(); return down ? other.top > box.top + box.height / 2 : other.bottom < box.top + box.height / 2; });
      if (candidates.length) {
        const tops = candidates.map((item) => item.getBoundingClientRect().top);
        const rowTop = down ? Math.min(...tops) : Math.max(...tops);
        const distance = (item: HTMLElement) => { const other = item.getBoundingClientRect(); return Math.abs(other.left + other.width / 2 - middle); };
        next = candidates.filter((item) => Math.abs(item.getBoundingClientRect().top - rowTop) < 30).sort((a, b) => distance(a) - distance(b))[0];
      }
    }
    event.preventDefault();
    if (!next) return;
    setRoving(next.dataset.nav ?? "");
    next.focus();
    next.scrollIntoView({ block: "nearest" });
    const id = next.dataset.card;
    if (id && panelMode === "detail" && !overlay && id !== selectedId) void openDetail(id, { quiet: true });
  };

  const onKeep = (entry: VaultEntry, keep: boolean) => {
    if (keep) keepForRecords(entry); else stopKeeping(entry.id);
    setPrefsVersion((version) => version + 1);
    if (keep) toast.success(text.keptToast, { action: { label: text.undo, run: () => { stopKeeping(entry.id); setPrefsVersion((version) => version + 1); } } });
  };
  const onUnlink = (oldId: string, newId: string) => {
    unlinkRenewal(oldId, newId);
    setPrefsVersion((version) => version + 1);
    toast.success(text.unlinkedToast, { action: { label: text.undo, run: () => { relinkRenewal(oldId, newId); setPrefsVersion((version) => version + 1); } } });
  };
  const onSaved = (entry: VaultEntry) => {
    setAddDraft(null);
    setSelectedId(entry.id);
    setDetailOpen(true);
    setRoving(navFor(entry.id));
    flash(entry.id);
    pendingFocus.current = panelTitle;
  };
  const onUpdated = (entry: VaultEntry) => {
    // A renewed card is a new card for "kept for records" (cardPrefs keys it by expiry).
    stopKeeping(entry.id);
    setPrefsVersion((version) => version + 1);
    flash(entry.id);
    pendingFocus.current = panelTitle;
  };
  const onDeleted = () => {
    setSelectedId(null);
    setDetailOpen(false);
    pendingFocus.current = () => addButtonRef.current ?? galleryRef.current?.querySelector<HTMLElement>(".cw-slot");
  };
  const onAddFrom = (entry: VaultEntry) => void openAdd({
    title: entry.title, secondaryValue: entry.secondaryValue, cardKind: entry.cardKind, color: entry.color ?? DEFAULT_CARD_COLOR,
    groupIds: [...(entry.groupIds ?? [])], notes: entry.notes, tags: entry.tags,
  });

  // The model of the gallery, in the order Tab and the arrows see it.
  const groupsOf = useMemo(() => {
    const use: VaultEntry[] = [], soon: VaultEntry[] = [], expired: VaultEntry[] = [];
    for (const card of visible) ({ use, soon, expired })[cardGroup(card.tertiaryValue, now)].push(card);
    return { use, soon, expiredOpen: expired.filter((card) => !kept.has(card.id)), expiredKept: expired.filter((card) => kept.has(card.id)) };
  }, [visible, now, kept]);
  const navOrder = useMemo(() => {
    const keys: string[] = [];
    const add = (card: VaultEntry, handoff: boolean) => {
      keys.push(navFor(card.id));
      if (handoff && density === "faces") keys.push(renewals.has(card.id) ? `mini:${card.id}` : `slot:${card.id}`);
    };
    groupsOf.use.forEach((card) => add(card, false));
    groupsOf.soon.forEach((card) => add(card, false));
    groupsOf.expiredOpen.forEach((card) => add(card, true));
    groupsOf.expiredKept.forEach((card) => add(card, true));
    return keys;
  }, [groupsOf, renewals, density, navFor]);
  const activeNav = navOrder.includes(roving) ? roving : navOrder.find((key) => !groupsOf.expiredKept.some((card) => key.endsWith(`:${card.id}`))) ?? navOrder[0] ?? "";

  const attention = useMemo(() => attentionCard(cards, now, renewals, (card) => kept.has(card.id)), [cards, now, renewals, kept]);
  const isSelected = (card: VaultEntry) => panelMode === "detail" && selectedId === card.id;
  const isFlashing = (card: VaultEntry) => flashId === card.id || router.highlight === card.id;

  const navProps = (nav: string, cardId?: string) => ({
    "data-nav": nav, "data-card": cardId, tabIndex: nav === activeNav ? 0 : -1, onFocus: () => setRoving(nav),
  });
  const face = (card: VaultEntry, options: { muted?: boolean } = {}) => (
    <WalletFace card={card} muted={options.muted} selected={isSelected(card)} flash={isFlashing(card)} label={faceLabel(card, now, renewals.get(card.id))}
      button={{ ...navProps(navFor(card.id), card.id), className: "cw-nav", "aria-controls": panelMode ? "cw-panel" : undefined, "aria-current": isSelected(card) ? true : undefined,
        onClick: () => { setRoving(navFor(card.id)); void openDetail(card.id); } }} />
  );
  const caption = (card: VaultEntry): ReactNode => {
    const state = expiryState(card.tertiaryValue, now);
    const renewal = renewals.get(card.id);
    if ((state === "month" || state === "soon") && renewal) return <p className="cw-cap"><CircleCheck aria-hidden="true" className="is-ok" />{text.replacementSaved(formatExpiry(card.tertiaryValue))}</p>;
    if (state === "month") return <p className="cw-cap is-warning"><Clock3 aria-hidden="true" />{text.expiresThisMonth}</p>;
    if (state === "soon") return <p className="cw-cap is-warning"><Clock3 aria-hidden="true" />{text.expiresOn(formatExpiry(card.tertiaryValue))}</p>;
    const replaced = replacedBy(card.id, cards, renewals)[0];
    if (replaced) return <p className="cw-cap"><span className="badge">{text.renewed}</span>{text.replacesCard(formatExpiry(replaced.tertiaryValue))}</p>;
    return null;
  };
  const row = (card: VaultEntry) => (
    <CompactRow key={card.id} card={card} now={now} selected={isSelected(card)} highlighted={isFlashing(card)} checked={access.checked} hasCode={access.has(card)}
      nav={navProps(navFor(card.id), card.id)} onOpen={() => { setRoving(navFor(card.id)); void openDetail(card.id); }}
      onCopyNumber={() => copyNumber(card)} onCopyCode={() => void copyCode(card)} />
  );
  const handoff = (card: VaultEntry) => {
    const renewal = renewals.get(card.id);
    return (
      <li key={card.id} className={cx("cw-handoff", !renewal && "is-open")} data-row-id={card.id}>
        <div className="cw-handoff-old">
          {face(card, { muted: true })}
          <p className="cw-cap"><CircleX aria-hidden="true" className="is-error" />{text.expiredOn(formatExpiry(card.tertiaryValue))}</p>
        </div>
        <div className="cw-handoff-link" aria-hidden="true"><span className="cw-handoff-line" /><span className="cw-handoff-label">{renewal ? text.renewed : text.notRenewedYet}</span></div>
        {renewal ? (
          <div className="cw-handoff-new">
            <WalletFace card={renewal.card} size="sm" label={text.openReplacement(faceLabel(renewal.card, now))}
              button={{ ...navProps(`mini:${card.id}`, renewal.card.id), className: "cw-nav", onClick: () => { setRoving(`mini:${card.id}`); void openDetail(renewal.card.id); } }} />
            <p className="cw-handoff-text"><strong>{cardTitle(renewal.card)}</strong><span>{renewalReason(renewal)}</span></p>
          </div>
        ) : (
          <div className="cw-handoff-new">
            <button type="button" className="cw-slot cw-slot-sm cw-nav" {...navProps(`slot:${card.id}`)} aria-label={text.updateExpiryFor(cardTitle(card))}
              onClick={() => { setRoving(`slot:${card.id}`); requestRenew(card.id); }}>
              <Plus aria-hidden="true" /><span>{text.gotTheNewCard}</span>
            </button>
            <p className="cw-handoff-text"><span>{text.updateExpiryAndCode}</span></p>
          </div>
        )}
      </li>
    );
  };
  const expiredItems = (list: VaultEntry[]) => density === "compact"
    ? <ul className="card list cw-compact">{list.map(row)}</ul>
    : <ul className="cw-handoff-list">{list.map(handoff)}</ul>;
  const group = (id: string, title: string, list: VaultEntry[], description = "", body?: ReactNode) => (
    <section className="cw-group" aria-labelledby={`cw-group-${id}`}>
      <header className="cw-group-head">
        <h2 id={`cw-group-${id}`}>{title}</h2>
        <span className="cw-group-count" aria-label={text.groupCount(list.length)}>{list.length}</span>
        {description && <p className="cw-group-desc">{description}</p>}
      </header>
      {body ?? (density === "compact" ? <ul className="card list cw-compact">{list.map(row)}</ul> : (
        <ul className="cw-grid">
          {list.map((card) => <li key={card.id} className="cw-grid-item" data-row-id={card.id}>{face(card)}{caption(card)}</li>)}
        </ul>
      ))}
    </section>
  );

  const panelContent = panelMode === "add" && addDraft ? (
    <AddCardPanel draft={addDraft} onDraft={updateDraft} titleId={titleId} now={now} onClose={() => void closePanel()} onSaved={onSaved} />
  ) : panelMode === "detail" && selected ? (
    <CardPanel entry={selected} now={now} renewal={renewals.get(selected.id) ?? null} kept={kept.has(selected.id)} access={access} code={code} helloAvailable={helloAvailable}
      titleId={titleId} renewRequest={renewRequest} onClose={() => void closePanel()} onOpenCard={(id) => void openDetail(id, { focus: "panel" })}
      onAddFrom={onAddFrom} onKeep={onKeep} onUnlink={onUnlink} onUpdated={onUpdated} onDeleted={onDeleted} />
  ) : null;

  const empty = loaded && cards.length === 0;
  const total = groupsOf.use.length + groupsOf.soon.length + groupsOf.expiredOpen.length + groupsOf.expiredKept.length;
  return (
    <div className="page cw-page">
      <div className="cw-top">
        {empty ? (
          <div className="toolbar"><div className="toolbar-group"><Button ref={addButtonRef} variant="primary" icon={Plus} onClick={() => void openAdd()}>{text.addCard}</Button></div></div>
        ) : (
          <div className="toolbar">
            <FilterInput value={filter} onChange={setFilter} placeholder={text.filterPlaceholder} />
            <div className="toolbar-group">
              <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={text.allFolders}
                onNew={() => setFolderDialog({ folder: null })} onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
              <SortPicker value={sort} onChange={setSort} />
              <Segmented label={text.view} size="sm" value={density} onChange={setDensity}
                options={[{ value: "faces", label: text.faces, icon: LayoutGrid }, { value: "compact", label: text.compact, icon: Rows3 }]} />
              <Button ref={addButtonRef} variant="primary" icon={Plus} onClick={() => void openAdd()} className="toolbar-add">{text.addCard}</Button>
            </div>
          </div>
        )}
        {!empty && loaded && <CalmLine count={cards.length} attention={attention} onShow={(card, expired) => expired ? requestRenew(card.id) : void openDetail(card.id, { focus: "panel" })} />}
      </div>

      <div className={cx("cw-body", panelContent && !overlay && "has-panel")}>
        <div className="cw-gallery" ref={galleryRef} onKeyDown={onGalleryKey}>
          {!loaded ? <div className="card card-padded center"><Spinner label={text.cardsLabel} /></div>
            : empty ? <EmptyWallet checked={access.checked} onAdd={() => void openAdd()} />
            : total === 0 ? (
              <div className="card"><EmptyState icon={SearchX} title={text.noMatches} body={folderId ? text.noMatchesInFolder : text.noMatchesBody}
                action={<Button onClick={() => { setFilter(""); setFolderId(""); }}>{text.clearFilter}</Button>} /></div>
            ) : <>
              {groupsOf.use.length > 0 && group("use", text.inUse, groupsOf.use)}
              {groupsOf.soon.length > 0 && group("soon", text.expiringSoon, groupsOf.soon, text.expiringSoonDescription)}
              {groupsOf.expiredOpen.length + groupsOf.expiredKept.length > 0 && group("expired", text.expired, [...groupsOf.expiredOpen, ...groupsOf.expiredKept], text.expiredDescription, <>
                {groupsOf.expiredOpen.length > 0 && expiredItems(groupsOf.expiredOpen)}
                {groupsOf.expiredKept.length > 0 && (
                  <details className="cw-kept" open={groupsOf.expiredKept.some((card) => isSelected(card)) || undefined}>
                    <summary>{text.keptForRecordsSummary(groupsOf.expiredKept.length)}</summary>
                    {expiredItems(groupsOf.expiredKept)}
                  </details>
                )}
              </>)}
            </>}
        </div>
        {panelContent && !overlay && <aside className="cw-panel" id="cw-panel" aria-labelledby={titleId}>{panelContent}</aside>}
      </div>
      {panelContent && overlay && <PanelSheet sheetRef={sheetRef} labelledBy={titleId} onDismiss={() => { if (!code.escape()) void closePanel(); }}>{panelContent}</PanelSheet>}

      <p className="sr-only" role="status" aria-live="polite">{message}</p>
      <FolderDialog open={folderDialog !== null} folder={folderDialog?.folder} onClose={() => setFolderDialog(null)} scope="CARD" scopeLabel={text.cardsLabel}
        onSaved={(folder) => { if (!folderDialog?.folder) setFolderId(folder.id); }}
        onDeleted={(id) => { if (folderId === id) setFolderId(""); }} />
    </div>
  );
}

function CalmLine({ count, attention, onShow }: { count: number; attention: ReturnType<typeof attentionCard<VaultEntry>>; onShow: (card: VaultEntry, expired: boolean) => void }) {
  if (!attention) return <p className="calm-line" role="status"><CircleCheck aria-hidden="true" /><span>{text.calmAllCurrent(count)}</span></p>;
  const { card, state } = attention;
  const title = cardTitle(card);
  const line = state === "expired" ? text.calmExpired(count, title) : state === "month" ? text.calmThisMonth(count, title) : text.calmSoon(count, title, formatExpiry(card.tertiaryValue));
  return (
    <p className="calm-line cw-calm is-warn" role="status">
      {state === "expired" ? <TriangleAlert aria-hidden="true" /> : <Clock3 aria-hidden="true" />}
      <span>{line}</span>
      <button type="button" className="link-button" onClick={() => onShow(card, state === "expired")}>{state === "expired" ? text.updateIt : text.showCard}</button>
    </p>
  );
}

type CompactRowProps = {
  card: VaultEntry; now: number; selected: boolean; highlighted: boolean; checked: boolean; hasCode: boolean;
  nav: { "data-nav": string; "data-card"?: string; tabIndex: number; onFocus: () => void };
  onOpen: () => void; onCopyNumber: () => void; onCopyCode: () => void;
};

function CompactRow({ card, now, selected, highlighted, checked, hasCode, nav, onOpen, onCopyNumber, onCopyCode }: CompactRowProps) {
  const state = expiryState(card.tertiaryValue, now);
  const title = cardTitle(card);
  return (
    <li className={cx("list-row", selected && "is-selected", highlighted && "is-highlighted")} data-row-id={card.id}>
      <button type="button" className="list-row-main cw-nav" {...nav} aria-label={faceLabel(card, now)} aria-current={selected || undefined} onClick={onOpen}>
        <WalletFace card={card} size="xs" muted={state === "expired"} />
        <span className="list-row-text">
          <span className="list-row-title">{title}{card.favorite && <Star aria-hidden="true" className="fav-star" />}</span>
          <span className="list-row-subtitle">{text.rowSubtitle(netWord(card), kindWord(card), lastFour(card))}</span>
        </span>
        <span className="cw-row-exp mono">{formatExpiry(card.tertiaryValue)}</span>
        {state === "expired" ? <StatusChip kind="error" label={text.chipExpired} /> : state === "month" ? <StatusChip kind="warning" label={text.chipThisMonth} /> : state === "soon" ? <StatusChip kind="warning" label={text.chipSoon} /> : null}
      </button>
      <span className="list-row-actions">
        <IconButton size="sm" tabIndex={-1} icon={Copy} label={text.copyNumberFor(title)} onClick={onCopyNumber} />
        {hasCode && <IconButton size="sm" tabIndex={-1} icon={checked ? Fingerprint : KeyRound} label={checked ? text.copyCodeForChecked(title) : text.copyCodeFor(title)} onClick={onCopyCode} />}
      </span>
    </li>
  );
}

function EmptyWallet({ checked, onAdd }: { checked: boolean; onAdd: () => void }) {
  return (
    <div className="cw-empty">
      <button type="button" className="cw-slot cw-slot-lg" onClick={onAdd}>
        <span className="cw-slot-plus"><Plus aria-hidden="true" /></span>
        <span className="cw-slot-title">{text.emptyAdd}</span>
      </button>
      <div className="cw-empty-copy">
        <h2>{text.emptyTitle}</h2>
        <p>{checked ? text.emptyBodyChecked : text.emptyBody}</p>
        <p className="cw-empty-note">{text.emptySync}</p>
      </div>
    </div>
  );
}

/**
 * Below 760 px (a narrow window, or 200% text) the panel covers the cards as a modal sheet: the
 * native <dialog> keeps focus inside it and makes the rest of the page inert.
 */
function PanelSheet({ sheetRef, labelledBy, onDismiss, children }: { sheetRef: RefObject<HTMLDialogElement | null>; labelledBy: string; onDismiss: () => void; children: ReactNode }) {
  useLayoutEffect(() => {
    const dialog = sheetRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [sheetRef]);
  return (
    <dialog ref={sheetRef} className="cw-sheet" id="cw-panel" aria-labelledby={labelledBy}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onDismiss(); }}>
      <div className="cw-sheet-panel">{children}</div>
    </dialog>
  );
}

