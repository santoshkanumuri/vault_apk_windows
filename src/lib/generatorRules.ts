// Symbol sets, minimum counts and the password builder behind the generator (generator.ts). The Android app
// has the same presets, limits and fitting rule (security/GeneratorRules.kt), and the browser extension's
// sign-up generator uses the same preset names ("all", "safe", "none"): keep them in step.
//
// This file has no imports, so `node --test` can load it directly (src/lib/generatorRules.test.mjs).

/** Every ASCII symbol except space, in display order: the safe set first, then the rest. */
export const ALL_SYMBOLS = "!@#$%^&*-_=+?\"'(),./:;<>[\\]`{|}~";

export type SymbolPreset = "all" | "safe" | "none";

/**
 * Preset names, in the order the generator shows them. "safe" is the set Nuvori has always used: it leaves out
 * quotes, brackets, slashes and other symbols many sites refuse. "none" is the Symbols switch turned off.
 */
export const SYMBOL_PRESETS: Readonly<Record<SymbolPreset, string>> = { all: ALL_SYMBOLS, safe: "!@#$%^&*-_=+?", none: "" };

export const DEFAULT_SYMBOLS = SYMBOL_PRESETS.safe;

/** "At least N numbers" and "At least N symbols": the same range on Android. */
export const MINIMUM_RANGE = { min: 1, max: 10 } as const;

/** The symbols in `text` that a password can use, once each, in ALL_SYMBOLS order. Letters, digits, spaces and the rest are dropped. */
export function normalizeSymbols(text: unknown): string {
  if (typeof text !== "string") return "";
  return [...ALL_SYMBOLS].filter((symbol) => text.includes(symbol)).join("");
}

/** The preset that `set` is exactly ("none" whenever symbols are off), or "custom". */
export function symbolPreset(set: string, symbolsOn: boolean): SymbolPreset | "custom" {
  if (!symbolsOn) return "none";
  const normalized = normalizeSymbols(set);
  const found = (Object.keys(SYMBOL_PRESETS) as SymbolPreset[]).find((name) => SYMBOL_PRESETS[name] !== "" && SYMBOL_PRESETS[name] === normalized);
  return found ?? "custom";
}

/** For display: the symbols with a space between each. */
export function spacedSymbols(set: string): string {
  return [...normalizeSymbols(set)].join(" ");
}

/** One requirement of a generated password: at least `min` characters from `chars`. */
export type CharacterGroup = { chars: string; min: number };

/**
 * Minimum counts that fit in `length`. While they add up to more, the largest count above 1 drops by one (of equal
 * counts, the later one); when every count is 1 or 0, the last required group drops out.
 */
export function fitMinimums(minimums: readonly number[], length: number): number[] {
  const fitted = minimums.map((value) => Math.max(0, value));
  let total = fitted.reduce((sum, value) => sum + value, 0);
  const limit = Math.max(0, length);
  while (total > limit) {
    let index = -1;
    for (let i = 0; i < fitted.length; i++) if (fitted[i] > 1 && (index < 0 || fitted[i] >= fitted[index])) index = i;
    if (index < 0) for (let i = fitted.length - 1; i >= 0 && index < 0; i--) if (fitted[i] > 0) index = i;
    fitted[index]--;
    total--;
  }
  return fitted;
}

/**
 * A random password of `length` characters: each group's minimum drawn from that group, the rest from all groups
 * together (each character once), then a shuffle, so the required characters land at random places. `below(n)` must
 * return a uniform integer in [0, n): generator.ts passes randomBelow, which rejects the values that would favor some results.
 */
export function buildPassword(groups: readonly CharacterGroup[], length: number, below: (bound: number) => number): string {
  const usable = groups.map((group) => ({ chars: [...new Set(group.chars)], min: group.min })).filter((group) => group.chars.length > 0);
  if (usable.length === 0 || length < 1) throw new Error("Nothing to build a password from");
  const pool = [...new Set(usable.flatMap((group) => group.chars))];
  const minimums = fitMinimums(usable.map((group) => group.min), length);
  const chars: string[] = [];
  usable.forEach((group, index) => {
    for (let n = 0; n < minimums[index]; n++) chars.push(group.chars[below(group.chars.length)]);
  });
  while (chars.length < length) chars.push(pool[below(pool.length)]);
  // Fisher-Yates.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = below(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/**
 * log2 of how many strings of `length` characters have at least minimums[i] characters from a set of sizes[i]
 * characters. The sets must not share characters. Counted exactly with exponential generating functions: the
 * coefficient of x^length in the product of (sum over n >= min of size^n x^n / n!), times length!.
 */
export function countBits(sizes: readonly number[], minimums: readonly number[], length: number): number {
  let product = new Array<number>(length + 1).fill(0);
  product[0] = 1;
  sizes.forEach((size, index) => {
    const series = new Array<number>(length + 1).fill(0);
    let term = 1;
    for (let n = 0; n <= length; n++) {
      if (n > 0) term = (term * size) / n;
      if (n >= minimums[index]) series[n] = term;
    }
    const next = new Array<number>(length + 1).fill(0);
    for (let a = 0; a <= length; a++) if (product[a] !== 0) for (let b = 0; b <= length - a; b++) next[a + b] += product[a] * series[b];
    product = next;
  });
  let factorial = 0;
  for (let n = 2; n <= length; n++) factorial += Math.log2(n);
  return Math.log2(product[length]) + factorial;
}
