import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, COVERS_CHANGED } from "../lib/api";
import { squareCrop } from "../lib/covers";
import { useVault } from "./vault";

// Covers in lists (LOOK-1, ESS-5): the photo the owner chose as a note's, contact details' or
// security question's cover stands in for its letter tile in the lists, search and the item's page.
// Each cover's small picture is made once here (a canvas) and kept by the app inside the encrypted
// vault on this PC (src-tauri/src/cover_thumbs.rs). While the vault is open they're held in memory;
// locking drops them. Home, the quick search opened over other apps, auto-type, the extension and
// the phone's watch never show covers. Capture protection covers them like everything else.

// "Cover photos in lists": per PC, never synced. On unless turned off.
const SHOW_KEY = "nuvori.covers.show";
const listeners = new Set<() => void>();

export function showCovers(): boolean {
  try { return localStorage.getItem(SHOW_KEY) !== "false"; } catch { return true; }
}

export function setShowCovers(show: boolean) {
  try { localStorage.setItem(SHOW_KEY, String(show)); } catch { /* Not remembered. */ }
  for (const listener of listeners) listener();
}

export function useShowCovers(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, showCovers);
}

type CoversValue = { covers: ReadonlyMap<string, string>; refresh: () => void };
const CoversContext = createContext<CoversValue>({ covers: new Map(), refresh: () => undefined });
/** False under the quick search opened over another app: there, every item keeps its letter. */
const CoversShown = createContext(true);

/** The small picture of a cover photo: the centred square, at most 112 px, as WebP (PNG where WebP isn't made). */
async function makePicture(dataUrl: string): Promise<string | null> {
  const image = new Image();
  image.decoding = "async";
  image.src = dataUrl;
  await image.decode();
  const crop = squareCrop(image.naturalWidth, image.naturalHeight);
  if (crop.out === 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = crop.out;
  canvas.height = crop.out;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.out, crop.out);
  const webp = canvas.toDataURL("image/webp", 0.85);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
}

export function CoversProvider({ children }: { children: ReactNode }) {
  const { unlocked, entries, notes, snapshot } = useVault();
  const show = useShowCovers();
  const [covers, setCovers] = useState<ReadonlyMap<string, string>>(new Map());
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((count) => count + 1), []);
  // Set as cover or a deleted photo, on any page (lib/api.ts).
  useEffect(() => {
    window.addEventListener(COVERS_CHANGED, refresh);
    return () => window.removeEventListener(COVERS_CHANGED, refresh);
  }, [refresh]);
  // Read again when items come or go, after a sync, or when a cover changes here.
  const itemsKey = `${entries.length}:${notes.length}:${snapshot.revision}`;

  useEffect(() => {
    if (!unlocked || !show) { setCovers(new Map()); return; }
    let live = true;
    void (async () => {
      const list = await api.listCoverThumbnails().catch(() => []);
      if (!live) return;
      const found = new Map<string, string>();
      for (const item of list) if (item.thumb) found.set(item.entryId, item.thumb);
      setCovers(new Map(found));
      // Pictures not made yet: one at a time, so a large photo never holds up the list.
      for (const item of list) {
        if (item.thumb) continue;
        try {
          const source = await api.coverPhotoSource(item.photoId);
          if (!live) return;
          if (!source) continue;
          const picture = await makePicture(source.dataUrl);
          if (!live) return;
          if (!picture) continue;
          await api.saveCoverThumbnail(item.photoId, source.size, picture).catch(() => false);
          found.set(item.entryId, picture);
          setCovers(new Map(found));
        } catch {
          // A photo that can't be read keeps its letter tile.
        }
      }
    })();
    return () => { live = false; };
  }, [unlocked, show, itemsKey, asked]);

  const value = useMemo<CoversValue>(() => ({ covers, refresh }), [covers, refresh]);
  return <CoversContext.Provider value={value}>{children}</CoversContext.Provider>;
}

/** The small picture of item `id`'s cover, or undefined: no cover, covers off, or not shown here. */
export function useCover(id: string | undefined): string | undefined {
  const { covers } = useContext(CoversContext);
  const shown = useContext(CoversShown);
  return id && shown ? covers.get(id) : undefined;
}

/** Where covers never show (the quick search over another app), its items keep their letters. */
export function HideCovers({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return <CoversShown.Provider value={!hidden}>{children}</CoversShown.Provider>;
}
