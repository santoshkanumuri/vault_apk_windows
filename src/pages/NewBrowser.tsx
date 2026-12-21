import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "../components/Button";
import { useRouter, type Route } from "../app/router";
import { useToast } from "../app/toast";
import { api } from "../lib/api";
import { asksForOtherStores, EXTENSION_STORE_URLS, type ExtensionStore } from "../lib/extensionStores";
import { browserExtensionText } from "../text/browser-extension";
import { newBrowserText as text } from "../text/new-browser";
import { BrandMark } from "./Unlock";
import "./UpdateReminders.css";

/** A browser installed since the last unlock (new_browsers.rs), to offer Nuvori in. */
export type NewBrowser = { id: string; name: string; store: ExtensionStore };

const STORE_NAMES: Record<ExtensionStore, string> = { chrome: browserExtensionText.chromeWebStore, firefox: browserExtensionText.firefoxAddOns };

export function newBrowserRoute(browser: NewBrowser): Route {
  return { page: "new-browser", id: browser.id, name: browser.name, store: browser.store };
}

/** Asks once after unlock. The browser counts as announced when its screen shows, so "Not now" skips it for good. */
export async function takeNewBrowser(): Promise<NewBrowser | null> {
  const browser = await api.takeNewBrowser().catch(() => null);
  const store = browser?.store;
  return browser && (store === "chrome" || store === "firefox") ? { id: browser.id, name: browser.name, store } : null;
}

/**
 * Opens the extension's store page in that browser (the app connects the browsers first, so the new
 * one finds Nuvori). When the browser can't be started from here, the page opens in the default
 * browser and a toast says so. Returns false when nothing opened.
 */
export function useOpenStoreIn() {
  const toast = useToast();
  return async (browser: { id: string; name: string }, store: ExtensionStore): Promise<boolean> => {
    try {
      if (await api.openExtensionStore(browser.id)) return true;
      await api.openNoteLink(EXTENSION_STORE_URLS[store]);
      toast.info(text.openedDefault(browser.name));
      return true;
    } catch (failure) {
      toast.error(failure, text.couldntOpen);
      return false;
    }
  };
}

/** The screen after unlock, in the update reminder's place: Add Nuvori to Zen, or Not now. Either goes on to Home. */
export function NewBrowserPage({ id, name, store }: NewBrowser) {
  const router = useRouter();
  const open = useOpenStoreIn();
  const [busy, setBusy] = useState(false);
  const home = () => void router.root({ page: "home" });
  // Shown once per browser, whichever button is chosen.
  useEffect(() => { void api.newBrowserShown(id).catch(() => undefined); }, [id]);

  const add = async () => {
    setBusy(true);
    try {
      if (await open({ id, name }, store)) home();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page page-narrow update-reminder">
      <section className="card update-reminder-card" aria-labelledby="new-browser-title">
        <BrandMark size="lg" />
        <h2 id="new-browser-title">{text.isNew(name)}</h2>
        <p className="update-reminder-body">{text.body(name)}</p>
        <p>{text.how(STORE_NAMES[store], name)}</p>
        {asksForOtherStores({ id }) && <p>{browserExtensionText.edgeAllowOtherStores}</p>}
        <div className="update-reminder-actions">
          <Button variant="primary" icon={ExternalLink} busy={busy} onClick={() => void add()}>{text.add(name)}</Button>
          <Button variant="ghost" onClick={home}>{text.notNow}</Button>
        </div>
        <p className="update-reminder-later">{text.later}</p>
      </section>
    </div>
  );
}
