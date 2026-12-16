// Comparing saved addresses by their values, so the same value is offered once and details that
// are already saved aren't saved again. Pure functions: this file never touches the page, the
// network or storage, and never sees a card.
//
// Nuvori for Windows keeps each address as its own entry, and a sign-up or checkout that filled
// in one new value (a work email, say) used to save the whole form as another address. The app's
// own check counts an address as saved only when one entry holds every value exactly as typed, so
// a site that reformats a phone number ("(512) 555-0100") or a country ("US") added a near copy
// each time. Here values are compared the way a person reads them, one part at a time, and the
// saved entries themselves are never changed.
// eslint-disable-next-line no-unused-vars
var NuvoriProfiles = (() => {
  const PARTS = ["name", "given", "family", "email", "phone", "address1", "address2", "unit", "city", "state", "postalCode", "country"];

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
  const COUNTRY_ALIASES = { usa: "us", unitedstatesofamerica: "us", america: "us", uk: "gb", greatbritain: "gb", england: "gb" };
  let regionNames = null;
  try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch { regionNames = null; }
  const compact = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

  /** A country as a two-letter code where it can be told ("US", "USA", "United States" → "us"), else its letters. */
  function countryKey(text) {
    const letters = compact(text);
    if (COUNTRY_ALIASES[letters]) return COUNTRY_ALIASES[letters];
    if (/^[a-z]{2}$/.test(letters)) return letters;
    if (regionNames) {
      // Two-letter codes whose English name matches ("unitedstates" → "us").
      for (const code of REGION_CODES) {
        try { if (compact(regionNames.of(code.toUpperCase()) || "") === letters) return code; } catch { /* unknown code */ }
      }
    }
    return letters;
  }
  const REGION_CODES = ["us", "ca", "gb", "in", "au", "nz", "ie", "de", "fr", "es", "it", "nl", "be", "ch", "at", "se", "no",
    "dk", "fi", "pt", "pl", "mx", "br", "ar", "jp", "kr", "cn", "sg", "hk", "ae", "za", "ph", "my", "id", "th", "vn", "pk", "bd", "lk", "np", "ng", "ke", "eg", "il", "tr", "sa"];

  /**
   * One part of an address as a person reads it: case, spaces and punctuation don't count; a phone
   * is its last ten digits (with or without the country code); a US ZIP is its first five digits;
   * a US state and a country are the same by name or by code. "" for an empty value.
   */
  function keyOf(part, value) {
    const text = String(value ?? "").normalize("NFKC").trim();
    if (!text) return "";
    switch (part) {
      case "email": return text.toLowerCase();
      case "phone": {
        const digits = text.replace(/\D/g, "");
        return digits.length > 10 ? digits.slice(-10) : digits;
      }
      case "postalCode": {
        const zip = /^(\d{5})(-?\d{4})?$/.exec(text.replace(/\s+/g, ""));
        return zip ? zip[1] : compact(text);
      }
      case "state": {
        const letters = compact(text);
        return US_STATES[letters] ? compact(US_STATES[letters]) : letters;
      }
      case "country": return countryKey(text);
      default: return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    }
  }

  /** The address's values with the name also split in two, as the fields that ask for them see it. */
  function partsOf(values) {
    const source = values && typeof values === "object" ? values : {};
    const words = String(source.name || "").trim().split(/\s+/).filter(Boolean);
    return {
      ...source,
      given: typeof source.given === "string" && source.given ? source.given : words.length > 1 ? words.slice(0, -1).join(" ") : words[0] || "",
      family: typeof source.family === "string" && source.family ? source.family : words.length > 1 ? words[words.length - 1] : "",
    };
  }

  const filledCount = (values) => PARTS.filter((part) => keyOf(part, values?.[part])).length;

  /**
   * The saved addresses to list for a field that holds `part` ("email", "city"…): one row for each
   * different value of that part, from the address that has the most details (the first such
   * address on a tie, in the app's own order). An address without that part is left out while
   * another has one. Without a part (or when no address has it), and for an older app that sends
   * no values, addresses that read the same are listed once. `item.preview` holds the values.
   */
  function uniqueForPart(items, part) {
    const list = Array.isArray(items) ? items : [];
    const valued = part ? list.filter((item) => keyOf(part, partsOf(item?.preview)[part])) : [];
    const pool = valued.length ? valued : list;
    const keyFor = (item) => {
      if (valued.length) return `${part}:${keyOf(part, partsOf(item.preview)[part])}`;
      if (item?.preview && typeof item.preview === "object") {
        return `all:${PARTS.filter((name) => name !== "given" && name !== "family").map((name) => keyOf(name, item.preview[name])).join("|")}`;
      }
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

  /**
   * Whether every value of a captured address is already saved, each part in some saved address
   * (not necessarily the same one). `previews` are the saved addresses' values. A captured name
   * also counts as saved when a saved address has it split as given and family names.
   */
  function alreadySaved(captured, previews) {
    const saved = (Array.isArray(previews) ? previews : []).filter((preview) => preview && typeof preview === "object").map(partsOf);
    if (!saved.length) return false;
    const parts = PARTS.filter((part) => part !== "given" && part !== "family" && keyOf(part, captured?.[part]));
    if (!parts.length) return false;
    return parts.every((part) => {
      const key = keyOf(part, captured[part]);
      return saved.some((preview) => keyOf(part, preview[part]) === key);
    });
  }

  /** The parts of a captured address that no saved address has yet ("email", "phone"…), for the save card. */
  function newParts(captured, previews) {
    const saved = (Array.isArray(previews) ? previews : []).filter((preview) => preview && typeof preview === "object");
    return PARTS.filter((part) => part !== "given" && part !== "family" && keyOf(part, captured?.[part]) &&
      !saved.some((preview) => keyOf(part, preview[part]) === keyOf(part, captured[part])));
  }

  return { keyOf, partsOf, uniqueForPart, alreadySaved, newParts };
})();
