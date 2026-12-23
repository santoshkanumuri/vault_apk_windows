import { screenGuard } from "../../app/screenGuard";
import { lockApi } from "../../lib/lockApi";

/** While the keypad or an open locked item is on the page (lock_commands.rs `protect_locked_screen`): the keypad shows which key is which digit. */
export const useLockScreen = screenGuard((on) => lockApi.protectScreen(on));
