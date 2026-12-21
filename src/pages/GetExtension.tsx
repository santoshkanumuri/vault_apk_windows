import { Download, ExternalLink } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsRow } from "../components/Display";
import { InfoButton } from "../components/InfoButton";
import { useToast } from "../app/toast";
import { api, type Browser } from "../lib/api";
import { asksForOtherStores, EXTENSION_STORE_URLS, offerExtension, type ExtensionStore } from "../lib/extensionStores";
import { browserExtensionText as text } from "../text/browser-extension";
import { p2ScreensText as p2 } from "../text/p2-screens";
import { newBrowserText } from "../text/new-browser";
import { useOpenStoreIn } from "./NewBrowser";
import "./p2-screens.css";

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

/**
 * Under a connected browser that hasn't used the extension yet: "Add Nuvori to Zen" opens the right
 * store page in that browser (FILL-1), or in the default browser when it can't be started from here.
 */
export function GetExtensionLine({ browser }: { browser: Browser }) {
  const open = useOpenStoreIn();
  const store = offerExtension(browser);
  if (!store) return null;
  // The button names the browser; the store is its tooltip, and Edge's extra step is behind (i).
  return (
    <div className="row-sub-actions">
      <Button size="sm" icon={ExternalLink} title={STORE_NAMES[store]}
        onClick={() => void open(browser, store)}>{newBrowserText.add(browser.name)}</Button>
      {asksForOtherStores(browser) && <InfoButton topic={text.getButtonLabel(browser.name)} title={text.getTheExtension}>{text.edgeAllowOtherStores}</InfoButton>}
    </div>
  );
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
  return <SettingsRow icon={Download} title={text.getTheExtension} control={<ExtensionStoreButtons />} />;
}

/**
 * "Set up the extension", step 1: install it, with both stores as buttons. Which store each browser
 * uses, Edge's extra step and "Load unpacked" for development builds are behind (i).
 */
export function InstallExtensionStep() {
  return (
    <li>
      {p2.installStep}
      <InfoButton topic={p2.installInfoTitle} title={p2.installInfoTitle} className="p2-inline-info">
        <p>{text.installStep}</p>
        <p>{text.developerNote}</p>
      </InfoButton>
      <div className="guide-stores"><ExtensionStoreButtons /></div>
    </li>
  );
}

/** The developer note now sits behind the install step's (i), so this draws nothing; Settings still places it. */
export function ExtensionDeveloperNote() {
  return null;
}
