import { Fragment, useCallback, useEffect, useId, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  entropyBits, generate, LENGTH_RANGE, normalizeSettings, strengthLabel, WORDS_RANGE,
  type GeneratorSettings, type Separator,
} from "../lib/generator";
import { loadWordList, readGeneratorSettings, saveGeneratorSettings, WORD_COUNT } from "../lib/wordlist";
import { Button, IconButton } from "./Button";
import { GeneratorRuleOptions } from "./GeneratorRuleOptions";
import { spacedSymbols } from "../lib/generatorRules";
import { Dialog } from "./Dialog";
import { Segmented, SelectField, Toggle } from "./Field";
import { StatusBanner } from "./Status";
import { codeText, strings } from "../strings";

/** One click: a new password or passphrase with the settings last used on this PC. */
export async function generateWithSavedSettings(): Promise<string> {
  const settings = readGeneratorSettings();
  return generate(settings, settings.mode === "passphrase" ? await loadWordList() : []);
}

const separatorOptions: ReadonlyArray<{ value: Separator; label: string }> = [
  { value: "-", label: codeText.hyphen }, { value: ".", label: codeText.period }, { value: "_", label: codeText.underscore }, { value: " ", label: codeText.space },
];

/** Display only: a long passphrase wraps after a separator instead of inside a word. */
function Breakable({ value, settings }: { value: string; settings: GeneratorSettings }) {
  if (settings.mode !== "passphrase") return <>{value}</>;
  const parts = value.split(settings.separator);
  return <>{parts.map((part, index) => <Fragment key={index}>{part}{index < parts.length - 1 && <>{settings.separator}<wbr /></>}</Fragment>)}</>;
}

function Option({ label, detail, checked, onChange, disabled }: { label: string; detail?: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <div className="generator-option">
      <span>{label}{detail && <small>{detail}</small>}</span>
      <Toggle label={label} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}

function Range({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  const id = useId();
  return (
    <div className="field">
      <div className="field-label-row"><label htmlFor={id}>{label}</label><span className="generator-count">{value}</span></div>
      <input id={id} className="range" type="range" min={min} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </div>
  );
}

/**
 * Generator options with a live preview. The settings are saved on this PC when the user picks
 * the result, so the one-click Generate button uses them next time.
 */
export function PasswordGeneratorDialog({ open, onClose, onUse }: { open: boolean; onClose: () => void; onUse: (value: string) => void }) {
  const [settings, setSettings] = useState<GeneratorSettings>(readGeneratorSettings);
  const [value, setValue] = useState("");
  const [words, setWords] = useState<readonly string[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { if (open) setSettings(readGeneratorSettings()); }, [open]);

  useEffect(() => {
    if (!open || settings.mode !== "passphrase" || words) return;
    loadWordList().then(setWords, () => setError(codeText.theWordListCouldnTBe));
  }, [open, settings.mode, words]);

  const regenerate = useCallback(() => {
    if (settings.mode === "passphrase" && !words) { setValue(""); return; }
    setValue(generate(settings, words ?? []));
  }, [settings, words]);

  useEffect(() => { if (open) regenerate(); }, [open, regenerate]);

  const change = (patch: Partial<GeneratorSettings>) => { setError(""); setSettings((current) => normalizeSettings({ ...current, ...patch })); };
  const sets = [settings.uppercase, settings.lowercase, settings.digits, settings.symbols].filter(Boolean).length;
  const onlySet = (on: boolean) => on && sets === 1;
  const bits = entropyBits(settings, WORD_COUNT);
  const noun = settings.mode === "passphrase" ? "passphrase" : "password";

  return (
    <Dialog open={open} onClose={onClose} title={strings.generateAPassword} size="md"
      footer={<>
        <Button variant="ghost" onClick={onClose}>{strings.cancel}</Button>
        <Button variant="primary" disabled={!value} onClick={() => { saveGeneratorSettings(settings); onUse(value); }}>{codeText.use(noun)}</Button>
      </>}>
      <div className="form-stack">
        {/* The result first, then what shapes it. */}
        <div className="generator-preview">
          <output className="mono" aria-live="polite" aria-label={codeText.generated(noun)}>{value ? <Breakable value={value} settings={settings} /> : "…"}</output>
          <IconButton label={codeText.new(noun)} icon={RefreshCw} onClick={regenerate} disabled={!value} />
        </div>
        <p className="field-hint">{codeText.aboutBitsOfRandomness(strengthLabel(bits), bits)}</p>
        {error && <StatusBanner kind="error">{error}</StatusBanner>}
        <Segmented label={strings.type} value={settings.mode} onChange={(mode) => change({ mode })}
          options={[{ value: "password", label: strings.password }, { value: "passphrase", label: codeText.passphrase }]} />
        {settings.mode === "password" ? <>
          <Range label={strings.length} value={settings.length} min={LENGTH_RANGE.min} max={LENGTH_RANGE.max} onChange={(length) => change({ length })} />
          <div className="generator-options">
            <Option label={strings.uppercase} detail="A–Z" checked={settings.uppercase} disabled={onlySet(settings.uppercase)} onChange={(uppercase) => change({ uppercase })} />
            <Option label={strings.lowercase} detail="a–z" checked={settings.lowercase} disabled={onlySet(settings.lowercase)} onChange={(lowercase) => change({ lowercase })} />
            <Option label={strings.numbers} detail="0–9" checked={settings.digits} disabled={onlySet(settings.digits)} onChange={(digits) => change({ digits })} />
            <Option label={strings.symbols} detail={spacedSymbols(settings.symbolSet)} checked={settings.symbols} disabled={onlySet(settings.symbols)} onChange={(symbols) => change({ symbols })} />
            <Option label={strings.avoidSimilarCharacters} detail={codeText.leavesOutLIO0} checked={settings.avoidSimilar} onChange={(avoidSimilar) => change({ avoidSimilar })} />
          </div>
          <GeneratorRuleOptions settings={settings} onChange={change} />
        </> : <>
          <Range label={strings.words} value={settings.words} min={WORDS_RANGE.min} max={WORDS_RANGE.max} onChange={(count) => change({ words: count })} />
          <SelectField label={strings.separator} value={settings.separator} options={separatorOptions}
            onValue={(picked) => { const separator = separatorOptions.find((option) => option.value === picked)?.value; if (separator !== undefined) change({ separator }); }} />
          <div className="generator-options">
            <Option label={strings.capitalizeWords} checked={settings.capitalize} onChange={(capitalize) => change({ capitalize })} />
            <Option label={strings.includeANumber} checked={settings.includeNumber} onChange={(includeNumber) => change({ includeNumber })} />
          </div>
        </>}
      </div>
    </Dialog>
  );
}
