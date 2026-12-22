// On-screen text for adding a code from a site's setup QR or link (pages/items/CodeSetup.tsx).
// Kept out of src/strings.ts to keep merges simple.

export const codeSetupText = {
  section: "From the site's setup QR",
  line: "Paste or read the QR the site shows, or drop its picture here.",
  infoTitle: "From the site's setup QR",
  info: "Paste QR or link reads what you copied once: a QR picture (Win+Shift+S) or the site's otpauth link. Read QR on screen looks at your screens once, when you click it; nothing is saved, and Nuvori's own window isn't in the picture unless you allowed screenshots of Nuvori. Either way, check the fields, then save. Your new code reaches your phone and watch at the next sync.",
  paste: "Paste QR or link",
  readScreen: "Read QR on screen",
  reading: "Reading…",
  filled: "Filled from the setup QR. Check the name, then save.",
  nothingInClipboard: "Nothing to use was copied. Copy the QR picture with Win+Shift+S, or copy the site's setup link, then try again.",
  noQrOnScreen: "No setup QR was found on your screens. Make the QR larger or fully visible, then try again.",
  noQrInPicture: "No setup QR was found in that picture.",
  notSetupQr: "That QR isn't a code setup QR Nuvori can use. You can enter the setup key instead.",
  transferQr: "That's a transfer QR from another authenticator app. Use Settings, Import, Import authenticator codes for it.",
  snipWarning: "If Snipping Tool saved that screenshot, delete it once your code works. It holds your setup key.",

  // After saving
  newCodeTitle: "Your new code",
  typeIt: "Type it on the page to finish.",
  linkQuestion: (login: string) => `Link to ${login}?`,
  linkInfo: "The login then shows this code too, on every device.",
  link: "Link",
  notNow: "Not now",
  done: "Done",
  linked: (login: string) => `Linked to ${login}`,
  linkFailed: "Couldn't link the login. You can pick the code in the login's Linked code.",
} as const;
