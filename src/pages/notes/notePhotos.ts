// Photos pasted or dropped into the note editor (spec: nuvori-build/top15/spec/note-photo-block.md, section 4).
// Each one waits here, in memory, under a new id that the editor places in the text. On Save the note is
// saved first, then each photo still placed in the text is added under that same id. Cancel drops them.

import { useCallback, useRef, useState } from "react";
import { api } from "../../lib/api";
import { placedPhotoIds, type RichDocument } from "../../lib/richNote";
import { readImage } from "../photos/Photos";

/** A new random (version 4) UUID, as Android and the PC give photos. */
export function newPhotoId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type StagedPhoto = { type: string; data: string; dataUrl: string };

export function useStagedPhotos() {
  const staged = useRef(new Map<string, StagedPhoto>());
  const [version, setVersion] = useState(0);
  /** Reads [file] and keeps it under a new photo id, for the editor to place. */
  const stage = useCallback(async (file: Blob): Promise<string> => {
    const image = await readImage(file);
    const id = newPhotoId();
    staged.current.set(id, image);
    setVersion((value) => value + 1);
    return id;
  }, []);
  return { staged: staged.current, stage, version };
}

/** The staged photos the document still places, in order. */
export function placedStaged(document: RichDocument, staged: ReadonlyMap<string, StagedPhoto>): string[] {
  return placedPhotoIds(document).filter((id) => staged.has(id));
}

/**
 * After the note is saved: adds each staged photo placed in its text under its id. Returns the ids that
 * couldn't be added, so the note can be saved again without them.
 */
export async function addPlacedPhotos(noteId: string, document: RichDocument, staged: ReadonlyMap<string, StagedPhoto>) {
  const failed: string[] = [];
  let added = 0;
  for (const id of placedStaged(document, staged)) {
    const photo = staged.get(id)!;
    try {
      await api.addEntryPhoto(noteId, photo.type, photo.data, id);
      added++;
    } catch {
      failed.push(id);
    }
  }
  return { added, failed };
}
