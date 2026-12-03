// A login's websites (PWD-2): its saved website and the websites it is linked to.
//
// Linked websites are the synced `autofillOrigins` field: exact https origins, one per line, as
// Android's "Fill and link" writes them (LoginSecurity.kt `linkLoginToDestination`). Android fills a
// linked website only when a line equals the page's origin exactly, so the editor adds only canonical
// origins ("https://login.example.com", lower case, punycode, no default port, no path) and leaves the
// lines it didn't change exactly as they were.

/** The most websites the editor links to one login. Android sets no limit; this keeps the list readable. */
export const MAX_LINKED_WEBSITES = 50;

/** One line of `autofillOrigins`. `origin` is null for a line that isn't an https website. */
export type LinkedWebsite = { line: string; origin: string | null; host: string };

export type AddWebsiteError = "empty" | "notHttps" | "invalid" | "alreadyLinked" | "isItsWebsite" | "full";
export type AddWebsiteResult =
  | { ok: true; value: string; origin: string; host: string }
  | { ok: false; error: AddWebsiteError; host?: string };

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The exact https origin of a web address, as a browser's `URL.origin` gives it, or null. The rules
 * are the ones both apps share: Android's `httpsOrigin` and Windows' `stored_login_origin`. Only
 * https, no user name or password, and a host name with a dot (or an IPv4 address) whose labels are
 * letters, digits and hyphens. No IPv6, no trailing dot, port 1 to 65535.
 */
export function httpsOrigin(value: string): string | null {
  if (!value || value.length > 2048 || /[\s\p{Cc}\\]/u.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname;
  // The host as typed, without the port. A typed ASCII host has to come out of the parser as it went
  // in (apart from case), so the parser's rewrites of numbers ("0x7f.1") and odd characters never
  // decide which website a login fills on. A host typed in another script comes out as punycode.
  const typed = value.slice(value.indexOf("//") + 2).split(/[/?#]/)[0].replace(/:\d*$/, "").toLowerCase();
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(typed) && typed !== host) return null;
  if (host.length > 253 || !host.includes(".") || host.endsWith(".")) return null;
  const labels = host.split(".");
  const numeric = labels.every((label) => /^\d+$/.test(label));
  if (numeric ? !IPV4.test(host) : !labels.every((label) => LABEL.test(label))) return null;
  if (url.port === "0") return null;
  return url.origin;
}

/** The https origin a login's saved website stands for: an https address, or a bare host such as "netflix.com". Never http. */
export function websiteOrigin(website: string): string | null {
  const value = website.trim();
  if (!value) return null;
  return value.includes("://") ? httpsOrigin(value) : httpsOrigin(`https://${value}`);
}

/** What a person typed as a website to link: an https address or a bare host, upgraded to https. */
function typedOrigin(input: string): { origin: string } | { error: "empty" | "notHttps" | "invalid" } {
  const value = input.trim();
  if (!value) return { error: "empty" };
  if (/^http:\/\//i.test(value)) return { error: "notHttps" };
  const origin = websiteOrigin(value);
  return origin ? { origin } : { error: "invalid" };
}

/** "login.example.com", or "login.example.com:8443": what the app shows for an origin. */
export function originHost(origin: string): string {
  try { return new URL(origin).host; } catch { return origin; }
}

/** The lines of `autofillOrigins` that aren't blank, in order. */
export function linkedWebsites(stored: string | undefined): LinkedWebsite[] {
  return (stored ?? "").split("\n").filter((line) => line.trim()).map((line) => {
    const origin = httpsOrigin(line.trim());
    return { line, origin, host: origin ? originHost(origin) : line.trim() };
  });
}

/**
 * Links one more website. The new origin goes on its own line at the end; the lines already there
 * stay exactly as they were (blank lines go, as on Android).
 */
export function addLinkedWebsite(stored: string | undefined, input: string, website: string): AddWebsiteResult {
  const typed = typedOrigin(input);
  if ("error" in typed) return { ok: false, error: typed.error };
  const { origin } = typed;
  const host = originHost(origin);
  const lines = linkedWebsites(stored);
  if (lines.some((site) => site.origin === origin)) return { ok: false, error: "alreadyLinked", host };
  if (websiteOrigin(website) === origin) return { ok: false, error: "isItsWebsite", host };
  if (lines.length >= MAX_LINKED_WEBSITES) return { ok: false, error: "full", host };
  return { ok: true, value: [...lines.map((site) => site.line), origin].join("\n"), origin, host };
}

/** Removes the `index`-th website of `linkedWebsites(stored)`. Every other line stays as it was. */
export function removeLinkedWebsite(stored: string | undefined, index: number): string {
  return linkedWebsites(stored).filter((_, position) => position !== index).map((site) => site.line).join("\n");
}

/**
 * The address "Open website" opens for a login's saved website, or null when it isn't a web address.
 * http and https only, with a host and no user name or password in it; a bare host ("netflix.com")
 * opens as https. The Windows side checks the address again before it opens (website_links.rs).
 */
export function openableUrl(website: string): string | null {
  const value = website.trim();
  if (!value || /[\s\p{Cc}"<>\\]/u.test(value)) return null;
  const bare = !value.includes("://");
  // A bare host needs a dot, as on Android, so a word like "Netflix" never opens as a website.
  if (bare && !/^[^/?#:@]+\.[^/?#:@]+(:\d+)?([/?#]|$)/.test(value)) return null;
  let url: URL;
  try { url = new URL(bare ? `https://${value}` : value); } catch { return null; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || !url.hostname) return null;
  const address = url.href;
  return address.length <= 2048 && !/[\s"<>]/.test(address) ? address : null;
}
