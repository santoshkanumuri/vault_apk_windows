import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, ChevronRight, Crop as CropIcon, ImagePlus, Maximize2, RotateCw, Trash2, X } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { InfoButton } from "../../components/InfoButton";
import { Spinner } from "../../components/Spinner";
import { useConfirm } from "../../app/confirm";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { coversText } from "../../text/covers";
import { api, type EntryPhoto } from "../../lib/api";
import { cx } from "../../lib/format";
import {
  cropPixels, dragCrop, editedType, firstImage, FULL_CROP, hasFiles, isFullCrop, MAX_PHOTO_BYTES, MAX_PHOTOS, splitDataUrl, turnedSize,
  type Crop, type CropGrip,
} from "../../lib/photoEdit";
import { notePhotoText } from "../../text/note-photos";
import { p2EntryText } from "../../text/p2-entry";
import { codeText, strings } from "../../strings";
import "./photos.css";

/** An item's or a note's photos, read again whenever the vault changes (a sync can bring or edit one). */
export function useEntryPhotos(entryId: string | null) {
  const { snapshot } = useVault();
  const [photos, setPhotos] = useState<EntryPhoto[] | null>(entryId ? null : []);
  const reload = useCallback(async () => setPhotos(entryId ? await api.listEntryPhotos(entryId) : []), [entryId]);
  useEffect(() => {
    if (!entryId) return;
    let active = true;
    api.listEntryPhotos(entryId).then((list) => { if (active) setPhotos(list); }).catch(() => { if (active) setPhotos([]); });
    return () => { active = false; };
  }, [entryId, snapshot.revision]);
  return { photos, setPhotos, reload };
}
export type EntryPhotos = ReturnType<typeof useEntryPhotos>;

/** A picked, pasted or dropped image as its type and base64 data, with the data URL to draw it. */
export function readImage(file: Blob): Promise<{ type: string; data: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const parts = typeof reader.result === "string" ? splitDataUrl(reader.result) : null;
      if (parts && typeof reader.result === "string") resolve({ ...parts, dataUrl: reader.result });
      else reject(new Error("Couldn't read the image."));
    };
    reader.onerror = () => reject(new Error("Couldn't read the image."));
    reader.readAsDataURL(file);
  });
}

/** True while typing somewhere a paste belongs to: a field or an editor outside [inside]. */
function typingElsewhere(inside: Element | null): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body) return false;
  if (inside?.contains(active)) return false;
  return active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName);
}

type Props = {
  entryId: string;
  /** Pass the page's own list when it also draws the photos elsewhere (a note's text). */
  store?: EntryPhotos;
  /** Photos placed in a note's text: listed there, not here. */
  placed?: ReadonlySet<string>;
  /** After a photo is deleted here or in the viewer (a note then drops it from its text). */
  onDeleted?: (photoId: string) => void;
  /** The viewer to open, when the page opens a photo from elsewhere (a photo placed in a note). */
  viewing?: string | null;
  onViewing?: (photoId: string | null) => void;
};

/**
 * The Photos section of an item or a note: Add photo, Ctrl+V for a screenshot, a dropped image file,
 * then the viewer with Rotate, Crop, Set as cover and Delete, as on Android.
 */
export function Photos({ entryId, store, placed, onDeleted, viewing: viewingProp, onViewing }: Props) {
  const own = useEntryPhotos(store ? null : entryId);
  const { photos, setPhotos, reload } = store ?? own;
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [viewingOwn, setViewingOwn] = useState<string | null>(null);
  // Show: the viewer filling the window, cover first (ShowIt on the phone).
  const [showing, setShowing] = useState(false);
  const viewing = viewingProp !== undefined ? viewingProp : viewingOwn;
  const setViewing = (id: string | null) => { if (onViewing) onViewing(id); else setViewingOwn(id); };
  const input = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const shown = photos?.filter((photo) => !placed?.has(photo.id)) ?? null;
  const cover = photos?.find((photo) => photo.isCover) ?? photos?.[0];

  const add = async (file?: File | null) => {
    if (!file || busy) return;
    if (!firstImage([file])) { toast.warning(notePhotoText.notAnImage); return; }
    if (file.size > MAX_PHOTO_BYTES) { toast.warning(codeText.chooseAnImageUnder10Mb); return; }
    if ((photos?.length ?? 0) >= MAX_PHOTOS) { toast.warning(notePhotoText.tooMany); return; }
    setBusy(true);
    const progress = toast.progress(codeText.addingPhoto);
    try {
      const image = await readImage(file);
      await api.addEntryPhoto(entryId, image.type, image.data);
      await reload();
      progress.success(codeText.photoAdded);
    } catch (failure) {
      progress.error(failure, codeText.couldnTAddThePhoto);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  // Ctrl+V with a screenshot on the clipboard adds it, unless a field or the note's editor has the paste.
  // The clipboard is read only in the paste the person made, and only while this page is open.
  const addRef = useRef(add);
  addRef.current = add;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || typingElsewhere(section.current) || document.querySelector("dialog[open]")) return;
      const file = firstImage(event.clipboardData?.files);
      if (!file) return;
      event.preventDefault();
      void addRef.current(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const onDragOver = (event: ReactDragEvent) => {
    if (!hasFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  };
  const onDrop = (event: ReactDragEvent) => {
    if (!hasFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    setDropping(false);
    const file = firstImage(event.dataTransfer.files);
    if (file) void add(file);
    else toast.warning(notePhotoText.notAnImage);
  };

  const chooseCover = async (photo: EntryPhoto) => {
    // A cover from before this update (older versions made the first photo the cover by themselves)
    // waits for the owner to choose it for lists, so an ID scan never turns up there by accident.
    const forLists = !!photo.isCover && !!photo.coverWaits;
    setBusy(true);
    try {
      await (forLists ? api.showCoverInLists(photo.id) : api.setCoverPhoto(photo.id));
      await reload();
      toast.success(forLists ? coversText.shownInLists : codeText.coverPhotoSet);
    } catch (failure) {
      toast.error(failure, forLists ? coversText.couldNotShow : codeText.couldnTSetTheCoverPhoto);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (photo: EntryPhoto) => {
    if (!(await confirm({ title: codeText.deleteThisPhoto, confirmLabel: strings.deletePhoto, danger: true }))) return false;
    setBusy(true);
    try {
      await api.deleteEntryPhoto(photo.id);
      setPhotos((current) => current?.filter((item) => item.id !== photo.id) ?? null);
      toast.success(codeText.photoDeleted);
      onDeleted?.(photo.id);
      return true;
    } catch (failure) {
      toast.error(failure, codeText.couldnTDeleteThePhoto);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const viewed = photos?.find((photo) => photo.id === viewing) ?? null;

  return (
    <section ref={section} className={cx("card card-padded photos-section", dropping && "is-drop-target")} aria-labelledby="photos-title"
      onDragOver={onDragOver} onDragLeave={(event) => { if (!section.current?.contains(event.relatedTarget as Node | null)) setDropping(false); }} onDrop={onDrop}>
      <header className="card-header compact">
        <div className="card-heading p2-heading-info"><h2 id="photos-title">{strings.photos}</h2><InfoButton topic={strings.photos} title={strings.photos}>{notePhotoText.photosInfo}</InfoButton></div>
        <div className="card-actions">
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => void add(event.target.files?.[0])} />
          {cover && <Button size="sm" icon={Maximize2} aria-label={notePhotoText.showLabel} title={notePhotoText.showInfo}
            onClick={() => { setShowing(true); setViewing(cover.id); }}>{notePhotoText.show}</Button>}
          <Button size="sm" icon={ImagePlus} busy={busy} disabled={photos === null || photos.length >= MAX_PHOTOS} onClick={() => input.current?.click()}>{strings.addPhoto}</Button>
        </div>
      </header>
      {shown === null ? <Spinner label={strings.loadingPhotos} /> : shown.length === 0
        ? <p className="muted small">{photos && photos.length > 0 ? notePhotoText.allPlaced : p2EntryText.noPhotos}</p> : (
        <div className="photo-grid">
          {shown.map((photo) => (
            <figure key={photo.id} className="photo">
              <button type="button" className="photo-open" onClick={() => setViewing(photo.id)} aria-label={photo.isCover ? codeText.viewCoverPhoto : codeText.viewPhoto}><img src={photo.dataUrl} alt="" /></button>
              {photo.isCover
                ? <span className="photo-badge">{strings.cover}</span>
                : <button type="button" className="photo-badge photo-cover-set" onClick={() => void chooseCover(photo)} disabled={busy}>{strings.setAsCover}</button>}
              <IconButton label={strings.deletePhoto} icon={Trash2} size="sm" variant="secondary" className="photo-delete btn-danger-text" onClick={() => void remove(photo)} disabled={busy} />
            </figure>
          ))}
        </div>
      )}
      <p className="photos-drop-hint field-hint">{notePhotoText.pasteHint}</p>
      {viewed && photos && (
        <PhotoViewer photos={photos} photo={viewed} onShow={(id) => setViewing(id)} onClose={() => { setShowing(false); setViewing(null); }} busy={busy} showing={showing}
          onCover={() => void chooseCover(viewed)}
          onDelete={async () => { if (await remove(viewed)) setViewing(null); }}
          onEdited={reload} />
      )}
    </section>
  );
}

/** Draws [photo] turned [turns] quarter turns clockwise and cut to [crop], and returns it as a photo the vault takes. */
async function editImage(photo: EntryPhoto, turns: number, crop: Crop | null): Promise<{ type: string; data: string }> {
  const image = new Image();
  image.src = photo.dataUrl;
  await image.decode();
  const turned = turnedSize(image.naturalWidth, image.naturalHeight, turns);
  const [x, y, width, height] = crop ? cropPixels(crop, turned.width, turned.height) : [0, 0, turned.width, turned.height];
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Couldn't edit the photo.");
  context.translate(-x, -y);
  context.translate(turned.width / 2, turned.height / 2);
  context.rotate((turns * Math.PI) / 2);
  context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  const encode = (type: string, quality?: number) => new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't edit the photo."))), type, quality));
  const type = editedType(photo.mimeType);
  let blob = await encode(type, type === "image/png" ? undefined : 0.95);
  // A large photo saved losslessly can pass the 10 MB limit: keep it as a high-quality JPEG instead.
  if (blob.size > MAX_PHOTO_BYTES) blob = await encode("image/jpeg", 0.9);
  canvas.width = 0;
  canvas.height = 0;
  const read = await readImage(blob);
  return { type: read.type, data: read.data };
}

type ViewerProps = {
  photos: EntryPhoto[];
  photo: EntryPhoto;
  busy: boolean;
  /** Show: the photo fills the window on black, with no tools; 2 minutes without use closes it. */
  showing?: boolean;
  onShow: (photoId: string) => void;
  onClose: () => void;
  onCover: () => void;
  onDelete: () => void;
  onEdited: () => Promise<void>;
};

/** A photo full size, with ← and → between an item's photos, and the same buttons in the same order as Android. */
export function PhotoViewer({ photos, photo, busy, showing, onShow, onClose, onCover, onDelete, onEdited }: ViewerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [cropping, setCropping] = useState(false);
  const [crop, setCrop] = useState<Crop>(FULL_CROP);
  const [saving, setSaving] = useState(false);
  const index = photos.findIndex((item) => item.id === photo.id);
  const step = (delta: number) => {
    if (photos.length < 2 || cropping || saving) return;
    onShow(photos[(index + delta + photos.length) % photos.length].id);
  };
  useEffect(() => { ref.current?.showModal(); }, []);
  // Show closes after 2 minutes without a key, a click or a move of the pointer.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!showing) return;
    const close = () => closeRef.current();
    let timer = window.setTimeout(close, SHOW_IDLE_MS);
    const used = () => { window.clearTimeout(timer); timer = window.setTimeout(close, SHOW_IDLE_MS); };
    const events = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
    events.forEach((type) => window.addEventListener(type, used, { passive: true }));
    return () => { window.clearTimeout(timer); events.forEach((type) => window.removeEventListener(type, used)); };
  }, [showing]);
  useEffect(() => { setCropping(false); setCrop(FULL_CROP); }, [photo.id]);

  const save = async (turns: number, region: Crop | null) => {
    setSaving(true);
    try {
      const edited = await editImage(photo, turns, region);
      await api.replaceEntryPhoto(photo.id, edited.type, edited.data);
      await onEdited();
      setCropping(false);
      toast.success(region ? notePhotoText.photoCropped : notePhotoText.photoRotated);
    } catch (failure) {
      toast.error(failure, notePhotoText.couldntUpdate);
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if ((event.target as HTMLElement).closest?.(".photo-crop-box")) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); }
    if (event.key === "ArrowRight") { event.preventDefault(); step(1); }
  };
  const locked = busy || saving;

  return (
    <dialog ref={ref} className={cx("photo-viewer photo-viewer-tools", showing && "is-showing")} aria-label={cropping ? notePhotoText.cropPhoto : strings.photo}
      onCancel={(event) => { event.preventDefault(); if (cropping) setCropping(false); else if (!saving) onClose(); }}
      onClick={(event) => { if (event.target === ref.current && !cropping && !saving && !showing) onClose(); }} onKeyDown={onKeyDown}>
      <div className="photo-viewer-stage">
        {cropping ? <CropEditor photo={photo} crop={crop} onCrop={setCrop} disabled={saving} />
          : <img src={photo.dataUrl} alt={strings.photoAttachedToThisItem} />}
        {photos.length > 1 && !cropping && <>
          <IconButton label={notePhotoText.previousPhoto} icon={ChevronLeft} variant="secondary" className="photo-viewer-step is-previous" onClick={() => step(-1)} disabled={saving} />
          <IconButton label={notePhotoText.nextPhoto} icon={ChevronRight} variant="secondary" className="photo-viewer-step is-next" onClick={() => step(1)} disabled={saving} />
        </>}
        <IconButton label={strings.closePhoto} icon={X} variant="secondary" className="photo-viewer-close" onClick={onClose} disabled={saving} />
      </div>
      {!showing && <div className="photo-viewer-bar">
        {cropping ? <>
          <span className="photo-viewer-note small">{notePhotoText.cropHint}</span>
          <Button size="sm" onClick={() => setCrop(FULL_CROP)} disabled={saving}>{notePhotoText.reset}</Button>
          <Button size="sm" onClick={() => setCropping(false)} disabled={saving}>{strings.cancel}</Button>
          <Button size="sm" variant="primary" busy={saving} disabled={isFullCrop(crop)} onClick={() => void save(0, crop)}>{saving ? notePhotoText.saving : notePhotoText.saveCrop}</Button>
        </> : <>
          {photos.length > 1 && <span className="photo-viewer-note small" aria-live="polite">{notePhotoText.photoCount(index + 1, photos.length)}</span>}
          <Button size="sm" icon={RotateCw} busy={saving} disabled={locked} onClick={() => void save(1, null)}>{notePhotoText.rotate}</Button>
          <Button size="sm" icon={CropIcon} disabled={locked} onClick={() => { setCrop(FULL_CROP); setCropping(true); }}>{notePhotoText.crop}</Button>
          <Button size="sm" disabled={locked || (!!photo.isCover && !photo.coverWaits)} onClick={onCover} title={photo.isCover && photo.coverWaits ? coversText.showInListsHint : undefined}>{photo.isCover ? (photo.coverWaits ? coversText.showInLists : notePhotoText.coverPhoto) : notePhotoText.setAsCover}</Button>
          <Button size="sm" variant="danger" icon={Trash2} disabled={locked} onClick={onDelete}>{strings.delete}</Button>
        </>}
      </div>}
    </dialog>
  );
}

const SHOW_IDLE_MS = 2 * 60 * 1000;

const GRIPS: CropGrip[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The crop box over the photo: drag an edge or a corner, drag inside to move; arrow keys move it, Shift+arrows resize. */
function CropEditor({ photo, crop, onCrop, disabled }: { photo: EntryPhoto; crop: Crop; onCrop: (crop: Crop) => void; disabled: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ grip: CropGrip; x: number; y: number; start: Crop } | null>(null);
  const begin = (grip: CropGrip) => (event: ReactPointerEvent) => {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    drag.current = { grip, x: event.clientX, y: event.clientY, start: crop };
  };
  const move = (event: ReactPointerEvent) => {
    const held = drag.current;
    const box = frame.current?.getBoundingClientRect();
    if (!held || !box || !box.width || !box.height) return;
    onCrop(dragCrop(held.start, held.grip, (event.clientX - held.x) / box.width, (event.clientY - held.y) / box.height));
  };
  const end = () => { drag.current = null; };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const steps: Record<string, [number, number]> = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] };
    const delta = steps[event.key];
    if (!delta || disabled) return;
    event.preventDefault();
    onCrop(dragCrop(crop, event.shiftKey ? "se" : "move", delta[0], delta[1]));
  };
  return (
    <div ref={frame} className="photo-crop" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <img src={photo.dataUrl} alt={strings.photoAttachedToThisItem} draggable={false} />
      <div className="photo-crop-box" tabIndex={0} role="group" aria-label={notePhotoText.cropBox} onPointerDown={begin("move")} onKeyDown={onKeyDown}
        style={{ left: `${crop.left * 100}%`, top: `${crop.top * 100}%`, width: `${(crop.right - crop.left) * 100}%`, height: `${(crop.bottom - crop.top) * 100}%` }}>
        {GRIPS.map((grip) => <span key={grip} className={`photo-crop-grip is-${grip}`} onPointerDown={begin(grip)} aria-hidden="true" />)}
      </div>
    </div>
  );
}
