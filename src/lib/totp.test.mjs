// Run with `npm test`. Node strips the TypeScript types of totp.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { codeToCopy, copiesNextCode, totpAt } from "./totp.ts";

// RFC 6238 appendix B's SHA-1 key, "12345678901234567890".
const entry = (draft = {}) => ({ secondaryValue: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30, ...draft });
const valueAt = async (item, millis) => (await totpAt(item, millis)).value;

test("a copy takes the next code only with less than 1.5 seconds left, whatever the period", async () => {
  for (const totpPeriod of [15, 30, 60, 90, 300]) {
    const item = entry({ totpPeriod });
    const change = Math.ceil(1_111_111_200 / totpPeriod) * totpPeriod * 1000;
    const [current, next] = [await valueAt(item, change - 1), await valueAt(item, change)];
    assert.notEqual(current, next);
    for (const [left, expected] of [
      [totpPeriod * 1000, { value: current, next: false }],
      [5000, { value: current, next: false }],
      [1501, { value: current, next: false }],
      [1500, { value: current, next: false }],
      [1499, { value: next, next: true }],
      [1000, { value: next, next: true }],
      [1, { value: next, next: true }],
      [0, { value: next, next: false }], // The next code is now the current one.
    ]) assert.deepEqual(await codeToCopy(item, change - left), expected, `${totpPeriod} s period, ${left} ms left`);
  }
});

test("a copy keeps the item's own digits and algorithm", async () => {
  assert.deepEqual(await codeToCopy(entry({ totpDigits: 8 }), 29_000), { value: "94287082", next: true });
  assert.deepEqual(await codeToCopy(entry({ totpDigits: 8 }), 59_000), { value: await valueAt(entry({ totpDigits: 8 }), 60_000), next: true });
  const sha256 = entry({ secondaryValue: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA", totpAlgorithm: "SHA256", totpDigits: 8 });
  assert.deepEqual(await codeToCopy(sha256, 28_501), { value: "46119246", next: true });
  assert.deepEqual(await codeToCopy(sha256, 57_000), { value: "46119246", next: false });
});

test("the clock is read once, so a copy at the change can't mix two moments", async () => {
  const real = Date.now;
  let reads = 0;
  // Each reading is a second later: a second reading would land in the next period.
  Date.now = () => 58_600 + 1000 * reads++;
  try { assert.deepEqual(await codeToCopy(entry({ totpDigits: 8 })), { value: await valueAt(entry({ totpDigits: 8 }), 60_000), next: true }); }
  finally { Date.now = real; }
  assert.equal(reads, 1);
});

test("an unset period counts as 30 seconds, and a bad setup key copies nothing", async () => {
  assert.equal(copiesNextCode(0, 28_500), false);
  assert.equal(copiesNextCode(0, 28_501), true);
  assert.equal(await codeToCopy(entry({ secondaryValue: "not base32!" }), 29_000), null);
});
