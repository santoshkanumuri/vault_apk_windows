import { useEffect, useMemo, useRef, type RefObject } from "react";
import { BookUser, CalendarClock, Car, ContactRound, Ellipsis, FileText, HeartPulse, House, IdCard, KeyRound, LayoutTemplate, ListChecks, Package, Plane, ShieldCheck, Wifi, type LucideIcon } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { InfoButton } from "../../components/InfoButton";
import { Menu, type MenuItem } from "../../components/Menu";
import { noteTemplates } from "../../lib/noteTemplateList";
import { noteExpiryText, type NoteTemplate } from "../../lib/noteTemplates";
import { noteTemplateText as text } from "../../text/note-templates";
import { p2EntryText } from "../../text/p2-entry";
import { groupsButton } from "../groups/ItemGroups";
import "./noteTemplates.css";

/** The template's Lucide icon, the same glyph Android draws (spec: note-templates.md). */
const ICONS: Record<string, LucideIcon> = {
  plane: Plane, house: House, car: Car, "heart-pulse": HeartPulse, package: Package, "book-user": BookUser,
  "id-card": IdCard, "contact-round": ContactRound, "shield-check": ShieldCheck, wifi: Wifi, "key-round": KeyRound,
};

/** "Start from a template" in a new note's editor: the templates in one menu, plans first, then documents. */
export function TemplateStart({ onPick }: { onPick: (template: NoteTemplate) => void }) {
  const items = useMemo<MenuItem[]>(() => [...noteTemplates].sort((a, b) => (a.group === b.group ? 0 : a.group === "plans" ? -1 : 1))
    .map((template) => ({ key: template.id, label: template.name, hint: template.description, icon: ICONS[template.icon] ?? FileText, onSelect: () => onPick(template) })), [onPick]);
  if (items.length === 0) return null;
  return (
    <div className="note-template-start">
      <Menu label={text.templates} items={items} align="start"
        trigger={(props) => <Button {...props} size="sm" variant="ghost" icon={LayoutTemplate}>{text.startFrom}</Button>} />
      <InfoButton topic={text.startFrom} title={text.templateInfoTitle}>{text.templateInfo}</InfoButton>
    </div>
  );
}

/** The note's calm Expires line under its title, from an "Expires" row. Never red, never anywhere else. */
export function NoteExpiryLine({ plain }: { plain: string }) {
  // Worked out again when the note changes, or when the page is drawn again on another day.
  const today = new Date().toDateString();
  const line = useMemo(() => noteExpiryText(plain), [plain, today]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!line) return null;
  return <p className="note-expiry"><CalendarClock aria-hidden="true" /><span>{line}</span></p>;
}

/**
 * A note page's More actions menu, beside Duplicate: its [groups], Use as template (not for a locked note), its [lock], and Untick all when [onUntick]
 * is given (the note has a ticked line). Delete stays last, in red, outside it.
 */
export function NoteMoreMenu({ groups, lock, onUseAsTemplate, onUntick, disabled }: { groups: MenuItem; lock: MenuItem; onUseAsTemplate?: () => void; onUntick?: () => void; disabled?: boolean }) {
  const button = useRef<HTMLButtonElement | null>(null);
  const items: MenuItem[] = [
    groups,
    ...(onUseAsTemplate ? [{ key: "template", label: text.useAsTemplate, hint: text.useAsTemplateHint, icon: LayoutTemplate, onSelect: onUseAsTemplate }] : []),
    ...(onUntick ? [{ key: "untick", label: text.untickAll, icon: ListChecks, onSelect: () => { button.current?.focus(); onUntick(); } }] : []),
    { ...lock, onSelect: () => { button.current?.focus(); lock.onSelect(); } },
  ];
  return (
    <Menu label={p2EntryText.moreActions} items={items}
      trigger={(props) => <IconButton {...props} ref={(element) => { props.ref(element); button.current = element; }}
        label={p2EntryText.moreActions} icon={Ellipsis} disabled={disabled} {...groupsButton} />} />
  );
}

/**
 * "Use as template": fills a new note's title with [title] once, then selects it so it can be retyped. Does
 * nothing when [title] is undefined (an ordinary new note or an edit).
 */
export function useTitleFromNote(title: string | undefined, current: string, setTitle: (title: string) => void, form: RefObject<HTMLFormElement | null>) {
  const selected = useRef(false);
  useEffect(() => { if (title) setTitle(title); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!title || selected.current || current !== title) return;
    selected.current = true;
    form.current?.querySelector<HTMLInputElement>("input")?.select();
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps
}
