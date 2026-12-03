// On-screen text of the password generator's symbol and minimum options. Kept out of src/strings.ts to keep merges simple.

export const generatorOptionsText = {
  symbolsToUse: "Symbols to use",
  all: "All",
  safe: "Safe for most sites",
  none: "None",
  custom: "Custom",
  symbols: "Symbols",
  symbolsHint: "Add or remove symbols to match what a website accepts.",
  symbolsEmpty: "Type at least one symbol, or choose None.",
  minimumNumbers: "Minimum numbers",
  minimumSymbols: "Minimum symbols",
  fewerNumbers: "Fewer numbers",
  moreNumbers: "More numbers",
  fewerSymbols: "Fewer symbols",
  moreSymbols: "More symbols",
} as const;
