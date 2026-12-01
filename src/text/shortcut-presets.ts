// On-screen text about the global shortcut presets (auto_type.rs, quick_search.rs). Kept out of
// src/strings.ts to keep merges simple.

export const shortcutPresetsText = {
  /**
   * Shown once in Settings, under the shortcut an update moved off a removed Ctrl+Alt preset
   * (Ctrl+Alt+A or Ctrl+Alt+K for auto-type, Ctrl+Alt+N for quick search).
   */
  movedOffCtrlAlt: (from: string, to: string) =>
    `Changed from ${from} to ${to}, because on many keyboards Ctrl+Alt works as AltGr, which types letters like ą and ń.`,
  /** Auto-type offers one shortcut, so "pick another" doesn't apply when another app owns it. */
  onlyShortcutInUse: (shortcut: string) => `Another app owns ${shortcut}. Close that app, then turn auto-type off and on again.`,
} as const;
