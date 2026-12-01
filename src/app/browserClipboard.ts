import { call } from "../lib/api";

/**
 * Copies that the browser extension asks Nuvori to make ("copy_secret", clipboard.rs) clear after
 * the same delay as this window's own copies. The backend keeps 30 s until a window sends the choice.
 */
export function shareClipboardSeconds(seconds: number): void {
  void call<void>("set_browser_clipboard_seconds", { seconds }).catch(() => { /* Browser copies keep the backend's delay. */ });
}
