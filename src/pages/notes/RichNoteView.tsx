import { useCallback, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { useConfirm } from "../../app/confirm";
import { useToast } from "../../app/toast";
import { api } from "../../lib/api";
import { cx } from "../../lib/format";
import type { RichDocument, Span, TextBlock } from "../../lib/richNote";
import { listNumbers } from "../../lib/richNoteHtml";
import { codeText, strings } from "../../strings";
import { notePhotoText } from "../../text/note-photos";
import { MentionChip, useMentionTargets, type MentionTargets } from "./NoteMentions";

/** Opens a note's link only after the person sees the full address and confirms. */
export function useOpenNoteLink() {
  const confirm = useConfirm();
  const toast = useToast();
  return useCallback(async (link: string) => {
    const ok = await confirm({
      title: link.toLowerCase().startsWith("mailto:") ? codeText.writeAnEmail : codeText.openThisLink,
      message: <span className="rn-confirm-link">{link}</span>,
      confirmLabel: strings.open,
    });
    if (!ok) return;
    try { await api.openNoteLink(link); } catch (failure) { toast.error(failure, codeText.couldnTOpenTheLink); }
  }, [confirm, toast]);
}

function SpanView({ span, onLink, targets }: { span: Span; onLink: (link: string) => void; targets: MentionTargets }) {
  // A mention is a chip that opens its item (NoteMentions.tsx).
  if (span.marks.item) return <MentionChip span={span} targets={targets} />;
  const m = span.marks;
  let node: ReactNode = span.text;
  if (m.color || m.bg) node = <span className="rn-c" data-color={m.color} data-bg={m.bg}>{node}</span>;
  if (m.strike) node = <s>{node}</s>;
  if (m.underline) node = <u>{node}</u>;
  if (m.italic) node = <em>{node}</em>;
  if (m.bold) node = <strong>{node}</strong>;
  if (m.code) node = <code>{node}</code>;
  if (m.link) {
    const link = m.link;
    const open = () => onLink(link);
    node = (
      <a className="rn-link" role="link" tabIndex={0} title={link} onClick={open}
        onKeyDown={(event: KeyboardEvent) => { if (event.key === "Enter") { event.preventDefault(); open(); } }}>{node}</a>
    );
  }
  return <>{node}</>;
}

const spansView = (spans: Span[], onLink: (link: string) => void, targets: MentionTargets) =>
  spans.length ? spans.map((span, index) => <SpanView key={index} span={span} onLink={onLink} targets={targets} />) : <br />;

type ViewProps = {
  document: RichDocument;
  onToggleCheck?: (blockIndex: number) => void;
  className?: string;
  /** The picture of one of this note's own photos, by id; nothing else is ever drawn for a photo block. */
  photoUrl?: (photoId: string) => string | undefined;
  onOpenPhoto?: (photoId: string) => void;
};

/** A note's formatted text, read-only. Checklist boxes can be ticked when [onToggleCheck] is given. */
export function RichNoteView({ document, onToggleCheck, className, photoUrl, onOpenPhoto }: ViewProps) {
  const openLink = useOpenNoteLink();
  const onLink = (link: string) => void openLink(link);
  const targets = useMentionTargets();
  const numbers = listNumbers(document);

  // Copying from the note gives plain text: no formatted copy on the system clipboard.
  const onCopy = (event: ClipboardEvent<HTMLElement>) => {
    const text = window.getSelection()?.toString() ?? "";
    if (!text) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", text);
  };

  const line = (block: TextBlock, index: number) => {
    const inner = spansView(block.spans, onLink, targets);
    switch (block.kind) {
      case "paragraph": return <p key={index}>{inner}</p>;
      case "heading": {
        const Tag = (`h${block.level}` as "h1" | "h2" | "h3");
        return <Tag key={index}>{inner}</Tag>;
      }
      case "quote": return <blockquote key={index}>{inner}</blockquote>;
      case "code": return <pre key={index}>{inner}</pre>;
      case "check":
        return (
          <div key={index} className="rn-li rn-li-check" data-kind="check" data-indent={block.indent} data-checked={block.checked}>
            <button type="button" role="checkbox" aria-checked={block.checked} className="rn-checkbox" disabled={!onToggleCheck}
              aria-label={block.checked ? codeText.doneMarkAsNotDone : codeText.notDoneMarkAsDone} onClick={() => onToggleCheck?.(index)} />
            {inner}
          </div>
        );
      default:
        return <div key={index} className="rn-li" data-kind={block.kind} data-indent={block.indent} data-number={block.kind === "numbered" ? numbers[index] : undefined}>{inner}</div>;
    }
  };

  return (
    <div className={cx("rn-doc rn-view", className)} onCopy={onCopy}>
      {document.blocks.map((block, index) => {
        if (block.type === "text") return line(block, index);
        if (block.type === "divider") return <hr key={index} />;
        if (block.type === "photo") {
          const url = photoUrl?.(block.id);
          if (!url) return <p key={index} className="rn-photo-missing">{notePhotoText.notHereYet}</p>;
          return (
            <button key={index} type="button" className="rn-photo-view" onClick={() => onOpenPhoto?.(block.id)} aria-label={notePhotoText.photoInNote}>
              <img src={url} alt="" />
            </button>
          );
        }
        return (
          <div key={index} className="rn-table-scroll">
            <table className="rn-table">
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, c) => block.header && r === 0
                    ? <th key={c} scope="col">{spansView(cell, onLink, targets)}</th>
                    : <td key={c}>{spansView(cell, onLink, targets)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
