import { useEffect } from "react";
import { pinsApi } from "../../lib/pinsApi";

let open = 0;
const protect = (on: boolean) => { void pinsApi.protectScreen(on).catch(() => undefined); };

/**
 * Ends it once the window was drawn without the PIN. A hidden window isn't drawn, and Windows keeps its last
 * picture for previews: there it waits until the window shows again. Opening another PIN meanwhile keeps it on.
 */
function release() {
  if (open > 0) return;
  if (document.visibilityState === "hidden") document.addEventListener("visibilitychange", release, { once: true });
  else window.setTimeout(() => { if (open === 0) protect(false); }, 150);
}

/**
 * While a PIN's dialog or editor is open, every Nuvori window stays out of screenshots, recordings and
 * screen sharing, even with "Allow screenshots of Nuvori" on. A lock, minimizing or hiding the window hides the
 * PIN but doesn't end this: the backend can't know when the PIN is off the screen, and this does. Only a closed
 * window ends it there (pins.rs `window_closed`).
 */
export function usePinScreen() {
  useEffect(() => {
    open++;
    protect(true);
    return () => {
      open--;
      // Later, not now: the editor may be taking over from the PIN's dialog, and it stays on then.
      window.setTimeout(release, 0);
    };
  }, []);
}
