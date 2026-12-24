import { useCallback } from "react";
import { Copy, CreditCard, KeyRound, Mail, ShieldQuestion, Timer, UserRound } from "lucide-react";
import { IconButton } from "../../components/Button";
import { useCopy } from "../../app/clipboard";
import { codeCopyValue } from "../../app/copyCode";
import { useCardSecurityCode } from "./CardSecurityCode";
import { cardCodeText } from "../../text/card-code";
import type { VaultEntry } from "../../lib/api";
import { profileFrom } from "../../lib/entries";
import { markUsed } from "../../app/recent";
import { recordLoginUse } from "../../app/mostUsed";
import { codeText, strings } from "../../strings";
import { otherCardsText } from "../../text/other-cards";

/** `run` copies. `onNextCode` is called when a code's copy is the next one, for a window that closes before its toast shows. */
export type QuickAction = { key: string; label: string; icon: typeof Copy; run: (onNextCode?: () => void) => Promise<boolean> };

/** Copy actions for an entry. Secret values are read from the entry only at the moment of copying. */
function useListedEntryActions() {
  const copy = useCopy();
  return useCallback((entry: VaultEntry): QuickAction[] => {
    // A locked item is copied from its own page, once it is open.
    if (entry.covered) return [];
    switch (entry.type) {
      case "PASSWORD": return [
        ...(entry.primaryValue ? [{ key: "username", label: codeText.copyUsername, icon: UserRound, run: () => copy(entry.primaryValue, { label: strings.username }) }] : []),
        { key: "password", label: codeText.copyPassword, icon: KeyRound, run: () => copy(() => entry.secondaryValue, { label: strings.password, secret: true }).then((copied) => { if (copied) recordLoginUse(entry.id); return copied; }) }
      ];
      case "CARD": return [
        { key: "number", label: codeText.copyCardNumber, icon: CreditCard, run: () => copy(() => entry.primaryValue.replace(/\D/g, ""), { label: strings.cardNumber, secret: true }) },
        ...(entry.fourthValue ? [{ key: "cvv", label: codeText.copySecurityCode, icon: KeyRound, run: () => copy(() => entry.fourthValue, { label: strings.securityCode, secret: true }) }] : [])
      ];
      case "AUTHENTICATOR": return [
        { key: "code", label: strings.copyCode, icon: Timer, run: (onNextCode) => copy(codeCopyValue(entry, { onNext: onNextCode }), { label: strings.code, secret: true }) }
      ];
      case "QUESTION": return [
        { key: "answer", label: codeText.copyAnswer, icon: ShieldQuestion, run: () => copy(() => entry.secondaryValue, { label: strings.answer, secret: true }) }
      ];
      case "AUTOFILL": {
        const profile = profileFrom(entry.primaryValue);
        return profile.email ? [{ key: "email", label: codeText.copyEmail, icon: Mail, run: () => copy(profile.email, { label: codeText.email }) }] : [];
      }
      // An other card's number, for a library or airline website. Not a secret, but never in the extension or autofill.
      case "PASS": return entry.primaryValue.trim()
        ? [{ key: "number", label: otherCardsText.copyNumber, icon: CreditCard, run: () => copy(entry.primaryValue.trim(), { label: otherCardsText.number }) }]
        : [];
    }
  }, [copy]);
}

export function EntryQuickActions({ entry, max = 2 }: { entry: VaultEntry; max?: number }) {
  const actionsFor = useEntryActions();
  const actions = actionsFor(entry).slice(0, max);
  if (!actions.length) return null;
  return <>{actions.map((action) => <IconButton key={action.key} label={codeText.for(action.label, entry.title)} icon={action.icon} size="sm" onClick={(event) => { event.stopPropagation(); markUsed(entry.id); void action.run(); }} />)}</>;
}

/**
 * The actions lists and search show. A card's security code isn't in the item list (card_code.rs),
 * so its copy action asks the backend, which wants Windows Hello or the master password first.
 */
export function useEntryActions() {
  const listed = useListedEntryActions();
  const securityCode = useCardSecurityCode();
  return useCallback((entry: VaultEntry): QuickAction[] => {
    const actions = listed(entry).filter((action) => action.key !== "cvv");
    if (entry.type !== "CARD" || !entry.hasSecurityCode) return actions;
    return [...actions, { key: "cvv", label: cardCodeText.copyAction, icon: KeyRound, run: () => securityCode.copy(entry.id) }];
  }, [listed, securityCode]);
}
