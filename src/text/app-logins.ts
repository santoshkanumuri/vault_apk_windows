/**
 * Logins saved for an Android app (lib/appLogins.ts): the website the app's own site confirms, and
 * the Passwords list filter. Kept out of src/strings.ts to keep merges simple.
 */
export const appLoginsText = {
  // The item page, under the login's websites
  suggestLabel: "Also use on",
  suggestNote: (host: string) => `${host} lists this Android app as its own. Link it to fill this login there too.`,
  link: "Link",
  linkSite: (host: string) => `Link ${host}`,
  linked: (host: string) => `This login now fills on ${host}.`,
  couldntLink: "Couldn't link the website.",

  // The Passwords list
  source: "Saved for",
  allLogins: "Websites and apps",
  websites: "Websites",
  apps: "Android apps",
} as const;
