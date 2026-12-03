// Run with `npm test`. Guards the setup EXE's uninstaller (src-tauri/nsis): its "delete data" box
// must never delete %APPDATA%\com.nuvori.desktop, the vault folder that the Store build also opens.
// The NSIS script itself is compiled only by `tauri build` on Windows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const tauriDir = new URL("../../src-tauri/", import.meta.url);
const config = JSON.parse(readFileSync(new URL("tauri.conf.json", tauriDir), "utf8"));
const nsis = config.bundle.windows.nsis;
const hooks = readFileSync(new URL(nsis.installerHooks, tauriDir), "utf8");
const english = readFileSync(new URL(nsis.customLanguageFiles.English, tauriDir), "utf8");

/** The script's commands without comments, one per line. */
function commands(script) {
  return script.split("\n").map((line) => line.replace(/^\s*;.*$/, "").trim()).filter(Boolean);
}

/** The commands between `!macro name` and its `!macroend`. */
function macro(script, name) {
  const lines = commands(script);
  const start = lines.indexOf(`!macro ${name}`);
  assert.ok(start >= 0, `${name} is defined`);
  return lines.slice(start + 1, lines.indexOf("!macroend", start));
}

test("the setup EXE uses Nuvori's uninstaller hooks and text", () => {
  assert.equal(config.identifier, "com.nuvori.desktop", "the vault folder is named after the identifier");
  assert.ok(existsSync(new URL(nsis.installerHooks, tauriDir)));
  assert.ok(existsSync(new URL(nsis.customLanguageFiles.English, tauriDir)));
});

test("the uninstaller takes over Tauri's delete-app-data box before Tauri reads it", () => {
  const pre = macro(hooks, "NSIS_HOOK_PREUNINSTALL");
  assert.deepEqual(pre, [
    "StrCpy $NuvoriDeleteCache $DeleteAppDataCheckboxState",
    "StrCpy $DeleteAppDataCheckboxState 0",
  ]);
});

test("the box deletes only the WebView2 folder and the diagnostics log, never the vault folder", () => {
  const post = macro(hooks, "NSIS_HOOK_POSTUNINSTALL");
  assert.ok(post.includes("${If} $NuvoriDeleteCache = 1"));
  assert.ok(post.includes("${AndIf} $UpdateMode <> 1"), "an update deletes nothing");
  const deletions = commands(hooks).filter((line) => /^(RmDir|RMDir|Delete)\b/i.test(line));
  assert.deepEqual(deletions, [
    'RmDir /r "$LOCALAPPDATA\\${BUNDLEID}"',
    'Delete "$APPDATA\\${BUNDLEID}\\diagnostics.log"',
  ]);
});

test("the custom English text keeps every message Tauri's installer uses", () => {
  assert.notEqual(english.charCodeAt(0), 0xfeff, "the bundler adds the byte order mark itself");
  const keys = [...english.matchAll(/^LangString (\w+) \$\{LANG_ENGLISH\} "/gm)].map((match) => match[1]);
  // Every $(key) in installer.nsi and utils.nsh of tauri-bundler 2.9.4 (@tauri-apps/cli 2.11.5).
  assert.deepEqual(keys.toSorted(), [
    "addOrReinstall", "alreadyInstalled", "alreadyInstalledLong", "appRunning", "appRunningOkKill",
    "chooseMaintenanceOption", "choowHowToInstall", "createDesktop", "deleteAppData", "dontUninstall",
    "dontUninstallDowngrade", "failedToKillApp", "installingWebview2", "newerVersionInstalled", "older",
    "olderOrUnknownVersionInstalled", "silentDowngrades", "unableToUninstall", "uninstallApp",
    "uninstallBeforeInstalling", "unknown", "webview2AbortError", "webview2DownloadError",
    "webview2DownloadSuccess", "webview2Downloading", "webview2InstallError", "webview2InstallSuccess",
  ]);
  assert.match(english, /^LangString deleteAppData \$\{LANG_ENGLISH\} ".*your vault is kept.*"$/m);
});
