// On-screen text for imports that keep 2FA codes, folders, cards and the rest (PWD-4, CARD-4, PK-7).
// Kept out of src/strings.ts to keep merges simple.
import { plural } from "../lib/format.ts";

export const importEverythingText = {
  // Password import review
  alsoImported: (parts: string[]) => `Also imported: ${parts.join(", ")}.`,
  codes: (count: number) => plural(count, "2FA code"),
  folders: (count: number) => `${plural(count, "folder")} as tags`,
  cards: (count: number) => plural(count, "card"),
  favorites: (count: number) => plural(count, "favorite"),
  linkedWebsites: (count: number) => plural(count, "linked website"),
  codesForSavedLogins: (count: number) => `${plural(count, "2FA code")} ${count === 1 ? "goes" : "go"} to logins you already saved. Nothing else of them changes.`,
  codesOnTheirOwn: (count: number) => `${plural(count, "2FA code")} from items without a password ${count === 1 ? "is" : "are"} added as ${count === 1 ? "a code" : "codes"} on ${count === 1 ? "its" : "their"} own.`,
  codesInNotes: (count: number) => `${plural(count, "2FA code")} Nuvori can't use (HOTP, Steam or a damaged key) ${count === 1 ? "is" : "are"} kept in ${count === 1 ? "its login's" : "their logins'"} notes.`,
  notImported: (parts: string[]) => `Not imported: ${parts.join(", ")}.`,
  notes: (count: number) => plural(count, "note"),
  identities: (count: number) => plural(count, "identity", "identities"),
  passkeys: (count: number) => plural(count, "passkey"),
  withoutPassword: (count: number) => plural(count, "login without a password", "logins without a password"),
  cardsWithoutNumber: (count: number) => plural(count, "card without a number", "cards without a number"),
  otherItems: (count: number) => plural(count, "other item"),
  codeMark: "2FA code",
  alsoFillsOn: (hosts: string[]) => `Also fills on ${hosts.join(", ")}`,
  cardsHeading: "Cards",
  cardsNote: "Only the last four digits are shown. A card is already saved when a saved card has the same number and expiry.",
  cardNew: "New",
  cardAlreadySaved: "Already saved",
  resultExtras: (codes: number, cards: number) => `Added ${plural(codes, "2FA code")} and ${plural(cards, "card")}.`,
  resultCodesSkipped: (count: number) => `${plural(count, "2FA code")} couldn't be saved; ${count === 1 ? "its login was" : "their logins were"} saved without ${count === 1 ? "one" : "them"}.`,

  // Authenticator import review
  skippedHeading: (count: number) => `${plural(count, "account")} can't be imported`,
  skippedHotp: "HOTP isn't supported",
  skippedSteam: "Steam codes aren't supported",
  skippedOtherType: "This code type isn't supported",
  skippedNotALink: "Not an otpauth link",
  skippedSetupKey: "The setup key isn't valid",
  skippedSettings: "Its digits, period or algorithm aren't supported",
  skippedName: "The account name is missing or too long",
  skippedUnreadable: "This link couldn't be read",
  resultSkipped: (count: number) => `${plural(count, "account")} couldn't be imported.`,
  limit: "Up to 1,000 codes at a time.",
} as const;
