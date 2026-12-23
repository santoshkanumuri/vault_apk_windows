import type { ButtonHTMLAttributes, CSSProperties, ReactNode, Ref } from "react";
import { Nfc, Star } from "lucide-react";
import type { VaultEntry } from "../../lib/api";
import { DEFAULT_CARD_COLOR, css, inkFor, needsOutline } from "../../lib/cardColors";
import { networkMark } from "../../lib/cardFace";
import { digitsOf, displayNetwork, formatExpiry, maskedParts, networkKey, networkWord } from "../../lib/cardRules";
import { cx } from "../../lib/format";
import { cardsText as text } from "../../text/cards";

/** What a face draws. A saved card, or the Add panel's draft. */
export type FaceCard = Pick<VaultEntry, "title" | "primaryValue" | "secondaryValue" | "tertiaryValue" | "network" | "cardKind"> & { favorite?: boolean; color?: number };

type Props = {
  card: FaceCard;
  /** lg in the panel; md in the gallery; sm (mini) beside an expired card. */
  size?: "lg" | "md" | "sm";
  /** Expired: the face steps back and the caption carries the facts. */
  muted?: boolean;
  selected?: boolean;
  flash?: boolean;
  /**
   * In a stack of cards (a gallery group of two or more). Behind another card, only the band shows,
   * and Credit or Debit gives way to the network's mark and the last four, so two cards from one bank
   * are told apart. The two cross-fade as the stack spreads and gathers.
   */
  stack?: "front" | "behind";
  /** Amex: the code box printed on the front, above the number. */
  frontCode?: ReactNode;
  frontCodeActive?: boolean;
  /** The full status for screen readers. Without one, the face is decorative. */
  label?: string;
  /** Makes the face a button (gallery). */
  button?: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement>; "data-nav"?: string; "data-card"?: string };
};

export function faceStyle(color: number | undefined): CSSProperties {
  const value = color ?? DEFAULT_CARD_COLOR;
  return { "--card": css(value), "--ink": inkFor(value) } as CSSProperties;
}

/** The network's mark, or its word for a network without one (unless `markOnly`). */
export function NetworkMark({ network, ink, markOnly }: { network: string; ink: string; markOnly?: boolean }) {
  const mark = networkMark(network, ink === "#ffffff");
  const word = markOnly ? "" : networkWord(network);
  if (mark) return <svg viewBox={mark.viewBox} aria-hidden="true" focusable="false" dangerouslySetInnerHTML={{ __html: mark.body }} />;
  return word ? <span className="wf-network-text">{word}</span> : null;
}

/**
 * A card at its true proportions in the user's color, with one faint texture per network (the
 * owner-approved concept A). Shows the last four digits only; the panel reveals the rest on request.
 */
export function WalletFace({ card, size = "md", muted, selected, flash, stack, frontCode, frontCodeActive, label, button }: Props) {
  const color = card.color ?? DEFAULT_CARD_COLOR;
  const ink = inkFor(color);
  const network = displayNetwork(card);
  const key = networkKey(network);
  const mini = size === "sm";
  const title = card.title.trim() || text.untitled;
  const last4 = digitsOf(card.primaryValue).slice(-4);
  const classes = cx("wf", `wf-${size}`, needsOutline(color) && "is-outlined", button && "is-interactive", muted && "is-expired", selected && "is-selected", flash && "is-flash", stack === "behind" && "is-behind");
  const kindWord = card.cardKind === "DEBIT" ? text.debit : text.credit;

  const body = mini ? (
    <span className="wf-body wf-mini" data-net={key} aria-hidden="true">
      <span className="wf-art" />
      <span className="wf-mini-title">{title}</span>
      <span className="wf-mini-foot">
        <span className="wf-mini-last mono">{last4 || "••••"}</span>
        <span className="wf-network"><NetworkMark network={network} ink={ink} /></span>
      </span>
    </span>
  ) : (
    <span className="wf-body" data-net={key} aria-hidden="true">
      <span className="wf-art" />
      <span className="wf-top">
        <span className="wf-title">{title}</span>
        <span className="wf-kind">{card.favorite && <Star className="wf-star" />}{stack ? (
          <span className="wf-kind-swap">
            <span className="wf-kind-word">{kindWord}</span>
            <span className="wf-kind-band"><NetworkMark network={network} ink={ink} markOnly />{last4 && <span className="mono">{text.bandLast4(last4)}</span>}</span>
          </span>
        ) : kindWord}</span>
      </span>
      <span className="wf-middle">
        <span className="wf-chip" />
        <Nfc className="wf-contactless" />
        {frontCode !== undefined && <span className={cx("wf-front-code", frontCodeActive && "is-active")}>{frontCode}</span>}
      </span>
      <NumberLine number={card.primaryValue} />
      <span className="wf-bottom">
        <span className="wf-holder">{card.secondaryValue.trim() || " "}</span>
        <span className="wf-exp">
          <span className="wf-label">{text.expires}</span>
          <span className="wf-value mono">{formatExpiry(card.tertiaryValue) || "--/--"}</span>
        </span>
        <span className="wf-network"><NetworkMark network={network} ink={ink} /></span>
      </span>
    </span>
  );

  if (button) {
    const { className, ...rest } = button;
    return <button type="button" {...rest} className={cx(classes, className)} style={faceStyle(color)} aria-label={label}>{body}</button>;
  }
  return label ? <div className={classes} style={faceStyle(color)} role="img" aria-label={label}>{body}</div>
    : <div className={classes} style={faceStyle(color)} aria-hidden="true">{body}</div>;
}

function NumberLine({ number }: { number: string }) {
  const { dots, last } = maskedParts(number);
  return <span className="wf-number mono"><span className="wf-dots">{dots}</span>{last}</span>;
}

/** The back of the card, for the security-code moment. Decorative: the panel's code row says it all. */
export function WalletBack({ card, code }: { card: FaceCard; code: ReactNode }) {
  const color = card.color ?? DEFAULT_CARD_COLOR;
  const ink = inkFor(color);
  const network = displayNetwork(card);
  return (
    <div className={cx("wf", "wf-lg", "wf-back", needsOutline(color) && "is-outlined")} style={faceStyle(color)} aria-hidden="true">
      <span className="wf-body wf-back-body" data-net={networkKey(network)}>
        <span className="wf-art" />
        <span className="wf-stripe" />
        <span className="wf-sig"><span className="wf-sig-strip" /><span className="wf-sig-code">{code}</span></span>
        <span className="wf-back-label">{text.securityCodeBack}</span>
        <span className="wf-back-note">{text.backNote(card.title.trim() || text.untitled, digitsOf(card.primaryValue).slice(-4))}</span>
        <span className="wf-back-net wf-network"><NetworkMark network={network} ink={ink} /></span>
      </span>
    </div>
  );
}
