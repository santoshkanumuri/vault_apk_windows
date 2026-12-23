import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { SlidersHorizontal, Wand2 } from "lucide-react";
import { IconButton } from "../../components/Button";
import { generateWithSavedSettings, PasswordGeneratorDialog } from "../../components/PasswordGenerator";
import { Checkbox, PasswordField, SelectField, TextArea, TextField, Toggle } from "../../components/Field";
import { FormActions, FormSection, MoreDetails } from "../../components/FormParts";
import { StatusBanner } from "../../components/Status";
import { useConfirm } from "../../app/confirm";
import { useRouter } from "../../app/router";
import { useToast } from "../../app/toast";
import { useVault } from "../../app/vault";
import { api, type EntryDraft, type VaultEntry, type VaultGroup } from "../../lib/api";
import { categories, emptyEntry, foldersFor, profileFields, profileFrom, type Category, type Profile } from "../../lib/entries";
import { addressKeys, checkItem, contactKeys, hasMoreDetails, nameToSave, siteName, unusualCodeSettings, type ItemProblems } from "../../lib/itemForm";
import { codeLabel, codesToLink } from "../../lib/linkedCode";
import { LinkedWebsitesField } from "../../components/LinkedWebsites";
import { cx } from "../../lib/format";
import { passwordStrength } from "../../lib/strength";
import { PasswordReuseHint } from "../PasswordHealth";
import { CardEditorPage } from "../cards/CardEditorPage";
import { CodeSetupSection, NewCodeDialog, type SetupFill } from "./CodeSetup";
import { itemFormText as f } from "../../text/item-form";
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

/** Saves the form on Ctrl+S (Cmd+S on a Mac keyboard), as its Save button would. */
export function useSaveShortcut(form: RefObject<HTMLFormElement | null>) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); form.current?.requestSubmit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [form]);
}

type Set = <K extends keyof EntryDraft>(key: K, value: EntryDraft[K]) => void;

/**
 * Add and edit for logins, codes, security questions and autofill profiles. The same shape as the card form:
 * the fields that matter first, in titled sections; notes, tags, folders and favorite folded under More details;
 * Save kept in reach at the bottom. It saves the same fields it always has.
 */
export function ItemEditorPage({ id, category }: { id?: string; category: Category }) {
  const { entries, groups, upsertEntry, refresh } = useVault();
  const router = useRouter();
  const toast = useToast();
  const existing = id ? entries.find((entry) => entry.id === id) : undefined;
  const info = categories[existing ? categoryFromType(existing.type) : category];
  const initial = useMemo<EntryDraft>(() => existing ? { ...existing, groupIds: [...(existing.groupIds ?? [])] } : emptyEntry(info.type), [existing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState<EntryDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [moreOpen, setMoreOpen] = useState(() => hasMoreDetails(initial));
  const form = useRef<HTMLFormElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  // A saved new code is no longer an unsaved form, while its dialog shows.
  const [newCode, setNewCode] = useState<VaultEntry | null>(null);
  useUnsavedGuard(dirty && !busy && !newCode);
  useSaveShortcut(form);

  if (existing?.type === "CARD") return <CardEditorPage id={id} />;
  if (existing?.type === "PASS") return <OtherCardEditRedirect id={existing.id} />;
  if (id && !existing) {
    return <div className="page page-narrow"><StatusBanner kind="warning" title={strings.thisItemIsnTAvailable}>{strings.itMayHaveBeenDeletedOn}</StatusBanner></div>;
  }

  // Problems show once Save has been pressed, and each clears as soon as it's fixed.
  const problems: ItemProblems = tried ? checkItem(draft, existing?.secondaryValue) : {};
  const say = (key: keyof ItemProblems) => { const problem = problems[key]; return problem ? f.problems[problem] : undefined; };
  const set: Set = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const folders = foldersFor(groups, info.type);
  const type = info.type;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (newCode) return;
    setTried(true);
    if (Object.values(checkItem(draft, existing?.secondaryValue)).some(Boolean)) {
      window.setTimeout(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
      return;
    }
    setBusy(true);
    try {
      const saved = await api.saveEntry({ ...draft, title: nameToSave(draft) });
      upsertEntry(saved);
      setDraft(saved);
      toast.success(codeText.saved2(capitalize(info.singular)));
      router.setGuard(null);
      if (existing) await router.back();
      else if (saved.type === "AUTHENTICATOR") { setNewCode(saved); setBusy(false); }
      else await router.navigate({ page: "item", id: saved.id }, { replace: true });
      void refresh();
    } catch (failure) {
      toast.error(failure, codeText.couldnTSaveThisItem);
      setBusy(false);
    }
  };

  const moreParts = [type === "PASSWORD" && f.linkedWebsites, f.notes, f.tags, folders.length > 0 && f.folders, f.favorite].filter((part): part is string => Boolean(part));
  const anyProblem = Object.values(problems).some(Boolean);

  return (
    <div className="page page-narrow">
      <form ref={form} className="fp-form" onSubmit={(event) => void save(event)} noValidate aria-busy={busy}>
        {anyProblem && <StatusBanner kind="error">{codeText.checkTheHighlightedFields}</StatusBanner>}
        {type === "PASSWORD" && <LoginFields draft={draft} set={set} say={say} codes={codesToLink(entries)} isNew={!existing} />}
        {type === "AUTHENTICATOR" && <CodeFields draft={draft} set={set} say={say} isNew={!existing} />}
        {type === "QUESTION" && <QuestionFields draft={draft} set={set} say={say} isNew={!existing} />}
        {type === "AUTOFILL" && <ProfileFields draft={draft} set={set} say={say} isNew={!existing} />}

        <MoreDetails open={moreOpen} onOpen={setMoreOpen} hint={f.moreHint(moreParts)}>
          {type === "PASSWORD" && <LinkedWebsitesField value={draft.autofillOrigins} website={draft.tertiaryValue} onChange={(v) => set("autofillOrigins", v)} />}
          <TextArea label={strings.notes} value={draft.notes} onValue={(v) => set("notes", v)} rows={3} />
          <TextField label={strings.tags} value={draft.tags} onValue={(v) => set("tags", v)} placeholder={strings.workTravel} hint={strings.separateWithCommas} />
          <FolderChecks folders={folders} chosen={draft.groupIds} onChange={(ids) => set("groupIds", ids)} />
          <div className="p2-switch-row"><span>{strings.favorite}</span><Toggle label={strings.favorite} checked={draft.favorite} onChange={(checked) => set("favorite", checked)} /></div>
        </MoreDetails>

        <FormActions saveLabel={existing ? codeText.saveChanges : codeText.save(info.singular)} busy={busy} onCancel={() => void router.back()} />
      </form>
      <NewCodeDialog code={newCode} onClose={() => { const id = newCode?.id; setNewCode(null); if (id) void router.navigate({ page: "item", id }, { replace: true }); }} />
    </div>
  );
}

/** The folders an item can go in, as checkboxes. Nothing when there are none. */
export function FolderChecks({ folders, chosen, onChange }: { folders: VaultGroup[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  if (folders.length === 0) return null;
  return (
    <fieldset className="fieldset">
      <legend>{strings.folders}</legend>
      <div className="check-grid">
        {folders.map((folder) => <Checkbox key={folder.id} label={folder.name} checked={chosen.includes(folder.id)}
          onChange={(checked) => onChange(checked ? [...chosen, folder.id] : chosen.filter((value) => value !== folder.id))} />)}
      </div>
    </fieldset>
  );
}

type FieldsProps = { draft: EntryDraft; set: Set; say: (key: keyof ItemProblems) => string | undefined; isNew: boolean };

function LoginFields({ draft, set, say, codes, isNew }: FieldsProps & { codes: VaultEntry[] }) {
  const strength = passwordStrength(draft.secondaryValue);
  const tone = ["error", "warning", "info", "success", "success"][strength.score];
  const [generator, setGenerator] = useState(false);
  const [generateError, setGenerateError] = useState("");
  const site = siteName(draft.tertiaryValue);
  const showCodes = codes.length > 0 || Boolean(draft.linkedAuthenticatorId);
  // One click uses the settings last chosen in the generator on this PC.
  const quickGenerate = () => generateWithSavedSettings().then((value) => { setGenerateError(""); set("secondaryValue", value); },
    () => setGenerateError(codeText.couldnTGenerateAPassphraseOpen));
  return <>
    <FormSection title={f.signInSection}>
      <TextField label={strings.website} value={draft.tertiaryValue} onValue={(v) => set("tertiaryValue", v)} placeholder={strings.httpsExampleCom} type="url" inputMode="url" spellCheck={false} autoComplete="off" autoFocus={isNew} />
      <TextField label={strings.usernameOrEmail} value={draft.primaryValue} onValue={(v) => set("primaryValue", v)} autoComplete="off" spellCheck={false} autoCapitalize="off" />
      <PasswordField label={strings.password} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v)} error={say("secondaryValue") || generateError || undefined} autoComplete="new-password" required
        trailing={<span className="password-tools">
          <button type="button" className="link-button" onClick={() => void quickGenerate()}><Wand2 aria-hidden="true" /> {f.generate}</button>
          <IconButton label={strings.generatorOptions} icon={SlidersHorizontal} size="sm" onClick={() => setGenerator(true)} />
        </span>} />
      <PasswordGeneratorDialog open={generator} onClose={() => setGenerator(false)} onUse={(value) => { setGenerator(false); setGenerateError(""); set("secondaryValue", value); }} />
      {draft.secondaryValue && (
        <div className="strength compact">
          <div className={cx("strength-bar", `tone-${tone}`)} aria-hidden="true">{[0, 1, 2, 3].map((index) => <span key={index} className={cx(index < Math.max(1, strength.score) && "is-on")} />)}</div>
          <span className="strength-label">{strength.label}</span>
        </div>
      )}
      <PasswordReuseHint id={draft.id} title={draft.title} website={draft.tertiaryValue} password={draft.secondaryValue} />
    </FormSection>
    <FormSection title={showCodes ? f.nameAndCodeSection : f.nameSection}>
      <TextField label={f.name} value={draft.title} onValue={(v) => set("title", v)} error={say("title")} placeholder={site || "e.g. GitHub"}
        hint={site && !draft.title.trim() ? f.nameFromSite(site) : undefined} maxLength={300} />
      {/* "Linked code", as on the phone: this login shows that code's one-time code too. */}
      {showCodes && (
        <SelectField label={strings.linkedCode} value={draft.linkedAuthenticatorId} onValue={(v) => set("linkedAuthenticatorId", v)}
          info={{ title: strings.linkedCode, text: strings.theCodeNuvoriShowsWithThis }}
          options={[{ value: "", label: strings.noCode }, ...codes.map((code) => ({ value: code.id, label: codeLabel(code) }))]} />
      )}
    </FormSection>
  </>;
}

function CodeFields({ draft, set, say, isNew }: FieldsProps) {
  const settingsProblem = Boolean(say("totpDigits") || say("totpPeriod"));
  const [settingsOpen, setSettingsOpen] = useState(() => unusualCodeSettings(draft));
  // A setup QR or link fills every field, as scanning does on the phone; unusual settings show.
  const fill = (setup: SetupFill) => {
    set("title", setup.title);
    set("primaryValue", setup.primaryValue);
    set("secondaryValue", setup.secondaryValue);
    set("totpAlgorithm", setup.totpAlgorithm);
    set("totpDigits", setup.totpDigits);
    set("totpPeriod", setup.totpPeriod);
    if (unusualCodeSettings({ ...draft, ...setup })) setSettingsOpen(true);
  };
  const fields = (
    <FormSection title={f.codeSection}>
      <TextField label={codeText.service} value={draft.title} onValue={(v) => set("title", v)} error={say("title")} placeholder="e.g. GitHub" autoFocus={isNew} required maxLength={300} />
      <TextField label={strings.account} value={draft.primaryValue} onValue={(v) => set("primaryValue", v)} placeholder={strings.nameExampleCom} autoComplete="off" spellCheck={false} autoCapitalize="off" />
      <PasswordField label={strings.setupKey} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v.replace(/[\s-]/g, "").toUpperCase())} error={say("secondaryValue")} info={{ title: strings.setupKey, text: strings.theTextKeyShownUnderThe }} autoComplete="off" spellCheck={false} required />
      <MoreDetails open={settingsOpen || settingsProblem} onOpen={setSettingsOpen} title={strings.codeSettings} hint={f.codeSettingsHint}>
        <div className="field-row three">
          <SelectField label={strings.algorithm} value={draft.totpAlgorithm} onValue={(v) => set("totpAlgorithm", v)} options={[{ value: "SHA1", label: "SHA1" }, { value: "SHA256", label: "SHA256" }, { value: "SHA512", label: "SHA512" }]} />
          <TextField label={strings.digits} type="number" inputMode="numeric" min={6} max={8} value={String(draft.totpDigits)} onValue={(v) => set("totpDigits", Number(v))} error={say("totpDigits")} />
          <TextField label={strings.periodS} type="number" inputMode="numeric" min={1} max={300} value={String(draft.totpPeriod)} onValue={(v) => set("totpPeriod", Number(v))} error={say("totpPeriod")} />
        </div>
      </MoreDetails>
    </FormSection>
  );
  return isNew ? <CodeSetupSection onFill={fill}>{fields}</CodeSetupSection> : fields;
}

function QuestionFields({ draft, set, say, isNew }: FieldsProps) {
  return (
    <FormSection title={f.questionSection}>
      <TextField label={strings.question} value={draft.primaryValue} onValue={(v) => set("primaryValue", v)} error={say("primaryValue")} autoFocus={isNew} required />
      <PasswordField label={strings.answer} value={draft.secondaryValue} onValue={(v) => set("secondaryValue", v)} error={say("secondaryValue")} autoComplete="off" spellCheck={false} required />
      <TextField label={f.name} value={draft.title} onValue={(v) => set("title", v)} error={say("title")} placeholder="e.g. Bank" maxLength={300}
        hint={draft.primaryValue.trim() && !draft.title.trim() ? f.nameFromQuestion : undefined} />
    </FormSection>
  );
}

function ProfileFields({ draft, set, say, isNew }: FieldsProps) {
  const profile = profileFrom(draft.primaryValue);
  const update = (key: keyof Profile, value: string) => set("primaryValue", JSON.stringify({ ...profile, [key]: value }));
  const label = (key: keyof Profile) => profileFields.find(([field]) => field === key)?.[1] ?? key;
  // A birth date is picked from a calendar and kept as "YYYY-MM-DD", the form every device and the extension read.
  const today = new Date().toISOString().slice(0, 10);
  const field = (key: keyof Profile, wide: boolean) => key === "birthDate" ? (
    <TextField key={key} label={label(key)} value={profile.birthDate} onValue={(v) => update(key, v)} autoComplete="off" type="date" min="1900-01-01" max={today} />
  ) : (
    <TextField key={key} label={label(key)} value={profile[key]} onValue={(v) => update(key, v)} autoComplete="off"
      type={key === "email" ? "email" : key === "phone" ? "tel" : "text"} inputMode={key === "email" ? "email" : key === "phone" ? "tel" : undefined}
      spellCheck={key === "email" ? false : undefined} autoCapitalize={key === "email" ? "off" : "words"} fieldClassName={wide ? "span-2" : undefined} />
  );
  const empty = say("primaryValue");
  return <>
    <FormSection title={f.profileSection}>
      <TextField label={strings.profileName} value={draft.title} onValue={(v) => set("title", v)} error={say("title")} placeholder={strings.eGHome} autoFocus={isNew} required maxLength={300} />
      {empty && <StatusBanner kind="error">{empty}</StatusBanner>}
    </FormSection>
    <FormSection title={f.contactSection}>
      <div className="field-row">{contactKeys.map((key) => field(key, key === "name"))}</div>
    </FormSection>
    <FormSection title={f.addressSection}>
      <div className="field-row">{addressKeys.map((key) => field(key, key === "address1" || key === "address2"))}</div>
    </FormSection>
  </>;
}

/** An other card is edited in the wallet, beside its face; this form doesn't know its fields. */
function OtherCardEditRedirect({ id }: { id: string }) {
  const router = useRouter();
  useEffect(() => { void router.navigate({ page: "list", category: "cards", card: id }, { replace: true }); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function categoryFromType(type: EntryDraft["type"]): Category {
  return ({ PASSWORD: "logins", CARD: "cards", AUTHENTICATOR: "codes", QUESTION: "questions", AUTOFILL: "autofill", PASS: "cards" } as const)[type];
}

function capitalize(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); }
