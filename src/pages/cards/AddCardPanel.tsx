import { X } from "lucide-react";
import { IconButton } from "../../components/Button";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type VaultEntry } from "../../lib/api";
import { cardToSave, isCardDirty, newCardDraft, type CardDraft, type CardPrefill } from "../../lib/cardForm";
import { emptyEntry } from "../../lib/entries";
import { cardsText as text } from "../../text/cards";
import { CardForm, type DraftChange } from "./CardForm";

/** What "The number changed" carries over from the old card. */
export type AddPrefill = CardPrefill;

/**
 * The Add form's state. The page keeps it, so the form survives the switch between the panel
 * beside the cards and the overlay (a window resize, or 200% text).
 */
export type AddDraft = CardDraft;
export const newAddDraft = newCardDraft;
export const isAddDirty = isCardDirty;

type Props = {
  draft: AddDraft;
  onDraft: (change: DraftChange) => void;
  titleId: string;
  now: number;
  onClose: () => void;
  onSaved: (entry: VaultEntry) => void;
};

/** Add card beside the gallery: the shared card form under the panel's heading. */
export function AddCardPanel({ draft, onDraft, titleId, now, onClose, onSaved }: Props) {
  const { groups, upsertEntry, refresh } = useVault();
  const toast = useToast();

  const persist = async (title: string) => {
    const saved = await api.saveEntry(cardToSave(draft, emptyEntry("CARD"), title, groups));
    upsertEntry(saved);
    toast.success(text.cardSaved);
    onSaved(saved);
    void refresh();
  };

  return (
    <div className="cw-panel-inner cw-add">
      <header className="cw-head">
        <div className="cw-head-title">
          <h2 id={titleId} tabIndex={-1}>{text.addHeading}</h2>
          <p>{text.addSubtitle}</p>
        </div>
        <div className="cw-head-tools">
          <IconButton label={text.closeWithoutSaving} icon={X} onClick={onClose} />
        </div>
      </header>
      <CardForm draft={draft} onDraft={onDraft} layout="panel" now={now} persist={persist} onCancel={onClose} previewLabel={text.previewLabel} />
    </div>
  );
}
