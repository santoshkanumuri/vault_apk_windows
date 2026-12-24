// Connecting to Nuvori for Windows, in words: the welcome page (welcome.html) and the popup's setup
// notice show the same states. Everything here is pure. The pages ask the background for the status
// ("connection_status", the same ping the popup's Test connection uses) and the browser for the
// platform (runtime.getPlatformInfo), and this picks what to say. Loaded by those two pages only.
// eslint-disable-next-line no-unused-vars
var NuvoriConnect = (() => {
  const STATES = ["checking", "ready", "locked", "not_running", "missing", "outdated", "not_answering", "other_os"];

  /**
   * The state for a platform and a status word.
   * - `os`: runtime.getPlatformInfo().os ("win", "mac", "linux", "cros" ...), or "" when not known yet.
   * - `status`: the background's word ("ok", "locked", "desktop_unavailable", "host_missing", "offline",
   *   "error"), or "" while checking.
   * - `hostError`: why the browser couldn't start the host, with "host_missing" and "offline":
   *   "missing", "forbidden" (a host that doesn't list this extension: an older Nuvori) or "failed".
   */
  function connectState({ os = "", status = "", hostError = "" } = {}) {
    if (status === "ok") return "ready";
    if (status === "locked") return "locked";
    if (os && os !== "win") return "other_os";
    if (!status || status === "checking") return "checking";
    if (status === "desktop_unavailable") return "not_running";
    if (status === "host_missing") return hostError === "forbidden" ? "outdated" : "missing";
    return "not_answering";
  }

  const TRY_IT = "Open a site's sign-in page and click the username or password field. Your saved logins for that site show up under it.";
  const PIN_IT = "Can't see Nuvori in the toolbar? Open the browser's Extensions menu (the puzzle piece) and pin Nuvori Password Fill.";
  const RECONNECT = "Already installed? Open Nuvori and unlock it: it connects your browsers when it starts. If this browser still isn't found, open Settings > Autofill & browser in Nuvori, turn this browser on under Browsers or choose Reconnect all browsers, then restart the browser.";

  /**
   * What each state shows. `chip` is the popup's chip state (popup.css). `short` is the popup's
   * one-line version. `store`: show the Microsoft Store link. `start`: show the button that asks
   * Nuvori to open its unlock window ("unlock_app"), starting the app when it isn't running.
   * `recheck`: offer Check again.
   */
  const VIEWS = {
    checking: {
      chip: "checking", chipText: "Checking…",
      title: "Looking for Nuvori for Windows…",
      lead: "This takes a moment.",
      steps: [], note: "", short: "", store: false, start: "", recheck: false,
    },
    ready: {
      chip: "ready", chipText: "Connected · Unlocked",
      title: "Nuvori is connected",
      lead: "This browser can fill and save logins from Nuvori for Windows.",
      steps: [TRY_IT, "Or click the Nuvori button in the toolbar to fill, copy or search your logins.", "Sign in somewhere new and Nuvori offers to save the login."],
      note: PIN_IT, short: "", store: false, start: "", recheck: true,
    },
    locked: {
      chip: "locked", chipText: "Locked",
      title: "Nuvori is connected. Unlock it to fill",
      lead: "You type your master password, or use Windows Hello, in Nuvori's own window, never in the browser.",
      steps: ["Choose Unlock Nuvori, or unlock Nuvori from the Windows tray.", TRY_IT],
      note: PIN_IT, short: "", store: false, start: "Unlock Nuvori", recheck: true,
    },
    not_running: {
      chip: "offline", chipText: "Not running",
      title: "Start Nuvori for Windows",
      lead: "Nuvori for Windows is installed, but it isn't running.",
      steps: ["Choose Start Nuvori, or open Nuvori from the Start menu.", "Unlock it, then choose Check again."],
      note: "", short: "Nuvori for Windows is installed but isn't running. Choose Unlock Nuvori, or open it from the Start menu.",
      store: false, start: "Start Nuvori", recheck: true,
    },
    missing: {
      chip: "offline", chipText: "Not connected",
      title: "Get Nuvori for Windows",
      lead: "This browser can't find Nuvori for Windows. The extension fills from the app, so the app needs to be on this PC.",
      steps: ["Get Nuvori for Windows from the Microsoft Store.", "Open it, set it up and unlock it. It connects your browsers when it starts.", "Come back here and choose Check again."],
      note: RECONNECT,
      short: "This browser can't find Nuvori for Windows. Install it from the Microsoft Store, open it and unlock it. Already installed? Open it once so it can connect this browser.",
      store: true, start: "", recheck: true,
    },
    outdated: {
      chip: "offline", chipText: "Not connected",
      title: "Update Nuvori for Windows",
      lead: "Nuvori for Windows is on this PC, but this version doesn't accept this extension yet.",
      steps: ["Update Nuvori for Windows to the latest version.", "Open Nuvori and unlock it. It connects your browsers when it starts.", "Come back here and choose Check again. If it still isn't connected, restart the browser."],
      note: "",
      short: "This version of Nuvori for Windows doesn't accept this extension yet. Update Nuvori, open it, then choose Retry.",
      store: true, start: "", recheck: true,
    },
    not_answering: {
      chip: "offline", chipText: "Not connected",
      title: "Nuvori for Windows isn't answering",
      lead: "This browser found Nuvori's browser connection, but Nuvori for Windows didn't answer.",
      steps: ["Open Nuvori for Windows and unlock it, then choose Check again.", "Still not connected? In Nuvori, open Settings > Autofill & browser and choose Reconnect all browsers, then restart the browser.", "If that doesn't help, update Nuvori for Windows, or install it again."],
      note: "",
      short: "Nuvori for Windows didn't answer. Open and unlock it, then choose Retry. If that doesn't help, choose Reconnect all browsers in Nuvori's Settings, under Autofill & browser.",
      store: true, start: "", recheck: true,
    },
    other_os: {
      chip: "unsupported", chipText: "Windows only",
      title: "Nuvori for Windows runs only on Windows for now",
      lead: "This extension fills and saves logins from Nuvori for Windows on the same PC. There's no Nuvori app for this computer yet, so the extension can't fill or save anything here.",
      steps: ["On a Windows PC, install Nuvori for Windows, then add this extension to the browser there."],
      note: "",
      short: "Nuvori Password Fill works with Nuvori for Windows on the same PC. There's no Nuvori app for this computer yet, so it can't fill or save here.",
      store: false, start: "", recheck: false,
    },
  };

  /** The words for a state; an unknown state reads as checking. */
  function view(state) {
    return VIEWS[STATES.includes(state) ? state : "checking"];
  }

  /** The popup's title for its setup notice: the page heading, shortened where needed. */
  function shortTitle(state) {
    return state === "other_os" ? "Windows only for now" : view(state).title;
  }

  return { STATES, connectState, view, shortTitle };
})();
