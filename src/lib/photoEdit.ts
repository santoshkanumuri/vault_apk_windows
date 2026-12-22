// Photos on the PC: which pasted or dropped files are images we keep, and the crop box shared with
// Android (`security/PhotoCrop.kt`: a box in 0..1 of the picture, turned into whole pixels the same way).

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTOS = 20;

export const isPhotoType = (type: string): type is PhotoType => (PHOTO_TYPES as readonly string[]).includes(type);

/** The first image file in pasted or dropped data, or null. Anything that isn't one of the four types is left alone. */
export function firstImage<T extends { type: string }>(files: ArrayLike<T> | null | undefined): T | null {
  if (!files) return null;
  for (let index = 0; index < files.length; index++) if (isPhotoType(files[index].type)) return files[index];
  return null;
}

/** True when the data holds a file of any kind (so a drop is about files, not text). */
export const hasFiles = (types: ArrayLike<string> | null | undefined) => !!types && Array.from(types).includes("Files");

export type Crop = { left: number; top: number; right: number; bottom: number };
export const FULL_CROP: Crop = { left: 0, top: 0, right: 1, bottom: 1 };
/** The smallest box side, as a share of the picture. */
export const MIN_CROP = 0.05;

export const isFullCrop = (crop: Crop) => crop.left <= 0 && crop.top <= 0 && crop.right >= 1 && crop.bottom >= 1;

/** Whole pixels for a crop box, exactly as Android's `PhotoCrop.pixels`: [x, y, width, height]. */
export function cropPixels(crop: Crop, width: number, height: number): [number, number, number, number] {
  if (width <= 0 || height <= 0) throw new Error("Empty image");
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  const x = clamp(Math.floor(crop.left * width), 0, width - 1);
  const y = clamp(Math.floor(crop.top * height), 0, height - 1);
  const endX = clamp(Math.ceil(crop.right * width), x + 1, width);
  const endY = clamp(Math.ceil(crop.bottom * height), y + 1, height);
  return [x, y, endX - x, endY - y];
}

/** Which part of the box a drag holds: an edge, a corner, or the inside (moves it). */
export type CropGrip = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw" | "move";

/** The box after dragging [grip] by (dx, dy), in shares of the picture. It stays inside and never smaller than [MIN_CROP]. */
export function dragCrop(crop: Crop, grip: CropGrip, dx: number, dy: number): Crop {
  if (grip === "move") {
    const width = crop.right - crop.left;
    const height = crop.bottom - crop.top;
    const left = Math.min(1 - width, Math.max(0, crop.left + dx));
    const top = Math.min(1 - height, Math.max(0, crop.top + dy));
    return { left, top, right: Math.min(1, left + width), bottom: Math.min(1, top + height) };
  }
  let { left, top, right, bottom } = crop;
  if (grip.includes("w")) left = Math.min(right - MIN_CROP, Math.max(0, left + dx));
  if (grip.includes("e")) right = Math.max(left + MIN_CROP, Math.min(1, right + dx));
  if (grip.includes("n")) top = Math.min(bottom - MIN_CROP, Math.max(0, top + dy));
  if (grip.includes("s")) bottom = Math.max(top + MIN_CROP, Math.min(1, bottom + dy));
  return { left, top, right, bottom };
}

/** The size of a picture after turning it a quarter turn [turns] times. */
export const turnedSize = (width: number, height: number, turns: number) =>
  ((turns % 4) + 4) % 2 === 1 ? { width: height, height: width } : { width, height };

/**
 * The type a rotated or cropped picture is saved as. Android saves edits losslessly (PNG); a JPEG or
 * WebP photo keeps its type here so a large photo stays under the 10 MB limit, and a GIF becomes PNG.
 */
export const editedType = (type: string): "image/png" | "image/jpeg" | "image/webp" =>
  type === "image/jpeg" ? "image/jpeg" : type === "image/webp" ? "image/webp" : "image/png";

/** Splits a data URL into its type and base64 data, or null when it isn't a base64 image. */
export function splitDataUrl(url: string): { type: string; data: string } | null {
  const match = /^data:([a-z/+.-]+);base64,(.*)$/i.exec(url);
  return match ? { type: match[1].toLowerCase(), data: match[2] } : null;
}
