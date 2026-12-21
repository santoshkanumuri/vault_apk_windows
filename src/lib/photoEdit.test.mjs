// Run with `npm test`. Pasted and dropped images, and the crop box shared with Android (PhotoCrop.kt).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cropPixels, dragCrop, editedType, firstImage, FULL_CROP, hasFiles, isFullCrop, MIN_CROP, splitDataUrl, turnedSize } from "./photoEdit.ts";

test("only JPEG, PNG, WebP and GIF files are taken from a paste or a drop", () => {
  assert.equal(firstImage([{ type: "text/plain" }, { type: "image/svg+xml" }]), null);
  assert.deepEqual(firstImage([{ type: "application/pdf" }, { type: "image/png", name: "shot" }]), { type: "image/png", name: "shot" });
  assert.equal(firstImage(null), null);
  assert.equal(hasFiles(["text/plain", "Files"]), true);
  assert.equal(hasFiles(["text/plain"]), false);
});

test("crop pixels match Android's PhotoCrop.pixels", () => {
  assert.deepEqual(cropPixels(FULL_CROP, 4000, 3000), [0, 0, 4000, 3000]);
  assert.deepEqual(cropPixels({ left: 0.1, top: 0.25, right: 0.55, bottom: 0.5 }, 1001, 333), [100, 83, 451, 84]);
  // Never empty, never outside the picture.
  assert.deepEqual(cropPixels({ left: 0.9999, top: 0.9999, right: 1, bottom: 1 }, 10, 10), [9, 9, 1, 1]);
  assert.throws(() => cropPixels(FULL_CROP, 0, 10));
});

test("dragging keeps the box inside the picture and no smaller than the minimum", () => {
  const box = { left: 0.2, top: 0.2, right: 0.6, bottom: 0.6 };
  const moved = dragCrop(box, "move", 0.9, -0.9);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(moved.left, 0.6); near(moved.top, 0); near(moved.right, 1); near(moved.bottom, 0.4);
  assert.ok(moved.right <= 1 && moved.left >= 0);
  const squeezed = dragCrop(box, "w", 0.9, 0);
  assert.ok(Math.abs(squeezed.right - squeezed.left - MIN_CROP) < 1e-9);
  assert.deepEqual(dragCrop(box, "se", 1, 1), { left: 0.2, top: 0.2, right: 1, bottom: 1 });
  assert.deepEqual(dragCrop(box, "nw", -1, -1), { left: 0, top: 0, right: 0.6, bottom: 0.6 });
  assert.equal(isFullCrop(FULL_CROP), true);
  assert.equal(isFullCrop(box), false);
});

test("a quarter turn swaps the sides; edits keep JPEG and WebP and save the rest as PNG", () => {
  assert.deepEqual(turnedSize(400, 300, 1), { width: 300, height: 400 });
  assert.deepEqual(turnedSize(400, 300, 2), { width: 400, height: 300 });
  assert.deepEqual(turnedSize(400, 300, -1), { width: 300, height: 400 });
  assert.equal(editedType("image/jpeg"), "image/jpeg");
  assert.equal(editedType("image/webp"), "image/webp");
  assert.equal(editedType("image/gif"), "image/png");
  assert.equal(editedType("image/png"), "image/png");
});

test("data URLs split into type and base64 data", () => {
  assert.deepEqual(splitDataUrl("data:image/png;base64,iVBORw0KGgo="), { type: "image/png", data: "iVBORw0KGgo=" });
  assert.equal(splitDataUrl("https://example.com/a.png"), null);
  assert.equal(splitDataUrl("data:image/png,raw"), null);
});
