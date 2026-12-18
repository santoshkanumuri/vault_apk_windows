import { useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { requiredCount, type GeneratorSettings } from "../lib/generator";
import { MINIMUM_RANGE, normalizeSymbols, SYMBOL_PRESETS, symbolPreset, type SymbolPreset } from "../lib/generatorRules";
import { IconButton } from "./Button";
import { SelectField, TextField } from "./Field";
import { MoreDetails } from "./FormParts";
import { generatorOptionsText as text } from "../text/generator-options";
import { p2EntryText } from "../text/p2-entry";

type PresetChoice = SymbolPreset | "custom";

function MinimumCount({ label, value, fewer, more, canAdd, onChange }: { label: string; value: number; fewer: string; more: string; canAdd: boolean; onChange: (value: number) => void }) {
  return (
    <div className="generator-option">
      <span>{label}</span>
      <div className="generator-stepper" role="group" aria-label={label}>
        <IconButton label={fewer} icon={Minus} size="sm" disabled={value <= MINIMUM_RANGE.min} onClick={() => onChange(value - 1)} />
        <output className="generator-count" aria-live="polite">{value}</output>
        <IconButton label={more} icon={Plus} size="sm" disabled={!canAdd} onClick={() => onChange(value + 1)} />
      </div>
    </div>
  );
}

/**
 * Password mode of the generator dialog, below the character sets: which symbols to use (a preset or the user's own
 * set) and at least how many digits and symbols. "None" is the Symbols switch turned off, so the two always agree.
 * The same options as the Android app (ui/GeneratorOptionsUi.kt).
 */
export function GeneratorRuleOptions({ settings, onChange }: { settings: GeneratorSettings; onChange: (patch: Partial<GeneratorSettings>) => void }) {
  // What the user typed. Only a text with at least one symbol changes the settings, so clearing the field to retype
  // it doesn't switch symbols off.
  const [draft, setDraft] = useState(settings.symbolSet);
  useEffect(() => { setDraft((current) => (normalizeSymbols(current) === settings.symbolSet ? current : settings.symbolSet)); }, [settings.symbolSet]);
  const preset = symbolPreset(settings.symbolSet, settings.symbols);
  // Folded away unless it holds a change that is easy to miss: your own symbols, or a minimum above one.
  const [open, setOpen] = useState(() => preset === "custom" || settings.minDigits > 1 || settings.minSymbols > 1);
  // With every other set off, symbols are the last set and stay on, as the Symbols switch does.
  const onlySymbols = settings.symbols && !settings.uppercase && !settings.lowercase && !settings.digits;
  const presets: Array<{ value: PresetChoice; label: string }> = [{ value: "all", label: text.all }, { value: "safe", label: text.safe }];
  if (!onlySymbols) presets.push({ value: "none", label: text.none });
  if (preset === "custom") presets.push({ value: "custom", label: text.custom });
  const pick = (choice: PresetChoice) => {
    if (choice === "custom") return;
    if (choice === "none") { onChange({ symbols: false }); return; }
    setDraft(SYMBOL_PRESETS[choice]);
    onChange({ symbols: true, symbolSet: SYMBOL_PRESETS[choice] });
  };
  const typed = normalizeSymbols(draft);
  // The "at least" counts can grow until the required characters fill the length.
  const room = requiredCount(settings) < settings.length;

  return <div className="generator-more"><MoreDetails open={open} onOpen={setOpen} title={p2EntryText.moreOptions} hint={p2EntryText.moreOptionsHint}>
    <SelectField label={text.symbolsToUse} value={preset} options={presets}
      onValue={(picked) => { const choice = presets.find((option) => option.value === picked)?.value; if (choice) pick(choice); }} />
    {settings.symbols && (
      <TextField label={text.symbols} className="mono" value={draft} spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
        hint={typed ? text.symbolsHint : undefined} error={typed ? undefined : text.symbolsEmpty}
        // The item editor's form holds this dialog: Enter here must not save the item.
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
        onValue={(value) => {
          setDraft(value);
          const next = normalizeSymbols(value);
          if (next) onChange({ symbols: true, symbolSet: next });
        }} />
    )}
    {(settings.digits || settings.symbols) && (
      <div className="generator-options">
        {settings.digits && <MinimumCount label={text.minimumNumbers} value={settings.minDigits} fewer={text.fewerNumbers} more={text.moreNumbers}
          canAdd={room && settings.minDigits < MINIMUM_RANGE.max} onChange={(minDigits) => onChange({ minDigits })} />}
        {settings.symbols && <MinimumCount label={text.minimumSymbols} value={settings.minSymbols} fewer={text.fewerSymbols} more={text.moreSymbols}
          canAdd={room && settings.minSymbols < MINIMUM_RANGE.max} onChange={(minSymbols) => onChange({ minSymbols })} />}
      </div>
    )}
  </MoreDetails></div>;
}
