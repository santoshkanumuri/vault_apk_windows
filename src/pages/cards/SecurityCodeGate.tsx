import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePreferences } from "../../app/settings";
import { useToast } from "../../app/toast";
import type { VaultEntry } from "../../lib/api";
import { useEntryActions } from "../items/actions";
import { cardsText as text } from "../../text/cards";

/**
 * How the Cards screen shows and copies a security code. It never reads the code itself.
 *
 * With PR #34 (CARD-1) in the build, `../items/CardSecurityCode.tsx` exists and every Show and
 * Copy here goes through its `useCardSecurityCode()`: the backend refuses until Windows Hello or
 * the master password confirms it's you, and the card flips to its back while that check runs.
 * The glob below is resolved at build time, so this file builds on main and picks #34 up once
 * both are merged, with no further change.
 *
 * Without #34, main has no check: its item page shows the code from the item, and its quick
 * action copies it through the protected clipboard (`copySecret`). This falls back to exactly that,
 * and nothing on the screen then claims that a check happens.
 */
type CheckedAccess = { reveal: (id: string) => Promise<string | null>; copy: (id: string) => Promise<boolean> };

const checkedModules = import.meta.glob<{ useCardSecurityCode?: () => CheckedAccess }>("../items/CardSecurityCode.tsx", { eager: true });
const useChecked = Object.values(checkedModules)[0]?.useCardSecurityCode;

export type CodeAccess = {
  /** True when Windows Hello or the master password is asked first. */
  checked: boolean;
  has: (entry: VaultEntry) => boolean;
  /** The code, or null when the check was cancelled or failed (a toast says why). */
  reveal: (entry: VaultEntry) => Promise<string | null>;
  /** Copies the code without showing it; false when cancelled or failed. */
  copy: (entry: VaultEntry) => Promise<boolean>;
};

/** #34's item list says whether a code is saved and never carries the code. */
const redacted = (entry: VaultEntry) => "hasSecurityCode" in entry;
const hasCode = (entry: VaultEntry) => redacted(entry) ? (entry as { hasSecurityCode?: unknown }).hasSecurityCode === true : entry.fourthValue.trim() !== "";

function useCheckedAccess(): CodeAccess {
  const access = useChecked!();
  return useMemo(() => ({
    checked: true,
    has: hasCode,
    reveal: (entry) => access.reveal(entry.id),
    copy: (entry) => access.copy(entry.id),
  }), [access]);
}

function useDirectAccess(): CodeAccess {
  const actionsFor = useEntryActions();
  const toast = useToast();
  return useMemo(() => ({
    checked: false,
    has: hasCode,
    reveal: async (entry) => {
      // A redacted list with no check in the build would be a broken merge: refuse rather than guess.
      if (redacted(entry)) { toast.warning(text.codeUnavailable); return null; }
      return entry.fourthValue.trim() || null;
    },
    copy: async (entry) => {
      if (redacted(entry)) { toast.warning(text.codeUnavailable); return false; }
      const action = actionsFor(entry).find((item) => item.key === "cvv");
      return action ? action.run() : false;
    },
  }), [actionsFor, toast]);
}

/** Chosen once, when the build is made, so the hook order never changes. */
export const useCardCodeAccess: () => CodeAccess = useChecked ? useCheckedAccess : useDirectAccess;

export const SHOW_SECONDS = 30;
const GRACE_MS = 60_000;
const CANCELLED_MS = 4000;

export type Moment =
  | { step: "masked"; cardId: string }
  | { step: "waiting"; cardId: string; copy: boolean }
  | { step: "shown"; cardId: string; code: string; until: number }
  | { step: "copied"; cardId: string; until: number | null }
  | { step: "cancelled"; cardId: string };

// When the last check succeeded, for the "no need to ask again" hint only: the backend decides.
let lastConfirmed = 0;

/**
 * The security-code moment on the selected card: masked, waiting for the check (the face flips to
 * its back), shown for 30 seconds, copied, or cancelled. The digits live in this state only while
 * shown, and a card change, a hide or leaving the screen drops them and any answer still on its way.
 */
export function useCodeMoment(selectedId: string | null, access: CodeAccess, announce: (message: string) => void, helloAvailable: boolean | null) {
  const { clipboardSeconds } = usePreferences();
  const [moment, setMoment] = useState<Moment>({ step: "masked", cardId: "" });
  const [, setTick] = useState(0);
  const token = useRef(0);
  const current = useRef(moment);
  current.current = moment;

  // Another card, or none: hide the code and ignore any answer still on its way.
  useEffect(() => {
    if (current.current.cardId === (selectedId ?? "")) return;
    token.current++;
    setMoment({ step: "masked", cardId: selectedId ?? "" });
  }, [selectedId]);
  useEffect(() => () => { token.current++; }, []);

  // The countdown for a shown code and for the clipboard; the cancelled note fades by itself.
  const until = moment.step === "shown" || moment.step === "copied" ? moment.until : null;
  useEffect(() => {
    if (moment.step === "cancelled") {
      const timer = window.setTimeout(() => setMoment((now) => now.step === "cancelled" ? { step: "masked", cardId: now.cardId } : now), CANCELLED_MS);
      return () => window.clearTimeout(timer);
    }
    if (until === null) return;
    const timer = window.setInterval(() => {
      if (Date.now() < until) { setTick((value) => value + 1); return; }
      window.clearInterval(timer);
      const step = current.current.step;
      token.current++;
      setMoment((now) => ({ step: "masked", cardId: now.cardId }));
      if (step === "shown") announce(text.announceHidden);
    }, 250);
    return () => window.clearInterval(timer);
  }, [moment.step, until, announce]);

  // The hint changes back when the grace minute ends.
  const confirmedAt = lastConfirmed;
  const graceLeft = confirmedAt + GRACE_MS - Date.now();
  useEffect(() => {
    const left = confirmedAt + GRACE_MS - Date.now();
    if (!access.checked || left <= 0) return;
    const timer = window.setTimeout(() => setTick((value) => value + 1), left + 50);
    return () => window.clearTimeout(timer);
  }, [access.checked, confirmedAt]);

  const request = useCallback(async (entry: VaultEntry, copy: boolean) => {
    if (!access.has(entry)) return;
    if (current.current.step === "waiting" && current.current.cardId === entry.id) return;
    const mine = ++token.current;
    setMoment({ step: "waiting", cardId: entry.id, copy });
    if (access.checked) announce(helloAvailable === false ? text.announceWaitingPassword(copy) : text.announceWaitingHello(copy));
    if (copy) {
      const done = await access.copy(entry);
      if (mine !== token.current) return;
      if (done) {
        if (access.checked) lastConfirmed = Date.now();
        setMoment({ step: "copied", cardId: entry.id, until: clipboardSeconds > 0 ? Date.now() + clipboardSeconds * 1000 : Date.now() + CANCELLED_MS });
        announce(text.announceCopied);
      } else {
        setMoment({ step: "cancelled", cardId: entry.id });
        announce(text.announceCancelled);
      }
      return;
    }
    const code = await access.reveal(entry);
    if (mine !== token.current) return;
    if (code) {
      if (access.checked) lastConfirmed = Date.now();
      setMoment({ step: "shown", cardId: entry.id, code, until: Date.now() + SHOW_SECONDS * 1000 });
      announce(text.announceShown);
    } else {
      setMoment({ step: "cancelled", cardId: entry.id });
      announce(text.announceCancelled);
    }
  }, [access, announce, clipboardSeconds, helloAvailable]);

  /** Esc: drop a check still running, or hide a shown code. False when there was nothing to do. */
  const escape = useCallback((): boolean => {
    const step = current.current.step;
    if (step !== "waiting" && step !== "shown") return false;
    token.current++;
    setMoment((now) => ({ step: "masked", cardId: now.cardId }));
    announce(step === "shown" ? text.announceHidden : text.announceCancelled);
    return true;
  }, [announce]);

  const hide = useCallback(() => {
    if (current.current.step !== "shown") return;
    token.current++;
    setMoment((now) => ({ step: "masked", cardId: now.cardId }));
    announce(text.announceHidden);
  }, [announce]);

  const shown = moment.cardId === (selectedId ?? "") ? moment : { step: "masked" as const, cardId: selectedId ?? "" };
  const secondsLeft = shown.step === "shown" || (shown.step === "copied" && shown.until !== null) ? Math.max(0, Math.ceil(((shown.until ?? 0) - Date.now()) / 1000)) : 0;
  return { moment: shown, secondsLeft, inGrace: access.checked && graceLeft > 0, request, escape, hide, clipboardSeconds };
}
