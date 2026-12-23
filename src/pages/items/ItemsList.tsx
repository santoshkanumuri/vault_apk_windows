import { useMemo } from "react";
import { CreditCard, List, Plus, SearchX } from "lucide-react";
import { Button } from "../../components/Button";
import { CardFace } from "../../components/CardFace";
import { Avatar, EmptyState } from "../../components/Display";
import { Segmented } from "../../components/Field";
import { ListRow, useNewIds } from "../../components/ListRow";
import { Spinner } from "../../components/Spinner";
import { useRouteState, useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import { TopbarTools } from "../../app/topbar";
import { searchText } from "../../text/search";
import { categories, sortItems, type Category, type SortMode } from "../../lib/entries";
import { iconHints } from "../../lib/siteIcons";
import { coverHint } from "../../lib/covers";
import { cx } from "../../lib/format";
import { buildIndex } from "../../lib/search";
import { EntryQuickActions } from "./actions";
import { useFolderFilter } from "./FolderFilter";
import { AddButton, LoginSourcePicker, SortPicker } from "./Toolbar";
import { isAndroidAppLogin, matchesLoginSource, type LoginSource } from "../../lib/appLogins";
import { codeText, strings } from "../../strings";
import { useMostUsedLogins, useShowUseCounts, useUseCounts } from "../../app/mostUsed";
import { mostUsedText } from "../../text/most-used";
import { lockText } from "../../text/lock";
import { isLockedEntry } from "../../lib/lock";
import { LockedLine } from "../lock/LockMark";
import { SelectButton, SelectList, useSelecting } from "../lock/SelectList";

export function ItemsListPage({ category }: { category: Exclude<Category, "codes"> }) {
  const info = categories[category];
  const { entries, passkeyIds, loaded } = useVault();
  const loginsPage = category === "logins";
  const mostUsed = useMostUsedLogins(loginsPage);
  const useCounts = useUseCounts(loginsPage);
  const showCounts = useShowUseCounts();
  const router = useRouter();
  const [folderId, setFolderId] = useRouteState("folder", "");
  const [sort, setSort] = useRouteState<SortMode>("sort", loginsPage ? "suggested" : "recent");
  const marks = useMemo(() => ({ mostUsed, passkey: passkeyIds, scores: new Map([...useCounts].map(([id, count]) => [id, count.score])) }), [mostUsed, passkeyIds, useCounts]);
  // Logins saved for websites, for Android apps ("android://…"), or both; offered only when there are app logins.
  const [source, setSource] = useRouteState<LoginSource>("source", "all");

  // Cards show as a wallet of card faces by default; the compact list stays one click away.
  const [view, setView] = useRouteState<"cards" | "list">("view", "cards");
  const wallet = info.type === "CARD" && view === "cards";

  const ofType = useMemo(() => entries.filter((entry) => entry.type === info.type), [entries, info.type]);
  const folder = useFolderFilter(info.type, ofType, folderId, setFolderId);
  const logins = useMemo(() => ofType.some(isAndroidAppLogin), [ofType]);
  const docs = useMemo(() => buildIndex(ofType, []), [ofType]);
  const subtitles = useMemo(() => new Map(docs.map((doc) => [doc.id, doc.subtitle])), [docs]);
  const visible = useMemo(() => {
    const matched = docs.filter((doc) => doc.kind === "entry" && (!folder.chosen || doc.entry.groupIds?.includes(folder.chosen))
      && (!logins || matchesLoginSource(doc.entry, source)));
    return sortItems(matched.map((doc) => doc.kind === "entry" ? doc.entry : null).filter((entry) => entry !== null), sort, marks);
  }, [docs, folder.chosen, sort, logins, source, marks]);

  const fresh = useNewIds(visible.map((entry) => entry.id));
  const add = () => void router.navigate({ page: "edit", category });
  // Security questions can be locked, several at once.
  const selecting = useSelecting();

  return (
    <div className="page">
      <TopbarTools count={loaded && ofType.length ? searchText.count(visible.length, ofType.length) : undefined}>
        <SortPicker value={sort} onChange={setSort} logins={loginsPage} />
        {folder.picker}
        {logins && <LoginSourcePicker value={source} onChange={setSource} />}
        <SelectButton selecting={selecting} show={category === "questions" && visible.length > 0} />
        <AddButton label={codeText.add(info.singular)} onClick={add} />
      </TopbarTools>

      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : ofType.length === 0 ? (
          <div className="card"><EmptyState icon={info.icon} title={codeText.noYet(info.label.toLowerCase())} action={<Button variant="primary" icon={Plus} onClick={add}>{codeText.add(info.singular)}</Button>} /></div>
        ) : visible.length === 0 ? (
          <div className="card"><EmptyState icon={SearchX} title={strings.noMatches} action={<Button onClick={() => { setFolderId(""); setSource("all"); }}>{strings.clearFilters}</Button>} /></div>
        ) : selecting.on ? (
          <SelectList selecting={selecting} rows={visible.map((entry) => ({ item: { id: entry.id, type: "QUESTION", title: entry.title, locked: isLockedEntry(entry) }, subtitle: subtitles.get(entry.id) ?? "", leading: <Avatar title={entry.title || info.label} {...coverHint(entry)} /> }))} />
        ) : (
          <>
            {info.type === "CARD" && <div className="list-head">
              <Segmented label={strings.view} size="sm" value={view} onChange={setView}
                options={[{ value: "cards", label: codeText.cards, icon: CreditCard }, { value: "list", label: codeText.list, icon: List }]} />
            </div>}
            {wallet ? (
              <ul className="card-grid" aria-label={info.label}>
                {visible.map((entry) => (
                  <li key={entry.id} className={cx("card-grid-item", router.highlight === entry.id && "is-highlighted")} data-row-id={entry.id}>
                    <CardFace entry={entry} onOpen={() => void router.navigate({ page: "item", id: entry.id })} />
                    <div className="card-grid-actions"><EntryQuickActions entry={entry} /></div>
                  </li>
                ))}
              </ul>
            ) : (
            <ul className="card list" aria-label={info.label}>
              {visible.map((entry) => {
                const subtitle = subtitles.get(entry.id);
                const uses = showCounts ? useCounts.get(entry.id)?.total : undefined;
                return (
                  <ListRow key={entry.id} id={entry.id} title={entry.title || codeText.untitled} subtitle={entry.covered ? <LockedLine /> : subtitle} favorite={entry.favorite}
                    passkey={entry.type === "PASSWORD" && passkeyIds.has(entry.id)} mostUsed={entry.type === "PASSWORD" && mostUsed.has(entry.id)}
                    leading={<Avatar title={entry.title || info.label} cardColor={entry.type === "CARD" ? entry.color : undefined} {...iconHints(entry, entries)} {...coverHint(entry)} />}
                    highlighted={router.highlight === entry.id}
                    entering={fresh.has(entry.id)}
                    openLabel={codeText.open2(entry.covered ? lockText.lockedName(entry.title) : entry.title)}
                    onOpen={() => void router.navigate({ page: "item", id: entry.id })}
                    actions={<EntryQuickActions entry={entry} />}
                    trailing={uses ? <span className="use-count">{mostUsedText.uses(uses)}</span> : undefined} />
                );
              })}
            </ul>
            )}
          </>
        )}

      {folder.dialog}
    </div>
  );
}
