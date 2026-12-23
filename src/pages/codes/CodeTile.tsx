import type { ReactNode } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { IconButton } from "../../components/Button";
import { Avatar, CountdownRing } from "../../components/Display";
import { useCopy } from "../../app/clipboard";
import type { VaultEntry } from "../../lib/api";
import { cx, groupCode } from "../../lib/format";
import { totpAt } from "../../lib/totp";
import type { LiveCode } from "./useTotp";
import { codeText, strings } from "../../strings";

/**
 * One live code: a click anywhere on it copies, the chevron opens it. `action` takes the place of the second
 * copy button, for a page with something else to do to a code (a group's Remove).
 */
export function CodeTile({ entry, hints, code, onOpen, highlighted, action }: { entry: VaultEntry; hints: { site?: string; brand?: string }; code?: LiveCode; onOpen: () => void; highlighted: boolean; action?: ReactNode }) {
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
        {action ?? <IconButton label={strings.copyCode} icon={Copy} size="sm" tabIndex={-1} onClick={copyCode} />}
        <IconButton label={codeText.open2(entry.title)} icon={ChevronRight} size="sm" onClick={onOpen} />
      </div>
    </li>
  );
}
