// On-screen text about uninstalling Nuvori for Windows. Kept out of src/strings.ts to keep merges simple.

/**
 * Store build only: the "Installer build also installed" row in Settings > About.
 * Both builds open the same vault folder (%APPDATA%\com.nuvori.desktop). The installer build's
 * uninstaller (NSIS setup EXE) offers a "Delete the application data" box that deletes that
 * folder, so the row says to leave it unticked instead of promising the vault stays.
 */
export const uninstallText = {
  installerBuildRow: "Starting it opens this Store build, so you can keep it or uninstall it. In Installed apps, the Store build shows a four-part version such as 2.1.9.0. Uninstalling the installer build keeps your vault as long as you leave \"Delete the application data\" unticked. Ticking it deletes the vault both builds share.",
} as const;
