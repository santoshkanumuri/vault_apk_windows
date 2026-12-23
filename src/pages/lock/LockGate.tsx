import { createContext, useCallback, useContext, useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { KeyRound, LockOpen } from "lucide-react";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/Spinner";
import { useCopy } from "../../app/clipboard";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import type { LocalNote, VaultEntry } from "../../lib/api";
import { asksFor, isItemLocked } from "../../lib/lock";
import { lockApi, type OpenedItem } from "../../lib/lockApi";
import { codeText, strings } from "../../strings";
import { lockText as text } from "../../text/lock";
import { LockTile } from "./LockMark";
import { useLockCode } from "./LockProvider";
import { useLockScreen } from "./useLockScreen";
import "./lock.css";

const OpenedContext = createContext<OpenedItem | null>(null);

/** Note `id` for its page or editor: whole while it is open, else as the list has it. */
export function useNote(id: string | undefined): LocalNote | undefined {
  const { notes } = useVault();
  const opened = useContext(OpenedContext)?.note;
  return id && opened?.id === id ? opened : id ? notes.find((note) => note.id === id) : undefined;
}

/** The same for an entry. */
export function useEntry(id: string | undefined): VaultEntry | undefined {
  const { entries } = useVault();
  const opened = useContext(OpenedContext)?.entry;
  return id && opened?.id === id ? opened : id ? entries.find((entry) => entry.id === id) : undefined;
}

type Props = { id: string | undefined; kind: "note" | "entry"; editor?: boolean; children: ReactNode };

/**
 * Stands in front of an item's page and its editor. For a locked item it shows that it is closed, and draws the page
 * once the backend handed the whole item over, which this component alone holds. The keypad opens by itself when someone chose
 * the item; not after an unlock that comes back to it, with Back, or while the arrow keys move through a list.
 *
 * When the window goes out of sight a page is gone. An editor stays in memory behind the keypad, so nothing typed is lost,
 * but it isn't drawn until the code was entered again.
 */
export function LockGate({ id, kind, editor = false, children }: Props) {
  const { notes, entries, snapshot } = useVault();
  const { view, openId, closings, open, hold, closed, quietly, isQuiet, wanted } = useLockCode();
  const { direction } = useRouter();
  const copy = useCopy();
  const listed = id === undefined ? undefined : kind === "note" ? notes.find((note) => note.id === id) : entries.find((entry) => entry.id === id);
  const covered = listed?.covered === true;
  const [item, setItem] = useState<OpenedItem | null>(null);
  const isOpen = id !== undefined && openId === id;
  const shown = !covered || (isOpen && item !== null);
  /** The keypad opens by itself once, when the page came from choosing the item. */
  const askNow = useRef(direction.current === "forward" && !(id !== undefined && isQuiet(id)));
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useLockScreen(covered && shown);

  const title = listed?.title || (kind === "note" ? strings.note : codeText.untitled);
  const ask = useCallback(async () => {
    if (id === undefined) return;
    try {
      const opened = await open({ id, title });
      if (live.current && opened?.item) setItem(opened.item);
    } catch { /* It stays closed; its button tries again. */ }
  }, [id, title, open]);
  const askRef = useRef(ask);
  askRef.current = ask;

  useEffect(() => {
    if (id === undefined) return;
    if (!covered) {
      if (listed) askNow.current = false;
      return;
    }
    const letGo = hold(id);
    // Open already: its page led to its editor, or the other way round.
    if (openId === id || askNow.current) void askRef.current();
    askNow.current = false;
    // Said of this one page only: the next way to the item asks.
    quietly("");
    return letGo;
  }, [id, covered, listed === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // Chosen again in the list beside it.
  const chosen = useRef(wanted.count);
  useEffect(() => {
    if (wanted.count === chosen.current) return;
    chosen.current = wanted.count;
    if (covered && !shown && wanted.id === id) void askRef.current();
  }, [wanted, covered, shown, id]);

  // Closed by the backend, or in favor of another item: a page forgets what it showed.
  useEffect(() => { if (!isOpen && !editor) setItem(null); }, [isOpen, editor]);
  // An editor that was on screen asks at once, so its keypad is what the window comes back to.
  const lastClosing = useRef(closings);
  useEffect(() => {
    if (closings === lastClosing.current) return;
    lastClosing.current = closings;
    if (editor && item && covered) void askRef.current();
  }, [closings, editor, item, covered]);

  // Saved here, or changed by a sync: the lists have a new row of it, so the whole item is read again.
  useEffect(() => {
    if (id === undefined || !isOpen || !covered) return;
    let current = true;
    lockApi.read(id).then((next) => { if (current) setItem(next); }, (failure: unknown) => { if (current && isItemLocked(failure)) closed(id); });
    return () => { current = false; };
  }, [id, isOpen, covered, listed, snapshot.revision, closed]);

  // The keyboard goes back to the field it was in, once an editor is on screen again.
  const lastField = useRef<HTMLElement | null>(null);
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && editor) window.setTimeout(() => { if (lastField.current?.isConnected) lastField.current.focus({ preventScroll: true }); }, 0);
    wasShown.current = shown;
  }, [shown, editor]);

  // Part of the text copied with Ctrl+C goes the way of every secret: not into the clipboard's history, and cleared.
  const onCopy = (event: ClipboardEvent) => {
    const target = event.target as HTMLElement;
    if (!covered || target.closest("input, textarea, [contenteditable=true]")) return;
    const selected = window.getSelection()?.toString() ?? "";
    if (!selected) return;
    event.preventDefault();
    void copy(selected, { label: strings.note, secret: true, message: text.copiedPart });
  };

  // An editor that was open stays mounted, hidden: what was typed is in it alone. Also one that was open before the item
  // was locked, on another device or in the list beside it.
  const hadEditor = useRef(false);
  useEffect(() => { if (editor && shown && listed) hadEditor.current = true; });
  const kept = editor && (item !== null || hadEditor.current);
  return (
    <OpenedContext.Provider value={covered ? item : null}>
      {(shown || kept) && (
        <div className="lock-page" hidden={!shown} inert={!shown} onCopy={onCopy} onFocusCapture={(event) => { lastField.current = event.target as HTMLElement; }}>{children}</div>
      )}
      {!shown && (isOpen
        ? <div className="page page-narrow"><div className="card card-padded center"><Spinner label={strings.loading} /></div></div>
        : <ClosedItem title={kept ? text.editorTitle : title}
            line={kept ? text.editorText : asksFor(true, view) === "password" ? text.closedPassword : kind === "note" ? text.closedText.NOTE : text.closedText.QUESTION}
            byPassword={asksFor(true, view) === "password"} onOpen={() => void ask()} />)}
    </OpenedContext.Provider>
  );
}

function ClosedItem({ title, line, byPassword, onOpen }: { title: string; line: string; byPassword: boolean; onOpen: () => void }) {
  return (
    <div className="page page-narrow">
      <section className="card lock-closed" aria-label={title}>
        <LockTile />
        <h2>{title}</h2>
        <p>{line}</p>
        <Button variant="primary" icon={byPassword ? KeyRound : LockOpen} onClick={onOpen}>{byPassword ? text.openPassword : text.open}</Button>
      </section>
    </div>
  );
}
