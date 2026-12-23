// On-screen text for adding and editing logins, codes, questions, profiles and notes (pages/items/ItemEditor.tsx
// and the note editor). Kept out of src/strings.ts to keep merges simple.

import type { ItemProblem } from "../lib/itemForm";

export const itemFormText = {
  signInSection: "Sign-in details",
  nameSection: "Name",
  nameAndCodeSection: "Name and linked code",
  name: "Name",
  nameFromSite: (site: string) => `Leave it empty to use ${site}.`,
  nameFromQuestion: "Leave it empty to use the question.",
  generate: "Generate",
  codeSection: "Code details",
  codeSettingsHint: "Most sites use the standard settings.",
  questionSection: "Question",
  profileSection: "Profile",
  contactSection: "Name and contact",
  addressSection: "Address",
  noteSection: "Note",
  noteTitle: "Title",
  moreHint: (parts: string[]) => joinWords(parts),
  linkedWebsites: "linked websites",
  notes: "notes",
  tags: "tags",
  folder: "folder",
  groups: "groups",
  favorite: "favorite",
  addTitle: "Add a title.",
  writeSomething: "Write something in the note.",
  problems: {
    name: "Add a name.",
    nameOrSite: "Add a name or a website.",
    password: "Add a password.",
    setupKey: "Enter a valid setup key (letters A–Z and digits 2–7).",
    setupKeyIncomplete: "This setup key looks incomplete. Check it and try again.",
    digits: "Use 6 to 8 digits.",
    period: "Use 1 to 300 seconds.",
    question: "Add the question.",
    answer: "Add the answer.",
    profileEmpty: "Fill in at least one detail.",
  } satisfies Record<ItemProblem, string>,
};

/** "Notes, tags and favorite": a list in a sentence, with the first word capitalized. */
function joinWords(parts: string[]): string {
  const list = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return list.charAt(0).toUpperCase() + list.slice(1);
}
