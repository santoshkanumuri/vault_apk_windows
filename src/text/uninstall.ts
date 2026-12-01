// On-screen text about uninstalling Nuvori for Windows. Kept out of src/strings.ts to keep merges simple.

/**
 * Store build only: the "Installer build also installed" row in Settings > About.
 * Both builds open the same vault folder (%APPDATA%\com.nuvori.desktop). The installer build's
 * uninstaller (NSIS setup EXE) offers a "Delete the application data" box that deletes that
 * folder, so the row says to leave it unticked instead of promising the vault stays. Setup EXEs
 * built with the uninstaller hooks relabel that box and keep the vault, so only the old label is named.
 */
export const uninstallText = {
  installerBuildRow: "Starting it opens this Store build, so you can keep it or uninstall it. In Installed apps, the Store build shows a four-part version such as 2.1.9.0. If the installer build's uninstaller shows \"Delete the application data\", leave that box unticked: it deletes the vault both builds share.",
} as const;
