import { useDeferredValue, useMemo, useRef, useState } from "react";
import { Grid3x3, Lock, LockKeyholeOpen, SquareAsterisk, SearchX } from "lucide-react";
import { Avatar, EmptyState, SettingsGroup, SettingsRow } from "../../components/Display";
import { ActionRow, ToggleRow } from "../../components/SettingsKit";
import { Spinner } from "../../components/Spinner";
import { StatusBanner } from "../../components/Status";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { coverHint } from "../../lib/covers";
import { entrySubtitle } from "../../lib/entries";
import { lockItems, type LockItem } from "../../lib/lock";
import { lockApi } from "../../lib/lockApi";
import { linkedItem } from "../../lib/pins";
import { fold, tokenize } from "../../lib/text";
import { relativeTime } from "../../lib/format";
import { codeText, strings } from "../../strings";
import { lockText as text } from "../../text/lock";
import { SearchBox } from "../groups/AddItemsDialog";
import { PickList, type PickListApi, type PickSection } from "../groups/PickList";
import { noteAvatar } from "../notes/NoteRows";
import { PinMark } from "../pins/PinParts";
import { LostManagerRow } from "../sync/LostManager";
import { usePins } from "../pins/PinsProvider";
import { LockBar, pickRow, useSelecting } from "./SelectList";
import { SetCodeDialog, TurnOffDialog } from "./SetCodeDialog";
import { useLockCode } from "./LockProvider";
import "./lock.css";

/**
 * Security > Lock code. The device that manages the group sets it, and a PC in no group its own; every other device shows how it
 * stands. Setting, changing and turning it off ask for the master password each time.
 */
export function LockCodeSettings() {
  const { view, reload } = useLockCode();
  const router = useRouter();
  const toast = useToast();
  const [dialog, setDialog] = useState<"" | "set" | "off">("");
  const [busy, setBusy] = useState(false);
  if (!view) return <div className="page page-narrow settings"><div className="card card-padded center"><Spinner label={strings.loading} /></div></div>;

  const on = view.state === "on";
  const done = () => { setDialog(""); void reload(); };
  const scramble = async (value: boolean) => {
    setBusy(true);
    try { await lockApi.setScramble(value); } catch (failure) { toast.error(failure, text.couldntSave); } finally { await reload(); setBusy(false); }
  };
  const info = { title: text.title, text: <><p>{text.infoWhat}</p><p>{text.infoForgot}</p><p>{text.infoLimits}</p></> };

  return (
    <div className="page page-narrow settings">
      {view.waiting && view.state !== "off" && <StatusBanner kind="warning" title={view.waiting}>{text.waitInfo}</StatusBanner>}
      {view.waiting && view.state === "off" && view.manages && <StatusBanner kind="info" title={view.waiting} />}
      {view.state === "unknown" && <StatusBanner kind="info">{text.unknownNote}</StatusBanner>}
      {on && view.passwordOnly && <StatusBanner kind="warning">{text.fiveNote}</StatusBanner>}
      {view.manages ? (
        <SettingsGroup>
          <ToggleRow icon={Lock} title={text.toggle} description={on ? text.toggleOn : view.state === "off" ? text.toggleOff : text.toggleUnknown} info={info}
            checked={on} disabled={!on && Boolean(view.waiting)} onChange={(value) => setDialog(value ? "set" : "off")} />
          {on && <ActionRow icon={SquareAsterisk} title={text.change} description={text.changeText(view.digits ?? 4, view.shared)} disabled={Boolean(view.waiting)} onClick={() => setDialog("set")} />}
          {on && <ToggleRow icon={Grid3x3} title={text.scramble} description={text.scrambleText} checked={view.scramble} disabled={busy} onChange={(value) => void scramble(value)} />}
        </SettingsGroup>
      ) : (
        <SettingsGroup>
          <SettingsRow icon={on ? Lock : LockKeyholeOpen} title={on ? text.on : view.state === "off" ? text.off : text.notKnown} info={info}
            description={on ? `${text.readOnly(view.digits ?? 4, view.scramble)} ${text.readOnlyWhere(view.managerName)}` : view.state === "off" ? text.readOnlyTurnOn(view.managerName) : text.unknownElsewhere(view.managerName)} />
          <LostManagerRow managerName={view.managerName ?? undefined} description={on ? text.lostText : text.lostTextOff} />
        </SettingsGroup>
      )}
      {on ? (
        <SettingsGroup title={text.itemsTitle}>
          <SettingsRow icon={Lock} title={text.itemsCount(view.lockedItems)} description={text.itemsChoose} onClick={() => void router.navigate({ page: "settings", section: "lock-items" })} />
        </SettingsGroup>
      ) : view.state === "off" && view.lockedItems > 0 && <p className="lock-page-note">{view.manages ? text.itemsWaiting(view.lockedItems) : text.itemsWaitingElsewhere(view.lockedItems)}</p>}
      <p className="lock-page-note">{text.settingsNote}</p>
      {dialog === "set" && <SetCodeDialog view={view} onClose={() => { setDialog(""); void reload(); }} onDone={done} />}
      {dialog === "off" && <TurnOffDialog view={view} onClose={() => { setDialog(""); void reload(); }} onDone={done} />}
    </div>
  );
}

/** Choose items: every note, question and PIN by name, to lock several or take their locks off. */
export function LockItemsPage() {
  const { entries, notes, loaded } = useVault();
  const { pins, loaded: pinsLoaded } = usePins();
  const { ticked, toggle, clear } = useSelecting();
  const [query, setQuery] = useState("");
  const words = useDeferredValue(query);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<PickListApi>(null);

  const items = useMemo(() => lockItems(notes, entries, pins), [notes, entries, pins]);
  const sections = useMemo<PickSection[]>(() => {
    const wanted = tokenize(words);
    const shown = items.filter((item) => { const name = fold(item.title); return wanted.every((word) => name.includes(word)); });
    const noteOf = new Map(notes.map((note) => [note.id, note]));
    const entryOf = new Map(entries.map((entry) => [entry.id, entry]));
    const pinOf = new Map(pins.map((pin) => [pin.id, pin]));
    const row = (item: LockItem) => {
      const [note, entry, pin] = [noteOf.get(item.id), entryOf.get(item.id), pinOf.get(item.id)];
      if (note) return [pickRow({ item, subtitle: relativeTime(note.updatedAt), leading: noteAvatar(note) })];
      if (entry) return [pickRow({ item, subtitle: entrySubtitle(entry), leading: <Avatar title={entry.title || codeText.untitled} {...coverHint(entry)} /> })];
      if (!pin) return [];
      const linked = linkedItem(pin, entries);
      return [pickRow({ item, subtitle: linked?.title.trim() ?? "", leading: <span className="lock-pin-mark"><PinMark pin={pin} linked={linked} entries={entries} /></span> })];
    };
    return (["NOTE", "QUESTION", "PIN"] as const).map((type) => ({ key: type, title: text.kinds[type], rows: shown.filter((item) => item.type === type).flatMap(row) })).filter((section) => section.rows.length > 0);
  }, [items, words, notes, entries, pins]);

  if (!loaded || !pinsLoaded) return <div className="page page-narrow"><div className="card card-padded center"><Spinner label={strings.loading} /></div></div>;
  return (
    <div className="page page-narrow lock-items">
      {items.length === 0 ? <div className="card"><EmptyState icon={Lock} title={text.chooseEmpty} /></div> : (
        <>
          <SearchBox ref={search} label={text.search} value={query} onValue={setQuery} onDown={() => list.current?.focusFirst()} autoFocus={false} />
          {sections.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={text.noMatches} /></div>
            : <PickList label={text.selectLabel} sections={sections} ticked={ticked} onToggle={toggle} toSearch={() => search.current?.focus()} api={list} />}
          <LockBar items={items} ticked={ticked} onDone={clear} />
        </>
      )}
    </div>
  );
}
