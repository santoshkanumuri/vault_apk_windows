import { memo, useMemo } from "react";
import { FileText, Layers } from "lucide-react";
import { Avatar } from "../../components/Display";
import { useVault } from "../../app/vault";
import type { VaultEntry } from "../../lib/api";
import { DEFAULT_CARD_COLOR, css, needsOutline } from "../../lib/cardColors";
import { coverHint } from "../../lib/covers";
import { typeLabel } from "../../lib/entries";
import { cx } from "../../lib/format";
import { groupItems, membersByGroup, sectionsOf, type GroupItem } from "../../lib/groups";
import { iconHints } from "../../lib/siteIcons";
import { groupsText } from "../../text/groups";
import { strings } from "../../strings";
import "./groups.css";

/** Every group's items, worked out once per change of the vault. */
export function useGroupMembers(): Map<string, GroupItem[]> {
  const { entries, notes } = useVault();
  return useMemo(() => membersByGroup(groupItems(entries, notes)), [entries, notes]);
}

/** "1 card · 2 passwords · 1 code" */
export const countLineOf = (members: readonly GroupItem[]) => groupsText.countLine(sectionsOf(members).map(({ kind, items }) => ({ kind, count: items.length })));

/** An item's own small picture: a site's icon, a cover or a letter, as lists draw it. */
export function ItemAvatar({ item, entries }: { item: GroupItem; entries: VaultEntry[] }) {
  if (item.note) return <Avatar title={item.title || strings.note} icon={FileText} coverOf={item.id} />;
  const { entry } = item;
  return <Avatar title={item.title || typeLabel(entry.type)} cardColor={entry.type === "CARD" || entry.type === "PASS" ? entry.color ?? DEFAULT_CARD_COLOR : undefined} {...iconHints(entry, entries)} {...coverHint(entry)} />;
}

/**
 * A group's picture, made of its first four items: cards as small cards in their own color, the rest as in
 * lists. One item shows alone, larger; an empty group shows the groups icon. Decorative, so unread.
 */
export const GroupMark = memo(function GroupMark({ items, entries, size = "md" }: { items: readonly GroupItem[]; entries: VaultEntry[]; size?: "sm" | "md" | "lg" }) {
  const shown = items.slice(0, 4);
  return (
    <span className={cx("group-mark", `group-mark-${size}`, shown.length === 1 && "is-one", shown.length === 0 && "is-empty")} aria-hidden="true">
      {shown.length === 0 ? <Layers /> : shown.map((item) => {
        const { entry } = item;
        if (entry?.type !== "CARD" && entry?.type !== "PASS") return <ItemAvatar key={item.id} item={item} entries={entries} />;
        const color = entry.color ?? DEFAULT_CARD_COLOR;
        return <span key={item.id} className="group-mark-card"><span className={cx(needsOutline(color) && "is-outlined")} style={{ background: css(color) }} /></span>;
      })}
    </span>
  );
});
