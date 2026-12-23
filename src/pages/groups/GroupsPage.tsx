import { useEffect, useMemo } from "react";
import { Layers, Plus, SearchX } from "lucide-react";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/Display";
import { InfoButton } from "../../components/InfoButton";
import { ListRow, useNewIds } from "../../components/ListRow";
import { Spinner } from "../../components/Spinner";
import { useRouteState, useRouter } from "../../app/router";
import { TopbarTools } from "../../app/topbar";
import { useVault } from "../../app/vault";
import { groupsByName } from "../../lib/groups";
import { fold, tokenize } from "../../lib/search";
import { groupsText as text } from "../../text/groups";
import { searchText } from "../../text/search";
import { strings } from "../../strings";
import { AddButton } from "../items/Toolbar";
import { SearchBox } from "./AddItemsDialog";
import { SEARCH_FROM } from "./GroupChooser";
import { useNewGroup } from "./GroupDialog";
import { countLineOf, GroupMark, useGroupMembers } from "./GroupMark";
import "./groups.css";

// A search command's "New group" opens the dialog once, not again when coming back to the page.
const askedRoutes = new WeakSet<object>();

/** The groups, by name: each with a picture of what is in it and how much of each kind. */
export function GroupsPage({ create }: { create?: boolean }) {
  const { entries, groups, loaded } = useVault();
  const router = useRouter();
  const members = useGroupMembers();
  const [query, setQuery] = useRouteState("query", "");
  const { openNewGroup, newGroupDialog } = useNewGroup(true);
  const all = useMemo(() => groupsByName(groups), [groups]);
  const searchable = all.length >= SEARCH_FROM;
  const visible = useMemo(() => {
    const tokens = searchable ? tokenize(query) : [];
    return all.filter((group) => tokens.every((token) => fold(group.name).includes(token)));
  }, [all, query, searchable]);
  const fresh = useNewIds(visible.map((group) => group.id));

  useEffect(() => {
    if (!create || askedRoutes.has(router.route)) return;
    askedRoutes.add(router.route);
    openNewGroup();
  }, [create, router.route, openNewGroup]);

  return (
    <div className="page groups-page">
      <TopbarTools count={loaded && all.length ? searchText.count(visible.length, all.length) : undefined}>
        <InfoButton topic={text.title} title={text.title}>{text.info}</InfoButton>
        <AddButton label={text.newGroup} onClick={openNewGroup} />
      </TopbarTools>
      {searchable && <SearchBox label={text.search} value={query} onValue={setQuery} autoFocus={false} />}
      {!loaded ? <div className="card card-padded center"><Spinner label={strings.loading} /></div>
        : all.length === 0 ? <div className="card"><EmptyState icon={Layers} title={text.noGroups} body={text.pitch} action={<Button variant="primary" icon={Plus} onClick={openNewGroup}>{text.newGroup}</Button>} /></div>
        : visible.length === 0 ? <div className="card"><EmptyState icon={SearchX} title={text.noMatches} action={<Button onClick={() => setQuery("")}>{text.clearSearch}</Button>} /></div>
        : (
          <ul className="card list groups-list" aria-label={text.title}>
            {visible.map((group) => {
              const items = members.get(group.id) ?? [];
              return <ListRow key={group.id} id={group.id} title={group.name} subtitle={countLineOf(items)} leading={<GroupMark items={items} entries={entries} />}
                highlighted={router.highlight === group.id} entering={fresh.has(group.id)} onOpen={() => void router.navigate({ page: "group", id: group.id })} />;
            })}
          </ul>
        )}
      {newGroupDialog}
    </div>
  );
}
