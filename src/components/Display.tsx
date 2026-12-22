import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { ChevronRight, ExternalLink, type LucideIcon } from "lucide-react";
import { InfoButton, type InfoContent } from "./InfoButton";
import { css, inkFor } from "../lib/cardColors";
import { cx, hashIndex, monogram } from "../lib/format";
import { useSiteIcon } from "../app/siteIcons";
import { useCover } from "../app/covers";
import { glyphColor, needsBorder } from "../lib/siteIcons";
import { codeText } from "../strings";

/**
 * A letter avatar. `cardColor` (a card's own ARGB color) paints it in that card's color.
 * `site` (a login's website or a passkey's RP ID) swaps the letter for the site's icon when one is known.
 */
/**
 * [site]: a website or RP ID whose icon replaces the letter. [brand]: a code's issuer name, tried after [site].
 * [coverOf]: the item (a note, contact details or a security question) whose chosen cover photo replaces it
 * (app/covers.tsx); pass it only where lists, search and item pages draw the item.
 */
export function Avatar({ title, icon: Icon, size = "md", cardColor, site, brand, coverOf }: { title: string; icon?: LucideIcon; size?: "sm" | "md" | "lg"; cardColor?: number; site?: string; brand?: string; coverOf?: string }) {
  const found = useSiteIcon(cardColor === undefined ? site : undefined, cardColor === undefined ? brand : undefined);
  const cover = useCover(cardColor === undefined ? coverOf : undefined);
  const tint = hashIndex(title.toLocaleLowerCase(), 6);
  const card = cardColor !== undefined ? { background: css(cardColor), color: inkFor(cardColor) } : undefined;
  if (cover) {
    return (
      <span className={cx("avatar", `avatar-${size}`, "avatar-cover")} aria-hidden="true">
        <img src={cover} alt="" draggable={false} />
      </span>
    );
  }
  if (found?.kind === "captured") {
    return (
      <span className={cx("avatar", `avatar-${size}`, "avatar-site-image")} aria-hidden="true">
        <img src={found.src} alt="" draggable={false} />
      </span>
    );
  }
  if (found?.kind === "builtin") {
    return (
      <span className={cx("avatar", `avatar-${size}`, "avatar-site-brand", needsBorder(found.hex) && "has-border")} style={{ background: `#${found.hex}` }} aria-hidden="true">
        <svg viewBox="0 0 24 24" focusable="false"><path d={found.path} fill={glyphColor(found.hex)} /></svg>
      </span>
    );
  }
  return (
    <span className={cx("avatar", `avatar-${size}`, card ? "avatar-card" : `tint-${tint}`)} style={card} aria-hidden="true">
      {Icon ? <Icon /> : monogram(title)}
    </span>
  );
}

export function EmptyState({ icon: Icon, title, body, action }: { icon: LucideIcon; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon" aria-hidden="true"><Icon /></span>
      <strong>{title}</strong>
      {body && <p>{body}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** A flat card with a hairline border. */
export function Card({ title, actions, children, className, id, padded = true, as: Tag = "section", description }: { title?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; id?: string; padded?: boolean; as?: "section" | "div"; description?: ReactNode }) {
  return (
    <Tag className={cx("card", padded && "card-padded", className)} aria-labelledby={title && id ? `${id}-title` : undefined} id={id}>
      {(title || actions) && (
        <header className="card-header">
          <div className="card-heading">
            {title && <h2 id={id ? `${id}-title` : undefined}>{title}</h2>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </Tag>
  );
}

/**
 * Phone-style settings group: a caption followed by a card of rows. The caption is the one heading
 * style of Settings; `info` adds an (i) button beside it. A group without a title is a plain card.
 */
export function SettingsGroup({ title, children, id, description, info }: { title?: string; children: ReactNode; id?: string; description?: ReactNode; info?: InfoContent }) {
  const titleId = title && id ? `${id}-title` : undefined;
  return (
    <section className="settings-group" aria-labelledby={titleId} id={id}>
      {title && (info
        ? <div className="group-caption-line"><h2 className="group-caption" id={titleId}>{title}</h2><InfoButton topic={info.topic ?? title} title={info.title}>{info.text}</InfoButton></div>
        : <h2 className="group-caption" id={titleId}>{title}</h2>)}
      {description && <p className="group-description">{description}</p>}
      <div className="card rows">{children}</div>
    </section>
  );
}

/** What a clickable row ends with: a chevron opens a page, an arrow leaves the app, none opens a dialog or acts. */
export type RowTrailing = "chevron" | "external" | "none";

export type SettingsRowProps = {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  /** The switch, select or chip at the row's end. */
  control?: ReactNode;
  /** Makes the whole row one button (a page, a dialog or an action). */
  onClick?: () => void;
  /**
   * A mouse click anywhere on the row that isn't on one of its own buttons or fields, for rows whose
   * control is the keyboard's way in (a switch row toggles from anywhere on it).
   */
  onRowClick?: () => void;
  danger?: boolean;
  children?: ReactNode;
  /** The title's id, which deep links scroll to. */
  id?: string;
  /** The supporting line's id, for the control's aria-describedby. */
  descriptionId?: string;
  /** An (i) button beside the title with the longer explanation. */
  info?: InfoContent;
  /** A current value ("5 minutes", "On") before the chevron, or before the control. */
  value?: ReactNode;
  trailing?: RowTrailing;
  disabled?: boolean;
};

const ROW_OWN_CONTROLS = "button, a, input, select, textarea, label, summary, [role=switch], [role=radio]";

export function SettingsRow({ icon: Icon, title, description, control, onClick, onRowClick, danger, children, id, descriptionId, info, value, trailing = "chevron", disabled }: SettingsRowProps) {
  const infoButton = info ? <InfoButton topic={info.topic ?? (typeof title === "string" ? title : info.title)} title={info.title}>{info.text}</InfoButton> : null;
  // A button can't hold the (i) button, so a clickable row with one keeps its title as the button.
  const split = Boolean(onClick && infoButton);
  const rowClick = split ? onClick : onRowClick;
  const mark = onClick && trailing === "chevron" ? <ChevronRight aria-hidden="true" className="row-chevron" />
    : onClick && trailing === "external" ? <ExternalLink aria-hidden="true" className="row-external" /> : null;
  const shownValue = value !== undefined && value !== null && value !== false && value !== "" ? <span className="row-value-text">{value}</span> : null;
  const body = (
    <>
      {Icon && <span className={cx("row-icon", danger && "is-danger")} aria-hidden="true"><Icon /></span>}
      <span className="row-text">
        <span className="row-title-line">
          <span className={cx("row-title", danger && "is-danger")} id={id}>
            {split ? <button type="button" className="row-title-button" onClick={onClick} disabled={disabled}>{title}</button> : title}
          </span>
          {infoButton}
        </span>
        {description && <span className="row-description" id={descriptionId}>{description}</span>}
      </span>
      {onClick ? <>{shownValue}{mark}</> : (shownValue || control) && <span className="row-control">{shownValue}{control}</span>}
    </>
  );
  const click = (event: MouseEvent<HTMLDivElement>) => {
    if (!rowClick || disabled) return;
    const target = event.target as Element;
    // Not a click in a portal drawn from inside the row (the (i) card), nor on the row's own controls.
    if (!event.currentTarget.contains(target)) return;
    const own = target.closest(ROW_OWN_CONTROLS);
    if (own && event.currentTarget.contains(own)) return;
    rowClick();
  };
  return (
    <div className="settings-row-wrap">
      {onClick && !split
        ? <button type="button" className={cx("settings-row", "is-link")} onClick={onClick} disabled={disabled}>{body}</button>
        : <div className={cx("settings-row", rowClick && !disabled && "is-clickable", disabled && "is-disabled")} onClick={rowClick ? click : undefined}>{body}</div>}
      {children && <div className="settings-row-extra">{children}</div>}
    </div>
  );
}

/** Small countdown ring for TOTP codes. Turns warning-colored for the last 5 seconds. */
export function CountdownRing({ seconds, period, size = 28 }: { seconds: number; period: number; size?: number }) {
  const radius = size / 2 - 3;
  const circumference = 2 * Math.PI * radius;
  const fraction = Math.max(0, Math.min(1, seconds / period));
  const urgent = seconds <= 5;
  // When a new period starts the ring jumps back to full rather than sweeping backwards.
  const previous = useRef(seconds);
  const reset = seconds > previous.current;
  useEffect(() => { previous.current = seconds; });
  return (
    <span className={cx("ring", urgent && "is-urgent", reset && "is-reset")} style={{ width: size, height: size }} aria-label={codeText.secondsLeft(seconds)} role="img">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ring-track" cx={size / 2} cy={size / 2} r={radius} />
        <circle className="ring-value" cx={size / 2} cy={size / 2} r={radius} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - fraction)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="ring-label" aria-hidden="true">{seconds}</span>
    </span>
  );
}

export function Highlighted({ segments }: { segments: Array<{ text: string; match: boolean }> }) {
  return <>{segments.map((segment, index) => segment.match ? <mark key={index}>{segment.text}</mark> : <span key={index}>{segment.text}</span>)}</>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
