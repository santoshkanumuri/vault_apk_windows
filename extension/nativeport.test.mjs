import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("./nativeport.js", import.meta.url), "utf8");

function load() {
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return context.NuvoriNativePort;
}

/** Hand-driven timers: `run()` fires every timer that is due by `now`. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map();
  return {
    setTimeout(callback, ms) { const id = next++; due.set(id, { at: now + ms, callback }); return id; },
    clearTimeout(id) { due.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...due]) if (timer.at <= now && due.has(id)) { due.delete(id); timer.callback(); }
    },
  };
}

/**
 * A browser runtime whose native hosts answer in order, like nuvori-native-host: each port is one
 * host process. `answer(port, message)` decides the reply; returning undefined leaves it unanswered.
 */
function fakeRuntime({ answer = (_port, message) => ({ requestId: message.requestId, status: "ok", action: message.action }), connect } = {}) {
  const runtime = { started: 0, sent: [], ports: [], lastError: undefined };
  runtime.connectNative = (name) => {
    assert.equal(name, "com.nuvori.desktop");
    runtime.started++;
    const listeners = { message: [], disconnect: [] };
    const port = {
      open: true,
      error: null,
      onMessage: { addListener: (callback) => listeners.message.push(callback) },
      onDisconnect: { addListener: (callback) => listeners.disconnect.push(callback) },
      postMessage(message) {
        if (!port.open) throw new Error("Attempting to use a disconnected port object");
        runtime.sent.push({ port, message });
        const reply = answer(port, message);
        if (reply !== undefined) queueMicrotask(() => port.open && listeners.message.forEach((callback) => callback(reply)));
      },
      disconnect() { port.open = false; },
      // The host stopped by itself: the browser reports it once.
      exit(message) {
        if (!port.open) return;
        port.open = false;
        port.error = message ? { message } : null;
        listeners.disconnect.forEach((callback) => callback(port));
      },
    };
    runtime.ports.push(port);
    connect?.(port);
    return port;
  };
  return runtime;
}

const request = (action, id = action) => ({ version: 2, requestId: id, action, origin: "https://example.com" });

test("requests reuse one running host instead of starting one each", async () => {
  const runtime = fakeRuntime();
  const client = load().create(runtime, "com.nuvori.desktop", { timers: fakeTimers() });
  for (let index = 0; index < 5; index++) {
    const response = await client.send(request("query_credentials", `r${index}`));
    assert.equal(response.requestId, `r${index}`);
  }
  assert.equal(runtime.started, 1);
});

test("requests sent at once spread over at most three hosts and each gets its own answer", async () => {
  const runtime = fakeRuntime();
  const client = load().create(runtime, "com.nuvori.desktop", { timers: fakeTimers() });
  const actions = ["status", "query_credentials", "query_items", "query_sign_ins", "status", "query_items", "query_credentials", "status"];
  const answers = await Promise.all(actions.map((action, index) => client.send(request(action, `id${index}`))));
  assert.deepEqual(answers.map((response) => response.requestId), actions.map((_action, index) => `id${index}`));
  assert.equal(runtime.started, 3);
});

test("an idle host is closed, and the next request starts a new one", async () => {
  const timers = fakeTimers();
  const runtime = fakeRuntime();
  const client = load().create(runtime, "com.nuvori.desktop", { timers, idleMs: 1000 });
  await client.send(request("status"));
  assert.equal(client.openPorts, 1);
  timers.advance(999);
  assert.equal(runtime.ports[0].open, true);
  timers.advance(1);
  assert.equal(runtime.ports[0].open, false);
  assert.equal(client.openPorts, 0);
  await client.send(request("status", "again"));
  assert.equal(runtime.started, 2);
});

test("a host that can't start fails the request with the browser's own error, without asking again", async () => {
  const runtime = fakeRuntime({ answer: () => undefined, connect: (port) => queueMicrotask(() => port.exit("Specified native messaging host not found.")) });
  const client = load().create(runtime, "com.nuvori.desktop", { timers: fakeTimers() });
  await assert.rejects(client.send(request("query_credentials")), /Specified native messaging host not found/);
  assert.equal(runtime.started, 1);
});

test("a read is asked once more when its host stops; a change is not", async () => {
  let first = true;
  const runtime = fakeRuntime({
    answer(port, message) {
      if (message.requestId === "warm") return { requestId: "warm", status: "ok" };
      if (first) { first = false; queueMicrotask(() => port.exit()); return undefined; }
      return { requestId: message.requestId, status: "ok" };
    },
  });
  const client = load().create(runtime, "com.nuvori.desktop", { timers: fakeTimers() });
  await client.send(request("status", "warm"));
  assert.equal((await client.send(request("query_items", "read"))).status, "ok");
  assert.equal(runtime.sent.filter((entry) => entry.message.requestId === "read").length, 2);

  first = true;
  await client.send(request("status", "warm"));
  await assert.rejects(client.send(request("commit_login", "change")), /Native host has exited/);
  assert.equal(runtime.sent.filter((entry) => entry.message.requestId === "change").length, 1);
});

test("a request with no answer fails after the timeout and its host is closed", async () => {
  const timers = fakeTimers();
  const runtime = fakeRuntime({ answer: () => undefined });
  const client = load().create(runtime, "com.nuvori.desktop", { timers, timeoutMs: 5000 });
  const pending = client.send(request("query_credentials"));
  timers.advance(5000);
  await assert.rejects(pending, /did not answer in time/);
  assert.equal(runtime.ports[0].open, false);
});

test("an answer for another request is never handed to this one", async () => {
  const runtime = fakeRuntime({ answer: () => ({ requestId: "someone-else", status: "ok" }) });
  const client = load().create(runtime, "com.nuvori.desktop", { timers: fakeTimers() });
  await assert.rejects(client.send(request("query_credentials", "mine")), /another request/);
});

test("an older host's answer without a request ID still reaches its request", async () => {
  const runtime = fakeRuntime({ answer: () => ({ status: "invalid_request", requestId: "", message: "Malformed JSON request." }) });
  const client = load().create(runtime, "com.nuvori.desktop", { timers: fakeTimers() });
  assert.equal((await client.send(request("copy_secret"))).message, "Malformed JSON request.");
});

test("without connectNative, requests go to sendNativeMessage as before", async () => {
  const sent = [];
  const runtime = { sendNativeMessage: async (name, message) => { sent.push([name, message.action]); return { status: "ok" }; } };
  const client = load().create(runtime, "com.nuvori.desktop");
  assert.equal((await client.send(request("status"))).status, "ok");
  assert.deepEqual(sent, [["com.nuvori.desktop", "status"]]);
});

test("the background and the popup send through the shared port, and the Firefox build loads it", () => {
  const background = readFileSync(new URL("./background.js", import.meta.url), "utf8");
  const popup = readFileSync(new URL("./popup.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("./popup.html", import.meta.url), "utf8");
  assert.match(background, /importScripts\("nativeport\.js"\)/);
  assert.equal((background.match(/sendNativeMessage\(/g) || []).length, 1, "only the fallback calls sendNativeMessage");
  assert.equal((popup.match(/sendNativeMessage\(/g) || []).length, 1, "only the fallback calls sendNativeMessage");
  assert.ok(html.indexOf("nativeport.js") >= 0 && html.indexOf("nativeport.js") < html.indexOf("popup.js"));
});
