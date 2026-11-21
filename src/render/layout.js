import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Bitmap } from './bitmap.js';
import { defaultFontBook } from './font.js';
import { defaultSpriteBook } from './sprites.js';
import { pngToBitmap } from './png.js';
import { render as tpl, truthy } from './template.js';

const LAYOUT_DIR = fileURLToPath(new URL('../../layouts/', import.meta.url));

export const SCREEN = { width: 250, height: 122 };

// Layouts are JSON: a list of elements drawn in order. No flexbox, no
// cascade, just coordinates. On a 250x122 screen you can count the pixels.
export class LayoutBook {
  constructor() {
    this.layouts = new Map();
  }

  register(layout) {
    if (!layout?.name) throw new Error('a layout needs a "name"');
    if (!Array.isArray(layout.elements)) throw new Error(`layout "${layout.name}" needs an "elements" array`);
    this.layouts.set(layout.name, layout);
    return this;
  }

  loadDir(dir) {
    if (!existsSync(dir)) return this;
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.json')) continue;
      const layout = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
      layout.name ??= path.basename(file, '.json');
      this.register(layout);
    }
    return this;
  }

  get(name) {
    const l = this.layouts.get(name);
    if (!l) throw new Error(`unknown layout "${name}". Try one of: ${this.names().join(', ')}`);
    return l;
  }

  has(name) {
    return this.layouts.has(name);
  }

  names() {
    return [...this.layouts.keys()].sort();
  }

  list() {
    return this.names().map((n) => {
      const l = this.layouts.get(n);
      return { name: n, description: l.description ?? '', fields: l.fields ?? {}, refresh: l.refresh ?? 0 };
    });
  }
}

export function defaultLayoutBook() {
  return new LayoutBook().loadDir(LAYOUT_DIR);
}

export class Renderer {
  constructor({ fonts = defaultFontBook(), sprites = defaultSpriteBook(), layouts = defaultLayoutBook(), filters = {}, size = SCREEN } = {}) {
    this.fonts = fonts;
    this.sprites = sprites;
    this.layouts = layouts;
    this.filters = filters;
    this.size = size;
    this.elements = { ...ELEMENTS };
  }

  // Plugins can teach the renderer new element types.
  defineElement(type, draw) {
    this.elements[type] = draw;
  }

  context(packet, extra = {}) {
    const now = extra.now ?? new Date();
    const layout = this.layouts.has(packet.layout) ? this.layouts.get(packet.layout) : null;
    const defaults = layout?.defaults ?? {};
    const data = { ...(defaults.data ?? {}), ...(packet.data ?? {}) };
    // a layout default fills in a field the packet left empty
    const filled = { ...packet };
    for (const [k, v] of Object.entries(defaults)) {
      if (k !== 'data' && (filled[k] === undefined || filled[k] === '')) filled[k] = v;
    }
    return {
      ...filled,
      data,
      ...extra,
      now: now.toISOString(),
      screen: this.size,
    };
  }

  render(packet, extra = {}) {
    const bmp = new Bitmap(this.size.width, this.size.height);
    const layout = this.layouts.get(packet.layout ?? 'message');
    const ctx = this.context(packet, extra);
    this.drawAll(bmp, layout.elements, ctx, 0, 0);
    if (truthy(ctx.invert) || layout.invert) bmp.invert();
    return bmp;
  }

  drawAll(bmp, elements, ctx, ox, oy) {
    for (const el of elements) {
      if (el.when !== undefined && !truthy(this.value(el.when, ctx))) continue;
      if (el.unless !== undefined && truthy(this.value(el.unless, ctx))) continue;
      const draw = this.elements[el.type];
      if (!draw) throw new Error(`unknown element type "${el.type}"`);
      draw.call(this, bmp, this.resolve(el, ctx), ctx, ox, oy);
    }
  }

  value(v, ctx) {
    return tpl(v, ctx, this.filters);
  }

  // Resolve templates in every field except child element lists.
  resolve(el, ctx) {
    const out = {};
    for (const [k, v] of Object.entries(el)) {
      if (k === 'children' || k === 'art') out[k] = v;
      else if (typeof v === 'string') out[k] = this.value(v, ctx);
      else out[k] = v;
    }
    for (const k of ['x', 'y', 'w', 'h', 'r', 'x1', 'y1', 'x2', 'y2', 'value', 'max', 'scale', 'radius', 'thickness', 'maxLines', 'gap']) {
      if (out[k] !== undefined && out[k] !== '') out[k] = Number(out[k]);
    }
    return out;
  }
}

function inkOf(el) {
  return el.ink === undefined ? 1 : Number(el.ink) ? 1 : 0;
}

function drawText(bmp, el, ctx, ox, oy) {
  const text = String(el.text ?? '');
  if (!text) return;
  const x = ox + (el.x ?? 0);
  const y = oy + (el.y ?? 0);
  const w = el.w ?? this.size.width - x;
  const h = el.h ?? this.size.height - y;
  const wrap = el.wrap !== false;
  const candidates = el.fit ?? [el.font ?? 'body'];

  // Pick the biggest font from `fit` that makes the text fit the box.
  let face = candidates[candidates.length - 1];
  let lines = [];
  for (const f of candidates) {
    const ls = wrap ? this.fonts.wrap(text, w, f) : [text];
    const lh = this.fonts.lineHeight(f) + (el.gap ?? 0);
    const tooTall = ls.length * lh - (el.gap ?? 0) > h;
    const tooWide = ls.some((l) => this.fonts.measure(l, f).width > w);
    const tooMany = el.maxLines && ls.length > el.maxLines;
    face = f;
    lines = ls;
    if (!tooTall && !tooWide && !tooMany) break;
  }

  // keep as much of a line as fits with an ellipsis, by code point
  const ellipsize = (line) => {
    const chars = Array.from(line);
    let keep = 0;
    while (keep < chars.length && this.fonts.measure(`${chars.slice(0, keep + 1).join('')}…`, face).width <= w) keep++;
    return `${chars.slice(0, keep).join('').trimEnd()}…`;
  };

  const lh = this.fonts.lineHeight(face) + (el.gap ?? 0);
  const maxLines = Math.max(1, Math.min(el.maxLines ?? Infinity, Math.floor((h + (el.gap ?? 0)) / lh)));
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = ellipsize(lines[maxLines - 1]);
  }
  // an unwrapped line that is still too wide gets cut the same way
  if (!wrap) lines = lines.map((l) => (this.fonts.measure(l, face).width > w ? ellipsize(l) : l));

  const blockH = lines.length * lh - (el.gap ?? 0);
  let ty = y;
  if (el.valign === 'middle') ty = y + Math.floor((h - blockH) / 2);
  else if (el.valign === 'bottom') ty = y + h - blockH;

  for (const line of lines) {
    const lw = this.fonts.measure(line, face).width;
    let tx = x;
    if (el.align === 'center') tx = x + Math.floor((w - lw) / 2);
    else if (el.align === 'right') tx = x + w - lw;
    this.fonts.draw(bmp, line, tx, ty, face, inkOf(el));
    ty += lh;
  }
}

function drawRect(bmp, el, ctx, ox, oy) {
  const opts = {
    fill: el.fill === true || el.fill === 'true',
    radius: el.radius ?? 0,
    thickness: el.thickness ?? 1,
    ink: inkOf(el),
  };
  bmp.rect(ox + el.x, oy + el.y, el.w, el.h, opts);
}

function drawLine(bmp, el, ctx, ox, oy) {
  if (el.dashed) {
    const len = Math.hypot(el.x2 - el.x1, el.y2 - el.y1);
    for (let i = 0; i <= len; i += 4) {
      const t = len ? i / len : 0;
      const t2 = len ? Math.min(len, i + 1) / len : 0;
      bmp.line(
        ox + el.x1 + (el.x2 - el.x1) * t, oy + el.y1 + (el.y2 - el.y1) * t,
        ox + el.x1 + (el.x2 - el.x1) * t2, oy + el.y1 + (el.y2 - el.y1) * t2, inkOf(el),
      );
    }
    return;
  }
  bmp.line(ox + el.x1, oy + el.y1, ox + el.x2, oy + el.y2, inkOf(el));
}

function drawCircle(bmp, el, ctx, ox, oy) {
  bmp.circle(ox + el.x, oy + el.y, el.r ?? 3, { fill: el.fill === true || el.fill === 'true', ink: inkOf(el) });
}

function spriteFor(el) {
  if (el.art) return Bitmap.fromText(Array.isArray(el.art) ? el.art.join('\n') : el.art);
  // a typo in data.icon shouldn't blank the whole screen
  if (!this.sprites.has(el.name)) return el.fallback && this.sprites.has(el.fallback) ? this.sprites.get(el.fallback) : null;
  return this.sprites.get(el.name);
}

function drawSprite(bmp, el, ctx, ox, oy) {
  if (!el.name && !el.art) return;
  const s = spriteFor.call(this, el);
  if (!s) return;
  const scale = el.scale ?? 1;
  let x = ox + (el.x ?? 0);
  let y = oy + (el.y ?? 0);
  if (el.anchor === 'center') {
    x -= Math.floor((s.width * scale) / 2);
    y -= Math.floor((s.height * scale) / 2);
  }
  bmp.blit(s, x, y, { scale, ink: inkOf(el) });
}

// Progress bar. The label is drawn "exclusive or" with whatever is beneath
// it, so it reads white on the filled part and black on the empty part.
function drawBar(bmp, el, ctx, ox, oy) {
  const x = ox + el.x;
  const y = oy + el.y;
  const max = el.max || 100;
  const pct = Math.min(1, Math.max(0, (Number(el.value) || 0) / max));
  const t = el.thickness ?? 1;
  const pad = el.padding ?? t + 1;
  const radius = el.radius ?? 0;

  bmp.rect(x, y, el.w, el.h, { radius, thickness: t });
  const innerW = el.w - pad * 2;
  const fillW = Math.round(innerW * pct);
  if (fillW > 0) {
    if (el.style === 'checker') bmp.pattern(x + pad, y + pad, fillW, el.h - pad * 2, 'checker');
    else bmp.rect(x + pad, y + pad, fillW, el.h - pad * 2, { fill: true, radius: Math.max(0, radius - pad) });
  }

  if (el.label === undefined || el.label === '') return;
  const label = String(el.label);
  const font = el.font ?? 'small';
  const m = this.fonts.measure(label, font);
  const stamp = new Bitmap(m.width, m.height);
  this.fonts.draw(stamp, label, 0, 0, font, 1);
  const lx = x + Math.floor((el.w - m.width) / 2);
  const ly = y + Math.floor((el.h - m.height) / 2) + (el.labelOffset ?? 0);
  for (let sy = 0; sy < stamp.height; sy++) {
    for (let sx = 0; sx < stamp.width; sx++) {
      if (stamp.get(sx, sy)) bmp.set(lx + sx, ly + sy, bmp.get(lx + sx, ly + sy) ? 0 : 1);
    }
  }
}

function drawPattern(bmp, el, ctx, ox, oy) {
  bmp.pattern(ox + el.x, oy + el.y, el.w, el.h, el.kind ?? 'checker');
}

function drawInvert(bmp, el, ctx, ox, oy) {
  bmp.invert(ox + el.x, oy + el.y, el.w, el.h);
}

function drawImage(bmp, el, ctx, ox, oy) {
  if (!el.src) return;
  const src = String(el.src).replace(/^data:image\/png;base64,/, '');
  const img = pngToBitmap(Buffer.from(src, 'base64'), { dither: el.dither !== false });
  const x = ox + (el.x ?? 0);
  const y = oy + (el.y ?? 0);
  const w = el.w ?? img.width;
  const h = el.h ?? img.height;
  // nearest-neighbour fit; senders should really send 250x122 already
  const sx = img.width / w;
  const sy = img.height / h;
  const s = el.fit === 'stretch' ? null : Math.max(sx, sy);
  const dw = s ? Math.round(img.width / s) : w;
  const dh = s ? Math.round(img.height / s) : h;
  const dx = x + Math.floor((w - dw) / 2);
  const dy = y + Math.floor((h - dh) / 2);
  for (let py = 0; py < dh; py++) {
    for (let px = 0; px < dw; px++) {
      const on = img.get(Math.floor((px * img.width) / dw), Math.floor((py * img.height) / dh));
      if (on) bmp.set(dx + px, dy + py, 1);
    }
  }
}

function drawGroup(bmp, el, ctx, ox, oy) {
  this.drawAll(bmp, el.children ?? [], ctx, ox + (el.x ?? 0), oy + (el.y ?? 0));
}

// Repeat children for each item in a list. `as` names the loop variable.
function drawEach(bmp, el, ctx, ox, oy) {
  const items = Array.isArray(el.items) ? el.items : [];
  const dx = el.dx ?? 0;
  const dy = el.dy ?? 0;
  const limit = el.limit ?? items.length;
  items.slice(0, limit).forEach((item, i) => {
    const child = { ...ctx, [el.as ?? 'item']: item, index: i };
    this.drawAll(bmp, el.children ?? [], child, ox + (el.x ?? 0) + dx * i, oy + (el.y ?? 0) + dy * i);
  });
}

const ELEMENTS = {
  text: drawText,
  rect: drawRect,
  line: drawLine,
  circle: drawCircle,
  sprite: drawSprite,
  bar: drawBar,
  pattern: drawPattern,
  invert: drawInvert,
  image: drawImage,
  group: drawGroup,
  each: drawEach,
};
