import { api } from "./api";
import { keptCopyOf } from "./passkeyTrash";
import { passkeyTrashText } from "../text/passkey-trash";

/**
 * Undo for a passkey delete: restores the copy that this PC just put in Recently deleted. It comes
 * back under its own credential ID, so it signs in to its site again (passkey_trash.rs).
 */
export async function restoreDeletedPasskey(credentialId: string) {
  const copy = keptCopyOf(await api.listTrash(), credentialId);
  if (!copy) throw new Error(passkeyTrashText.noCopy);
  return api.restoreTrashed(copy.id);
}
