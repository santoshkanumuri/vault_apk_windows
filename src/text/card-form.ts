// On-screen text for the add and edit card form (src/pages/cards/CardForm.tsx). Kept out of src/strings.ts to
// keep merges simple. Shared words (Card number, Expiry, Save card…) come from text/cards.ts.

export const cardFormText = {
  editHeading: "Edit card",
  newHeading: "New card",
  editSubtitle: "Changes sync to your other devices.",
  previewLabelEdit: "Preview of the card",

  // Sections
  detailsSection: "Card details",
  lookSection: "Name and look",
  moreDetails: "More details",
  moreDetailsHint: "Notes, tags, folders and favorite",

  // Number
  numberHint: "Spaces are added for you.",
  networkFound: (network: string) => `${network} card`,

  // Expiry and code
  expiryPlaceholder: "MM/YY",
  expiryHint: "Month and year, as printed.",
  codeWhere3: "3 digits, on the back.",
  codeWhere4: "4 digits, on the front.",
  codeWhereFront: "Shown on the front of the preview",
  codeWhereBack: "Shown on the back of the preview",

  // Card name
  cardNameHint: (suggestion: string) => `Optional. Left empty, it's saved as ${suggestion}.`,
  cardNameHintPlain: "Optional. Helps you tell your cards apart.",
  nameWithNetwork: (network: string, last4: string) => `${network} ending ${last4}`,
  nameWithoutNetwork: (last4: string) => `Card ending ${last4}`,

  // Network
  networkFromNumber: "From the number",
  changeNetwork: "Change",
  changeNetworkLabel: (network: string) => `Change the network, now ${network}`,
  typeNetwork: "Type it",
  typeNetworkLabel: "Type the network",
  useDetected: (network: string) => `Use ${network}`,
  networkNone: "Not detected. Type it if you know it.",

  // Color
  colorHint: "Shown on the card in your wallet.",

  // Save
  saveChanges: "Save changes",
  cardUpdated: "Card updated",
  notAvailableTitle: "This card isn't available",
  notAvailableBody: "It may have been deleted on another device.",
} as const;
