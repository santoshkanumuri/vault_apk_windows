// On-screen text for the first run on a PC with no vault (pages/FirstRun.tsx, lib/firstRun.ts) and
// the pairing form it opens. Kept out of src/strings.ts to keep merges simple.

export const firstRunText = {
  // The first screen.
  title: "Set up Nuvori on this PC",
  intro: "Your vault is encrypted on this PC. Do you already use Nuvori on your phone?",
  choicesLabel: "How to set up this PC",
  phoneTitle: "I use Nuvori on my phone",
  phoneDescription: "Enter your phone's master password, then pair to copy your vault to this PC.",
  newTitle: "I'm new to Nuvori",
  newDescription: "Create a vault on this PC with a new master password.",

  // The phone path.
  phoneHeading: "Use your phone's master password",
  phoneIntro: "This PC opens with the same master password as your phone. Next, pair with your phone to copy your vault here.",
  phonePasswordLabel: "Your phone's master password",
  phonePasswordHint: "The one you unlock Nuvori with on your phone. Pairing uses it too, so you enter it only once.",
  enterPhonePassword: "Enter your phone's master password.",
  phonePasswordTooShort: "Your phone's master password has at least 12 characters.",
  continue: "Continue",
  pairNext: "Now pair with your phone",
  couldntCreate: "Couldn't create the vault.",
  phoneFootnote: "Pairing checks it with your phone. Nothing changes on your phone.",

  back: "Back",

  // The pairing form (pages/sync/Pairing.tsx) after the phone path.
  pairingPasswordFilled: "Filled in with the master password you entered when setting up this PC.",
  qrReadContinue: "QR read. Choose Continue to pair with your phone.",
} as const;
