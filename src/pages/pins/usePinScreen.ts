import { useEffect } from "react";
import { pinsApi } from "../../lib/pinsApi";

let open = 0;
const protect = (on: boolean) => { void pinsApi.protectScreen(on).catch(() => undefined); };

/**
 * While a PIN's dialog or editor is open, every Nuvori window stays out of screenshots, recordings and
 * screen sharing, even with "Allow screenshots of Nuvori" on. Minimizing or hiding the window ends it in the
 * backend, so it is asked for again when the window comes back.
 */
export function usePinScreen() {
  useEffect(() => {
    open++;
    protect(true);
    const again = () => { if (document.visibilityState === "visible") protect(true); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
      open--;
      // A moment later: the editor may be taking over from the PIN's dialog, and it stays on then.
      window.setTimeout(() => { if (open === 0) protect(false); }, 0);
    };
  }, []);
}
