import type { ReactNode } from "react";
import { CountdownRing } from "../../components/Display";
import { useNow } from "../../app/hooks";
import type { VaultEntry } from "../../lib/api";
import { cx, groupCode } from "../../lib/format";
import { useTotpCodes } from "../codes/useTotp";
import { searchCodesText as text } from "../../text/search-codes";
import { codeText } from "../../strings";
import "./PaletteCode.css";

/**
 * The second line of a code's search result: the live code with its ring, the next code in the
 * last 5 seconds (as the Codes page shows it), then the account. Clicking the code copies it
 * through the row's own copy action, so it keeps that action's clipboard protections. Only this
 * line ticks each second, not the whole palette.
 */
export function PaletteCode({ entry, account, focusable, onCopy }: { entry: VaultEntry; account: ReactNode; focusable: boolean; onCopy: () => void }) {
  const now = useNow(1000);
  const code = useTotpCodes([entry], now).get(entry.id);
  const urgent = code ? code.seconds <= 5 : false;
  const shown = code?.value ? groupCode(code.value) : null;
  return (
    <span className={cx("palette-subtitle", "palette-code", urgent && "is-urgent")}>
      <button type="button" className="palette-code-value" tabIndex={focusable ? 0 : -1} disabled={!shown}
        aria-label={shown ? text.copyCodeFor(entry.title || "?", shown) : undefined}
        onClick={(event) => { event.stopPropagation(); onCopy(); }}>
        {shown ?? text.placeholder}
      </button>
      {code && <CountdownRing seconds={code.seconds} period={code.period} size={18} />}
      {code?.next && urgent && <span className="palette-code-next" aria-hidden="true">{codeText.next(groupCode(code.next))}</span>}
      {account && <span className="palette-code-account">· {account}</span>}
    </span>
  );
}
