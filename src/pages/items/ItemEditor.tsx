import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Save, SlidersHorizontal, Wand2 } from "lucide-react";
import { Button, IconButton } from "../../components/Button";
import { generateWithSavedSettings, PasswordGeneratorDialog } from "../../components/PasswordGenerator";
import { Checkbox, PasswordField, SelectField, TextArea, TextField } from "../../components/Field";
import { CardColorPicker } from "../../components/CardColorPicker";
import { CardSecurityCodeInput } from "./CardSecurityCode";
import { StatusBanner } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type EntryDraft, type VaultEntry } from "../../lib/api";
import { DEFAULT_CARD_COLOR, defaultCardColor, usedColors } from "../../lib/cardColors";
import { categories, emptyEntry, foldersFor, profileFields, profileFrom, type Category, type Profile } from "../../lib/entries";
import { codeLabel, codesToLink } from "../../lib/linkedCode";
import { LinkedWebsitesField } from "../../components/LinkedWebsites";
import { cx } from "../../lib/format";
import { passwordStrength } from "../../lib/strength";
import { PasswordReuseHint } from "../PasswordHealth";
import { isValidSecret } from "../../lib/totp";
import { codeText, strings } from "../../strings";

/** Registers a "Discard changes?" guard while the form is dirty. */
export function useUnsavedGuard(dirty: boolean) {
  const { setGuard } = useRouter();
  const confirm = useConfirm();
  useEffect(() => {
    if (!dirty) { setGuard(null); return; }
    setGuard(() => confirm({ title: codeText.discardChanges, message: codeText.yourEditsHavenTBeenSaved, confirmLabel: codeText.discard, cancelLabel: codeText.keepEditing, danger: true }));
    return () => setGuard(null);
  }, [dirty, setGuard, confirm]);
}

export function ItemEditorPage({ id, category }: { id?: string; category: Category }) {
  const { entries, groups, upsertEntry, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const existing = id ? entries.find((entry) => entry.id === id) : undefined;
  const info = categories[existing ? categoryFromType(existing.type) : category];
  // A new card starts in the least-used suggested color, as on the phone, so a wallet stays varied.
  const otherCardColors = useMemo(() => entries.filter((item) => item.type === "CARD" && item.id !== existing?.id).map((item) => item.color ?? DEFAULT_CARD_COLOR), [entries, existing?.id]);
  const initial = useMemo<EntryDraft>(() => existing ? { ...existing, groupIds: [...(existing.groupIds ?? [])] }
    : info.type === "CARD" ? { ...emptyEntry(info.type), color: defaultCardColor(otherCardColors) } : emptyEntry(info.type), [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState<EntryDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  useUnsavedGuard(dirty && !busy);

  const set = <K extends keyof EntryDraft>(key: K, value: EntryDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (errors[key as string]) setErrors((current) => ({ ...current, [key as string]: "" }));
  };
  const folders = foldersFor(groups, info.type);
  const type = info.type;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); form.current?.requestSubmit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const validate = (): Record<string, string> => {
    const next: Record<string, string> = {};
    if (!draft.title.trim()) next.title = "Add a name.";
    if (type === "PASSWORD" && !draft.secondaryValue) next.secondaryValue = "Add a password.";
    if (type === "CARD" && draft.primaryValue.replace(/\D/g, "").length < 8) next.primaryValue = "Enter the card number.";
    if (type === "AUTHENTICATOR" && !isValidSecret(draft.secondaryValue)) next.secondaryValue = "Enter a valid setup key (letters A–Z and digits 2–7).";
    if (type === "AUTHENTICATOR" && (draft.totpDigits < 6 || draft.totpDigits > 8)) next.totpDigits = "Use 6 to 8 digits.";
    if (type === "AUTHENTICATOR" && (draft.totpPeriod < 1 || draft.totpPeriod > 300)) next.totpPeriod = "Use 1 to 300 seconds.";
    if (type === "QUESTION" && !draft.primaryValue.trim()) next.primaryValue = "Add the question.";
    if (type === "QUESTION" && !draft.secondaryValue) next.secondaryValue = "Add the answer.";
    if (type === "AUTOFILL" && !Object.values(profileFrom(draft.primaryValue)).some((value) => value.trim())) next.primaryValue = "Enter at least one detail.";
    return next;
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = validate();
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      setFormError(codeText.checkTheHighlightedFields);
      window.setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
      return;
    }
    setBusy(true); setFormError("");
    try {
      const saved = await api.saveEntry({ ...draft, title: draft.title.trim() });
      upsertEntry(saved);
      setDraft(saved);
      toast.success(codeText.saved2(capitalize(info.singular)));
      router.setGuard(null);
      if (existing) await router.back();
      else await router.navigate({ page: "item", id: saved.id }, { replace: true });
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveThisItem);
      setBusy(false);
    }
  };

  if (id && !existing) {
    return <div className="page page-narrow"><StatusBanner kind="warning" title={strings.thisItemIsnTAvailable}>{strings.itMayHaveBeenDeletedOn}</StatusBanner></div>;
  }

  return (
    <div className="page page-narrow">
      <form ref={form} className="card card-padded form-stack" onSubmit={(event) => void save(event)} noValidate>
        {formError && <StatusBanner kind="error">{formError}</StatusBanner>}
        {type === "AUTOFILL" ? <ProfileFields draft={draft} set={set} error={errors.primaryValue} /> : <>
          <TextField label={type === "CARD" ? codeText.cardName : type === "PASSWORD" || type === "AUTHENTICATOR" ? codeText.service : strings.title} value={draft.title} onValue={(v) => set("title", v)} error={errors.title} placeholder={type === "CARD" ? "e.g. Travel card" : type === "PASSWORD" ? "e.g. GitHub" : undefined} autoFocus={!existing} required maxLength={300} />
          {type === "PASSWORD" && <LoginFields draft={draft} set={set} errors={errors} codes={codesToLink(entries)} />}
          {type === "CARD" && <>
            <TextField label={strings.cardNumber} value={draft.primaryValue} onValue={(v) => set("primaryValue", v.replace(/\D/g, "").slice(0, 19))} error={errors.primaryValue} inputMode="numeric" autoComplete="off" className="mono" required />
            <div className="field-row">
              <SelectField label={strings.type} value={draft.cardKind} onValue={(v) => set("cardKind", v as EntryDraft["cardKind"])} options={[{ value: "CREDIT", label: codeText.credit }, { value: "DEBIT", label: codeText.debit }]} />
              <TextField label={strings.network} value={draft.network} onValue={(v) => set("network", v)} placeholder={strings.visaMastercard} />
            </div>
            <TextField label={strings.nameOnCard} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v)} autoComplete="off" />
            <div className="field-row">
              <TextField label={strings.expiry} value={draft.tertiaryValue} onValue={(v) => set("tertiaryValue", formatExpiry(v))} placeholder={strings.mmYy} inputMode="numeric" autoComplete="off" className="mono" />
              <CardSecurityCodeInput id={existing?.id} saved={existing?.hasSecurityCode === true} draft={draft} set={set} />
            </div>
            <CardColorPicker value={draft.color ?? DEFAULT_CARD_COLOR} onChange={(color) => set("color", color)}
              used={usedColors(otherCardColors)} title={draft.title} lastDigits={draft.primaryValue.slice(-4)} />
          </>}
          {type === "AUTHENTICATOR" && <>
            <TextField label={strings.account} value={draft.primaryValue} onValue={(v) => set("primaryValue", v)} placeholder={strings.nameExampleCom} autoComplete="off" />
            <PasswordField label={strings.setupKey} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v.replace(/[\s-]/g, "").toUpperCase())} error={errors.secondaryValue} hint={strings.theTextKeyShownUnderThe} autoComplete="off" required />
            <details className="advanced">
              <summary>{strings.codeSettings}</summary>
              <div className="field-row three">
                <SelectField label={strings.algorithm} value={draft.totpAlgorithm} onValue={(v) => set("totpAlgorithm", v)} options={[{ value: "SHA1", label: "SHA1" }, { value: "SHA256", label: "SHA256" }, { value: "SHA512", label: "SHA512" }]} />
                <TextField label={strings.digits} type="number" min={6} max={8} value={String(draft.totpDigits)} onValue={(v) => set("totpDigits", Number(v))} error={errors.totpDigits} />
                <TextField label={strings.periodS} type="number" min={1} max={300} value={String(draft.totpPeriod)} onValue={(v) => set("totpPeriod", Number(v))} error={errors.totpPeriod} />
              </div>
            </details>
          </>}
          {type === "QUESTION" && <>
            <TextField label={strings.question} value={draft.primaryValue} onValue={(v) => set("primaryValue", v)} error={errors.primaryValue} required />
            <PasswordField label={strings.answer} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v)} error={errors.secondaryValue} autoComplete="off" required />
          </>}
        </>}

        <TextArea label={strings.notes} value={draft.notes} onValue={(v) => set("notes", v)} rows={3} />
        <TextField label={strings.tags} value={draft.tags} onValue={(v) => set("tags", v)} placeholder={strings.workTravel} hint={strings.separateWithCommas} />
        {folders.length > 0 && (
          <fieldset className="fieldset">
            <legend>{strings.folders}</legend>
            <div className="check-grid">
              {folders.map((folder) => <Checkbox key={folder.id} label={folder.name} checked={draft.groupIds.includes(folder.id)}
                onChange={(checked) => set("groupIds", checked ? [...draft.groupIds, folder.id] : draft.groupIds.filter((value) => value !== folder.id))} />)}
            </div>
          </fieldset>
        )}
        <Checkbox label={strings.favorite} checked={draft.favorite} onChange={(checked) => set("favorite", checked)} />

        <div className="form-actions">
          <Button variant="ghost" onClick={() => void router.back()} disabled={busy}>{strings.cancel}</Button>
          <Button variant="primary" type="submit" icon={Save} busy={busy}>{existing ? codeText.saveChanges : codeText.save(info.singular)}</Button>
        </div>
      </form>
    </div>
  );
}

function LoginFields({ draft, set, errors, codes }: { draft: EntryDraft; set: <K extends keyof EntryDraft>(key: K, value: EntryDraft[K]) => void; errors: Record<string, string>; codes: VaultEntry[] }) {
  const strength = passwordStrength(draft.secondaryValue);
  const tone = ["error", "warning", "info", "success", "success"][strength.score];
  const [generator, setGenerator] = useState(false);
  const [generateError, setGenerateError] = useState("");
  // One click uses the settings last chosen in the generator on this PC.
  const quickGenerate = () => generateWithSavedSettings().then((value) => { setGenerateError(""); set("secondaryValue", value); },
    () => setGenerateError(codeText.couldnTGenerateAPassphraseOpen));
  return <>
    <TextField label={strings.usernameOrEmail} value={draft.primaryValue} onValue={(v) => set("primaryValue", v)} autoComplete="off" spellCheck={false} />
    <PasswordField label={strings.password} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v)} error={errors.secondaryValue || generateError || undefined} autoComplete="new-password" required
      trailing={<span className="password-tools">
        <button type="button" className="link-button" onClick={() => void quickGenerate()}><Wand2 aria-hidden="true" /> Generate</button>
        <IconButton label={strings.generatorOptions} icon={SlidersHorizontal} size="sm" onClick={() => setGenerator(true)} />
      </span>} />
    <PasswordGeneratorDialog open={generator} onClose={() => setGenerator(false)} onUse={(value) => { setGenerator(false); setGenerateError(""); set("secondaryValue", value); }} />
    {draft.secondaryValue && (
      <div className="strength compact">
        <div className={cx("strength-bar", `tone-${tone}`)}>{[0, 1, 2, 3].map((index) => <span key={index} className={cx(index < Math.max(1, strength.score) && "is-on")} />)}</div>
        <span className="strength-label">{strength.label}</span>
      </div>
    )}
    <PasswordReuseHint id={draft.id} title={draft.title} website={draft.tertiaryValue} password={draft.secondaryValue} />
    <TextField label={strings.website} value={draft.tertiaryValue} onValue={(v) => set("tertiaryValue", v)} placeholder={strings.httpsExampleCom} type="url" spellCheck={false} />
    <LinkedWebsitesField value={draft.autofillOrigins} website={draft.tertiaryValue} onChange={(v) => set("autofillOrigins", v)} />
    {/* "Linked code", as on the phone: this login shows that code's one-time code too. */}
    {(codes.length > 0 || draft.linkedAuthenticatorId) && (
      <SelectField label={strings.linkedCode} value={draft.linkedAuthenticatorId} onValue={(v) => set("linkedAuthenticatorId", v)}
        hint={strings.theCodeNuvoriShowsWithThis}
        options={[{ value: "", label: strings.noCode }, ...codes.map((code) => ({ value: code.id, label: codeLabel(code) }))]} />
    )}
  </>;
}

function ProfileFields({ draft, set, error }: { draft: EntryDraft; set: <K extends keyof EntryDraft>(key: K, value: EntryDraft[K]) => void; error?: string }) {
  const profile = profileFrom(draft.primaryValue);
  const update = (key: keyof Profile, value: string) => set("primaryValue", JSON.stringify({ ...profile, [key]: value }));
  return <>
    <TextField label={strings.profileName} value={draft.title} onValue={(v) => set("title", v)} placeholder={strings.eGHome} required />
    {error && <StatusBanner kind="error">{error}</StatusBanner>}
    <div className="field-row">
      {profileFields.map(([key, label]) => <TextField key={key} label={label} value={profile[key]} onValue={(v) => update(key, v)} type={key === "email" ? "email" : key === "phone" ? "tel" : "text"} autoComplete="off" fieldClassName={key === "address1" || key === "address2" ? "span-2" : undefined} />)}
    </div>
  </>;
}

function categoryFromType(type: EntryDraft["type"]): Category {
  return ({ PASSWORD: "logins", CARD: "cards", AUTHENTICATOR: "codes", QUESTION: "questions", AUTOFILL: "autofill" } as const)[type];
}

function formatExpiry(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

function capitalize(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); }
