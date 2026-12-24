import type { CopyValue } from "./clipboard";
import { codeToCopy, type TotpEntry } from "../lib/totp";
import { strings } from "../strings";
import { copyCodeText } from "../text/copy-code";

type CodeCopyOptions = {
  /** The toasts, for a place that names the item in them. */
  message?: string;
  nextMessage?: string;
  /** Called when the next code is the one being copied. */
  onNext?: () => void;
};

/**
 * The value for `useCopy` wherever a one-time code is copied, worked out at the click. Under 1.5 seconds
 * before a code expires it is the next one, and the toast says so (lib/totp.ts `codeToCopy`).
 */
export function codeCopyValue(entry: TotpEntry, { message = strings.codeCopied, nextMessage = copyCodeText.nextCopied, onNext }: CodeCopyOptions = {}) {
  return async (): Promise<CopyValue> => {
    const code = await codeToCopy(entry);
    if (!code) return null;
    if (code.next) onNext?.();
    return { text: code.value, message: code.next ? nextMessage : message };
  };
}
