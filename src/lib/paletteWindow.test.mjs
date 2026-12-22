// Run with `npm test`. Node strips the TypeScript types of paletteWindow.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { itemsForWindow, windowName, WINDOW_LOGINS } from "./paletteWindow.ts";

const login = (title, url = "", extra = {}) => ({ id: title, type: "PASSWORD", title, tertiaryValue: url, ...extra });
const code = (title, id = `code:${title}`) => ({ id, type: "AUTHENTICATOR", title });

test("a desktop app's logins come first, best match first", () => {
  const entries = [login("GitHub", "https://github.com"), login("Steam", "https://store.steampowered.com"), login("Netflix", "https://netflix.com")];
  const items = itemsForWindow(entries, { title: "Steam Sign In", app: "steam.exe" });
  assert.deepEqual(items.map((item) => item.id), ["Steam"]);
});

test("a login's linked code joins it, and a code whose name fits the window", () => {
  const entries = [login("Discord", "https://discord.com", { linkedAuthenticatorId: "c1" }), code("Discord", "c1"), code("Steam"), code("GitHub")];
  assert.deepEqual(itemsForWindow(entries, { title: "Discord", app: "Discord.exe" }).map((item) => item.id), ["Discord", "c1"]);
  assert.deepEqual(itemsForWindow(entries, { title: "Steam Guard", app: "steam.exe" }).map((item) => item.id), ["code:Steam"]);
});

test("nothing fits, nothing shows", () => {
  const entries = [login("GitHub", "https://github.com"), code("GitHub")];
  assert.deepEqual(itemsForWindow(entries, { title: "Untitled - Notepad", app: "notepad.exe" }), []);
  assert.deepEqual(itemsForWindow([], { title: "Steam", app: "steam.exe" }), []);
});

test("at most three logins", () => {
  const entries = ["Steam main", "Steam alt", "Steam family", "Steam old"].map((title) => login(title, "https://store.steampowered.com"));
  assert.equal(itemsForWindow(entries, { title: "Steam", app: "steam.exe" }).length, WINDOW_LOGINS);
});

test("a browser tab matches by the page, not the browser", () => {
  const entries = [login("GitHub", "https://github.com"), login("Chrome Web Store", "https://chromewebstore.google.com")];
  const items = itemsForWindow(entries, { title: "Sign in to GitHub · GitHub - Google Chrome", app: "chrome.exe" });
  assert.deepEqual(items.map((item) => item.id), ["GitHub"]);
});

test("the heading names the app, or for a browser the best login", () => {
  assert.equal(windowName({ title: "Steam", app: "steam.exe" }, undefined), "Steam");
  assert.equal(windowName({ title: "Discord", app: "Discord.exe" }, undefined), "Discord");
  assert.equal(windowName({ title: "Sign in · GitHub - Brave", app: "brave.exe" }, { title: "GitHub" }), "GitHub");
  assert.equal(windowName({ title: "New tab - Brave", app: "brave.exe" }, undefined), "");
  // File names that don't read as a name take the best item's.
  assert.equal(windowName({ title: "Chat | Microsoft Teams", app: "ms-teams.exe" }, { title: "Microsoft Teams" }), "Microsoft Teams");
  assert.equal(windowName({ title: "Document1 - Word", app: "WINWORD.EXE" }, { title: "Microsoft 365" }), "Microsoft 365");
  assert.equal(windowName({ title: "OneDrive", app: "OneDrive.exe" }, { title: "Microsoft" }), "OneDrive");
});
