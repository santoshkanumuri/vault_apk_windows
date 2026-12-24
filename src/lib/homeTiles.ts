// The tiles of Home's summary. The backend counts the items (home_counts.rs), other cards with the cards.

export type HomeTile = "cards" | "logins" | "codes" | "questions" | "autofill" | "notes" | "pins";
export type HomeCounts = Record<HomeTile, number>;

/** In the order shown. */
export const homeTiles: readonly HomeTile[] = ["cards", "logins", "codes", "questions", "autofill", "notes", "pins"];

export const noItems: HomeCounts = { cards: 0, logins: 0, codes: 0, questions: 0, autofill: 0, notes: 0, pins: 0 };

/** The items in the vault: what the tiles add up to. */
export const itemsInVault = (counts: HomeCounts) => homeTiles.reduce((sum, tile) => sum + counts[tile], 0);
