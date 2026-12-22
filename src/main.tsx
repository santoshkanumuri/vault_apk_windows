import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyTheme, readThemePreference, startAppearance } from "./app/theme";
import { currentWindowLabel } from "./lib/api";
import { startUserActivityReports } from "./app/userActivity";
import { CardCodePrompt } from "./pages/CardCodePrompt";
import { UnlockPrompt } from "./pages/UnlockPrompt";
import "./styles.css";
import "./appearance/palette.css";

// public/theme-init.js already ran; apply again in case it was blocked.
applyTheme(readThemePreference());
// Accent and background: cached value now, stored value (also while locked) and live changes next.
startAppearance();
// The backend's auto-lock counts input in any Nuvori window as activity.
startUserActivityReports();
// Files dropped anywhere but a Photos section or a note's editor do nothing (the window never opens them).
// A place that takes the file has already taken the event; everywhere else the pointer shows no drop.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (event) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (type === "dragover") event.dataTransfer.dropEffect = "none";
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {{ unlock: <UnlockPrompt />, "card-code": <CardCodePrompt /> }[currentWindowLabel()] ?? <App />}
  </StrictMode>
);
