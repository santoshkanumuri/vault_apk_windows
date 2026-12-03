/**
 * The stacked wallet on the Cards screen (pages/cards): where each card of a stack sits, how far the
 * cards behind narrow, and when each card starts to move as a stack spreads out or gathers back.
 * Pure, so the tests run it in Node.
 *
 * Stacked, each group of two or more cards is one column of faces. A card behind another shows only
 * its band (the top slice of its face: title, star and last four); the front card, the group's last,
 * shows whole with its caption. Spread, the cards are the calm gallery's grid.
 */

/** A card's width over its height (ISO/IEC 7810 ID-1), as `.wf-body` draws it. */
export const CARD_RATIO = 1.586;
/** A stack is one column at most this wide, left-aligned in the gallery. */
export const STACK_MAX_WIDTH = 400;
/** The smallest band, so every card behind stays a 44 px target with room to spare. */
export const BAND_MIN = 56;
/** A band is at least this share of the card's height. */
export const BAND_SHARE = 0.25;
/** Room kept under the title line, so a lifted or scaled band never cuts the title. */
export const BAND_TITLE_ROOM = 8;
/** Each card behind narrows by this much per card in front of it, down to DEPTH_MIN. */
export const DEPTH_STEP = 0.012;
export const DEPTH_MIN = 0.95;
/** Card i starts STAGGER_STEP ms after card i - 1, the whole deal taking STAGGER_MAX ms at most. */
export const STAGGER_STEP = 24;
export const STAGGER_MAX = 160;
/** How long one card takes to glide, and its curve (fast out, soft landing, no bounce). */
export const SPREAD_MS = 420;
export const SPREAD_EASING = "cubic-bezier(.2,.8,.2,1)";
/** What only the spread layout shows fades in over the last part of a card's glide... */
export const FADE_IN_FROM = 0.6;
/** ...and out over the first part of it when the stack gathers back. */
export const FADE_OUT_SHARE = 0.4;

/** A group stacks only with two cards or more; a single card looks the same either way. */
export function isStack(count: number): boolean {
  return count >= 2;
}

/** The stack's width in a gallery this wide. */
export function stackWidth(galleryWidth: number): number {
  return Math.max(0, Math.min(galleryWidth, STACK_MAX_WIDTH));
}

/** A face's height at this width. */
export function cardHeight(width: number): number {
  return Math.max(0, width) / CARD_RATIO;
}

/**
 * The visible slice of a card behind another: max(56 px, a quarter of the card), grown so the face's
 * title line (its top padding and the line itself, measured on the page) fits with room under it, as
 * it does at 200% text. Never more than the card itself. Whole pixels, so bands line up crisply.
 */
export function bandHeight(cardHeightPx: number, titleLine = 0): number {
  const wanted = Math.max(BAND_MIN, BAND_SHARE * cardHeightPx, titleLine > 0 ? titleLine + BAND_TITLE_ROOM : 0);
  return Math.ceil(cardHeightPx > 0 ? Math.min(wanted, cardHeightPx) : wanted);
}

/** The band for a gallery this wide, with the measured title line (0 when not measured yet). */
export function bandFor(galleryWidth: number, titleLine = 0): number {
  return bandHeight(cardHeight(stackWidth(galleryWidth)), titleLine);
}

/** How far down the stack card `index` (0-based) sits: one band per card behind it. */
export function stackTop(index: number, band: number): number {
  return Math.max(0, index) * band;
}

/** The stack's height: a band for every card behind, then the front card's whole cell. */
export function stackHeight(count: number, band: number, frontCell: number): number {
  return count > 0 ? (count - 1) * band + frontCell : 0;
}

/**
 * Cards behind narrow very slightly (scaled from their top centre), so the stack reads as cards seen
 * from a little above. The front card is whole.
 */
export function depthScale(index: number, count: number): number {
  const behind = Math.max(0, count - 1 - index);
  return Math.max(DEPTH_MIN, Number((1 - DEPTH_STEP * behind).toFixed(4)));
}

/** Where every card of a stack sits: its top, its scale and its place in the drawing order. */
export function stackLayout(count: number, band: number): Array<{ top: number; scale: number; z: number }> {
  return Array.from({ length: Math.max(0, count) }, (_, index) => ({ top: stackTop(index, band), scale: depthScale(index, count), z: index }));
}

/** The gap between two cards' starts: 24 ms, or less so the whole deal takes 160 ms at most. */
export function staggerStep(count: number): number {
  return count > 1 ? Math.min(STAGGER_STEP, STAGGER_MAX / (count - 1)) : 0;
}

/**
 * When card `index` starts to move. Spreading deals the cards out from the first (the top of the
 * stack); gathering takes them back from the front card, the reverse order.
 */
export function staggerDelay(index: number, count: number, spreading: boolean): number {
  if (count < 2) return 0;
  const place = Math.min(Math.max(0, index), count - 1);
  return Math.round(staggerStep(count) * (spreading ? place : count - 1 - place));
}

/** A box as getBoundingClientRect gives it (with any transform). */
export type Box = { left: number; top: number; width: number };
/** The start of a FLIP glide: move by x, y and scale from the element's top centre. */
export type Flip = { x: number; y: number; scale: number };

/**
 * The transform that puts an element, laid out where it is now, back where it was drawn before
 * (FLIP: first, last, invert, play). `first` and `last` are drawn boxes; `layoutWidth` is the
 * element's width without transforms (offsetWidth). The transform origin is the top centre, which a
 * scale about that origin leaves in place, so the centres and tops line up directly.
 */
export function flipFrom(first: Box, last: Box, layoutWidth: number): Flip {
  return {
    x: first.left + first.width / 2 - (last.left + last.width / 2),
    y: first.top - last.top,
    scale: layoutWidth > 0 ? first.width / layoutWidth : 1,
  };
}

/** True when a glide from `from` to the final scale `to` would not visibly move. */
export function isStill(from: Flip, to: number): boolean {
  return Math.abs(from.x) < 0.5 && Math.abs(from.y) < 0.5 && Math.abs(from.scale - to) < 0.002;
}
