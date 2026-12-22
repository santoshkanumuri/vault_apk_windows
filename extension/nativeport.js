/**
 * Talks to the native host over a few long-lived ports instead of starting a new host for every
 * request.
 *
 * chrome.runtime.sendNativeMessage starts a new nuvori-native-host.exe for each message. Every
 * start walks the process tree to find the browser and checks the app's signature again before it
 * can open the pipe, so each click and each list paid for a process start, and the popup's first
 * load started eight of them at once. The host answers any number of messages on one connection,
 * one at a time and in order, so a port that stays open for a short while answers the next
 * request in milliseconds.
 *
 * - Up to `maxPorts` hosts run at once, so a slow answer (the app is busy, or not running and
 *   the host waits half a second for its pipe) does not hold up the rest.
 * - A host answers in order, so answers are matched to requests first in, first out; the request
 *   ID is checked when the host sends one.
 * - A port closes itself after `idleMs` without requests, so no host stays running.
 * - A request that gets no answer within `timeoutMs` fails, and its port is closed, because the
 *   order of the answers on it can no longer be trusted.
 * - When a host stops before answering, a request that only reads is sent once more on a new
 *   port; any other request fails with the browser's own error, as sendNativeMessage would.
 * - Where the browser has no connectNative, requests go through sendNativeMessage as before.
 */
(function (root) {
  "use strict";

  /** Requests that change nothing, so sending one again after a host stopped is safe. */
  const READ_ONLY = new Set(["status", "query_credentials", "query_items", "query_sign_ins", "usual_sites"]);

  function create(runtime, hostName, options = {}) {
    const maxPorts = Math.max(1, options.maxPorts ?? 3);
    const idleMs = options.idleMs ?? 30 * 1000;
    const timeoutMs = options.timeoutMs ?? 20 * 1000;
    const timers = options.timers || { setTimeout: (...args) => setTimeout(...args), clearTimeout: (id) => clearTimeout(id) };
    const ports = [];

    function errorOf(entry) {
      const detail = entry.port?.error?.message || runtime.lastError?.message || "Native host has exited.";
      return new Error(detail);
    }

    function close(entry, error) {
      const index = ports.indexOf(entry);
      if (index >= 0) ports.splice(index, 1);
      timers.clearTimeout(entry.idle);
      const pending = entry.pending.splice(0);
      try { entry.port.disconnect(); } catch { /* already closed */ }
      for (const request of pending) {
        timers.clearTimeout(request.timer);
        // A read is safe to ask again when the host stopped; anything else could have been done.
        if (!request.retried && error.retryable && READ_ONLY.has(request.message.action)) {
          request.retried = true;
          dispatch(request);
        } else {
          request.reject(error.error);
        }
      }
    }

    function openPort() {
      const entry = { port: runtime.connectNative(hostName), pending: [], idle: null, answered: false };
      entry.port.onMessage.addListener((response) => {
        entry.answered = true;
        const request = entry.pending.shift();
        if (!request) return;
        timers.clearTimeout(request.timer);
        const id = response && typeof response.requestId === "string" ? response.requestId : "";
        if (id && id !== request.message.requestId) {
          // Out of step: this port's answers can't be matched any more.
          request.reject(new Error("Native host answered another request."));
          close(entry, { error: new Error("Native host answered another request."), retryable: true });
          return;
        }
        request.resolve(response);
        idleLater(entry);
      });
      entry.port.onDisconnect.addListener(() => {
        const error = errorOf(entry);
        // A host that never answered couldn't start (missing, forbidden): asking again won't help.
        close(entry, { error, retryable: entry.answered });
      });
      ports.push(entry);
      return entry;
    }

    function idleLater(entry) {
      timers.clearTimeout(entry.idle);
      entry.idle = null;
      if (entry.pending.length) return;
      entry.idle = timers.setTimeout(() => {
        if (!entry.pending.length) close(entry, { error: new Error("idle"), retryable: false });
      }, idleMs);
    }

    function pick() {
      const free = ports.find((entry) => entry.pending.length === 0);
      if (free) return free;
      if (ports.length < maxPorts) return openPort();
      return ports.reduce((best, entry) => (entry.pending.length < best.pending.length ? entry : best));
    }

    function dispatch(request) {
      let entry;
      try {
        entry = pick();
      } catch (error) {
        request.reject(error);
        return;
      }
      timers.clearTimeout(entry.idle);
      entry.idle = null;
      entry.pending.push(request);
      request.timer = timers.setTimeout(() => {
        close(entry, { error: new Error("Native host did not answer in time."), retryable: false });
      }, timeoutMs);
      try {
        entry.port.postMessage(request.message);
      } catch (error) {
        close(entry, { error, retryable: false });
      }
    }

    function send(message) {
      if (typeof runtime.connectNative !== "function") return runtime.sendNativeMessage(hostName, message);
      return new Promise((resolve, reject) => dispatch({ message, resolve, reject, retried: false, timer: null }));
    }

    /** Close every port now, failing what is still waiting. */
    function closeAll() {
      for (const entry of [...ports]) close(entry, { error: new Error("closed"), retryable: false });
    }

    return { send, closeAll, get openPorts() { return ports.length; } };
  }

  root.NuvoriNativePort = { create, READ_ONLY };
})(typeof globalThis !== "undefined" ? globalThis : self);
