import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("./connect.js", import.meta.url), "utf8"), context);
const C = context.NuvoriConnect;

test("states: connected and locked win on any platform, then the platform, then why it failed", () => {
  const cases = [
    [{ os: "win", status: "ok" }, "ready"],
    [{ os: "mac", status: "ok" }, "ready"],
    [{ os: "win", status: "locked" }, "locked"],
    [{ os: "", status: "locked" }, "locked"],
    [{ os: "mac", status: "host_missing", hostError: "missing" }, "other_os"],
    [{ os: "linux" }, "other_os"],
    [{ os: "cros", status: "" }, "other_os"],
    [{ os: "win" }, "checking"],
    [{ os: "win", status: "checking" }, "checking"],
    [{ os: "win", status: "desktop_unavailable" }, "not_running"],
    [{ os: "win", status: "host_missing", hostError: "missing" }, "missing"],
    [{ os: "win", status: "host_missing" }, "missing"],
    [{ os: "win", status: "host_missing", hostError: "forbidden" }, "outdated"],
    [{ os: "win", status: "offline", hostError: "failed" }, "not_answering"],
    [{ os: "win", status: "error" }, "not_answering"],
    // Platform not known yet (getPlatformInfo missing or failed): go by the status alone.
    [{ os: "", status: "host_missing" }, "missing"],
    [{}, "checking"],
  ];
  for (const [input, expected] of cases) assert.equal(C.connectState(input), expected, JSON.stringify(input));
  assert.equal(C.connectState(), "checking");
});

test("every state has words, and none points at the developer script or a native host", () => {
  for (const state of C.STATES) {
    const view = C.view(state);
    assert.ok(view.title && view.chipText && view.chip, state);
    const words = [view.title, view.lead, view.note, view.short, ...view.steps].join(" ");
    assert.doesNotMatch(words, /register-native-host|\.ps1|ExtensionId|native host|!/, state);
    // The popup's notice uses `short`; a state shown there must have one.
    if (["not_running", "missing", "outdated", "not_answering", "other_os"].includes(state)) assert.ok(view.short, `${state} has a short form`);
  }
  assert.equal(C.view("nonsense"), C.view("checking"));
});

test("the Store link is offered only where installing or updating Nuvori helps", () => {
  const store = C.STATES.filter((state) => C.view(state).store);
  assert.deepEqual(Array.from(store), ["missing", "outdated", "not_answering"]);
  assert.equal(C.view("other_os").store, false, "no Windows Store link on a Mac");
  assert.equal(C.view("other_os").recheck, false);
  assert.equal(C.view("not_running").start, "Start Nuvori");
  assert.equal(C.view("locked").start, "Unlock Nuvori");
  assert.match(C.view("other_os").lead, /no Nuvori app for this computer/);
});

test("short titles: the popup says Windows only for now", () => {
  assert.equal(C.shortTitle("other_os"), "Windows only for now");
  assert.equal(C.shortTitle("missing"), "Get Nuvori for Windows");
});
