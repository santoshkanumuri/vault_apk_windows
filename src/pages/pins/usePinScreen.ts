import { screenGuard } from "../../app/screenGuard";
import { pinsApi } from "../../lib/pinsApi";

/** While a PIN's dialog or editor is open, no screenshot or screen sharing sees a Nuvori window (pins.rs `protect_pin_screen`). */
export const usePinScreen = screenGuard((on) => pinsApi.protectScreen(on));
