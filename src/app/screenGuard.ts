import { useEffect } from "react";

/**
 * Keeps every Nuvori window out of screenshots, recordings and screen sharing, even with "Allow screenshots of Nuvori"
 * on, while a component that uses the returned hook is on the page. `protect` tells the backend (screen_capture.rs); each
 * kind of secret has a flag of its own there, so one that closes never uncovers another.
 *
 * It ends once the window was drawn without the secret. A lock, minimizing or hiding the window takes the secret away but
 * doesn't end this: the backend can't know when it is off the screen, and this does. A hidden window isn't drawn,
 * and Windows keeps its last picture for previews: there it waits until the window shows again. Only a closed window ends it
 * in the backend.
 */
export function screenGuard(protect: (on: boolean) => Promise<void>): (on?: boolean) => void {
  let open = 0;
  const tell = (on: boolean) => { void protect(on).catch(() => undefined); };
  const release = () => {
    if (open > 0) return;
    if (document.visibilityState === "hidden") document.addEventListener("visibilitychange", release, { once: true });
    else window.setTimeout(() => { if (open === 0) tell(false); }, 150);
  };
  return function useScreenGuard(on = true) {
    useEffect(() => {
      if (!on) return;
      open++;
      tell(true);
      return () => {
        open--;
        // Later, not now: another page or dialog may be taking over, and it stays on then.
        window.setTimeout(release, 0);
      };
    }, [on]);
  };
}
