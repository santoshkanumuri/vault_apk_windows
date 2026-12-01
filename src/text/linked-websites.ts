/**
 * A login's websites (PWD-2, components/LinkedWebsites.tsx): the websites it also fills on, which
 * Android's "Fill and link" adds, and Open website. Kept out of src/strings.ts to keep merges simple.
 */
export const linkedWebsitesText = {
  // The item page
  alsoFillsOn: "Also fills on",
  openWebsite: "Open website",
  openSite: (host: string) => `Open ${host}`,
  couldntOpen: "Couldn't open the website.",

  // The login editor
  hint: "Nuvori offers this login on these websites too. Fill and link on your phone adds them.",
  none: "No other websites. Fill and link on your phone adds one when you use this login on another website.",
  addWebsite: "Add website",
  removeSite: (host: string) => `Remove ${host}`,
  addTitle: "Add a website",
  addDescription: "Nuvori offers this login on the exact website you add. Add only a website where you sign in with this account.",
  addressLabel: "Website address",
  addressPlaceholder: "https://login.example.com",
  willOffer: (host: string) => `Nuvori will offer this login on ${host}.`,
  empty: "Enter a website address.",
  notHttps: "Nuvori fills only https websites. Use the address that starts with https://.",
  invalid: "Enter a website address like https://login.example.com.",
  alreadyLinked: (host: string) => `This login already fills on ${host}.`,
  isItsWebsite: (host: string) => `${host} is this login's own website.`,
  full: (max: number) => `A login can fill on up to ${max} other websites. Remove one first.`,
} as const;
