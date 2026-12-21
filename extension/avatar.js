// Login avatars: the site's own logo where Nuvori for Windows sent one, else the tinted letter that
// the Windows and Android apps draw for the same login (same letter, same tint index).
//
// Loaded by the popup and as a content script before suggestions.js. Everything here is pure: the
// popup puts a logo in an <img>; the in-page list draws it on a <canvas> inside its closed shadow
// root, so the page can neither read it nor block it with its CSP.
//
// The app sends a logo only for the site a list belongs to ("icon" on a page's own list), or keyed
// by each login's saved site ("icons" on the popup's list of every login), and none while "Website
// icons" is off or the vault is locked. A page's list never carries another site's logo.
// eslint-disable-next-line no-unused-vars
var NuvoriAvatar = (() => {
  /** Tints, as the apps' `hashIndex(title.toLocaleLowerCase(), 6)` picks them. */
  const TINTS = 6;
  /** The app's largest icon (32 KB of PNG) as base64. */
  const MAX_ICON_TEXT = Math.ceil((32 * 1024) / 3) * 4;
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  /** Stable small integer for a tint: Windows `hashIndex` and Android `avatarTintIndex`. */
  function hashIndex(value, buckets) {
    let hash = 0;
    const text = String(value ?? "");
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return Math.abs(hash) % buckets;
  }

  /** The tint of a login's avatar, from its title. */
  function tintIndex(title) {
    return hashIndex(String(title ?? "").toLocaleLowerCase(), TINTS);
  }

  /** First letter of the first word, without a leading scheme ("?" when there is none): Windows `monogram`. */
  function monogram(title) {
    const words = String(title ?? "").trim().replace(/^https?:\/\//i, "").split(/[\s._@-]+/).filter(Boolean);
    if (!words.length) return "?";
    return (Array.from(words[0])[0] ?? "?").toLocaleUpperCase();
  }

  /** The name an avatar is drawn from: the login's title, else its username. */
  function nameOf(login) {
    return String(login?.title || login?.username || "");
  }

  /** An icon as the app sends it (standard base64 of a PNG), or "" when it is anything else. */
  function iconText(value) {
    if (typeof value !== "string" || value.length < 12 || value.length > MAX_ICON_TEXT || value.length % 4 !== 0) return "";
    return /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.startsWith("iVBORw0KGgo") ? value : "";
  }

  /** The PNG bytes of an icon, or null when it is not a PNG the app could have sent. */
  function iconBytes(value, decode = typeof atob === "function" ? atob : null) {
    const text = iconText(value);
    if (!text || !decode) return null;
    let binary;
    try { binary = decode(text); } catch { return null; }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return PNG_SIGNATURE.every((byte, i) => bytes[i] === byte) ? bytes : null;
  }

  /** The `icons` map of the app's list of every login, keeping only labels and icons it could send. */
  function iconMap(value) {
    const map = new Map();
    if (!value || typeof value !== "object" || Array.isArray(value)) return map;
    for (const [site, icon] of Object.entries(value)) {
      if (map.size >= 1000) break;
      const text = iconText(icon);
      if (text && /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i.test(site)) map.set(site.toLowerCase(), text);
    }
    return map;
  }

  return { TINTS, MAX_ICON_TEXT, hashIndex, tintIndex, monogram, nameOf, iconText, iconBytes, iconMap };
})();
