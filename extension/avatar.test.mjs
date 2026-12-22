import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
// The Windows app's own letter and tint (Node strips the TypeScript types on load).
import { hashIndex as appHashIndex, monogram as appMonogram } from "../src/lib/format.ts";

const context = vm.createContext({ atob });
vm.runInContext(readFileSync(new URL("./avatar.js", import.meta.url), "utf8"), context);
const A = context.NuvoriAvatar;

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]).toString("base64");

test("the letter and tint match the Windows app, so a login looks the same everywhere", () => {
  for (const title of ["GitHub", "github", "Work mail", "https://example.com", "", "  ", "élan", "Ñandú", "😀 Fun", "a".repeat(400)]) {
    assert.equal(A.tintIndex(title), appHashIndex(title.toLocaleLowerCase(), 6), title);
    assert.equal(A.monogram(title), appMonogram(title), title);
  }
  // Android's avatarTintIndex gives the same numbers (NuvoriDesign.kt); fixed values guard both.
  assert.equal(A.tintIndex("GitHub"), A.tintIndex("github"));
  assert.equal(A.monogram("https://mail.example.com"), "M");
  assert.equal(A.monogram(""), "?");
  assert.ok(A.tintIndex("anything") >= 0 && A.tintIndex("anything") < A.TINTS);
});

test("an avatar is named by the title, else the username", () => {
  assert.equal(A.nameOf({ title: "GitHub", username: "octocat" }), "GitHub");
  assert.equal(A.nameOf({ title: "", username: "octocat" }), "octocat");
  assert.equal(A.nameOf(null), "");
});

test("only a PNG as the app sends it counts as an icon", () => {
  assert.equal(A.iconText(PNG), PNG);
  assert.deepEqual(Array.from(A.iconBytes(PNG).slice(0, 4)), [137, 80, 78, 71]);
  assert.equal(A.iconText(`data:image/png;base64,${PNG}`), "", "a data URL is not what the app sends");
  assert.equal(A.iconText(Buffer.from("GIF89a-------").toString("base64")), "");
  assert.equal(A.iconText("iVBORw0KGgo!!!!"), "");
  assert.equal(A.iconText(PNG.slice(0, -1)), "", "not a whole base64 text");
  assert.equal(A.iconText("iVBORw0KGgo" + "A".repeat(A.MAX_ICON_TEXT)), "", "larger than 32 KB");
  assert.equal(A.iconText(42), "");
  assert.equal(A.iconBytes(undefined), null);
  assert.equal(A.iconBytes(PNG, () => { throw new Error("bad"); }), null);
});

test("the popup's icon map keeps only site labels with valid icons", () => {
  const map = A.iconMap({ "GitHub.com": PNG, "mail.example.com:8443": PNG, "bad site": PNG, "x.test": "nope", "y.test": 5 });
  assert.deepEqual([...map.keys()], ["github.com", "mail.example.com:8443"]);
  assert.equal(A.iconMap(null).size, 0);
  assert.equal(A.iconMap([PNG]).size, 0);
});
