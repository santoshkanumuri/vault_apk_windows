import { useMemo } from "react";
import { ChevronRight, Clock3, Copy, Plus } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { Avatar, CountdownRing, EmptyState } from "../../components/Display";
import { useCopy } from "../../app/clipboard";
import { useNow } from "../../app/hooks";
import { useRouter } from "../../app/router";
import { useVault } from "../../app/vault";
import { iconHints } from "../../lib/siteIcons";
import { type VaultEntry } from "../../lib/api";
import { cx, groupCode } from "../../lib/format";
import { totpAt } from "../../lib/totp";
import { AddButton } from "../items/Toolbar";
import { TopbarTools } from "../../app/topbar";
import { useTotpCodes, type LiveCode } from "./useTotp";
import { codeText, strings } from "../../strings";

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
        <div className="card"><EmptyState icon={Clock3} title={strings.noCodesYet} body={codeText.addTheSetupKeyFromA} action={<Button variant="primary" icon={Plus} onClick={add}>{strings.addCode}</Button>} /></div>
      ) : (
        <ul className="code-grid" aria-label={strings.authenticatorCodes}>
          {codes.map((entry) => <CodeTile key={entry.id} entry={entry} hints={iconHints(entry, entries)} code={live.get(entry.id)} highlighted={router.highlight === entry.id} onOpen={() => void router.navigate({ page: "item", id: entry.id })} />)}
        </ul>
      )}

    </div>
  );
}

function CodeTile({ entry, hints, code, onOpen, highlighted }: { entry: VaultEntry; hints: { site?: string; brand?: string }; code?: LiveCode; onOpen: () => void; highlighted: boolean }) {
  const copy = useCopy();
  const copyCode = () => void copy(async () => (await totpAt(entry))?.value ?? null, { label: strings.code, secret: true, message: strings.codeCopied });
  const urgent = code ? code.seconds <= 5 : false;
  return (
    <li className={cx("code-tile", highlighted && "is-highlighted", urgent && "is-urgent")} data-row-id={entry.id}>
      <button type="button" className="code-main" onClick={copyCode} aria-label={codeText.copyCodeFor(entry.title)}>
        <Avatar title={entry.title} size="sm" {...hints} />
        <span className="code-text">
          <span className="code-title truncate">{entry.title}</span>
          {entry.primaryValue && <span className="code-account truncate">{entry.primaryValue}</span>}
          <span className="code-value" aria-hidden="true">{code?.value ? groupCode(code.value) : "––– –––"}</span>
          <span className="code-next" aria-hidden="true">{code?.next && urgent ? codeText.next(groupCode(code.next)) : " "}</span>
        </span>
      </button>
      <div className="code-side">
        {code && <CountdownRing seconds={code.seconds} period={code.period} />}
        <IconButton label={strings.copyCode} icon={Copy} size="sm" tabIndex={-1} onClick={copyCode} />
        <IconButton label={codeText.open2(entry.title)} icon={ChevronRight} size="sm" onClick={onOpen} />
      </div>
    </li>
  );
}

