// Font registry: loads brand fonts into HarfBuzz and answers "which font draws
// this character". Environment-agnostic: the caller injects `loadBytes(file)`
// (fetch in the browser, fs in Node tests), so the same engine runs in both.

// Families are variable fonts from google/fonts; a "face" below is a family at a
// fixed weight. Weights mirror the 2025 printshop master (.ai):
// name = Roboto Slab Bold, title = Roboto Bold, everything else = Roboto Medium.
export const FAMILIES = {
  roboto:      { file: 'Roboto-VF.ttf' },
  robotoSlab:  { file: 'RobotoSlab-VF.ttf' },
  notoSans:    { file: 'NotoSans-VF.ttf' },
  // Arabic: Almarai for all Arabic text (Javier, 15 Dec 2026). Static, so one
  // file per weight; the nearest weight is used (500 → Regular, 700 → Bold).
  almarai:     { files: { 400: 'Almarai-Regular.ttf', 700: 'Almarai-Bold.ttf' } },
  notoSC:      { file: 'NotoSansSC-VF.ttf' },   // ~17 MB — only loaded when needed
};

// Scripts we can detect cheaply, and which family covers them when the card
// language's own font does not (e.g. a Chinese name typed on an English card).
const SCRIPT_FALLBACK = [
  { re: /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/, family: 'almarai' },
  { re: /[⺀-鿿豈-﫿＀-￯　-〿]/, family: 'notoSC' },
];

export class FontStore {
  constructor(hb, loadBytes) {
    this.hb = hb;
    this.loadBytes = loadBytes;
    this.families = {};   // name -> { face, blob, unicodes:Set, upem, static }
    this.fonts = {};      // `${family}:${weight}` -> hb.Font
    this.pending = {};
  }

  async ensure(names) {
    await Promise.all(names.map((n) => this.#load(n)));
  }

  #load(name) {
    if (this.families[name]) return Promise.resolve();
    if (!this.pending[name]) {
      const spec = FAMILIES[name];
      // A variable font is one file; a static family has one file per weight.
      const files = spec.files || { 0: spec.file };
      this.pending[name] = Promise.all(Object.entries(files).map(async ([weight, file]) => {
        const blob = new this.hb.Blob(await this.loadBytes(file));
        return [Number(weight), { blob, face: new this.hb.Face(blob, 0) }];
      })).then((entries) => {
        const faces = new Map(entries);
        const first = entries[0][1].face;
        this.families[name] = {
          faces, static: !!spec.files,
          upem: first.upem,
          unicodes: new Set(first.collectUnicodes()),
        };
      });
    }
    return this.pending[name];
  }

  isLoaded(name) { return !!this.families[name]; }

  has(name, codePoint) { return this.families[name].unicodes.has(codePoint); }

  upem(name) { return this.families[name].upem; }

  font(name, weight) {
    const key = `${name}:${weight}`;
    if (!this.fonts[key]) {
      const fam = this.families[name];
      const f = new this.hb.Font(fam.static ? nearestFace(fam.faces, weight) : fam.faces.get(0).face);
      if (!fam.static) f.setVariations([new this.hb.Variation('wght', weight)]);
      this.fonts[key] = f;
    }
    return this.fonts[key];
  }
}

function nearestFace(faces, weight) {
  let best = null;
  for (const [w, entry] of faces) if (!best || Math.abs(w - weight) < Math.abs(best[0] - weight)) best = [w, entry];
  return best[1].face;
}

// Families a set of strings will need, beyond the language's own ones.
export function familiesForText(texts) {
  const need = new Set();
  const all = texts.join('');
  for (const s of SCRIPT_FALLBACK) if (s.re.test(all)) need.add(s.family);
  return [...need];
}

// Fallback order after the style's own family. Roboto first keeps Latin
// digits/emails consistent across languages; Noto covers the rest.
export const FALLBACK_CHAIN = ['roboto', 'notoSans', 'almarai', 'notoSC'];
