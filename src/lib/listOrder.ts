// How the item lists sort (Android's search/ListOrder.kt). Pure, so `npm test` runs it.

/** "suggested" and "mostUsed" are for logins only (Android's ListSort.SUGGESTED and MOST_USED). */
export type SortMode = "recent" | "name" | "favorites" | "suggested" | "mostUsed";

/**
 * What the login sorts read: the "Most used" flame, a passkey for the same account, and every
 * device's use score (src/app/mostUsed.ts).
 */
export type UseMarks = { mostUsed: ReadonlySet<string>; passkey: ReadonlySet<string>; scores: ReadonlyMap<string, number> };

export function sortItems<T extends { id: string; title: string; updatedAt: number; favorite?: boolean }>(items: T[], mode: SortMode, marks?: UseMarks): T[] {
  const byName = (a: T, b: T) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
  const copy = [...items];
  const first = (test: (item: T) => boolean | undefined) => (a: T, b: T) => Number(Boolean(test(b))) - Number(Boolean(test(a)));
  if (mode === "suggested") {
    // Everywhere logins are suggested: starred, then the flame, then a passkey, then A to Z.
    const starred = first((item) => item.favorite), flame = first((item) => marks?.mostUsed.has(item.id)), passkey = first((item) => marks?.passkey.has(item.id));
    return copy.sort((a, b) => starred(a, b) || flame(a, b) || passkey(a, b) || byName(a, b));
  }
  if (mode === "mostUsed") {
    const score = (item: T) => marks?.scores.get(item.id) ?? 0;
    return copy.sort((a, b) => first((item) => item.favorite)(a, b) || score(b) - score(a) || byName(a, b));
  }
  if (mode === "name") return copy.sort(byName);
  if (mode === "favorites") return copy.sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) || byName(a, b));
  return copy.sort((a, b) => b.updatedAt - a.updatedAt || byName(a, b));
}
