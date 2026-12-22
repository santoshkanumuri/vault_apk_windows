// Run with `npm test`. The same vectors as Android `ItemDevicesTest` (fixtures/item-devices-v1.json, byte-identical there).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { changedWhen, devicesClause, itemDevices, itemDevicesLine } from "./itemDevices.ts";

const vectors = JSON.parse(readFileSync(new URL("../../src-tauri/fixtures/item-devices-v1.json", import.meta.url), "utf8"));

test("every vector case reads as the shared rule says", () => {
  assert.ok(vectors.cases.length >= 15);
  for (const vector of vectors.cases) {
    const { name, expect, ...facts } = vector;
    const result = itemDevices(facts);
    if (expect === null) { assert.equal(result, null, name); continue; }
    assert.ok(result, name);
    assert.equal(result.changedHere, expect.changedHere, name);
    assert.equal(result.changedBy, expect.changedBy, name);
    assert.equal(result.at, expect.at, name);
    assert.deepEqual(result.has, expect.has, name);
    assert.deepEqual(result.missing, expect.missing, name);
    assert.deepEqual(result.notChecked, expect.notChecked, name);
    assert.equal(result.all, expect.all, name);
    assert.equal(result.waiting, expect.waiting, name);
    assert.equal(devicesClause(result), expect.devices, name);
  }
});

test("a device that never reported is never counted as having it", () => {
  const result = itemDevices({ localId: "pc", members: [{ deviceId: "pc", name: "This PC", active: true }, { deviceId: "phone", name: "Pixel 8", active: true }],
    state: { pc: 1 }, changes: [{ deviceId: "pc", sequence: 5, delete: false, version: { pc: 1 }, at: 0 }], applied: {} });
  assert.equal(result.devices[0].has, "notChecked");
  assert.equal(result.all, false);
  assert.equal(devicesClause(result), "not checked yet on Pixel 8");
});

test("the whole line reads as one sentence", () => {
  const now = 1_790_000_000_000;
  const base = { changedHere: true, changedBy: null, at: now - 4 * 60_000, devices: [{ deviceId: "l", name: "Laptop", has: "notYet" }],
    has: [], missing: ["Laptop"], notChecked: [], all: false, waiting: true };
  assert.equal(itemDevicesLine(base, now), "Changed here 4 min ago · Laptop hasn't got it yet");
  assert.equal(itemDevicesLine({ ...base, changedHere: false, changedBy: "Laptop", devices: [], missing: [], all: true, waiting: false, at: now - 30_000 }, now),
    "Changed on Laptop just now · on all your devices");
  assert.equal(itemDevicesLine({ ...base, changedHere: false, changedBy: null, at: now - 3 * 3_600_000 }, now),
    "Changed on another device 3 h ago · Laptop hasn't got it yet");
  assert.match(changedWhen(now - 3 * 86_400_000, now), /^on /);
});
