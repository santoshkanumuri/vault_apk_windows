// Strong passwords for new-password fields (sign-up and change-password forms).
// Reads a field's `passwordrules` attribute, in the rules language Safari and Apple's
// password-manager-resources use (minlength, maxlength, required, allowed, max-consecutive; the
// classes upper, lower, digit, special, ascii-printable and unicode; [custom] sets), plus the
// field's own maxlength and minlength, and makes a password that fits all of them.
// The usual password is the one Nuvori's generator makes by default (src/lib/generator.ts and the
// Android app's PasswordGenerator.kt): 20 characters with lower and upper case, digits and the
// symbols ! @ # $ % ^ & * - _ = + ?, leaving out l, I, O, 0 and 1.
// Pure: no DOM, storage or network. Randomness comes from crypto.getRandomValues (tests pass a
// fixed source). The background loads this file; tests load it with node:vm.
// eslint-disable-next-line no-unused-vars
var NuvoriPasswordRules = (() => {
  const LOWER = "abcdefghijklmnopqrstuvwxyz";
  const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const DIGIT = "0123456789";
  // Printable ASCII, space to "~". "special" is every one of them that is not a letter or digit,
  // space included, as Apple's parser reads it.
  const PRINTABLE = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)).join("");
  const SPECIAL = [...PRINTABLE].filter((c) => !/[A-Za-z0-9]/.test(c)).join("");
  const SYMBOLS = "!@#$%^&*-_=+?";
  const SIMILAR = "lIO01";
  const DEFAULT_LENGTH = 20;
  const MAX_LENGTH = 128;
  const MAX_RULES_TEXT = 1024;
  const TRIES = 50;
  const NAMED = { lower: LOWER, upper: UPPER, digit: DIGIT, special: SPECIAL };
  const ANY = new Set(["ascii-printable", "unicode"]);

  const unique = (text) => [...new Set(text)].join("");
  const without = (text, drop) => [...text].filter((c) => !drop.includes(c)).join("");
  const within = (text, set) => [...text].filter((c) => set.includes(c)).join("");
  // Nuvori's own classes (similar characters left out), each with the wider class it stands for.
  // Space is never generated: sites often trim it.
  const CLASSES = [
    { nice: without(LOWER, SIMILAR), wide: LOWER },
    { nice: without(UPPER, SIMILAR), wide: UPPER },
    { nice: without(DIGIT, SIMILAR), wide: DIGIT },
    { nice: SYMBOLS, wide: without(SPECIAL, " ") },
  ];
  const PREFERRED = CLASSES.map((entry) => entry.nice).join("");

  /** A whole number written with digits only (spaces around it allowed), or null. */
  function wholeNumber(text) {
    const value = String(text).trim();
    return /^\d{1,6}$/.test(value) ? Number(value) : null;
  }

  /**
   * The characters a rule's value names: "upper, digit, [-.]". Returns { chars, any } or null when
   * the value can't be read. In a [custom] set "-" counts only as its first character and "]]"
   * is a "]" that ends the set, as in Apple's parser; other characters must be printable ASCII.
   */
  function readClasses(value) {
    let chars = "";
    let any = false;
    let items = 0;
    let i = 0;
    const n = value.length;
    const space = () => { while (i < n && /\s/.test(value[i])) i++; };
    space();
    while (i < n) {
      if (value[i] === "[") {
        const first = ++i;
        let closed = false;
        while (i < n) {
          const c = value[i];
          if (c === "]") {
            if (value[i + 1] === "]") { chars += "]"; i++; }
            i++;
            closed = true;
            break;
          }
          if (c >= " " && c <= "~" && (c !== "-" || i === first)) chars += c;
          i++;
        }
        if (!closed) return null;
      } else {
        const start = i;
        while (i < n && /[A-Za-z-]/.test(value[i])) i++;
        const name = value.slice(start, i).toLowerCase();
        if (ANY.has(name)) any = true;
        else if (NAMED[name]) chars += NAMED[name];
        else return null;
      }
      items++;
      space();
      if (i < n) {
        if (value[i] !== ",") return null;
        i++;
        space();
        if (i >= n) return null;
      }
    }
    return items ? { chars: unique(chars), any } : null;
  }

  /**
   * Reads a passwordrules value. Returns { minLength, maxLength, maxConsecutive, required, allowed,
   * malformed }: lengths are 0 when not given; `required` holds one string of characters per
   * required rule; `allowed` is "" when any character is allowed. As in Apple's parser, required
   * characters are also allowed, and only when no rule names characters is everything allowed.
   * `malformed` counts known rules that couldn't be read; unknown rule names are skipped.
   */
  function parse(text) {
    const rules = { minLength: 0, maxLength: 0, maxConsecutive: 0, required: [], allowed: "", malformed: 0 };
    if (typeof text !== "string" || !text.trim()) return rules;
    if (text.length > MAX_RULES_TEXT) { rules.malformed++; return rules; }
    let allowed = "";
    let named = false;
    let any = false;
    let i = 0;
    const n = text.length;
    // To the next ";" that is not inside a [custom] set.
    const toEnd = () => {
      let inSet = false;
      while (i < n) {
        const c = text[i];
        if (inSet) {
          if (c === "]") { inSet = false; if (text[i + 1] === "]") i++; }
        } else if (c === "[") inSet = true;
        else if (c === ";") return;
        i++;
      }
    };
    while (i < n) {
      while (i < n && (/\s/.test(text[i]) || text[i] === ";")) i++;
      if (i >= n) break;
      const start = i;
      while (i < n && /[A-Za-z-]/.test(text[i])) i++;
      const name = text.slice(start, i).toLowerCase();
      while (i < n && /\s/.test(text[i])) i++;
      if (!name || text[i] !== ":") { rules.malformed++; toEnd(); continue; }
      const valueStart = ++i;
      toEnd();
      const value = text.slice(valueStart, i);
      if (name === "minlength" || name === "maxlength" || name === "max-consecutive") {
        const number = wholeNumber(value);
        if (number === null || (number === 0 && name !== "minlength")) { rules.malformed++; continue; }
        if (name === "minlength") rules.minLength = Math.max(rules.minLength, number);
        else if (name === "maxlength") rules.maxLength = rules.maxLength ? Math.min(rules.maxLength, number) : number;
        else rules.maxConsecutive = rules.maxConsecutive ? Math.min(rules.maxConsecutive, number) : number;
      } else if (name === "required" || name === "allowed") {
        const classes = readClasses(value);
        if (!classes || (!classes.any && !classes.chars)) { rules.malformed++; continue; }
        named = true;
        if (classes.any) any = true;
        allowed += classes.chars;
        // "required: ascii-printable" is met by any character.
        if (name === "required" && !classes.any) rules.required.push(classes.chars);
      }
    }
    rules.allowed = named && !any ? unique(allowed) : "";
    return rules;
  }

  /** Fills `count` random 32-bit values. Never anything weaker than crypto.getRandomValues. */
  function secureRandom(count) {
    const values = new Uint32Array(count);
    globalThis.crypto.getRandomValues(values);
    return values;
  }

  /** A uniform integer in [0, bound), rejecting the top values that would favour some results. */
  function randomBelow(bound, random = secureRandom) {
    if (!Number.isInteger(bound) || bound < 1 || bound > 2 ** 32) throw new RangeError("bound");
    const limit = 2 ** 32 - (2 ** 32 % bound);
    for (;;) {
      const value = random(1)[0];
      if (value < limit) return value % bound;
    }
  }

  /** Nuvori's own characters where the set has some, else the set without space. */
  const prefer = (set) => within(set, PREFERRED) || without(set, " ");

  /**
   * What a password must meet: { minLength, maxLength, maxConsecutive, required, allowed } from
   * the parsed rules (or none) and the field's limits.
   */
  function limitsOf(rules, field) {
    const maxima = [rules?.maxLength, field.maxLength].filter((value) => value > 0);
    return {
      minLength: Math.max(rules?.minLength || 0, field.minLength || 0),
      maxLength: maxima.length ? Math.min(...maxima) : 0,
      maxConsecutive: rules?.maxConsecutive || 0,
      required: rules?.required || [],
      allowed: rules?.allowed || "",
    };
  }

  /** True when `password` meets every limit. */
  function fits(password, limits) {
    const chars = [...String(password)];
    if (!chars.length || chars.length < limits.minLength || (limits.maxLength && chars.length > limits.maxLength)) return false;
    if (limits.allowed && chars.some((c) => !limits.allowed.includes(c))) return false;
    if (!limits.allowed && chars.some((c) => c < " " || c > "~")) return false;
    if (limits.required.some((set) => !chars.some((c) => set.includes(c)))) return false;
    if (limits.maxConsecutive) {
      let run = 0;
      for (let index = 0; index < chars.length; index++) {
        run = index && chars[index] === chars[index - 1] ? run + 1 : 1;
        if (run > limits.maxConsecutive) return false;
      }
    }
    return true;
  }

  /** A password that meets `limits`, or "" when none can. */
  function attempt(limits, random) {
    let length = Math.max(DEFAULT_LENGTH, limits.minLength);
    if (limits.maxLength) length = Math.min(length, limits.maxLength);
    if (length < limits.minLength || length < 1 || length > MAX_LENGTH) return "";
    // Each class Nuvori uses, as far as the site allows it; a class with none of Nuvori's own
    // characters falls back to the ones the site does allow (a site that takes only "." and ",").
    const classes = CLASSES.map((entry) => limits.allowed
      ? within(limits.allowed, entry.nice) || within(limits.allowed, entry.wide)
      : entry.nice).filter(Boolean);
    const pool = unique(classes.join(""));
    const required = limits.required.map(prefer);
    if (!pool || required.some((set) => !set) || required.length > length) return "";
    // Required sets first, then one of each class while there is room, then anything allowed.
    const slots = [...required, ...classes.slice(0, length - required.length)];
    while (slots.length < length) slots.push(pool);
    for (let tries = 0; tries < TRIES; tries++) {
      for (let index = slots.length - 1; index > 0; index--) {
        const other = randomBelow(index + 1, random);
        [slots[index], slots[other]] = [slots[other], slots[index]];
      }
      const chars = [];
      let run = 0;
      for (const slot of slots) {
        const previous = chars[chars.length - 1];
        // A run as long as the site allows: the next character must differ.
        const choices = limits.maxConsecutive && run >= limits.maxConsecutive ? without(slot, previous) : slot;
        if (!choices) break;
        const next = choices[randomBelow(choices.length, random)];
        run = next === previous ? run + 1 : 1;
        chars.push(next);
      }
      const password = chars.join("");
      if (chars.length === length && fits(password, limits)) return password;
    }
    return "";
  }

  /** A field limit from the page: a positive whole number, or 0. */
  const fieldLimit = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);

  /**
   * A password for a new-password field. `rules`: its passwordrules text; `maxLength` and
   * `minLength`: its own limits (0 when none). Returns { password, note }: note is "rules" when
   * the site's rules couldn't be read or met, and Nuvori made its usual password instead (still
   * within the field's own limits when they allow one).
   */
  function generate({ rules = "", maxLength = 0, minLength = 0 } = {}, random = secureRandom) {
    const field = { maxLength: fieldLimit(maxLength), minLength: fieldLimit(minLength) };
    const parsed = parse(rules);
    const fitted = attempt(limitsOf(parsed, field), random);
    if (fitted && !parsed.malformed) return { password: fitted, note: "" };
    if (fitted) return { password: fitted, note: "rules" };
    return { password: attempt(limitsOf(null, field), random) || attempt(limitsOf(null, {}), random), note: "rules" };
  }

  return { parse, generate, fits, limitsOf, randomBelow, DEFAULT_LENGTH, SYMBOLS };
})();
