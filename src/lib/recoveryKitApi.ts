// The Recovery Kit commands (recovery_kit_commands.rs). Every key goes to the app in the command and
// nowhere else: the screens clear their fields once a step is done and keep no copy (spec 7.4).
import { call, type AppSnapshot } from "./api";
import type { BackupReview } from "./backupFile";

/** This PC's kit: `unsupported` is a kit a newer Nuvori made, kept and not used. */
/** `checkedAt`: when Check the kit last opened this vault with this kit on this PC, or 0 (older backends: missing). */
export type KitStatus = { state: "none" | "on" | "unsupported"; kitId: string; createdAt: number; checkedAt?: number };
/** A new kit, shown once. `replaces` is the kit ID it replaces, or "". */
export type NewKit = { key: string; kitId: string; createdAt: number; deviceName: string; replaces: string };
export type CheckedKit = { kitId: string; createdAt: number };
/**
 * What "Use your Recovery Kit" did: a paired PC opened as after a password unlock (`snapshot`), or,
 * with `snapshot` null, the one screen to set a new master password shows (spec 5.2).
 */
export type KitUnlock = { snapshot: AppSnapshot | null };
export type KitNotices = { removed: boolean; offerNewKit: boolean };

export const recoveryKitApi = {
  status: () => call<KitStatus>("recovery_kit_status"),
  notices: () => call<KitNotices>("recovery_kit_notices"),
  prepare: (password: string) => call<NewKit>("prepare_recovery_kit", { password }),
  confirm: (typed: string) => call<KitStatus>("confirm_recovery_kit", { typed }),
  cancel: () => call<void>("cancel_recovery_kit"),
  check: (key: string) => call<CheckedKit>("check_recovery_kit", { key }),
  remove: (password: string) => call<KitStatus>("remove_recovery_kit", { password }),
  add: (key: string, password: string) => call<KitStatus>("add_recovery_kit", { key, password }),
  protectScreen: (on: boolean) => call<void>("protect_recovery_kit_screen", { on }),

  onLockScreen: () => call<boolean>("recovery_kit_on_lock_screen"),
  unlock: (key: string) => call<KitUnlock>("unlock_with_recovery_kit", { key }),
  /** Whether the one screen is still open, after the window reloaded. */
  session: () => call<boolean>("recovery_kit_session"),
  endSession: () => call<void>("end_recovery_kit_session"),
  setPassword: (replacement: string) => call<AppSnapshot>("set_master_password_with_recovery_kit", { replacement }),

  restoreOpen: (key: string) => call<BackupReview>("restore_open_backup_with_kit", { key }),
  addRestored: (password: string) => call<KitStatus>("add_restored_recovery_kit", { password }),
  forgetRestored: () => call<void>("forget_restored_recovery_kit"),
};
