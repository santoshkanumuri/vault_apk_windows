import { useEffect, useId, useRef, useState } from "react";
import { ExternalLink, Plus, X } from "lucide-react";
import { Button, IconButton } from "./Button";
import { DetailField } from "./DetailField";
import { Dialog } from "./Dialog";
import { TextField } from "./Field";
import { useToast } from "../app/toast";
import { api, type VaultEntry } from "../lib/api";
import { MAX_LINKED_WEBSITES, addLinkedWebsite, linkedWebsites, openableUrl, removeLinkedWebsite, type AddWebsiteResult } from "../lib/websites";
import { strings } from "../strings";
import { linkedWebsitesText as text } from "../text/linked-websites";
import "./LinkedWebsites.css";

/**
 * A login's websites on its item page (PWD-2): the saved website, then each website it also fills
 * on (Android's "Fill and link"), each with Open website.
 */
export function LoginWebsites({ entry }: { entry: VaultEntry }) {
  const main = openableUrl(entry.tertiaryValue);
  return <>
    <DetailField label={strings.website} value={entry.tertiaryValue} extra={main ? <OpenWebsiteButton address={main} label={text.openWebsite} /> : undefined} />
    {linkedWebsites(entry.autofillOrigins).map((site, index) => (
      <DetailField key={`${index}:${site.line}`} label={text.alsoFillsOn} value={site.host} copy={false}
        extra={site.origin ? <OpenWebsiteButton address={site.origin} label={text.openSite(site.host)} /> : undefined} />
    ))}
  </>;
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
  const remove = (index: number) => {
    onChange(removeLinkedWebsite(value, index));
    // The row and its button go, so focus moves to Add website rather than to the page.
    addButton.current?.focus();
  };
  return <>
    <fieldset className="fieldset linked-websites" aria-describedby={hintId}>
      <legend>{text.alsoFillsOn}</legend>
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
      <p className="field-hint" id={hintId}>{sites.length > 0 ? text.hint : text.none}</p>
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
