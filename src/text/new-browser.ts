/**
 * "Zen is new on this PC" (FILL-1, new_browsers.rs): the screen after an unlock that finds a browser
 * installed since the last check, and the button on each browser in Settings > Autofill & browser.
 */
export const newBrowserText = {
  screenTitle: "New browser",
  isNew: (name: string) => `${name} is new on this PC`,
  body: (name: string) => `Add Nuvori to ${name} and your logins fill there too. Your vault is the same everywhere.`,
  how: (store: string, name: string) => `This opens ${store} in ${name}. Add the extension there, and it connects to Nuvori by itself.`,
  add: (name: string) => `Add Nuvori to ${name}`,
  notNow: "Not now",
  later: "You can find it later in Settings > Autofill & browser.",
  openedDefault: (name: string) => `Couldn't start ${name}, so the store page opened in your default browser. Open it in ${name} to add Nuvori there.`,
  couldntOpen: "Couldn't open the store page.",
};
