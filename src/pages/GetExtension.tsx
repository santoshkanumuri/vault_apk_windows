import { Download, ExternalLink } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { useToast } from "../app/toast";
import { api, type Browser } from "../lib/api";
import { asksForOtherStores, EXTENSION_STORE_URLS, offerExtension, type ExtensionStore } from "../lib/extensionStores";
import { browserExtensionText as text } from "../text/browser-extension";

const STORE_NAMES: Record<ExtensionStore, string> = { chrome: text.chromeWebStore, firefox: text.firefoxAddOns };

/**
 * Opens a store page in the default browser. Windows opens web addresses there; the app can't pick
 * another browser, so the list says how to add the extension to a browser that isn't the default.
 * `open_note_link` checks the address again (https only) before it opens anything.
 */
function useOpenStore() {
  const toast = useToast();
  return async (store: ExtensionStore) => {
    try {
      await api.openNoteLink(EXTENSION_STORE_URLS[store]);
    } catch (failure) {
      toast.error(failure, text.couldntOpen);
    }
  };
}

/** Under a connected browser that hasn't used the extension yet: get it from the right store. */
export function GetExtensionLine({ browser }: { browser: Browser }) {
  const open = useOpenStore();
  const store = offerExtension(browser);
  if (!store) return null;
  return (
    <div className="browser-ask">
      <span>{text.addItTo(browser.name)}{asksForOtherStores(browser) ? ` ${text.edgeAllowOtherStores}` : ""}</span>
      <Button size="sm" variant="ghost" icon={ExternalLink} aria-label={text.getButtonLabel(browser.name)} title={STORE_NAMES[store]}
        onClick={() => void open(store)}>{text.getTheExtension}</Button>
    </div>
  );
}

/** Under the browser list, once, when a row offers the extension. */
export function GetExtensionNote({ browsers }: { browsers: Browser[] }) {
  if (!browsers.some((browser) => offerExtension(browser))) return null;
  return <p className="browser-hint muted">{text.opensInDefaultBrowser}</p>;
}

/** Both stores, as buttons. */
export function ExtensionStoreButtons() {
  const open = useOpenStore();
  return (
    <span className="row-inline">
      <Button size="sm" icon={ExternalLink} onClick={() => void open("chrome")}>{text.chromeWebStore}</Button>
      <Button size="sm" icon={ExternalLink} onClick={() => void open("firefox")}>{text.firefoxAddOns}</Button>
    </span>
  );
}

/** When Nuvori has no list of this PC's browsers (an older backend, or none found): both stores. */
export function GetExtensionRow() {
  return <SettingsRow icon={Download} title={text.getTheExtension} description={text.getTheExtensionDescription} control={<ExtensionStoreButtons />} />;
}

/** "Set up the extension", step 1: install it, with both stores as buttons. */
export function InstallExtensionStep() {
  return (
    <li>
      {text.installStep}
      <div className="guide-stores"><ExtensionStoreButtons /></div>
    </li>
  );
}

/** "Load unpacked" is for development builds; store users get the buttons above. */
export function ExtensionDeveloperNote() {
  return <p className="guide-dev-note muted">{text.developerNote}</p>;
}
