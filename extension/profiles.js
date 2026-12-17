// Comparing saved addresses by their values, so the same value is offered once, details that are
// already saved aren't saved again, and new details can update the address they belong to. Pure
// functions: this file never touches the page, the network or storage, and never sees a card.
//
// The rule is shared with Nuvori for Windows (src-tauri/src/profile_merge.rs) and Android, and all
// three test against the same vectors (shared/profile-merge-vectors.json; the spec is
// nuvori-build/shared/profile-merge/SPEC.md). Change them together.
// eslint-disable-next-line no-unused-vars
var NuvoriProfiles = (() => {
  /**
   * The eleven stored parts of an address, in their fixed order. A birth date is only filled, never
   * captured from a page: it counts for listing each value once and for "most complete".
   */
  const STORED = ["name", "email", "phone", "address1", "address2", "unit", "city", "state", "postalCode", "country", "birthDate"];
  /** The parts a field can ask for: the stored ones plus the name and the birth date split up. */
  const PARTS = ["name", "given", "family", ...STORED.slice(1), "birthDay", "birthMonth", "birthYear"];
  const BIRTH_PARTS = ["birthDay", "birthMonth", "birthYear"];
  const IDENTITY = ["name", "email", "phone", "address1"];

  // --- Tables (SPEC "tables"; the tests check them against the shared vectors file) ---------------
  const US_STATES = {
    al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut",
    de: "delaware", dc: "district of columbia", fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois",
    in: "indiana", ia: "iowa", ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland",
    ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana",
    ne: "nebraska", nv: "nevada", nh: "new hampshire", nj: "new jersey", nm: "new mexico", ny: "new york",
    nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania",
    ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah",
    vt: "vermont", va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming",
    pr: "puerto rico", gu: "guam", vi: "virgin islands",
  };
  const COUNTRIES = {
    us: { callingCode: "1", names: ["united states", "united states of america", "usa", "america"] },
    ca: { callingCode: "1", names: ["canada"] },
    gb: { callingCode: "44", names: ["united kingdom", "uk", "great britain", "britain", "england", "scotland", "wales", "northern ireland"] },
    in: { callingCode: "91", names: ["india", "bharat"] },
    au: { callingCode: "61", names: ["australia"] },
    nz: { callingCode: "64", names: ["new zealand"] },
    ie: { callingCode: "353", names: ["ireland"] },
    de: { callingCode: "49", names: ["germany", "deutschland"] },
    fr: { callingCode: "33", names: ["france"] },
    es: { callingCode: "34", names: ["spain", "espana"] },
    it: { callingCode: "39", names: ["italy", "italia"] },
    nl: { callingCode: "31", names: ["netherlands", "the netherlands", "holland"] },
    be: { callingCode: "32", names: ["belgium"] },
    ch: { callingCode: "41", names: ["switzerland"] },
    at: { callingCode: "43", names: ["austria"] },
    se: { callingCode: "46", names: ["sweden"] },
    no: { callingCode: "47", names: ["norway"] },
    dk: { callingCode: "45", names: ["denmark"] },
    fi: { callingCode: "358", names: ["finland"] },
    pt: { callingCode: "351", names: ["portugal"] },
    pl: { callingCode: "48", names: ["poland"] },
    mx: { callingCode: "52", names: ["mexico"] },
    br: { callingCode: "55", names: ["brazil", "brasil"] },
    ar: { callingCode: "54", names: ["argentina"] },
    jp: { callingCode: "81", names: ["japan"] },
    kr: { callingCode: "82", names: ["south korea", "korea", "republic of korea"] },
    cn: { callingCode: "86", names: ["china"] },
    sg: { callingCode: "65", names: ["singapore"] },
    hk: { callingCode: "852", names: ["hong kong"] },
    ae: { callingCode: "971", names: ["united arab emirates", "uae"] },
    za: { callingCode: "27", names: ["south africa"] },
    ph: { callingCode: "63", names: ["philippines"] },
    my: { callingCode: "60", names: ["malaysia"] },
    id: { callingCode: "62", names: ["indonesia"] },
    th: { callingCode: "66", names: ["thailand"] },
    vn: { callingCode: "84", names: ["vietnam", "viet nam"] },
    pk: { callingCode: "92", names: ["pakistan"] },
    bd: { callingCode: "880", names: ["bangladesh"] },
    lk: { callingCode: "94", names: ["sri lanka"] },
    np: { callingCode: "977", names: ["nepal"] },
    ng: { callingCode: "234", names: ["nigeria"] },
    ke: { callingCode: "254", names: ["kenya"] },
    eg: { callingCode: "20", names: ["egypt"] },
    il: { callingCode: "972", names: ["israel"] },
    tr: { callingCode: "90", names: ["turkey", "turkiye"] },
    sa: { callingCode: "966", names: ["saudi arabia"] },
  };
  const KEEP_TRUNK_ZERO = ["it"];
  const STREET_WORDS = { street: "st", avenue: "ave", road: "rd", drive: "dr", lane: "ln", boulevard: "blvd", court: "ct", place: "pl" };
  const UNIT_WORDS = ["apartment", "apt", "unit", "suite", "flat"];

  // --- Keys ------------------------------------------------------------------------------------------
  const WHITESPACE = /[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/u;
  const trim = (value) => {
    const chars = [...value];
    let start = 0;
    let end = chars.length;
    while (start < end && WHITESPACE.test(chars[start])) start += 1;
    while (end > start && WHITESPACE.test(chars[end - 1])) end -= 1;
    return chars.slice(start, end).join("");
  };
  const fold = (value) => value.normalize("NFKD").replace(/[\u0300-\u036F]/gu, "").toLowerCase();
  const SEPARATORS = /[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E\u00B7\u2010-\u2015\u201C-\u201F\u2026\u3001\u3002]/gu;
  const tokens = (value) => fold(value).replace(/['\u2018\u2019\u02BC.]/gu, "").replace(SEPARATORS, " ").split(" ").filter(Boolean);
  const text = (value) => typeof value === "string" ? trim(value) : "";

  const STATE_KEYS = new Map();
  for (const [code, name] of Object.entries(US_STATES)) { STATE_KEYS.set(code, code); STATE_KEYS.set(tokens(name).join(""), code); }
  const COUNTRY_KEYS = new Map();
  for (const [code, { names }] of Object.entries(COUNTRIES)) {
    COUNTRY_KEYS.set(code, code);
    for (const name of names) COUNTRY_KEYS.set(tokens(name).join(""), code);
  }

  function countryKey(value) {
    const compact = tokens(text(value)).join("");
    return COUNTRY_KEYS.get(compact) ?? compact;
  }

  /** A phone's key in a country (SPEC 2.3), or "". */
  function phoneKey(value, country) {
    const typed = text(value).normalize("NFKD").replaceAll("(0)", "");
    let digits = typed.replace(/[^0-9]/g, "");
    if (!digits) return "";
    if (typed.startsWith("+")) return `+${digits}`;
    if (digits.startsWith("00")) return `+${digits.slice(2)}`;
    const code = countryKey(country);
    const callingCode = Object.hasOwn(COUNTRIES, code) ? COUNTRIES[code].callingCode : "";
    if (!callingCode) return `#${digits}`;
    if (callingCode === "1") { if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1); }
    else if (digits.startsWith("0") && !KEEP_TRUNK_ZERO.includes(code)) digits = digits.slice(1);
    return `+${callingCode}${digits}`;
  }

  function validBirthDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const [year, month, day] = match.slice(1).map(Number);
    if (year < 1900 || year > 2100 || month < 1 || month > 12) return false;
    return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  /**
   * One part of an address as a person reads it ("" when empty). `country` is the country part of
   * the same address; only a phone uses it (a number written without its country code).
   */
  function keyOf(part, value, country = "") {
    const typed = text(value);
    if (!typed) return "";
    switch (part) {
      case "email": return typed.toLowerCase();
      case "phone": return phoneKey(typed, country);
      case "postalCode": {
        const squeezed = [...typed].filter((char) => !WHITESPACE.test(char)).join("");
        const zip = /^([0-9]{5})(-?[0-9]{4})?$/.exec(squeezed);
        return zip ? zip[1] : tokens(typed).join("");
      }
      case "state": {
        const compact = tokens(typed).join("");
        return STATE_KEYS.get(compact) ?? compact;
      }
      case "country": return countryKey(typed);
      case "address1": case "address2": case "unit": {
        const words = tokens(typed).map((word) => Object.hasOwn(STREET_WORDS, word) ? STREET_WORDS[word] : word);
        const kept = words.filter((word) => !UNIT_WORDS.includes(word));
        return (kept.length ? kept : words).join(" ");
      }
      // A real day, "YYYY-MM-DD" in 1900-2100, as stored; anything else counts as empty.
      case "birthDate": return validBirthDate(typed) ? typed : "";
      default: return tokens(typed).join(" ");
    }
  }

  const valuesOf = (values) => values && typeof values === "object" ? values : {};
  /** Whether two addresses hold the same value for `part` (a phone reads each in its own country, or the other's). */
  function samePart(part, a, b) {
    const left = valuesOf(a);
    const right = valuesOf(b);
    if (part !== "phone") {
      const key = keyOf(part, left[part]);
      return key !== "" && key === keyOf(part, right[part]);
    }
    const leftCountry = countryKey(left.country) || countryKey(right.country);
    const rightCountry = countryKey(right.country) || countryKey(left.country);
    const key = keyOf(part, left.phone, leftCountry);
    return key !== "" && key === keyOf(part, right.phone, rightCountry);
  }

  const ownKey = (values, part) => keyOf(part, valuesOf(values)[part], valuesOf(values).country);
  const filledCount = (values) => STORED.filter((part) => ownKey(values, part)).length;

  /**
   * SPEC 3: what to do with a captured address. `saved` is [{ id, values }]. Answers
   * { result: "already_saved" | "update" | "conflict_update" | "new", target, add, replace }.
   */
  function classify(captured, saved) {
    const capture = valuesOf(captured);
    const profiles = (Array.isArray(saved) ? saved : []).filter((entry) => entry && typeof entry.id === "string");
    const parts = STORED.filter((part) => ownKey(capture, part));
    const none = (result) => ({ result, target: null, add: [], replace: [] });
    if (!parts.length) return none("already_saved");
    if (parts.every((part) => profiles.some((entry) => samePart(part, capture, entry.values)))) return none("already_saved");
    const scored = profiles.map((entry) => {
      const agree = [];
      const missing = [];
      const differ = [];
      for (const part of parts) {
        if (samePart(part, capture, entry.values)) agree.push(part);
        else if (!ownKey(entry.values, part)) missing.push(part);
        else differ.push(part);
      }
      return { id: entry.id, agree, missing, differ, filled: filledCount(entry.values) };
    });
    const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const updates = scored.filter((entry) => !entry.differ.length && entry.agree.some((part) => IDENTITY.includes(part)));
    if (updates.length) {
      updates.sort((a, b) => b.agree.length - a.agree.length || b.filled - a.filled || byId(a, b));
      return { result: "update", target: updates[0].id, add: updates[0].missing, replace: [] };
    }
    const conflicts = scored.filter((entry) => entry.differ.length && (entry.agree.includes("email") ||
      (entry.agree.includes("name") && (entry.agree.includes("address1") || entry.agree.includes("phone")))));
    if (conflicts.length) {
      conflicts.sort((a, b) => b.agree.length - a.agree.length || a.differ.length - b.differ.length || b.filled - a.filled || byId(a, b));
      const best = conflicts[0];
      return { result: "conflict_update", target: best.id, add: best.missing, replace: best.differ };
    }
    return none("new");
  }

  /** SPEC 4: the saved address after an update: listed parts only, nothing cleared, other keys kept. */
  function merge(savedValues, captured, add, replace) {
    const result = { ...valuesOf(savedValues) };
    const capture = valuesOf(captured);
    for (const part of STORED) {
      const value = text(capture[part]);
      if (!value) continue;
      if ((add || []).includes(part) && !text(result[part])) result[part] = value;
      else if ((replace || []).includes(part)) result[part] = value;
    }
    return result;
  }

  /** The address's values with the name split in two and the birth date in its parts, as the fields that ask for them see it. */
  function partsOf(values) {
    const source = valuesOf(values);
    const words = String(source.name || "").trim().split(/\s+/).filter(Boolean);
    const born = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(source.birthDate || ""));
    return {
      ...source,
      ...(born ? { birthYear: born[1], birthMonth: born[2], birthDay: born[3] } : {}),
      given: typeof source.given === "string" && source.given ? source.given : words.length > 1 ? words.slice(0, -1).join(" ") : words[0] || "",
      family: typeof source.family === "string" && source.family ? source.family : words.length > 1 ? words[words.length - 1] : "",
    };
  }

  /**
   * SPEC 5: the saved addresses to list for a field that holds `part` ("email", "city"…; a
   * first- or last-name field counts as the name): one row for each different value, from the
   * address with the most details (the first such address on a tie, in the app's own order). An
   * address without that part is left out while another has one. Without a part (or when no
   * address has it), addresses that read the same are listed once; for an older app that sends no
   * values, rows with the same title and subtitle. `item.preview` holds the values.
   */
  function uniqueForPart(items, part) {
    const list = Array.isArray(items) ? items : [];
    const field = part === "given" || part === "family" ? "name" : BIRTH_PARTS.includes(part) ? "birthDate" : part;
    const valued = STORED.includes(field) ? list.filter((item) => ownKey(item?.preview, field)) : [];
    const pool = valued.length ? valued : list;
    const keyFor = (item) => {
      if (valued.length) return `${field}:${ownKey(item.preview, field)}`;
      if (item?.preview && typeof item.preview === "object") return `all:${STORED.map((name) => ownKey(item.preview, name)).join("|")}`;
      return `row:${String(item?.title || "").trim().toLowerCase()}|${String(item?.subtitle || "").trim().toLowerCase()}`;
    };
    const best = new Map();
    for (const item of pool) {
      const key = keyFor(item);
      const kept = best.get(key);
      if (!kept || filledCount(item?.preview) > filledCount(kept?.preview)) best.set(key, item);
    }
    // Keep the app's order: each value where its first address stood.
    const firstAt = new Map();
    pool.forEach((item, index) => { const key = keyFor(item); if (!firstAt.has(key)) firstAt.set(key, index); });
    return [...best.entries()].sort((a, b) => firstAt.get(a[0]) - firstAt.get(b[0])).map(([, item]) => item);
  }

  const asSaved = (previews) => (Array.isArray(previews) ? previews : [])
    .filter((preview) => preview && typeof preview === "object").map((values, index) => ({ id: String(index), values }));

  /** Whether every value of a captured address is already saved, each part in some saved address. */
  function alreadySaved(captured, previews) {
    const saved = asSaved(previews);
    if (!saved.length || !STORED.some((part) => ownKey(captured, part))) return false;
    return classify(captured, saved).result === "already_saved";
  }

  /** The parts of a captured address that no saved address has yet ("email", "phone"…), for the save card. */
  function newParts(captured, previews) {
    const saved = asSaved(previews);
    return STORED.filter((part) => ownKey(captured, part) && !saved.some((entry) => samePart(part, captured, entry.values)));
  }

  const TABLES = { usStates: US_STATES, countries: COUNTRIES, keepTrunkZero: KEEP_TRUNK_ZERO, streetWords: STREET_WORDS, unitWords: UNIT_WORDS };
  return { STORED, PARTS, TABLES, keyOf, samePart, classify, merge, partsOf, uniqueForPart, alreadySaved, newParts };
})();
