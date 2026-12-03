import { createContext, useContext } from "react";

/** "all": Ctrl+K, everything. "page": Ctrl+F, only what the page it opened on lists. */
export type SearchScope = "all" | "page";

export type SearchApi = { open: (scope?: SearchScope) => void; scope: SearchScope };

export const SearchContext = createContext<SearchApi>({ open: () => undefined, scope: "all" });
/** Opens the global search palette: everything (Ctrl+K), or this page (Ctrl+F). */
export const useOpenSearch = () => useContext(SearchContext).open;
/** How the palette was last asked to open (pages/SearchPalette.tsx reads it as it opens). */
export const useSearchScope = () => useContext(SearchContext).scope;
