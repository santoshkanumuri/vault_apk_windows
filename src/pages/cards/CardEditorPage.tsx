import { useEffect, useMemo, useState } from "react";
import { StatusBanner } from "../../components/Status";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api } from "../../lib/api";
import { DEFAULT_CARD_COLOR } from "../../lib/cardColors";
import { cardToSave, editCardDraft, isCardDirty, newCardDraft, type CardDraft } from "../../lib/cardForm";
import { emptyEntry } from "../../lib/entries";
import { cardFormText as f } from "../../text/card-form";
import { cardsText as text } from "../../text/cards";
import { ItemEditorPage, useUnsavedGuard } from "../items/ItemEditor";
import { CardForm, type DraftChange } from "./CardForm";

/**
 * New card and Edit card as a page: from a card's Edit button, Home's New card, the search palette and Ctrl+N.
 * The same form as the Add panel, with the preview beside it.
 */
export function CardEditorPage({ id }: { id?: string }) {
  const { entries, groups, upsertEntry, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const existing = id ? entries.find((entry) => entry.id === id) : undefined;
  const otherColors = useMemo(() => entries.filter((entry) => entry.type === "CARD" && entry.id !== id).map((entry) => entry.color ?? DEFAULT_CARD_COLOR), [entries, id]);
  const start = () => existing?.type === "CARD" ? editCardDraft(existing, otherColors) : id ? null : newCardDraft(null, otherColors);
  const [draft, setDraft] = useState<CardDraft | null>(start);
  const [now] = useState(() => Date.now());
  const [done, setDone] = useState(false);
  // The vault may still be loading when the page opens from a link.
  useEffect(() => { if (!draft) setDraft(start()); }, [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useUnsavedGuard(!done && draft !== null && isCardDirty(draft));

  if (existing && existing.type !== "CARD") return <ItemEditorPage id={id} category="cards" />;
  if (id && !existing) {
    return <div className="page page-narrow"><StatusBanner kind="warning" title={f.notAvailableTitle}>{f.notAvailableBody}</StatusBanner></div>;
  }
  if (!draft) return null;

  const onDraft = (change: DraftChange) => setDraft((current) => current ? { ...current, ...(typeof change === "function" ? change(current) : change) } : current);
  const persist = async (title: string) => {
    const saved = await api.saveEntry(cardToSave(draft, existing ?? emptyEntry("CARD"), title, groups));
    upsertEntry(saved);
    setDone(true);
    router.setGuard(null);
    toast.success(existing ? f.cardUpdated : text.cardSaved);
    if (existing) await router.back();
    else await router.navigate({ page: "list", category: "cards", card: saved.id }, { replace: true });
    void refresh();
  };

  return (
    <div className="page cf-editor-page">
      <CardForm draft={draft} onDraft={onDraft} layout="page" now={now} persist={persist} onCancel={() => void router.back()}
        previewLabel={existing ? f.previewLabelEdit : text.previewLabel} autoFocusNumber={!existing} />
    </div>
  );
}
