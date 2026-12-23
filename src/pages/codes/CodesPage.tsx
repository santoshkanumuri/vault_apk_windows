import { useMemo } from "react";
import { Clock3, Plus } from "lucide-react";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/Display";
import { useNow } from "../../app/hooks";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import { iconHints } from "../../lib/siteIcons";
import { AddButton } from "../items/Toolbar";
import { TopbarTools } from "../../app/topbar";
import { CodeTile } from "./CodeTile";
import { useTotpCodes } from "./useTotp";
import { strings } from "../../strings";

export function CodesPage() {
  const { entries } = useVault();
  const router = useRouter();
  const codes = useMemo(() => entries.filter((entry) => entry.type === "AUTHENTICATOR").sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.title.localeCompare(b.title, undefined, { sensitivity: "base" })), [entries]);
  const now = useNow(1000);
  const live = useTotpCodes(codes, now);

  const add = () => void router.navigate({ page: "edit", category: "codes" });

  return (
    <div className="page">
      <TopbarTools count={codes.length ? `${codes.length}` : undefined}>
        <AddButton label={strings.addCode} onClick={add} />
      </TopbarTools>

      {codes.length === 0 ? (
        <div className="card"><EmptyState icon={Clock3} title={strings.noCodesYet} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addCode}</Button>} /></div>
      ) : (
        <ul className="code-grid" aria-label={strings.authenticatorCodes}>
          {codes.map((entry) => <CodeTile key={entry.id} entry={entry} hints={iconHints(entry, entries)} code={live.get(entry.id)} highlighted={router.highlight === entry.id} onOpen={() => void router.navigate({ page: "item", id: entry.id })} />)}
        </ul>
      )}

    </div>
  );
}
