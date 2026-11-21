import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const FONT_DIR = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));

// Minimal BDF reader. BDF is plain text and every bitmap font on earth can
// be exported to it, which makes it a nice format for people (and agents)
// to drop their own fonts in.
export function parseBDF(source) {
  const lines = source.split(/\r?\n/);
  const font = { glyphs: new Map(), ascent: 0, descent: 0, height: 0, width: 0 };
  let glyph = null;
  let bitmap = null;

  for (const raw of lines) {
    const line = raw.trim();
    const [key, ...rest] = line.split(/\s+/);

    if (bitmap) {
      if (key === 'ENDCHAR') {
        glyph.rows = bitmap;
        if (glyph.code >= 0) font.glyphs.set(glyph.code, glyph);
        glyph = null;
        bitmap = null;
      } else {
        bitmap.push(parseInt(line, 16));
      }
      continue;
    }

    switch (key) {
      case 'FONTBOUNDINGBOX':
        font.width = +rest[0];
        font.height = +rest[1];
        break;
      case 'FONT_ASCENT':
        font.ascent = +rest[0];
        break;
      case 'FONT_DESCENT':
        font.descent = +rest[0];
        break;
      case 'STARTCHAR':
        glyph = { code: -1, advance: font.width, w: 0, h: 0, xoff: 0, yoff: 0, rows: [] };
        break;
      case 'ENCODING':
        if (glyph) glyph.code = +rest[0];
        break;
      case 'DWIDTH':
        if (glyph) glyph.advance = +rest[0];
        break;
      case 'BBX':
        if (glyph) [glyph.w, glyph.h, glyph.xoff, glyph.yoff] = rest.map(Number);
        break;
      case 'BITMAP':
        bitmap = [];
        break;
    }
  }

  if (!font.ascent) font.ascent = font.height;
  font.lineHeight = font.ascent + font.descent;

  // Work out how wide each glyph really is, so we can set text
  // proportionally. Monospace pixel fonts look clunky in headlines.
  for (const g of font.glyphs.values()) {
    const bytes = Math.ceil(g.w / 8) || 1;
    let left = g.w;
    let right = -1;
    for (const row of g.rows) {
      for (let x = 0; x < g.w; x++) {
        if (row & (1 << (bytes * 8 - 1 - x))) {
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
    }
    g.inkLeft = right < 0 ? 0 : left;
    g.inkWidth = right < 0 ? 0 : right - left + 1;
  }
  return font;
}

function glyphPixel(g, x, y) {
  const bytes = Math.ceil(g.w / 8) || 1;
  const row = g.rows[y] ?? 0;
  return (row >> (bytes * 8 - 1 - x)) & 1;
}

export class FontBook {
  constructor() {
    this.fonts = new Map();
    this.aliases = new Map();
  }

  register(name, font) {
    this.fonts.set(name, font);
    return this;
  }

  alias(name, target, options = {}) {
    this.aliases.set(name, { target, ...options });
    return this;
  }

  loadFile(name, file) {
    return this.register(name, parseBDF(readFileSync(file, 'utf8')));
  }

  names() {
    return [...new Set([...this.fonts.keys(), ...this.aliases.keys()])].sort();
  }

  // Returns a "face": a font plus the options it should be drawn with.
  face(spec = 'body') {
    if (typeof spec === 'object' && spec !== null) {
      return { ...this.face(spec.name ?? 'body'), ...stripUndefined(spec), font: this.face(spec.name ?? 'body').font };
    }
    const seen = new Set();
    let name = spec;
    let options = {};
    while (this.aliases.has(name) && !seen.has(name)) {
      seen.add(name);
      const a = this.aliases.get(name);
      options = { ...a, ...options };
      name = a.target;
    }
    const font = this.fonts.get(name);
    if (!font) throw new Error(`unknown font "${spec}". Try one of: ${this.names().join(', ')}`);
    delete options.target;
    return { font, scale: 1, tight: false, bold: false, spacing: 1, ...options, name: spec };
  }

  // Small fonts don't have every symbol. Swap in a close cousin rather
  // than printing a question mark.
  prepare(text, font) {
    let out = '';
    for (const ch of String(text)) {
      const code = ch.codePointAt(0);
      if (font.glyphs.has(code)) out += ch;
      else out += FALLBACKS[ch] ?? ch;
    }
    return out;
  }

  glyphFor(font, ch) {
    const code = ch.codePointAt(0);
    return font.glyphs.get(code) ?? font.glyphs.get(0xfffd) ?? font.glyphs.get(63);
  }

  charWidth(face, ch) {
    const g = this.glyphFor(face.font, ch);
    if (!g) return 0;
    if (!face.tight) return g.advance * face.scale;
    if (ch === ' ') return Math.max(2, Math.round(face.font.width / 2)) * face.scale;
    return (g.inkWidth + face.spacing + (face.bold ? 1 : 0)) * face.scale;
  }

  measure(text, faceSpec) {
    const face = this.face(faceSpec);
    text = this.prepare(text, face.font);
    let w = 0;
    for (const ch of text) w += this.charWidth(face, ch);
    if (face.tight && text.length) w -= face.spacing * face.scale;
    return { width: w, height: face.font.lineHeight * face.scale };
  }

  lineHeight(faceSpec) {
    const face = this.face(faceSpec);
    return (face.font.lineHeight + (face.leading ?? 0)) * face.scale;
  }

  // y is the top of the line box, not the baseline. Easier to lay out.
  draw(bitmap, text, x, y, faceSpec, ink = 1) {
    const face = this.face(faceSpec);
    const { font, scale } = face;
    text = this.prepare(text, font);
    let cx = x;
    for (const ch of text) {
      const g = this.glyphFor(font, ch);
      if (!g) continue;
      const startX = face.tight ? g.inkLeft : 0;
      const top = y + (font.ascent - g.yoff - g.h) * scale;
      const left = cx + (face.tight ? 0 : g.xoff * scale);
      for (let gy = 0; gy < g.h; gy++) {
        for (let gx = startX; gx < g.w; gx++) {
          if (!glyphPixel(g, gx, gy)) continue;
          const px = left + (gx - startX) * scale;
          const py = top + gy * scale;
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale + (face.bold ? 1 : 0); sx++) bitmap.set(px + sx, py + sy, ink);
          }
        }
      }
      cx += this.charWidth(face, ch);
    }
    return cx - x;
  }

  // Greedy word wrap. Words longer than the line get chopped, by code point
  // so an emoji is never split in half. Pieces grow from the front, so the
  // cost depends on the line width, not on the length of the word (a 2000
  // character word used to take seconds).
  wrap(text, maxWidth, faceSpec) {
    const out = [];
    for (const paragraph of String(text).split('\n')) {
      let line = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (this.measure(next, faceSpec).width <= maxWidth) {
          line = next;
          continue;
        }
        if (line) out.push(line);
        const chars = Array.from(word);
        let start = 0;
        for (;;) {
          let end = start + 1;
          while (end < chars.length && this.measure(chars.slice(start, end + 1).join(''), faceSpec).width <= maxWidth) end++;
          if (end === chars.length) break;
          out.push(chars.slice(start, end).join(''));
          start = end;
        }
        line = chars.slice(start).join('');
      }
      out.push(line);
    }
    return out;
  }
}

const FALLBACKS = {
  '•': '·',
  '…': '...',
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
  '\u2013': '-', // en dash
  '\u2014': '-', // em dash
  '×': 'x',
};

function stripUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

// The default set. Names describe the job, not the pixel size, so layouts
// stay readable: "title", "body", "small".
export function defaultFontBook() {
  const book = new FontBook();
  for (const size of ['5x8', '6x12', '8x16', '12x24', '16x32']) {
    const file = path.join(FONT_DIR, `spleen-${size}.bdf`);
    if (existsSync(file)) book.loadFile(`spleen-${size}`, file);
  }
  book
    .alias('tiny', 'spleen-5x8', { tight: true })
    .alias('small', 'spleen-6x12', { tight: true })
    .alias('body', 'spleen-8x16', { tight: true })
    .alias('title', 'spleen-8x16', { tight: true, bold: true })
    .alias('big', 'spleen-12x24', { tight: true })
    .alias('huge', 'spleen-16x32', { tight: true })
    .alias('mono', 'spleen-6x12')
    .alias('mono-small', 'spleen-5x8');
  return book;
}
