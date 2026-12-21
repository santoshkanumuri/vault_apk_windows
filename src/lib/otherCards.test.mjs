// Run with `npm test`. Node strips the TypeScript types of otherCards.ts on load.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { barcodeModules, barcodeOf, barcodeText, checkDigit, fits, groupedNumber, lastFour, waitingLine, OTHER_CARD_TYPE } from "./otherCards.ts";

const vectors = JSON.parse(readFileSync(new URL("../../docs/other-cards/barcodes.json", import.meta.url), "utf8"));

test("every format holds what the vectors shared with Android say, module for module as zxing draws it", () => {
  assert.equal(vectors.type, OTHER_CARD_TYPE);
  assert.ok(vectors.cases.length >= 10);
  for (const item of vectors.cases) {
    const format = barcodeOf(item.format);
    assert.ok(format, item.format);
    assert.equal(barcodeText(format, item.number), item.text, `${item.format} ${item.number}`);
    if (item.modules) assert.equal(barcodeModules(format, item.number), item.modules, `${item.format} ${item.number}`);
    if (item.text === null) assert.equal(barcodeModules(format, item.number), null);
  }
});

/** Decodes Code 128 modules back to text (sets B and C), so any number this PC draws is checked, not only the vectors. */
function readCode128(modules) {
  const runs = [];
  for (let i = 0; i < modules.length;) { let j = i; while (j < modules.length && modules[j] === modules[i]) j++; runs.push(j - i); i = j; }
  const table = ["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232"];
  const codes = [];
  for (let i = 0; i + 6 <= runs.length - 7; i += 6) codes.push(table.indexOf(runs.slice(i, i + 6).join("")));
  let sum = codes[0];
  codes.slice(1, -1).forEach((code, index) => { sum += code * (index + 1); });
  assert.equal(sum % 103, codes[codes.length - 1], "check character");
  let set = codes[0] === 105 ? "C" : "B", text = "";
  for (const code of codes.slice(1, -1)) {
    if (code === 99) set = "C"; else if (code === 100) set = "B";
    else text += set === "C" ? String(code).padStart(2, "0") : String.fromCharCode(code + 32);
  }
  return text;
}

test("Code 128 reads back as the same number, whichever code sets it picks", () => {
  for (const number of ["123456789012", "LIB-00042", "A1", "00012345AB", "1234567", "MEMBER 9 77 12345678 X", "9"]) {
    assert.equal(readCode128(barcodeModules("CODE_128", number)), number);
  }
});

test("EAN and UPC check digits, and numbers that don't fit", () => {
  assert.equal(checkDigit("590123412345"), 7);
  assert.equal(barcodeText("UPC_A", "0360-0029-145"), "036000291452");
  assert.equal(fits("EAN_13", "59012341234AB"), false);
  assert.equal(barcodeText("CODE_128", ""), null);
  assert.equal(barcodeText("QR_CODE", "x".repeat(81)), null);
  assert.equal(barcodeOf("AZTEC"), null);
});

test("numbers read in groups and faces show only the last four", () => {
  assert.equal(groupedNumber("290012345678"), "2900 1234 5678");
  assert.equal(groupedNumber("LIB 42"), "LIB 42");
  assert.equal(lastFour("2900 1234 5678"), "5678");
});

test("the add row names the devices that must update, as Android words it", () => {
  assert.equal(waitingLine([]), null);
  assert.equal(waitingLine(["Pixel"]), "Update Nuvori on Pixel to add other cards.");
  assert.equal(waitingLine(["Pixel", "Tablet"]), "Update Nuvori on Pixel and Tablet to add other cards.");
  assert.equal(waitingLine(["a", "b", "c"]), "Update Nuvori on your other 3 devices to add other cards.");
});
