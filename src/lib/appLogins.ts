// Logins saved for an Android app. Google Password Manager, and Nuvori imports from it, store such a
// login with the website "android://<certificate hash>@<package>/", for example
// "android://HMsJ…@com.hulu.plus/". The same account usually works on the app's website too.
//
// Nuvori guesses that website from the package ("com.hulu.plus" -> "hulu.com"), but a guess never
// links anything. Windows asks the site for its Digital Asset Links file (app_websites.rs), and only
// when the site names this exact package does the login page offer "Link". The rule here and in
// app_websites.rs is one rule, checked against the same vectors (app-login-vectors.json).

import { linkedWebsites } from "./websites.ts";

/** Android's rule for an application ID: two or more segments, each a letter followed by letters, digits or underscores. */
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
/** The certificate hash Google writes: URL-safe base64, sometimes with padding. */
const HASH = /^[A-Za-z0-9_=-]+$/;
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Top-level domains that a package's first segment may stand for. Two-letter country codes are allowed as well. */
const GENERIC_TLDS = new Set(["com", "org", "net", "io", "app", "dev", "tv", "me", "co", "ai", "gg", "info", "biz", "edu", "gov"]);
/** Second-level names under a country code ("co.uk", "com.au"), where the site has one more segment. */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or", "go", "gob"]);

/** The Android package of a login's website ("android://hash@com.hulu.plus/"), or null for any other website. */
export function androidPackage(website: string | undefined | null): string | null {
  const value = (website ?? "").trim();
  if (value.length > 1024 || !/^android:\/\//i.test(value)) return null;
  let rest = value.slice("android://".length);
  if (rest.endsWith("/")) rest = rest.slice(0, -1);
  const parts = rest.split("@");
  if (parts.length > 2) return null;
  const packageName = parts[parts.length - 1];
  if (parts.length === 2 && !HASH.test(parts[0])) return null;
  return packageName.length <= 255 && PACKAGE.test(packageName) ? packageName : null;
}

/** True for a login saved for an Android app rather than a website. */
export function isAndroidAppLogin(entry: { type: string; tertiaryValue: string }): boolean {
  return entry.type === "PASSWORD" && androidPackage(entry.tertiaryValue) !== null;
}

/**
 * The website a package names, read backwards: "com.hulu.plus" -> "hulu.com", "uk.co.bbc.iplayer" ->
 * "bbc.co.uk". Null when the first segment isn't a known top-level domain or a segment can't be a
 * host name. Only a guess: the site still has to confirm the app.
 */
export function appSiteGuess(packageName: string): string | null {
  const labels = packageName.toLowerCase().split(".");
  const tld = labels[0];
  if (!GENERIC_TLDS.has(tld) && !/^[a-z]{2}$/.test(tld)) return null;
  const size = /^[a-z]{2}$/.test(tld) && SECOND_LEVEL.has(labels[1]) ? 3 : 2;
  if (labels.length < size) return null;
  const site = labels.slice(0, size).reverse();
  return site.every((label) => HOST_LABEL.test(label)) ? site.join(".") : null;
}

/**
 * The website to show a logo for: the first website the login also fills on, else the guessed site.
 * A logo is only a picture, so the guess is fine here; nothing is downloaded for it.
 */
export function appLoginIconSite(entry: { tertiaryValue: string; autofillOrigins?: string }): string | undefined {
  const packageName = androidPackage(entry.tertiaryValue);
  if (!packageName) return undefined;
  const linked = linkedWebsites(entry.autofillOrigins).find((site) => site.origin)?.origin;
  return linked ?? appSiteGuess(packageName) ?? undefined;
}

/** "Websites" or "Android apps" on the Passwords list; "all" shows both. */
export type LoginSource = "all" | "websites" | "apps";

export function matchesLoginSource(entry: { type: string; tertiaryValue: string }, source: LoginSource): boolean {
  if (source === "all") return true;
  return isAndroidAppLogin(entry) === (source === "apps");
}
