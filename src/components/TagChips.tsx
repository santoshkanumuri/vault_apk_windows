import { Tag } from "lucide-react";
import { useOpenSearch } from "../app/search";
import { splitTags } from "../lib/notebook";
import { notebookText } from "../text/notebook";
import "../pages/notes/notebook.css";

/**
 * An item's tags on its page. A click opens search with the tag typed in: the one rule for tag chips
 * on every item and note, as on Android.
 */
export function TagChips({ tags }: { tags: string | undefined }) {
  const openSearch = useOpenSearch();
  const list = splitTags(tags);
  if (list.length === 0) return null;
  return (
    <span className="tag-list">
      {list.map((tag) => (
        <button key={tag} type="button" className="tag tag-button" title={notebookText.searchFor(tag)} aria-label={notebookText.searchFor(tag)}
          onClick={() => openSearch("all", tag)}>
          <Tag aria-hidden="true" />{tag}
        </button>
      ))}
    </span>
  );
}
