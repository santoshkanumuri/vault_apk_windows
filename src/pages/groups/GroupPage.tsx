import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Copy, Ellipsis, Pencil, Plus, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { EmptyState } from "../../components/Display";
import { ListRow } from "../../components/ListRow";
import { Menu } from "../../components/Menu";
import { Spinner } from "../../components/Spinner";
import { useConfirm } from "../../app/confirm";
import { useNow } from "../../app/hooks";
import { useMostUsedLogins } from "../../app/mostUsed";
import { markUsed } from "../../app/recent";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type VaultEntry } from "../../lib/api";
import { cardGroup } from "../../lib/cardRules";
import { entrySubtitle } from "../../lib/entries";
import { maskCard } from "../../lib/format";
import { isGroup, sectionsOf, type GroupItem, type KindSection } from "../../lib/groups";
import { iconHints } from "../../lib/siteIcons";
import { cardsText } from "../../text/cards";
import { groupsText as text } from "../../text/groups";
import { codeText, strings } from "../../strings";
import { faceLabel } from "../cards/labels";
import { WalletFace } from "../cards/WalletFace";
import { CodeTile } from "../codes/CodeTile";
import { useTotpCodes } from "../codes/useTotp";
import { EntryQuickActions, useEntryActions } from "../items/actions";
import { NotePreview, NoteProgress, noteRowLabel } from "../notes/NoteRows";
import { AddItemsDialog } from "./AddItemsDialog";
import { GroupDialog, useNewGroup } from "./GroupDialog";
import { GroupMark, ItemAvatar, useGroupMembers } from "./GroupMark";
import { LockedLine } from "../lock/LockMark";
import { lockText } from "../../text/lock";
import "../cards/cards.css";
import "./groups.css";

// A new group's page opens Add items once, not again when coming back to it.
const askedRoutes = new WeakSet<object>();
const nobody: GroupItem[] = [];

/** One group on a page of its own: its cards, passwords, codes and notes, each drawn as its own list draws it. */
export function GroupPage({ id, add }: { id: string; add?: boolean }) {
  const { entries, groups, loaded, refresh, applyGroupItems } = useVault();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const members = useGroupMembers().get(id) ?? nobody;
  const sections = useMemo(() => sectionsOf(members), [members]);
  const group = groups.find((item) => item.id === id && isGroup(item));
  const { newGroupDialog } = useNewGroup(true);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const removing = useRef(new Set<string>());

  const here = Boolean(group);
  useEffect(() => {
    if (!add || !here || askedRoutes.has(router.route)) return;
    askedRoutes.add(router.route);
    setAdding(true);
  }, [add, here, router.route]);

  // Draws a change at once, then moves the focus when what had it is gone.
  const drawThenFocus = (change: () => void, find: () => HTMLElement | null | undefined) => {
    flushSync(change);
    const active = document.activeElement;
    if (!active || active === document.body || active.id === "main-content") find()?.focus();
  };
  const addButton = () => page.current?.querySelector<HTMLElement>("[data-add-items]");

  if (!group) {
    return <div className="page group-page">{loaded ? <div className="card"><EmptyState icon={X} title={text.gone} action={<Button onClick={() => void router.back()}>{strings.goBack}</Button>} /></div> : <div className="card card-padded center"><Spinner label={strings.loading} /></div>}{newGroupDialog}</div>;
  }

  const open = (item: GroupItem) => void router.navigate(item.note ? { page: "note", id: item.id } : { page: "item", id: item.id });

  const remove = async (item: GroupItem) => {
    if (removing.current.has(item.id)) return;
    removing.current.add(item.id);
    // The keyboard goes on to the next item, or the one before the last.
    const rows = [...(page.current?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [])].map((row) => row.dataset.rowId ?? "");
    const at = rows.indexOf(item.id);
    const next = rows[at + 1] ?? rows[at - 1];
    try {
      await api.setGroupItems(group.id, [], [item.id]);
      drawThenFocus(() => applyGroupItems(group.id, [], [item.id]), () => (next ? page.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(next)}"] button`) : null) ?? addButton());
      toast.success(text.removed(group.name), {
        action: {
          label: codeText.undo,
          run: async () => {
            try {
              await api.setGroupItems(group.id, [item.id], []);
              applyGroupItems(group.id, [item.id], []);
              toast.success(text.addedBack(group.name));
              void refresh();
            } catch (failure) {
              toast.error(failure, text.couldntAddBack);
            }
          }
        }
      });
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntRemove);
    } finally {
      removing.current.delete(item.id);
    }
  };

  const deleteGroup = async () => {
    if (!(await confirm({ title: text.deleteTitle(group.name), message: text.deleteMessage, confirmLabel: text.deleteGroup, danger: true }))) return;
    setBusy(true);
    try {
      await api.deleteGroup(group.id);
      toast.success(text.groupDeleted);
      await router.back();
      void refresh();
    } catch (failure) {
      toast.error(failure, text.couldntDelete);
      setBusy(false);
    }
  };

  const removeButton = (item: GroupItem) => <IconButton label={text.removeItem(item.title || codeText.untitled)} icon={X} size="sm" className="group-remove" onClick={() => void remove(item)} />;
  const parts: PartProps = { entries, open, removeButton };
  const addItems = <Button variant="tonal" icon={Plus} onClick={() => setAdding(true)} disabled={busy} data-add-items="">{text.addItems}</Button>;
  return (
    <div className="page group-page" ref={page}>
      <section className="detail-hero">
        <GroupMark items={members} entries={entries} size="lg" />
        <div className="detail-hero-text">
          <h2>{group.name}</h2>
          <p>{text.items(members.length)}</p>
        </div>
        <div className="detail-hero-actions">
          {members.length > 0 && addItems}
          <Menu label={text.moreActions}
            items={[
              { key: "edit", label: text.editGroup, icon: Pencil, onSelect: () => { moreButton.current?.focus(); setEditing(true); } },
              { key: "delete", label: text.deleteGroup, icon: Trash2, danger: true, onSelect: () => { moreButton.current?.focus(); void deleteGroup(); } },
            ]}
            trigger={(props) => <IconButton {...props} ref={(element) => { props.ref(element); moreButton.current = element; }} label={text.moreActions} icon={Ellipsis} disabled={busy} />} />
        </div>
      </section>
      {group.notes.trim() && <GroupNotes key={group.notes} notes={group.notes.trim()} />}

      {sections.map((section) => (
        <section key={section.kind} className="group-section" aria-labelledby={`group-${section.kind}`}>
          <h3 className="group-caption" id={`group-${section.kind}`}>{text.kinds[section.kind]} <span className="group-count">{section.items.length}</span></h3>
          {section.kind === "cards" ? <Cards {...parts} items={section.items} />
            : section.kind === "codes" ? <Codes {...parts} items={section.items} />
            : <Rows {...parts} section={section} />}
        </section>
      ))}
      {members.length === 0 && (
        <div className="empty">
          <GroupMark items={nobody} entries={entries} />
          <strong>{text.empty}</strong>
          <div className="empty-action">{addItems}</div>
        </div>
      )}

      {adding && <AddItemsDialog group={group} onClose={() => drawThenFocus(() => setAdding(false), addButton)} />}
      <GroupDialog open={editing} group={group} onClose={() => setEditing(false)} />
      {newGroupDialog}
    </div>
  );
}

/** The group's notes, up to four lines until "Show more". */
function GroupNotes({ notes }: { notes: string }) {
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const element = line.current;
    if (!element || all) return;
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [all]);
  return (
    <div className="group-notes">
      <p ref={line} className={all ? undefined : "is-short"}>{notes}</p>
      {(long || all) && <button type="button" className="link-button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? text.showLess : text.showMore}</button>}
    </div>
  );
}

type PartProps = { entries: VaultEntry[]; open: (item: GroupItem) => void; removeButton: (item: GroupItem) => ReactNode };

/** The wallet's card faces, each with its last four digits, Copy number and Remove under it. */
function Cards({ items, open, removeButton }: PartProps & { items: GroupItem[] }) {
  const { highlight } = useRouter();
  const actionsFor = useEntryActions();
  const now = useNow(60_000);
  return (
    <ul className="group-cards" aria-labelledby="group-cards">
      {items.map((item) => {
        const card = item.entry;
        if (!card) return null;
        const last = maskCard(card.primaryValue);
        const copy = last ? actionsFor(card).find((action) => action.key === "number") : undefined;
        return (
          <li key={item.id} data-row-id={item.id}>
            <WalletFace card={card} muted={cardGroup(card.tertiaryValue, now) === "expired"} flash={highlight === item.id} label={faceLabel(card, now)} button={{ onClick: () => open(item) }} />
            <div className="group-card-under">
              <span className={last ? "mono" : undefined}>{last || text.noNumber}</span>
              {removeButton(item)}
              {copy && <IconButton label={codeText.for(cardsText.copyNumber, card.title)} icon={Copy} size="sm" onClick={() => { markUsed(card.id); void copy.run(); }} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Live codes. Apart from the page, so only these draw again each second. */
function Codes({ items, entries, open, removeButton }: PartProps & { items: GroupItem[] }) {
  const { highlight } = useRouter();
  const codes = useMemo(() => items.flatMap((item) => item.entry ?? []), [items]);
  const hints = useMemo(() => new Map(codes.map((entry) => [entry.id, iconHints(entry, entries)])), [codes, entries]);
  const live = useTotpCodes(codes, useNow(1000));
  return (
    <ul className="code-grid" aria-labelledby="group-codes">
      {items.map((item) => item.entry && <CodeTile key={item.id} entry={item.entry} hints={hints.get(item.id) ?? {}} code={live.get(item.id)} highlighted={highlight === item.id} onOpen={() => open(item)} action={removeButton(item)} />)}
    </ul>
  );
}

/** Passwords, other cards, questions, autofill details and notes: the rows of their own lists, with their copy buttons. */
function Rows({ section, entries, open, removeButton }: PartProps & { section: KindSection }) {
  const { highlight } = useRouter();
  const { passkeyIds } = useVault();
  const logins = section.kind === "logins";
  const mostUsed = useMostUsedLogins(logins);
  return (
    <ul className="card list" aria-labelledby={`group-${section.kind}`}>
      {section.items.map((item) => {
        const { entry, note } = item;
        const shared = { id: item.id, title: item.title || codeText.untitled, leading: <ItemAvatar item={item} entries={entries} />, highlighted: highlight === item.id, onOpen: () => open(item) };
        return note
          ? <ListRow key={item.id} {...shared} subtitle={<NotePreview note={note} />} twoLines trailing={<NoteProgress note={note} />} openLabel={codeText.open2(noteRowLabel({ note, pinned: item.favorite }))} actions={removeButton(item)} />
          : <ListRow key={item.id} {...shared} subtitle={entry.covered ? <LockedLine /> : entrySubtitle(entry)} favorite={item.favorite} passkey={logins && passkeyIds.has(item.id)} mostUsed={logins && mostUsed.has(item.id)} openLabel={codeText.open2(entry.covered ? lockText.lockedName(shared.title) : shared.title)}
              actions={<><EntryQuickActions entry={entry} />{removeButton(item)}</>} />;
      })}
    </ul>
  );
}
