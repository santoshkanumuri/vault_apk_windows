// Covers in lists (LOOK-1, ESS-5): the photo the owner chose as a note's, contact details' or security
// question's cover stands in for its letter tile in lists, search and the item's page. Only on this PC;
// nothing new syncs. Nuvori for Android follows the same rules (`photos/CoverRules.kt`).

/** The picture's side in pixels: a 36 px tile at 300 % scaling. */
export const COVER_EDGE_PX = 112;

/** Item types whose cover may show. Logins keep their logos, cards their faces, codes their icons. */
const COVER_TYPES = new Set(["NOTE", "AUTOFILL", "QUESTION"]);

export function showsCover(type: string): boolean {
  return COVER_TYPES.has(type);
}

/** What an item's `Avatar` needs to draw its cover: its id when its type may show one. */
export function coverHint(item: { id: string; type: string }): { coverOf?: string } {
  return showsCover(item.type) ? { coverOf: item.id } : {};
}

/**
 * The centred square of a `width` by `height` picture to draw (`sx`, `sy`, `side`) and the size of
 * the picture made from it (`out`): at most COVER_EDGE_PX, never larger than the photo.
 */
export function squareCrop(width: number, height: number, edge = COVER_EDGE_PX): { sx: number; sy: number; side: number; out: number } {
  const side = Math.max(0, Math.min(width, height));
  return { sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), side, out: Math.min(side, edge) };
}
