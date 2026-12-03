// Run with `npm test`. Node strips the TypeScript types of walletStack.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BAND_MIN, CARD_RATIO, DEPTH_MIN, SPREAD_MS, STACK_MAX_WIDTH, STAGGER_MAX,
  bandFor, bandHeight, cardHeight, depthScale, flipFrom, isStack, isStill, stackHeight, stackLayout, stackTop, stackWidth, staggerDelay, staggerStep,
} from "./walletStack.ts";

test("only a group of two or more cards stacks", () => {
  assert.equal(isStack(0), false);
  assert.equal(isStack(1), false);
  assert.equal(isStack(2), true);
  assert.equal(isStack(12), true);
});

test("a stack is the gallery's width up to 400 px, and a face keeps the card's proportions", () => {
  assert.equal(STACK_MAX_WIDTH, 400);
  assert.equal(stackWidth(1200), 400);
  assert.equal(stackWidth(400), 400);
  assert.equal(stackWidth(312), 312);
  assert.equal(stackWidth(-5), 0);
  assert.equal(CARD_RATIO, 1.586);
  assert.ok(Math.abs(cardHeight(400) - 252.21) < 0.01);
  assert.equal(cardHeight(0), 0);
});

test("a band is max(56 px, a quarter of the card), in whole pixels", () => {
  // 400 px wide: the card is 252.2 px tall, a quarter is 63.05, so 64.
  assert.equal(bandHeight(cardHeight(400)), 64);
  assert.equal(bandFor(1200), 64);
  // Narrow galleries keep the 56 px minimum (a 44 px target with room to spare).
  assert.equal(bandFor(300), BAND_MIN);
  assert.equal(bandFor(200), 56);
  // The quarter takes over once the card is taller than 224 px.
  assert.equal(bandHeight(224), 56);
  assert.equal(bandHeight(240), 60);
});

test("a band grows so the title line fits, as at 200% text", () => {
  assert.equal(bandHeight(cardHeight(400), 50), 64);
  // Title line 70 px (padding and the line) plus 8 px of room.
  assert.equal(bandHeight(cardHeight(400), 70), 78);
  assert.equal(bandFor(300, 61.2), 70);
  // Never taller than the card itself.
  assert.equal(bandHeight(40), 40);
  assert.equal(bandHeight(100, 200), 100);
});

test("each card sits one band below the one behind it; the last card is whole", () => {
  assert.equal(stackTop(0, 64), 0);
  assert.equal(stackTop(3, 64), 192);
  assert.equal(stackHeight(0, 64, 300), 0);
  assert.equal(stackHeight(1, 64, 300), 300);
  assert.equal(stackHeight(4, 64, 300), 3 * 64 + 300);
  assert.deepEqual(stackLayout(3, 60), [{ top: 0, scale: 0.976, z: 0 }, { top: 60, scale: 0.988, z: 1 }, { top: 120, scale: 1, z: 2 }]);
  assert.deepEqual(stackLayout(0, 60), []);
});

test("cards behind narrow 1.2% per card in front, never below 95%", () => {
  assert.equal(depthScale(4, 5), 1);
  assert.equal(depthScale(3, 5), 0.988);
  assert.equal(depthScale(0, 5), 0.952);
  assert.equal(depthScale(0, 6), DEPTH_MIN);
  assert.equal(depthScale(0, 30), 0.95);
  assert.equal(depthScale(0, 1), 1);
  // Later cards are never smaller than earlier ones.
  const scales = stackLayout(9, 56).map((card) => card.scale);
  assert.deepEqual([...scales].sort((a, b) => a - b), scales);
});

test("cards deal out 24 ms apart from the top, and gather back from the front", () => {
  assert.equal(staggerStep(1), 0);
  assert.equal(staggerStep(2), 24);
  assert.deepEqual([0, 1, 2, 3].map((index) => staggerDelay(index, 4, true)), [0, 24, 48, 72]);
  assert.deepEqual([0, 1, 2, 3].map((index) => staggerDelay(index, 4, false)), [72, 48, 24, 0]);
  assert.equal(staggerDelay(0, 1, true), 0);
  assert.equal(staggerDelay(0, 1, false), 0);
});

test("a long stack deals faster, so the whole deal stays within 160 ms", () => {
  assert.equal(staggerStep(7), 24);
  assert.ok(Math.abs(staggerStep(8) - 160 / 7) < 1e-9);
  assert.equal(staggerDelay(7, 8, true), STAGGER_MAX);
  assert.equal(staggerDelay(0, 8, false), STAGGER_MAX);
  assert.equal(staggerDelay(19, 20, true), 160);
  assert.equal(staggerDelay(10, 20, true), 84);
  for (const count of [2, 5, 9, 40]) {
    const delays = Array.from({ length: count }, (_, index) => staggerDelay(index, count, true));
    assert.ok(Math.max(...delays) <= STAGGER_MAX);
    assert.deepEqual([...delays].sort((a, b) => a - b), delays);
  }
  // An index out of range is held to the stack.
  assert.equal(staggerDelay(12, 4, true), 72);
  assert.equal(staggerDelay(-1, 4, true), 0);
  assert.ok(SPREAD_MS >= 380 && SPREAD_MS <= 440);
});

test("FLIP puts a card back where it was drawn, about its top centre", () => {
  // A card behind in a stack (400 px laid out, scaled 0.976, so drawn 390.4 wide at x 4.8) glides to
  // the second grid column, 286 px wide at x 306, 320 px further down.
  const first = { left: 4.8, top: 64, width: 390.4 };
  const last = { left: 306, top: 384, width: 286 };
  const from = flipFrom(first, last, 286);
  assert.ok(Math.abs(from.x - (200 - 449)) < 1e-9);
  assert.equal(from.y, -320);
  assert.ok(Math.abs(from.scale - 390.4 / 286) < 1e-9);
  assert.equal(isStill(from, 1), false);
  // Gathering back: the drawn box at the end is scaled, the laid-out width is not.
  const back = flipFrom(last, { left: 4.8, top: 64, width: 390.4 }, 400);
  assert.ok(Math.abs(back.scale - 286 / 400) < 1e-9);
  assert.equal(back.y, 320);
});

test("a card that doesn't move doesn't animate", () => {
  const box = { left: 10, top: 20, width: 300 };
  const from = flipFrom(box, box, 300);
  assert.deepEqual(from, { x: 0, y: 0, scale: 1 });
  assert.equal(isStill(from, 1), true);
  assert.equal(isStill({ x: 0.2, y: -0.3, scale: 1.001 }, 1), true);
  assert.equal(isStill({ x: 0, y: 0, scale: 0.976 }, 1), false);
  assert.equal(flipFrom(box, box, 0).scale, 1);
});
