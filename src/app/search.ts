import { createContext, useContext } from "react";

/** "all": Ctrl+K, everything. "page": Ctrl+F, only what the page it opened on lists. */
export type SearchScope = "all" | "page";

/** `query`: what the field starts with, as a tag chip asks ("Travel"); empty for Ctrl+K and Ctrl+F. */
export type SearchApi = { open: (scope?: SearchScope, query?: string) => void; scope: SearchScope; query: string };

export const SearchContext = createContext<SearchApi>({ open: () => undefined, scope: "all", query: "" });
/** Opens the global search palette: everything (Ctrl+K), or this page (Ctrl+F). */
export const useOpenSearch = () => useContext(SearchContext).open;
/** How the palette was last asked to open (pages/SearchPalette.tsx reads it as it opens). */
export const useSearchScope = () => useContext(SearchContext).scope;
/** What the palette's field starts with when it opens. */
export const useSearchQuery = () => useContext(SearchContext).query;
