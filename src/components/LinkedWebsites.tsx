import { useEffect, useId, useRef, useState } from "react";
import { ExternalLink, Link2, Plus, X } from "lucide-react";
import { Button, IconButton } from "./Button";
import { DetailField } from "./DetailField";
import { Dialog } from "./Dialog";
import { TextField } from "./Field";
import { InfoButton } from "./InfoButton";
import { useToast } from "../app/toast";
import { useVault } from "../app/vault";
import { api, type VaultEntry } from "../lib/api";
import { androidPackage } from "../lib/appLogins";
import { MAX_LINKED_WEBSITES, addLinkedWebsite, linkedWebsites, openableUrl, originHost, removeLinkedWebsite, type AddWebsiteResult } from "../lib/websites";
import { strings } from "../strings";
import { appLoginsText } from "../text/app-logins";
import { linkedWebsitesText as text } from "../text/linked-websites";
import { p2EntryText } from "../text/p2-entry";
import "./LinkedWebsites.css";

/**
 * A login's websites on its item page (PWD-2): the saved website, then each website it also fills
 * on (Android's "Fill and link"), each with Open website.
 */
export function LoginWebsites({ entry }: { entry: VaultEntry }) {
  const main = openableUrl(entry.tertiaryValue);
  const packageName = androidPackage(entry.tertiaryValue);
  return <>
    <DetailField label={strings.website} value={entry.tertiaryValue} extra={main ? <OpenWebsiteButton address={main} label={text.openWebsite} /> : undefined} />
    {linkedWebsites(entry.autofillOrigins).map((site, index) => (
      <DetailField key={`${index}:${site.line}`} label={text.alsoFillsOn} value={site.host} copy={false}
        extra={site.origin ? <OpenWebsiteButton address={site.origin} label={text.openSite(site.host)} /> : undefined} />
    ))}
    {packageName && <AppWebsiteSuggestion entry={entry} packageName={packageName} />}
  </>;
}

/**
 * A login saved for an Android app ("android://…@com.hulu.plus/"): when the app's website lists the
 * app as its own (app_websites.rs), offer to link that website so the login fills there too. Nothing
 * changes until Link; a website already linked, or its "www." twin, offers nothing.
 */
function AppWebsiteSuggestion({ entry, packageName }: { entry: VaultEntry; packageName: string }) {
  const { upsertEntry } = useVault();
  const toast = useToast();
  const [origin, setOrigin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setOrigin(null);
    api.appWebsite(packageName).then((found) => { if (live) setOrigin(found); }).catch(() => {});
    return () => { live = false; };
  }, [packageName]);
  if (!origin) return null;
  const host = originHost(origin);
  const twin = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  if (linkedWebsites(entry.autofillOrigins).some((site) => site.host === host || site.host === twin)) return null;
  const added = addLinkedWebsite(entry.autofillOrigins, origin, entry.tertiaryValue);
  if (!added.ok) return null;
  const link = async () => {
    setBusy(true);
    try {
      const saved = await api.saveEntry({ ...entry, autofillOrigins: added.value });
      upsertEntry(saved);
      toast.success(appLoginsText.linked(added.host));
    } catch (failure) {
      toast.error(failure, appLoginsText.couldntLink);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="detail-field app-website-suggestion">
      <div className="detail-field-text">
        <span className="detail-label">{appLoginsText.suggestLabel}</span>
        <span className="detail-value">{added.host}</span>
        <span className="field-hint">{appLoginsText.suggestNote(added.host)}</span>
      </div>
      <div className="detail-actions">
        <Button size="sm" icon={Link2} busy={busy} aria-label={appLoginsText.linkSite(added.host)} onClick={() => void link()}>{appLoginsText.link}</Button>
      </div>
    </div>
  );
}

/** Opens a website in the default browser. Windows checks the address again (website_links.rs). */
function OpenWebsiteButton({ address, label }: { address: string; label: string }) {
  const toast = useToast();
  return <IconButton label={label} icon={ExternalLink} onClick={() => { api.openWebsite(address).catch((failure) => toast.error(failure, text.couldntOpen)); }} />;
}

/**
 * The login editor's "Also fills on": the websites the login fills on besides its own, to remove a
 * wrong one or add one. Changes are saved with the login. `value` is the entry's `autofillOrigins`.
 */
export function LinkedWebsitesField({ value, website, onChange }: { value: string | undefined; website: string; onChange: (value: string) => void }) {
  const sites = linkedWebsites(value);
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const titleId = useId();
  const remove = (index: number) => {
    onChange(removeLinkedWebsite(value, index));
    // The row and its button go, so focus moves to Add website rather than to the page.
    addButton.current?.focus();
  };
  return <>
    {/* Named by the legend's text alone, so the (i) button's name isn't read as part of the group's. */}
    <fieldset className="fieldset linked-websites" aria-labelledby={titleId} aria-describedby={sites.length === 0 ? hintId : undefined}>
      <legend className="p2-heading-info"><span id={titleId}>{text.alsoFillsOn}</span><InfoButton topic={text.alsoFillsOn} title={text.alsoFillsOn}>{text.hint}</InfoButton></legend>
      {sites.length > 0 && (
        <ul className="linked-websites-list">
          {sites.map((site, index) => (
            <li key={`${index}:${site.line}`} className="linked-website">
              <span className="linked-website-host">{site.host}</span>
              <IconButton label={text.removeSite(site.host)} icon={X} size="sm" onClick={() => remove(index)} />
            </li>
          ))}
        </ul>
      )}
      {sites.length === 0 && <p className="field-hint" id={hintId}>{p2EntryText.noOtherWebsites}</p>}
      <Button ref={addButton} size="sm" variant="ghost" icon={Plus} className="linked-websites-add" onClick={() => setAdding(true)}>{text.addWebsite}</Button>
    </fieldset>
    <AddWebsiteDialog open={adding} value={value} website={website} onClose={() => setAdding(false)}
      onAdd={(next) => { onChange(next); setAdding(false); }} />
  </>;
}

/** Adding grants autofill on that website, so the dialog shows the exact host it will fill on before Add. */
function AddWebsiteDialog({ open, value, website, onClose, onAdd }: { open: boolean; value: string | undefined; website: string; onClose: () => void; onAdd: (value: string) => void }) {
  const [input, setInput] = useState("");
  const [tried, setTried] = useState(false);
  useEffect(() => { if (open) { setInput(""); setTried(false); } }, [open]);
  const result = addLinkedWebsite(value, input, website);
  const add = () => { if (result.ok) onAdd(result.value); else setTried(true); };
  return (
    <Dialog open={open} title={text.addTitle} description={text.addDescription} onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{strings.cancel}</Button>
        <Button variant="primary" icon={Plus} onClick={add}>{text.addWebsite}</Button>
      </>}>
      {/* The dialog sits inside the editor's form, so Enter adds the website instead of saving the login. */}
      <TextField label={text.addressLabel} value={input} onValue={setInput} placeholder={text.addressPlaceholder} type="url" inputMode="url"
        autoComplete="off" spellCheck={false} maxLength={2048}
        error={tried && !result.ok ? problemText(result) : undefined}
        hint={result.ok ? text.willOffer(result.host) : undefined}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
    </Dialog>
  );
}

function problemText(result: Extract<AddWebsiteResult, { ok: false }>): string {
  switch (result.error) {
    case "empty": return text.empty;
    case "notHttps": return text.notHttps;
    case "invalid": return text.invalid;
    case "alreadyLinked": return text.alreadyLinked(result.host ?? "");
    case "isItsWebsite": return text.isItsWebsite(result.host ?? "");
    case "full": return text.full(MAX_LINKED_WEBSITES);
  }
}
