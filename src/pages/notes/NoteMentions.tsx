import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Clock3, CornerDownLeft, FileText, Search } from "lucide-react";
import { Avatar, Highlighted, Kbd } from "../../components/Display";
import { ListRow } from "../../components/ListRow";
import { readRecent } from "../../app/recent";
import { useRouter, type Route } from "../../app/router";
import { useSiteIconLookup } from "../../app/siteIcons";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import type { LocalNote, VaultEntry } from "../../lib/api";
import { css, inkFor } from "../../lib/cardColors";
import { typeLabel } from "../../lib/entries";
import { cx, hashIndex, monogram, relativeTime } from "../../lib/format";
import { MENTION_TYPES, mentionIndexOf } from "../../lib/noteMentions";
import { mentionRules, type ChipLook } from "../../lib/mentionChips";
import type { Span } from "../../lib/richNote";
import { buildIndex, highlight, scoreDoc, tokenize, type SearchDoc } from "../../lib/search";
import { recentlyOpened } from "../../lib/searchEverything";
import { glyphColor, iconHints, needsBorder } from "../../lib/siteIcons";
import { noteMentionText as text } from "../../text/note-mentions";
import { lockText } from "../../text/lock";
import { codeText, strings } from "../../strings";
import "./noteMentions.css";

// Mentions of vault items in notes (spec: nuvori-build/top15/spec/note-mentions.md): the chips a note's view
// draws, the picker the editor opens, the editor chips' avatars, and "Mentioned in" on an item.

type Target = { kind: "entry"; entry: VaultEntry } | { kind: "note"; note: LocalNote };

/** Where an item opens: its details, as the search palette opens it. */
function routeFor(target: Target): Route {
  if (target.kind === "note") return { page: "note", id: target.note.id };
  if (target.entry.type === "CARD") return { page: "list", category: "cards", card: target.entry.id };
  return { page: "item", id: target.entry.id };
}

/** The items a note can mention on this PC, by id, and opening one. */
export function useMentionTargets() {
  const { entries, notes } = useVault();
  const router = useRouter();
  const byId = useMemo(() => {
    const map = new Map<string, Target>();
    for (const entry of entries) if (MENTION_TYPES.includes(entry.type)) map.set(entry.id, { kind: "entry", entry });
    for (const note of notes) map.set(note.id, { kind: "note", note });
    return map;
  }, [entries, notes]);
  return useMemo(() => ({
    find: (id: string) => byId.get(id),
    open: (target: Target) => void router.navigate(routeFor(target)),
    entries,
  }), [byId, router, entries]);
}
export type MentionTargets = ReturnType<typeof useMentionTargets>;

function TargetAvatar({ target, entries, size }: { target: Target; entries: VaultEntry[]; size?: "sm" | "md" }) {
  if (target.kind === "note") return <Avatar title={target.note.title || strings.note} icon={FileText} size={size} />;
  const { entry } = target;
  return <Avatar title={entry.title || typeLabel(entry.type)} size={size} cardColor={entry.type === "CARD" ? entry.color : undefined} {...iconHints(entry, entries)} />;
}

const kindOf = (target: Target) => (target.kind === "note" ? strings.note : typeLabel(target.entry.type));

/** A mention in a note's view: the item's avatar and the name kept in the note. A click opens the item. */
export function MentionChip({ span, targets }: { span: Span; targets: MentionTargets }) {
  const toast = useToast();
  const target = span.marks.item ? targets.find(span.marks.item) : undefined;
  if (!target) {
    return (
      <button type="button" className="rn-mention" aria-label={text.deletedLabel(span.text)} onClick={() => toast.info(text.itemDeleted)}>
        <span className="rn-mention-name">{span.text}</span>
      </button>
    );
  }
  return (
    <button type="button" className="rn-mention is-here" aria-label={text.chipLabel(span.text, kindOf(target))} title={span.text} onClick={() => targets.open(target)}>
      <TargetAvatar target={target} entries={targets.entries} />
      <span className="rn-mention-name">{span.text}</span>
    </button>
  );
}

/** Style rules that draw the avatars of the editor's chips for [ids] (lib/mentionChips.ts). */
export function useMentionRules(ids: readonly string[]): string {
  const targets = useMentionTargets();
  const lookup = useSiteIconLookup();
  const key = ids.join(",");
  return useMemo(() => {
    const looks = new Map<string, ChipLook | null>();
    for (const id of ids) {
      const target = targets.find(id);
      if (!target) { looks.set(id, null); continue; }
      const title = target.kind === "note" ? target.note.title || strings.note : target.entry.title || typeLabel(target.entry.type);
      const letter: ChipLook = { kind: "letter", text: monogram(title), background: `var(--tint-${hashIndex(title.toLocaleLowerCase(), 6)}-bg)`, color: `var(--tint-${hashIndex(title.toLocaleLowerCase(), 6)}-fg)` };
      if (target.kind === "note") { looks.set(id, { ...letter, background: "var(--tint-3-bg)", color: "var(--tint-3-fg)" }); continue; }
      const { entry } = target;
      if (entry.type === "CARD" && entry.color !== undefined) { looks.set(id, { kind: "letter", text: monogram(title), background: css(entry.color), color: inkFor(entry.color) }); continue; }
      const hints = iconHints(entry, targets.entries);
      const icon = lookup(hints.site, hints.brand);
      if (icon?.kind === "captured") looks.set(id, { kind: "image", src: icon.src });
      else if (icon?.kind === "builtin") looks.set(id, { kind: "brand", hex: icon.hex, path: icon.path, glyph: glyphColor(icon.hex), border: needsBorder(icon.hex) });
      else looks.set(id, letter);
    }
    return mentionRules(looks);
  }, [key, targets, lookup]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Mention an item: the search palette's look and matching over the vault's items only (logins, cards, codes,
 * questions, contact details and notes), never the note being edited. Escape closes it and changes nothing.
 */
export function MentionPicker({ open, exclude, onPick, onClose }: { open: boolean; exclude?: string; onPick: (id: string, title: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { entries, notes, groups } = useVault();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery("");
      setActive(0);
      dialog.showModal();
      window.setTimeout(() => input.current?.focus(), 0);
    } else if (!open && dialog.open) dialog.close();
  }, [open]);

  const docs = useMemo(() => (open
    ? buildIndex(entries.filter((entry) => MENTION_TYPES.includes(entry.type)), notes.filter((note) => note.id !== exclude), groups)
    : []), [open, entries, notes, groups, exclude]);
  const tokens = useMemo(() => tokenize(query), [query]);
  const results = useMemo<SearchDoc[]>(() => {
    if (!tokens.length) {
      const recent = recentlyOpened(docs, readRecent(), 8);
      return recent.length ? recent : [...docs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);
    }
    return docs.map((doc) => ({ doc, score: scoreDoc(doc, tokens) })).filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt).slice(0, 40).map((hit) => hit.doc);
  }, [docs, tokens]);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const choose = (doc: SearchDoc | undefined) => { if (doc) onPick(doc.id, doc.title); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(results.length - 1, index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
    else if (event.key === "Enter") { event.preventDefault(); choose(results[active]); }
  };

  return (
    <dialog ref={ref} className="palette" aria-label={text.mentionAnItem} onCancel={(event) => { event.preventDefault(); onClose(); }}
      onMouseDown={(event) => { if (event.target === ref.current) onClose(); }}>
      {open && <div className="palette-surface">
        <div className="palette-input">
          <Search aria-hidden="true" />
          <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls="mention-results" aria-activedescendant={results[active] ? `mention-${active}` : undefined}
            aria-label={text.findAnItem} placeholder={text.findAnItem} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown}
            spellCheck={false} autoComplete="off" />
          <Kbd>{strings.esc}</Kbd>
        </div>
        <div className="palette-results" id="mention-results" role="listbox" ref={list} aria-label={strings.results}>
          {results.length === 0 && <p className="palette-empty">{tokens.length ? text.noMatches(query) : text.noItems}</p>}
          {results.length > 0 && (
            <div className="palette-group" role="group" aria-label={tokens.length ? text.items : text.recentlyOpened}>
              <div className="palette-group-title" aria-hidden="true">{tokens.length ? <Search aria-hidden="true" /> : <Clock3 aria-hidden="true" />}{tokens.length ? text.items : text.recentlyOpened}</div>
              {results.map((doc, index) => (
                <div key={`${doc.kind}:${doc.id}`} id={`mention-${index}`} data-index={index} role="option" aria-selected={index === active}
                  className={cx("palette-item", index === active && "is-active")} onMouseMove={() => setActive(index)} onClick={() => choose(doc)}>
                  <Avatar title={doc.title || "?"} size="sm" icon={doc.kind === "note" ? FileText : undefined} {...(doc.kind === "entry" ? iconHints(doc.entry, entries) : {})}
                    cardColor={doc.kind === "entry" && doc.entry.type === "CARD" ? doc.entry.color : undefined} />
                  <span className="palette-text">
                    <span className="palette-title"><span className="truncate"><Highlighted segments={highlight(doc.title || codeText.untitled, tokens)} /></span></span>
                    <span className="palette-subtitle">{doc.kind === "entry" ? typeLabel(doc.entry.type) : strings.note}{doc.subtitle ? " · " : ""}<Highlighted segments={highlight(doc.subtitle, tokens)} /></span>
                  </span>
                  {index === active && <CornerDownLeft className="palette-enter" aria-hidden="true" />}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>}
    </dialog>
  );
}

/** "Mentioned in": the notes on this PC that mention item [id], newest first. Nothing when none do. */
export function MentionedIn({ id }: { id: string }) {
  const { notes } = useVault();
  const router = useRouter();
  const shown = useMemo(() => {
    const ids = mentionIndexOf(notes).get(id) ?? [];
    return ids.map((noteId) => notes.find((note) => note.id === noteId)).filter((note): note is LocalNote => !!note);
  }, [notes, id]);
  if (!shown.length) return null;
  return (
    <section className="settings-group mentioned-in" aria-labelledby="mentioned-in-title">
      <h2 className="group-caption" id="mentioned-in-title">{text.mentionedIn}</h2>
      <ul className="card list" aria-labelledby="mentioned-in-title">
        {shown.map((note) => (
          <ListRow key={note.id} id={note.id} title={note.title || codeText.untitled} subtitle={`${relativeTime(note.updatedAt)} · ${note.covered ? lockText.locked : firstLine(note.body)}`}
            leading={<Avatar title={note.title || strings.note} icon={FileText} />} onOpen={() => void router.navigate({ page: "note", id: note.id })} openLabel={codeText.open2(note.title)} />
        ))}
      </ul>
    </section>
  );
}

function firstLine(body: string): string {
  return (body.split(/\r?\n/).find((line) => line.trim()) ?? "").slice(0, 140);
}
