/**
 * Other cards (WALL-1): library, gym, loyalty and transit cards in the wallet, with the barcode on the
 * back. An other card is an item of type PASS that uses fields every item already has: the number in
 * primaryValue, the member name in secondaryValue, an optional expiry in tertiaryValue, the barcode format
 * in fourthValue (not a secret) and the issuer in network. Shared with Android (`OtherCardRules.kt`) through
 * docs/other-cards/barcodes.json. The 1D barcodes are drawn here, offline, module for module as zxing draws
 * them on the phone; QR codes use qrcode.react.
 */

export const OTHER_CARD_TYPE = "PASS";

export type OtherCardBarcode = "CODE_128" | "CODE_39" | "CODABAR" | "EAN_13" | "UPC_A" | "QR_CODE";

export const BARCODES: { token: OtherCardBarcode; label: string }[] = [
  { token: "CODE_128", label: "Code 128" },
  { token: "CODE_39", label: "Code 39" },
  { token: "CODABAR", label: "Codabar" },
  { token: "EAN_13", label: "EAN-13" },
  { token: "UPC_A", label: "UPC-A" },
  { token: "QR_CODE", label: "QR code" },
];

/** A number is kept to this length, as long as any card's barcode can hold. */
export const MAX_NUMBER = 80;

const CODE_39_CHARACTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";
const CODABAR_CHARACTERS = "0123456789-$:/.+";

/** The format a saved card names; null for none, or one a newer version added (the number still shows). */
export function barcodeOf(token: string): OtherCardBarcode | null {
  return BARCODES.find((format) => format.token === token.trim())?.token ?? null;
}

export function barcodeLabel(token: string): string | null {
  return BARCODES.find((format) => format.token === token.trim())?.label ?? null;
}

/** The EAN/UPC check digit of `body` (all digits). */
export function checkDigit(body: string): number {
  let sum = 0;
  [...body].reverse().forEach((char, index) => { sum += Number(char) * (index % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10;
}

function withCheckDigit(digits: string, length: number): string | null {
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === length - 1) return digits + checkDigit(digits);
  if (digits.length === length && checkDigit(digits.slice(0, -1)) === Number(digits[length - 1])) return digits;
  return null;
}

/**
 * The text the barcode holds for `number` in `format`, or null when the number doesn't fit that format.
 * EAN-13 and UPC-A take their check digit from the number when it is there (and it must be right) and
 * add it when it isn't. Code 39 is read in capitals.
 */
export function barcodeText(format: OtherCardBarcode, number: string): string | null {
  const text = number.trim();
  if (!text || text.length > MAX_NUMBER) return null;
  switch (format) {
    case "CODE_128": return [...text].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) <= 126) ? text : null;
    case "CODE_39": { const upper = text.toUpperCase(); return upper.length <= 43 && [...upper].every((char) => CODE_39_CHARACTERS.includes(char)) ? upper : null; }
    case "CODABAR": return [...text].every((char) => CODABAR_CHARACTERS.includes(char)) ? text : null;
    case "EAN_13": return withCheckDigit(text.replace(/[ -]/g, ""), 13);
    case "UPC_A": return withCheckDigit(text.replace(/[ -]/g, ""), 12);
    case "QR_CODE": return text;
  }
}

export function fits(format: OtherCardBarcode, number: string): boolean {
  return barcodeText(format, number) !== null;
}

/** The number as read aloud at a counter: groups of four, as most cards print it. */
export function groupedNumber(number: string): string {
  const text = number.trim();
  if (text.length <= 4 || /\s/.test(text)) return text;
  return text.match(/.{1,4}/g)!.join(" ");
}

/** The last four characters, never the whole number, for faces and lists. */
export function lastFour(number: string): string {
  return number.trim().replace(/\s/g, "").slice(-4);
}

/** Why adding waits: the paired devices that must update first. Null when none must. */
export function waitingLine(devices: string[]): string | null {
  if (devices.length === 0) return null;
  if (devices.length === 1) return `Update Nuvori on ${devices[0]} to add other cards.`;
  if (devices.length === 2) return `Update Nuvori on ${devices[0]} and ${devices[1]} to add other cards.`;
  return `Update Nuvori on your other ${devices.length} devices to add other cards.`;
}

// ---------------------------------------------------------------------------------------------
// One-dimensional barcodes, module for module as zxing 3.5 draws them (no quiet zone).
// ---------------------------------------------------------------------------------------------

/** Bars and spaces from widths, starting with a bar (`true`) or a space. */
function widths(pattern: number[], startBar: boolean): string {
  let out = "";
  let bar = startBar;
  for (const width of pattern) { out += (bar ? "1" : "0").repeat(width); bar = !bar; }
  return out;
}

const CODE_128_PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
].map((pattern) => [...pattern].map(Number));
const CODE_B = 100, CODE_C = 99, START_B = 104, START_C = 105, STOP = 106;

type CType = "uncodable" | "one" | "two";
function cType(value: string, start: number): CType {
  if (start >= value.length) return "uncodable";
  const isDigit = (char: string) => char >= "0" && char <= "9";
  if (!isDigit(value[start])) return "uncodable";
  if (start + 1 >= value.length || !isDigit(value[start + 1])) return "one";
  return "two";
}

/** zxing's choice of code set B or C (`Code128Writer.chooseCode`, without code A or FNC characters). */
function chooseCode(value: string, start: number, oldCode: number): number {
  let lookahead = cType(value, start);
  if (lookahead === "one" || lookahead === "uncodable") return CODE_B;
  if (oldCode === CODE_C) return CODE_C;
  if (oldCode === CODE_B) {
    lookahead = cType(value, start + 2);
    if (lookahead === "uncodable" || lookahead === "one") return CODE_B;
    let index = start + 4;
    while ((lookahead = cType(value, index)) === "two") index += 2;
    return lookahead === "one" ? CODE_B : CODE_C;
  }
  return lookahead === "two" ? CODE_C : CODE_B;
}

function code128(text: string): string {
  const codes: number[] = [];
  let checkSum = 0, checkWeight = 1, codeSet = 0, position = 0;
  while (position < text.length) {
    const next = chooseCode(text, position, codeSet);
    let code: number;
    if (next === codeSet) {
      if (codeSet === CODE_C) { code = Number(text.slice(position, position + 2)); position += 2; }
      else { code = text.charCodeAt(position) - 32; position += 1; }
    } else {
      code = codeSet === 0 ? (next === CODE_C ? START_C : START_B) : next;
      codeSet = next;
    }
    codes.push(code);
    checkSum += code * checkWeight;
    if (position !== 0) checkWeight += 1;
  }
  codes.push(checkSum % 103, STOP);
  return codes.map((code) => widths(CODE_128_PATTERNS[code], true)).join("");
}

const CODE_39_ENCODINGS = [
  0x034, 0x121, 0x061, 0x160, 0x031, 0x130, 0x070, 0x025, 0x124, 0x064,
  0x109, 0x049, 0x148, 0x019, 0x118, 0x058, 0x00d, 0x10c, 0x04c, 0x01c,
  0x103, 0x043, 0x142, 0x013, 0x112, 0x052, 0x007, 0x106, 0x046, 0x016,
  0x181, 0x0c1, 0x1c0, 0x091, 0x190, 0x0d0, 0x085, 0x184, 0x0c4, 0x0a8,
  0x0a2, 0x08a, 0x02a,
];
const CODE_39_ASTERISK = 0x094;

function code39(text: string): string {
  const symbol = (encoding: number) => widths(Array.from({ length: 9 }, (_, i) => (encoding & (1 << (8 - i))) === 0 ? 1 : 2), true);
  let out = symbol(CODE_39_ASTERISK) + "0";
  for (const char of text) out += symbol(CODE_39_ENCODINGS[CODE_39_CHARACTERS.indexOf(char)]) + "0";
  return out + symbol(CODE_39_ASTERISK);
}

const CODABAR_ALPHABET = "0123456789-$:/.+ABCD";
const CODABAR_ENCODINGS = [0x003, 0x006, 0x009, 0x060, 0x012, 0x042, 0x021, 0x024, 0x030, 0x048,
  0x00c, 0x018, 0x045, 0x051, 0x054, 0x015, 0x01a, 0x029, 0x00b, 0x00e];

/** Codabar with zxing's start and stop letter A, a narrow space between characters, wide twice narrow. */
function codabar(text: string): string {
  const symbols = `A${text}A`;
  return [...symbols].map((char) => {
    const code = CODABAR_ENCODINGS[CODABAR_ALPHABET.indexOf(char)];
    let out = "";
    for (let bit = 0; bit < 7; bit++) out += (bit % 2 === 0 ? "1" : "0").repeat(((code >> (6 - bit)) & 1) === 0 ? 1 : 2);
    return out;
  }).join("0");
}

const L_PATTERNS = [[3, 2, 1, 1], [2, 2, 2, 1], [2, 1, 2, 2], [1, 4, 1, 1], [1, 1, 3, 2], [1, 2, 3, 1], [1, 1, 1, 4], [1, 3, 1, 2], [1, 2, 1, 3], [3, 1, 1, 2]];
const FIRST_DIGIT_PARITIES = [0x00, 0x0b, 0x0d, 0x0e, 0x13, 0x19, 0x1c, 0x15, 0x16, 0x1a];

function ean13(digits: string): string {
  const parities = FIRST_DIGIT_PARITIES[Number(digits[0])];
  let out = widths([1, 1, 1], true);
  for (let i = 1; i <= 6; i++) {
    const pattern = L_PATTERNS[Number(digits[i])];
    out += widths(((parities >> (6 - i)) & 1) === 1 ? [...pattern].reverse() : pattern, false);
  }
  out += widths([1, 1, 1, 1, 1], false);
  for (let i = 7; i <= 12; i++) out += widths(L_PATTERNS[Number(digits[i])], true);
  return out + widths([1, 1, 1], true);
}

/**
 * A 1D barcode as one row of modules ("1" a bar), or null when the number doesn't fit `format` (and
 * for QR codes, which are drawn as a square).
 */
export function barcodeModules(format: OtherCardBarcode, number: string): string | null {
  const text = barcodeText(format, number);
  if (text === null) return null;
  switch (format) {
    case "CODE_128": return code128(text);
    case "CODE_39": return code39(text);
    case "CODABAR": return codabar(text);
    case "EAN_13": return ean13(text);
    case "UPC_A": return ean13(`0${text}`);
    case "QR_CODE": return null;
  }
}
