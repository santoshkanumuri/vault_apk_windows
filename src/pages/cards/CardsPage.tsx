import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { ChevronsDownUp, ChevronsUpDown, CircleCheck, CircleX, Clock3, Plus, SearchX, TriangleAlert } from "lucide-react";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/Display";
import { Spinner } from "../../components/Spinner";
import { useConfirm } from "../../app/confirm";
import { useHelloAvailable, useMediaQuery, useNow } from "../../app/hooks";
import { markUsed } from "../../app/recent";
import { routeKey, useRouteState, useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { isKeptForRecords, keepForRecords, readSpread, readUnlinked, relinkRenewal, stopKeeping, unlinkRenewal, writeSpread } from "../../app/cardPrefs";
import type { VaultEntry, VaultGroup } from "../../lib/api";
import { DEFAULT_CARD_COLOR } from "../../lib/cardColors";
import { attentionCard, cardGroup, expiryState, formatExpiry, replacedBy, renewalMap } from "../../lib/cardRules";
import { foldersFor, sortItems, type SortMode } from "../../lib/entries";
import { cx } from "../../lib/format";
import { FADE_IN_FROM, FADE_OUT_SHARE, SPREAD_EASING, SPREAD_MS, bandFor, depthScale, flipFrom, isStack, isStill, staggerDelay } from "../../lib/walletStack";
import { cardsText as text } from "../../text/cards";
import { FolderDialog } from "../FolderDialog";
import { useEntryActions } from "../items/actions";
import { useUnsavedGuard } from "../items/ItemEditor";
import { FolderPicker, SortPicker } from "../items/Toolbar";
import { TopbarTools } from "../../app/topbar";
import { searchText } from "../../text/search";
import { AddCardPanel, isAddDirty, newAddDraft, type AddDraft, type AddPrefill } from "./AddCardPanel";
import { CardPanel, RENEW_EXPIRY_ID } from "./CardPanel";
import { cardTitle, faceLabel, renewalReason } from "./labels";
import { useCardCodeAccess, useCodeMoment } from "./SecurityCodeGate";
import { WalletFace } from "./WalletFace";
import { OtherCardForm, OtherCardPanel, OtherCardsSection, useOtherCardsWaiting } from "./OtherCards";
import "./cards.css";
import { InfoButton } from "../../components/InfoButton";
import { p2ScreensText as p2 } from "../../text/p2-screens";
import "../p2-screens.css";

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
 * overlay below 760 px) where the security code shows on the card's back. Each group of two or more
 * cards is a stack, like a wallet held in the hand, until Spread deals them out (lib/walletStack).
 */
export function CardsPage({ card: openCard }: { card?: string }) {
  const { entries, groups, loaded } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const now = useNow(60_000);
  const overlay = useMediaQuery("(max-width: 759px)");
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const access = useCardCodeAccess();
  const helloAvailable = useHelloAvailable();
  const actionsFor = useEntryActions();
  const [folderId, setFolderId] = useRouteState("folder", "");
  const [sort, setSort] = useRouteState<SortMode>("sort", "recent");
  const [spread, setSpread] = useState(readSpread);
  const [selectedId, setSelectedId] = useReturnState<string | null>("selected", null);
  const [detailOpen, setDetailOpen] = useReturnState("panel", false);
  const [addDraft, setAddDraft] = useState<AddDraft | null>(null);
  const [prefsVersion, setPrefsVersion] = useState(0);
  const [renewRequest, setRenewRequest] = useState<{ id: string; n: number } | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [roving, setRoving] = useState("");
  const [folderDialog, setFolderDialog] = useState<{ folder: VaultGroup | null } | null>(null);
  const [message, setMessage] = useState("");
  // An other card (WALL-1) in the panel: its details, or the form that adds or edits one.
  const [other, setOther] = useReturnState<{ mode: "detail" | "add" | "edit"; id?: string } | null>("other", null);
  const [otherDirty, setOtherDirty] = useState(false);
  const otherWaiting = useOtherCardsWaiting();
  const titleId = useId();
  const galleryRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const motion = useRef<Motion>(stillMotion());
  const stateId = useId();
  const sheetRef = useRef<HTMLDialogElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<Focus | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);

  const cards = useMemo(() => entries.filter((entry) => entry.type === "CARD"), [entries]);
  const allOthers = useMemo(() => entries.filter((entry) => entry.type === "PASS"), [entries]);
  const others = useMemo(() => sortItems(allOthers.filter((entry) => !folderId || entry.groupIds?.includes(folderId)), sort), [allOthers, folderId, sort]);
  const otherEntry = other?.id ? allOthers.find((entry) => entry.id === other.id) : undefined;
  const unlinked = useMemo(() => readUnlinked(), [prefsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const renewals = useMemo(() => renewalMap(cards, now, unlinked), [cards, now, unlinked]);
  const kept = useMemo(() => new Set(cards.filter((card) => isKeptForRecords(card)).map((card) => card.id)), [cards, prefsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const folders = foldersFor(groups, "CARD");
  const visible = useMemo(() => sortItems(cards.filter((card) => !folderId || card.groupIds?.includes(folderId)), sort), [cards, folderId, sort]);
  const selected = selectedId ? cards.find((card) => card.id === selectedId) : undefined;
  const adding = addDraft !== null;
  const panelMode = adding ? "add" : detailOpen && selected ? "detail" : null;
  const otherEditing = other !== null && other.mode !== "detail";
  useUnsavedGuard((addDraft !== null && isAddDirty(addDraft)) || (otherEditing && otherDirty));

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

  const navFor = useCallback((id: string) => `face:${id}`, []);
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
    const dirty = (addDraft !== null && isAddDirty(addDraft)) || (otherEditing && otherDirty);
    if (!dirty) return true;
    const ok = await confirm({ title: text.discardTitle, message: text.discardBody, confirmLabel: text.discard, cancelLabel: text.keepEditing, danger: true });
    if (ok) setOtherDirty(false);
    return ok;
  }, [addDraft, otherEditing, otherDirty, confirm]);

  const openDetail = useCallback(async (id: string, options: { focus?: "panel" | "renew" | "face"; quiet?: boolean } = {}) => {
    if (!(await leaveAdd())) return false;
    const card = cards.find((item) => item.id === id);
    if (!card) return false;
    setAddDraft(null);
    setOther(null);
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
    const back = other ? (other.id ? `other:${other.id}` : null) : !adding && selectedId ? navFor(selectedId) : null;
    setAddDraft(null);
    setOther(null);
    setDetailOpen(false);
    if (back) setRoving(back);
    pendingFocus.current = () => (back ? galleryItem(back) : null) ?? addButtonRef.current ?? galleryRef.current?.querySelector<HTMLElement>(".cw-slot");
  }, [leaveAdd, adding, selectedId, navFor, setDetailOpen, other, setOther]); // eslint-disable-line react-hooks/exhaustive-deps

  const openOther = useCallback(async (next: { mode: "detail" | "add" | "edit"; id?: string }) => {
    if (!(await leaveAdd())) return;
    setAddDraft(null);
    setDetailOpen(false);
    setOtherDirty(false);
    setOther(next);
    if (next.id) { setRoving(`other:${next.id}`); markUsed(next.id); }
    pendingFocus.current = next.mode === "detail" || overlay ? panelTitle : () => document.querySelector<HTMLElement>(".oc-form input");
  }, [leaveAdd, setDetailOpen, setOther, overlay]); // eslint-disable-line react-hooks/exhaustive-deps

  const openAdd = useCallback(async (prefill: AddPrefill | null = null) => {
    if (!(await leaveAdd())) return;
    setOther(null);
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
    } else if (allOthers.some((entry) => entry.id === openCard)) void openOther({ mode: "detail", id: openCard });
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
      if (panelMode || other) { event.preventDefault(); void closePanel(); }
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
      // In a stack, a card behind another is only its band, so Down goes to the next card in the stack.
      const boxOf = (item: HTMLElement) => (item.closest<HTMLElement>(".cw-stack > li") ?? item).getBoundingClientRect();
      const box = boxOf(current);
      const middle = box.left + box.width / 2;
      const down = event.key === "ArrowDown";
      const candidates = items.filter((item) => { const other = boxOf(item); return down ? other.top > box.top + box.height / 2 : other.bottom < box.top + box.height / 2; });
      if (candidates.length) {
        const tops = candidates.map((item) => boxOf(item).top);
        const rowTop = down ? Math.min(...tops) : Math.max(...tops);
        const distance = (item: HTMLElement) => { const other = boxOf(item); return Math.abs(other.left + other.width / 2 - middle); };
        next = candidates.filter((item) => Math.abs(boxOf(item).top - rowTop) < 30).sort((a, b) => distance(a) - distance(b))[0];
      }
    }
    event.preventDefault();
    if (!next) return;
    setRoving(next.dataset.nav ?? "");
    next.focus();
    next.scrollIntoView({ block: "nearest" });
    const id = next.dataset.card;
    if (id && panelMode === "detail" && !overlay && id !== selectedId && cards.some((card) => card.id === id)) void openDetail(id, { quiet: true });
    else if (id && other?.mode === "detail" && !overlay && id !== other.id && allOthers.some((entry) => entry.id === id)) void openOther({ mode: "detail", id });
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
      if (handoff) keys.push(renewals.has(card.id) ? `mini:${card.id}` : `slot:${card.id}`);
    };
    groupsOf.use.forEach((card) => add(card, false));
    groupsOf.soon.forEach((card) => add(card, false));
    // An expired card's hand-off shows when spread, and always beside a card on its own.
    const handoffs = (list: VaultEntry[]) => spread || !isStack(list.length);
    groupsOf.expiredOpen.forEach((card) => add(card, handoffs(groupsOf.expiredOpen)));
    groupsOf.expiredKept.forEach((card) => add(card, handoffs(groupsOf.expiredKept)));
    others.forEach((entry) => keys.push(`other:${entry.id}`));
    if (otherWaiting === "") keys.push("other:add");
    return keys;
  }, [groupsOf, renewals, spread, navFor, others, otherWaiting]);
  const activeNav = navOrder.includes(roving) ? roving : navOrder.find((key) => !groupsOf.expiredKept.some((card) => key.endsWith(`:${card.id}`))) ?? navOrder[0] ?? "";

  const attention = useMemo(() => attentionCard(cards, now, renewals, (card) => kept.has(card.id)), [cards, now, renewals, kept]);

  // The Spread / Stack button shows while any group of the wallet (not only of the cards in the
  // chosen folder, so the topbar doesn't shift) has two cards or more.
  const stackable = useMemo(() => {
    const counts = { use: 0, soon: 0, expiredOpen: 0, expiredKept: 0 };
    for (const card of cards) {
      const state = cardGroup(card.tertiaryValue, now);
      counts[state === "expired" ? (kept.has(card.id) ? "expiredKept" : "expiredOpen") : state] += 1;
    }
    return Object.values(counts).some(isStack);
  }, [cards, now, kept]);

  // A band's height follows the gallery's width, and grows with the face's title line (200% text).
  // Measured after every change of the stacks (before the glide reads the new layout) and when the
  // width changes: the ghost layer is as wide as the gallery and never tall, so setting the band
  // here can't resize what is observed.
  const titleLine = useRef(0);
  const measureBand = useCallback(() => {
    const gallery = galleryRef.current;
    if (!gallery) return;
    const style = getComputedStyle(gallery);
    const width = gallery.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const top = gallery.querySelector<HTMLElement>(".cw-stack .wf-top");
    if (top) titleLine.current = top.offsetTop + top.offsetHeight;
    const band = `${bandFor(width, titleLine.current)}px`;
    if (gallery.style.getPropertyValue("--cw-band") !== band) gallery.style.setProperty("--cw-band", band);
  }, []);
  useLayoutEffect(measureBand, [measureBand, spread, groupsOf]);
  useLayoutEffect(() => {
    const layer = ghostRef.current;
    if (!layer) return;
    const observer = new ResizeObserver(() => measureBand());
    observer.observe(layer);
    return () => observer.disconnect();
  }, [measureBand]);

  // Spread / Stack: the cards glide from where they were drawn to their new places (FLIP), dealt out
  // one after another; under reduced motion the gallery switches at once with a short fade.
  const toggleSpread = () => {
    const next = !spread;
    const gallery = galleryRef.current;
    if (gallery) motion.current = reduceMotion ? { ...stillMotion(), ready: true, fade: true, running: motion.current.running } : firstDraw(gallery, motion.current.running);
    writeSpread(next);
    setSpread(next);
    announce(next ? text.cardsSpread : text.cardsStacked);
  };
  useLayoutEffect(() => {
    const gallery = galleryRef.current;
    const pending = motion.current;
    if (!gallery || !pending.ready) return;
    for (const animation of pending.running) animation.cancel();
    ghostRef.current?.replaceChildren();
    motion.current = { ...stillMotion(), running: pending.fade ? [gallery.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 120, easing: "ease-out" })] : playSpread(gallery, ghostRef.current, pending, spread) };
  }, [spread]); // eslint-disable-line react-hooks/exhaustive-deps

  const isSelected = (card: VaultEntry) => panelMode === "detail" && selectedId === card.id;
  const isFlashing = (card: VaultEntry) => flashId === card.id || router.highlight === card.id;

  const navProps = (nav: string, cardId?: string) => ({
    "data-nav": nav, "data-card": cardId, tabIndex: nav === activeNav ? 0 : -1, onFocus: () => setRoving(nav),
  });
  const face = (card: VaultEntry, options: { muted?: boolean; stack?: "front" | "behind" } = {}) => (
    <WalletFace card={card} muted={options.muted} stack={options.stack} selected={isSelected(card)} flash={isFlashing(card)} label={faceLabel(card, now, renewals.get(card.id))}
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
  /**
   * Where a card sits in its group: in a stack (two or more cards, while stacked) the cards behind
   * show their band and narrow slightly; `motion` tells the glide when this card moves.
   */
  const placeIn = (list: VaultEntry[], index: number) => {
    const stacked = !spread && isStack(list.length);
    const behind = stacked && index < list.length - 1;
    return {
      face: isStack(list.length) ? (behind ? "behind" as const : "front" as const) : undefined,
      // Later cards draw on top; the band's height comes from the gallery (--cw-band).
      item: { className: cx(behind && "is-behind"), style: stacked ? { "--cw-i": index, "--cw-depth": depthScale(index, list.length) } as CSSProperties : undefined },
      motion: { "data-order": index, "data-count": list.length },
    };
  };
  const listClass = (list: VaultEntry[]) => cx(!spread && isStack(list.length) && "cw-stack");

  const handoff = (card: VaultEntry, index: number, list: VaultEntry[]) => {
    const renewal = renewals.get(card.id);
    const place = placeIn(list, index);
    return (
      <li key={card.id} {...place.item} className={cx("cw-handoff", !renewal && "is-open", place.item.className)} data-row-id={card.id}>
        <div className="cw-handoff-old cw-cell" data-flip={`cell:${card.id}`} {...place.motion}>
          {face(card, { muted: true, stack: place.face })}
          <p className="cw-cap"><CircleX aria-hidden="true" className="is-error" />{text.expiredOn(formatExpiry(card.tertiaryValue))}</p>
        </div>
        <div className="cw-handoff-link" aria-hidden="true" data-flip={`link:${card.id}`} {...place.motion}><span className="cw-handoff-line" /><span className="cw-handoff-label">{renewal ? text.renewed : text.notRenewedYet}</span></div>
        {renewal ? (
          <div className="cw-handoff-new" data-flip={`new:${card.id}`} {...place.motion}>
            <WalletFace card={renewal.card} size="sm" label={text.openReplacement(faceLabel(renewal.card, now))}
              button={{ ...navProps(`mini:${card.id}`, renewal.card.id), className: "cw-nav", onClick: () => { setRoving(`mini:${card.id}`); void openDetail(renewal.card.id); } }} />
            <p className="cw-handoff-text"><strong>{cardTitle(renewal.card)}</strong><span>{renewalReason(renewal)}</span></p>
          </div>
        ) : (
          <div className="cw-handoff-new" data-flip={`new:${card.id}`} {...place.motion}>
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
  const expiredItems = (list: VaultEntry[]) => <ul className={cx("cw-handoff-list", listClass(list))}>{list.map((card, index) => handoff(card, index, list))}</ul>;
  const group = (id: string, title: string, list: VaultEntry[], description = "", body?: ReactNode) => (
    <section className="cw-group" aria-labelledby={`cw-group-${id}`}>
      <header className="cw-group-head" data-flip={`head:${id}`}>
        <h2 id={`cw-group-${id}`}>{title}</h2>
        <span className="cw-group-count" aria-label={text.groupCount(list.length)}>{list.length}</span>
        {description && <p className="cw-group-desc">{description}</p>}
      </header>
      {body ?? (
        <ul className={cx("cw-grid", listClass(list))}>
          {list.map((card, index) => {
            const place = placeIn(list, index);
            return (
              <li key={card.id} {...place.item} className={cx("cw-grid-item", place.item.className)} data-row-id={card.id}>
                <div className="cw-cell" data-flip={`cell:${card.id}`} {...place.motion}>{face(card, { stack: place.face })}{caption(card)}</div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  const otherPanel = other?.mode === "add" ? (
    <OtherCardForm entry={null} titleId={titleId} colors={allOthers.map((entry) => entry.color ?? DEFAULT_CARD_COLOR)} onClose={() => void closePanel()} onDirty={setOtherDirty}
      onSaved={(entry) => { setOther({ mode: "detail", id: entry.id }); setRoving(`other:${entry.id}`); flash(entry.id); pendingFocus.current = panelTitle; }} />
  ) : other?.mode === "edit" && otherEntry ? (
    <OtherCardForm key={otherEntry.id} entry={otherEntry} titleId={titleId} colors={allOthers.map((entry) => entry.color ?? DEFAULT_CARD_COLOR)} onDirty={setOtherDirty}
      onClose={() => void (async () => { if (await leaveAdd()) { setOther({ mode: "detail", id: otherEntry.id }); pendingFocus.current = panelTitle; } })()}
      onSaved={(entry) => { setOther({ mode: "detail", id: entry.id }); flash(entry.id); pendingFocus.current = panelTitle; }} />
  ) : other?.mode === "detail" && otherEntry ? (
    <OtherCardPanel entry={otherEntry} now={now} titleId={titleId} onClose={() => void closePanel()} onEdit={() => void openOther({ mode: "edit", id: otherEntry.id })}
      onDeleted={() => { setOther(null); pendingFocus.current = () => addButtonRef.current; }} />
  ) : null;
  const panelContent = otherPanel ?? (panelMode === "add" && addDraft ? (
    <AddCardPanel draft={addDraft} onDraft={updateDraft} titleId={titleId} now={now} onClose={() => void closePanel()} onSaved={onSaved} />
  ) : panelMode === "detail" && selected ? (
    <CardPanel entry={selected} now={now} renewal={renewals.get(selected.id) ?? null} kept={kept.has(selected.id)} access={access} code={code} helloAvailable={helloAvailable}
      titleId={titleId} renewRequest={renewRequest} onClose={() => void closePanel()} onOpenCard={(id) => void openDetail(id, { focus: "panel" })}
      onAddFrom={onAddFrom} onKeep={onKeep} onUnlink={onUnlink} onUpdated={onUpdated} onDeleted={onDeleted} />
  ) : null);

  const otherSection = (
    <OtherCardsSection list={others} waiting={otherWaiting} selectedId={other?.mode === "detail" ? other.id ?? null : null} flashId={flashId ?? router.highlight ?? null}
      navProps={navProps} onOpen={(id) => void openOther({ mode: "detail", id })} onAdd={() => void openOther({ mode: "add" })} />
  );
  const empty = loaded && cards.length === 0 && allOthers.length === 0;
  const total = groupsOf.use.length + groupsOf.soon.length + groupsOf.expiredOpen.length + groupsOf.expiredKept.length;
  return (
    <div className="page cw-page">
      <TopbarTools count={loaded && cards.length ? searchText.count(visible.length, cards.length) : undefined}>
        {!empty && <>
          <SortPicker value={sort} onChange={setSort} />
          <FolderPicker folders={folders} value={folderId} onChange={setFolderId} allLabel={text.allFolders}
            onNew={() => setFolderDialog({ folder: null })} onEdit={() => setFolderDialog({ folder: folders.find((folder) => folder.id === folderId) ?? null })} />
        </>}
        {stackable && <>
          <Button size="sm" icon={spread ? ChevronsDownUp : ChevronsUpDown} aria-describedby={stateId} onClick={toggleSpread} className="topbar-push">{spread ? text.stack : text.spread}</Button>
          <span id={stateId} className="sr-only">{spread ? text.cardsSpread : text.cardsStacked}</span>
        </>}
        <Button ref={addButtonRef} variant="primary" size="sm" icon={Plus} onClick={() => void openAdd()} className="toolbar-add" title={text.addCard} aria-label={text.addCard}>{text.addCard}</Button>
      </TopbarTools>
      {!empty && loaded && cards.length > 0 && <div className="cw-top">
        <CalmLine count={cards.length} attention={attention} onShow={(card, expired) => expired ? requestRenew(card.id) : void openDetail(card.id, { focus: "panel" })} />
      </div>}

      <div className={cx("cw-body", panelContent && !overlay && "has-panel")}>
        <div className="cw-gallery" ref={galleryRef} onKeyDown={onGalleryKey}>
          <div className="cw-ghosts" ref={ghostRef} aria-hidden="true" inert />
          {!loaded ? <div className="card card-padded center"><Spinner label={text.cardsLabel} /></div>
            : empty ? <>
              <EmptyWallet checked={access.checked} onAdd={() => void openAdd()} />
              {otherSection}
            </>
            : total + others.length === 0 ? (
              <div className="card"><EmptyState icon={SearchX} title={text.noMatches}
                action={<Button onClick={() => setFolderId("")}>{text.clearFilter}</Button>} /></div>
            ) : <>
              {groupsOf.use.length > 0 && group("use", text.inUse, groupsOf.use)}
              {groupsOf.soon.length > 0 && group("soon", text.expiringSoon, groupsOf.soon, text.expiringSoonDescription)}
              {groupsOf.expiredOpen.length + groupsOf.expiredKept.length > 0 && group("expired", text.expired, [...groupsOf.expiredOpen, ...groupsOf.expiredKept], text.expiredDescription, <>
                {groupsOf.expiredOpen.length > 0 && expiredItems(groupsOf.expiredOpen)}
                {groupsOf.expiredKept.length > 0 && (
                  <div className="cw-kept-wrap">
                    <div className="cw-kept-rule" data-flip="kept-rule" />
                    <details className="cw-kept" open={groupsOf.expiredKept.some((card) => isSelected(card)) || undefined}>
                      <summary data-flip="kept">{text.keptForRecordsSummary(groupsOf.expiredKept.length)}</summary>
                      {expiredItems(groupsOf.expiredKept)}
                    </details>
                  </div>
                )}
              </>)}
              {otherSection}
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

/**
 * The spread and gather glide. Before the change, firstDraw notes where every moving part was drawn
 * ([data-flip]: card cells, group heads, the kept-for-records line and toggle, hand-offs) and which
 * cards were behind another. After React has laid out the new state, playSpread moves each part back
 * where it was and lets it glide home; cards start one after another (data-order of data-count).
 */
type Motion = { ready: boolean; fade: boolean; first: Map<string, DOMRect>; behind: Set<string>; running: Animation[] };
const stillMotion = (): Motion => ({ ready: false, fade: false, first: new Map(), behind: new Set(), running: [] });

function firstDraw(gallery: HTMLElement, running: Animation[]): Motion {
  const first = new Map<string, DOMRect>();
  const behind = new Set<string>();
  // Mid-glide, a part is where it is drawn now: the next glide starts from there.
  for (const element of gallery.querySelectorAll<HTMLElement>("[data-flip]")) {
    const key = element.dataset.flip ?? "";
    const box = element.getBoundingClientRect();
    if (box.width > 0) first.set(key, box);
    if (element.parentElement?.classList.contains("is-behind")) behind.add(key);
  }
  return { ready: true, fade: false, first, behind, running };
}

function playSpread(gallery: HTMLElement, ghosts: HTMLElement | null, motion: Motion, spreading: boolean): Animation[] {
  const running: Animation[] = [];
  const fadeOut = SPREAD_MS * FADE_OUT_SHARE;
  for (const element of gallery.querySelectorAll<HTMLElement>("[data-flip]")) {
    const key = element.dataset.flip ?? "";
    const first = motion.first.get(key);
    const last = element.getBoundingClientRect();
    const delay = staggerDelay(Number(element.dataset.order ?? 0), Number(element.dataset.count ?? 1), spreading);
    if (!last.width) {
      // Only the spread layout has it (a hand-off): it fades where it was as the card leaves.
      if (first && ghosts) running.push(ghost(ghosts, element, first, delay, fadeOut));
      continue;
    }
    if (!first) {
      // New in the spread layout: it fades in as its card arrives.
      running.push(element.animate([{ opacity: 0 }, { opacity: 0, offset: FADE_IN_FROM }, { opacity: 1 }], { duration: SPREAD_MS, delay, fill: "backwards" }));
      continue;
    }
    const to = element.offsetWidth > 0 ? last.width / element.offsetWidth : 1;
    const from = flipFrom(first, last, element.offsetWidth);
    if (!isStill(from, to)) {
      running.push(element.animate([{ transform: `translate(${from.x}px, ${from.y}px) scale(${from.scale})` }, { transform: `scale(${to})` }],
        { duration: SPREAD_MS, easing: SPREAD_EASING, delay, fill: "backwards" }));
    }
    // The caption under a card behind another shows only when spread.
    const behind = element.parentElement?.classList.contains("is-behind") ?? false;
    const caption = element.querySelector<HTMLElement>(":scope > .cw-cap");
    if (caption && behind !== motion.behind.has(key)) {
      running.push(behind
        ? caption.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeOut, delay, fill: "backwards" })
        : caption.animate([{ opacity: 0 }, { opacity: 0, offset: FADE_IN_FROM }, { opacity: 1 }], { duration: SPREAD_MS, delay, fill: "backwards" }));
    }
  }
  return running;
}

/** A still copy of a part the new layout hides, fading out where it was drawn. Inert and unread. */
function ghost(layer: HTMLElement, element: HTMLElement, box: DOMRect, delay: number, duration: number): Animation {
  const host = layer.getBoundingClientRect();
  const wrap = document.createElement("div");
  // The row's classes keep the part's look (a dashed line while no renewal is saved).
  wrap.className = cx(element.closest("li")?.className.replace("is-behind", ""), "cw-ghost");
  wrap.style.left = `${box.left - host.left}px`;
  wrap.style.top = `${box.top - host.top}px`;
  wrap.style.width = `${box.width}px`;
  wrap.style.height = `${box.height}px`;
  const copy = element.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of ["id", "data-flip", "data-nav", "data-card", "tabindex", "aria-controls"]) node.removeAttribute(name);
    node.classList.remove("cw-nav");
  }
  wrap.append(copy);
  layer.append(wrap);
  const animation = wrap.animate([{ opacity: 1 }, { opacity: 0 }], { duration, delay, easing: "ease-out", fill: "both" });
  const remove = () => wrap.remove();
  animation.finished.then(remove, remove);
  return animation;
}

function EmptyWallet({ checked, onAdd }: { checked: boolean; onAdd: () => void }) {
  return (
    <div className="cw-empty">
      <button type="button" className="cw-slot cw-slot-lg" onClick={onAdd}>
        <span className="cw-slot-plus"><Plus aria-hidden="true" /></span>
        <span className="cw-slot-title">{text.emptyAdd}</span>
      </button>
      <div className="cw-empty-copy">
        {/* One line, the title; how cards are kept and that the phone's cards sync are behind (i). */}
        <div className="p2-title-info">
          <h2>{text.emptyTitle}</h2>
          <InfoButton topic={p2.cardsEmptyInfoTitle} title={p2.cardsEmptyInfoTitle}>
            <p>{checked ? text.emptyBodyChecked : text.emptyBody}</p>
            <p>{text.emptySync}</p>
          </InfoButton>
        </div>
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

