import { CircleHelp, Clock3, CreditCard, KeyRound, UserRound, type LucideIcon } from "lucide-react";
import type { EntryDraft, EntryType, VaultEntry, VaultGroup } from "./api";
import { cardLast4, hostFromUrl, maskCard } from "./format";
import { codeText, strings } from "../strings.ts";
import { lastFour as otherLastFour } from "./otherCards.ts";

export type Category = "logins" | "cards" | "codes" | "questions" | "autofill";

export type CategoryInfo = {
  key: Category;
  type: EntryType;
  label: string;
  singular: string;
  icon: LucideIcon;
};

export const categories: Record<Category, CategoryInfo> = {
  logins: { key: "logins", type: "PASSWORD", label: codeText.passwords, singular: "password", icon: KeyRound },
  cards: { key: "cards", type: "CARD", label: codeText.cards, singular: "card", icon: CreditCard },
  codes: { key: "codes", type: "AUTHENTICATOR", label: strings.codes, singular: "code", icon: Clock3 },
  questions: { key: "questions", type: "QUESTION", label: codeText.questions, singular: "question", icon: CircleHelp },
  autofill: { key: "autofill", type: "AUTOFILL", label: codeText.autofill, singular: "profile", icon: UserRound }
};

export const categoryOrder: Category[] = ["cards", "logins", "codes", "questions", "autofill"];

export function categoryForType(type: EntryType): Category {
  // Other cards live in the Cards wallet.
  return ({ PASSWORD: "logins", CARD: "cards", AUTHENTICATOR: "codes", QUESTION: "questions", AUTOFILL: "autofill", PASS: "cards" } as const)[type];
}

/** A contact profile. `birthDate` is "YYYY-MM-DD" or empty; keys this version doesn't know are kept as they are. */
export type Profile = { name: string; email: string; phone: string; birthDate: string; address1: string; address2: string; unit: string; city: string; state: string; postalCode: string; country: string };
export const emptyProfile: Profile = { name: "", email: "", phone: "", birthDate: "", address1: "", address2: "", unit: "", city: "", state: "", postalCode: "", country: "" };
export const profileFields: ReadonlyArray<readonly [keyof Profile, string]> = [
  ["name", codeText.fullName], ["email", "Email"], ["phone", "Phone"], ["birthDate", codeText.birthDate], ["address1", codeText.addressLine1], ["address2", codeText.addressLine2],
  ["unit", codeText.flatOrUnit], ["city", "City"], ["state", codeText.stateOrRegion], ["postalCode", codeText.postalCode], ["country", "Country"]
];

/** A stored birth date ("1990-07-04") for a person to read ("Jul 4, 1990"); anything else as it is. */
export function birthDateLabel(value: string, locale?: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

export function profileFrom(value: string): Profile {
  try {
    const parsed = JSON.parse(value) as Partial<Profile>;
    return { ...emptyProfile, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch {
    return { ...emptyProfile };
  }
}

export function emptyEntry(type: EntryType): EntryDraft {
  return { type, title: "", primaryValue: "", secondaryValue: "", tertiaryValue: "", fourthValue: "", cardKind: "CREDIT", network: "", totpAlgorithm: "SHA1", totpDigits: 6, totpPeriod: 30, linkedAuthenticatorId: "", notes: "", tags: "", favorite: false, groupIds: [] };
}

/** One-line, non-secret description shown under the title in lists and search. */
export function entrySubtitle(entry: VaultEntry): string {
  switch (entry.type) {
    case "CARD": return [entry.cardKind === "DEBIT" ? "Debit" : "Credit", entry.network, maskCard(entry.primaryValue)].filter(Boolean).join(" · ");
    case "PASSWORD": return [entry.primaryValue, hostFromUrl(entry.tertiaryValue)].filter(Boolean).join(" · ") || "Password";
    case "AUTHENTICATOR": return entry.primaryValue || "Authenticator";
    case "QUESTION": return entry.primaryValue || codeText.securityQuestion;
    case "AUTOFILL": { const p = profileFrom(entry.primaryValue); return [p.name, p.email].filter(Boolean).join(" · ") || codeText.contactProfile; }
    // Never the whole number: the issuer and the last four.
    case "PASS": { const last = otherLastFour(entry.primaryValue); return [entry.network, last && `ending ${last}`].filter(Boolean).join(" · ") || "Other card"; }
  }
}

export function typeLabel(type: EntryType): string {
  return ({ PASSWORD: "Password", CARD: "Card", AUTHENTICATOR: "Code", QUESTION: "Question", AUTOFILL: "Autofill", PASS: "Other card" } as const)[type];
}

export function foldersFor(groups: VaultGroup[], type: EntryType | "NOTE"): VaultGroup[] {
  return groups.filter((group) => !group.folderType || group.folderType === type);
}

export { sortItems, type SortMode, type UseMarks } from "./listOrder.ts";

export { cardLast4 };
