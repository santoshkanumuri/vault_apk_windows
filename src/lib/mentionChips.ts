// The look of a mention chip in the note editor (spec: nuvori-build/top15/spec/note-mentions.md). The editor's
// markup holds only `<span class="rn-item" data-item="id">name</span>` (it is compared on every keystroke), so the
// avatar is drawn by style rules keyed by id, the way placed photos are. Every value that goes into a rule is
// checked here, so nothing from a note or a page can write style of its own.

import { isItemId } from "./richNote.ts";

/** What a chip's avatar shows, as the item's lists draw it (components/Display.tsx Avatar). */
export type ChipLook =
  | { kind: "image"; src: string }
  | { kind: "brand"; hex: string; path: string; glyph: string; border: boolean }
  | { kind: "letter"; text: string; background: string; color: string };

const IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const HEX = /^[0-9A-Fa-f]{6}$/;
const COLOR = /^(#[0-9A-Fa-f]{6}|var\(--tint-[0-5]-(bg|fg)\))$/;
const PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9 .,eE+-]+$/;

/** A CSS string literal holding [text], every character written as an escape. */
export function cssString(text: string): string {
  return `"${Array.from(text).map((char) => `\\${char.codePointAt(0)!.toString(16)} `).join("")}"`;
}

/**
 * Style rules for the chips of the items in [looks], by id: the item's avatar before its name. An id that isn't in
 * [looks] (or maps to null) keeps the default rule: a grey chip with no avatar, for an item not on this PC.
 */
export function mentionRules(looks: ReadonlyMap<string, ChipLook | null>): string {
  let css = "";
  for (const [id, look] of looks) {
    if (!isItemId(id) || !look) continue;
    const chip = `.rn-editor .rn-item[data-item="${id}"]`;
    let avatar = "";
    if (look.kind === "image") {
      if (!IMAGE.test(look.src)) continue;
      avatar = `content:"";background:var(--surface-2) url("${look.src}") center/cover no-repeat`;
    } else if (look.kind === "brand") {
      if (!HEX.test(look.hex) || !HEX.test(look.glyph.replace("#", "")) || !PATH.test(look.path)) continue;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 32 32"><path d="${look.path}" fill="#${look.glyph.replace("#", "")}"/></svg>`;
      avatar = `content:"";background:#${look.hex} url("data:image/svg+xml,${encodeURIComponent(svg)}") center/contain no-repeat${look.border ? ";box-shadow:inset 0 0 0 1px var(--hairline)" : ""}`;
    } else {
      if (!COLOR.test(look.background) || !COLOR.test(look.color)) continue;
      avatar = `content:${cssString(look.text.slice(0, 4))};background:${look.background};color:${look.color}`;
    }
    css += `${chip}{background:var(--primary-container);color:var(--on-primary-container)}${chip}::before{${avatar}}`;
  }
  return css;
}
