import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Renderer, LayoutBook, SCREEN } from '../../src/render/layout.js';
import { SpriteBook } from '../../src/render/sprites.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { encodePNG } from '../../src/render/png.js';
import { normalize } from '../../src/packet.js';
import { coreLayoutBook } from '../helpers/index.js';

const ink = (b) => b.pixels.reduce((a, v) => a + v, 0);
const NOW = new Date('2026-05-05T10:00:00Z');

// Bounding box of ink inside a region.
function bbox(b, x0 = 0, y0 = 0, x1 = b.width, y1 = b.height) {
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (b.get(x, y)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// A renderer with only the core layouts plus whatever a test registers, and
// no sprites from disk, so other people's assets can't change the results.
async function renderer() {
  return new Renderer({ layouts: await coreLayoutBook(), sprites: new SpriteBook() });
}

function one(r, name, elements, extra = {}) {
  r.layouts.register({ name, elements, ...extra });
  return name;
}

describe('LayoutBook', () => {
  test('register validates', () => {
    const b = new LayoutBook();
    assert.throws(() => b.register({ elements: [] }), /needs a "name"/);
    assert.throws(() => b.register({ name: 'x' }), /needs an "elements" array/);
  });

  test('unknown layout error lists names', () => {
    const b = new LayoutBook().register({ name: 'b', elements: [] }).register({ name: 'a', elements: [] });
    assert.deepEqual(b.names(), ['a', 'b']);
    assert.throws(() => b.get('zzz'), /unknown layout "zzz". Try one of: a, b/);
  });

  test('list describes fields', async () => {
    const b = await coreLayoutBook();
    const message = b.list().find((l) => l.name === 'message');
    assert.ok(message.description.length > 0);
    assert.ok('body' in message.fields);
    assert.equal(message.refresh, 0);
  });
});

describe('Renderer: core layouts', () => {
  let r;
  before(async () => { r = await renderer(); });

  test('message renders a 250x122 frame', () => {
    const b = r.render(normalize({ title: 'Build', body: 'All green' }));
    assert.equal(b.width, SCREEN.width);
    assert.equal(b.height, SCREEN.height);
    assert.ok(ink(b) > 0);
    // border
    assert.equal(b.get(125, 0), 1);
    assert.equal(b.get(125, 121), 1);
    // filled title bar
    assert.equal(b.get(6, 6), 1);
  });

  test('message without a title has no title bar', () => {
    const b = r.render(normalize({ body: '.' }));
    assert.equal(b.get(6, 6), 0);
  });

  test('rendering is deterministic', () => {
    const p = normalize({ title: 'Same', body: 'every time', from: 'me' });
    assert.ok(r.render(p).equals(r.render(p)));
  });

  test('different text gives a different frame', () => {
    assert.ok(!r.render(normalize({ body: 'one' })).equals(r.render(normalize({ body: 'two' }))));
  });

  test('"from" is drawn bottom right only when set', () => {
    const without = r.render(normalize({ title: 't', body: 'b' }));
    const withFrom = r.render(normalize({ title: 't', body: 'b', from: 'ana' }));
    assert.equal(bbox(without, 120, 106, 246, 119), null);
    const box = bbox(withFrom, 120, 106, 246, 119);
    assert.ok(box && box.x + box.w > 230, 'right aligned');
  });

  test('invert flips every pixel', () => {
    const p = normalize({ body: 'x' });
    const a = r.render(p);
    const b = r.render({ ...p, invert: true });
    for (let i = 0; i < a.pixels.length; i++) assert.equal(a.pixels[i] ^ 1, b.pixels[i]);
  });

  test('quote renders body and author', () => {
    const p = { layout: 'quote', body: 'Less is more', data: { author: 'Mies' } };
    const a = r.render(p);
    const noAuthor = r.render({ ...p, data: {} });
    assert.ok(ink(a) > ink(noAuthor));
    assert.ok(bbox(a, 12, 103, 238, 117));
    assert.equal(bbox(noAuthor, 12, 103, 238, 117), null);
  });

  test('image layout draws a PNG scaled to fit', () => {
    const src = new Bitmap(25, 12);
    src.rect(0, 0, 25, 12, { fill: true });
    const p = normalize({ image: encodePNG(src).toString('base64') });
    assert.equal(p.layout, 'image');
    const b = r.render(p);
    // 25x12 scaled to fit 250x122 -> 250x120, centered vertically
    assert.deepEqual(bbox(b), { x: 0, y: 1, w: 250, h: 120 });
  });

  test('image layout accepts a data: URL', () => {
    const src = new Bitmap(250, 122);
    src.set(10, 10);
    const b = r.render(normalize({ image: `data:image/png;base64,${encodePNG(src).toString('base64')}` }));
    assert.ok(b.equals(src));
  });

  test('image layout with garbage fails loudly', () => {
    assert.throws(() => r.render(normalize({ image: 'bm90IGEgcG5n' })), /not a PNG/);
  });

  test('unknown layout errors', () => {
    assert.throws(() => r.render({ layout: 'nope' }), /unknown layout "nope"/);
  });

  test('layout defaults are merged under packet data', () => {
    one(r, 'with-defaults', [{ type: 'text', x: 0, y: 0, text: '{{data.word}}', font: 'body' }], { defaults: { data: { word: 'WWWW' } } });
    one(r, 'plain-word', [{ type: 'text', x: 0, y: 0, text: 'WWWW', font: 'body' }]);
    one(r, 'plain-ii', [{ type: 'text', x: 0, y: 0, text: 'ii', font: 'body' }]);
    assert.ok(r.render({ layout: 'with-defaults', data: {} }).equals(r.render({ layout: 'plain-word' })));
    assert.ok(r.render({ layout: 'with-defaults', data: { word: 'ii' } }).equals(r.render({ layout: 'plain-ii' })));
  });
});

describe('Renderer: elements', () => {
  let r;
  before(async () => { r = await renderer(); });

  test('when / unless', () => {
    one(r, 'cond', [
      { type: 'rect', when: '{{data.on}}', x: 0, y: 0, w: 4, h: 4, fill: true },
      { type: 'rect', unless: '{{data.on}}', x: 10, y: 0, w: 4, h: 4, fill: true },
    ]);
    const on = r.render({ layout: 'cond', data: { on: true } });
    const off = r.render({ layout: 'cond', data: { on: 'no' } });
    assert.equal(on.get(1, 1), 1);
    assert.equal(on.get(11, 1), 0);
    assert.equal(off.get(1, 1), 0);
    assert.equal(off.get(11, 1), 1);
  });

  test('numeric fields are resolved from templates', () => {
    one(r, 'tpl-rect', [{ type: 'rect', x: '{{data.x}}', y: 0, w: '{{data.w}}', h: 2, fill: true }]);
    const b = r.render({ layout: 'tpl-rect', data: { x: 5, w: 3 } });
    assert.deepEqual(bbox(b), { x: 5, y: 0, w: 3, h: 2 });
  });

  test('text fit picks smaller fonts for longer text', () => {
    const box = { x: 0, y: 0, w: 120, h: 40 };
    one(r, 'fit', [{ type: 'text', ...box, text: '{{body}}', fit: ['huge', 'body', 'tiny'] }]);
    for (const f of ['huge', 'body', 'tiny']) one(r, `fixed-${f}`, [{ type: 'text', ...box, text: '{{body}}', font: f }]);
    const same = (body, font) => r.render({ layout: 'fit', body }).equals(r.render({ layout: `fixed-${font}`, body }));
    assert.ok(same('Hi', 'huge'));
    assert.ok(same('This needs a smaller font', 'body'));
    assert.ok(same('This one is long enough that only the tiny font will do, honestly', 'tiny'));
  });

  test('maxLines truncates with an ellipsis', () => {
    one(r, 'ml', [{ type: 'text', x: 0, y: 0, w: 60, h: 100, text: '{{body}}', font: 'small', maxLines: 2 }]);
    one(r, 'ml-ref', [{ type: 'text', x: 0, y: 0, w: 60, h: 100, text: '{{body}}', font: 'small' }]);
    const body = 'one two three four five six seven eight nine ten';
    const full = bbox(r.render({ layout: 'ml-ref', body }));
    const cut = bbox(r.render({ layout: 'ml', body }));
    const lh = r.fonts.lineHeight('small');
    assert.ok(full.h > 2 * lh, 'reference wraps onto more than two lines');
    assert.ok(cut.h <= 2 * lh);
    assert.ok(cut.w <= 60);
    // the ellipsis is really drawn: compare against the same two lines without it
    const lines = r.fonts.wrap(body, 60, 'small').slice(0, 2);
    one(r, 'ml-plain', [{ type: 'text', x: 0, y: 0, w: 60, h: 100, text: lines.join('\n'), font: 'small' }]);
    assert.ok(!r.render({ layout: 'ml', body }).equals(r.render({ layout: 'ml-plain' })));
  });

  test('text alignment', () => {
    for (const align of ['left', 'center', 'right']) one(r, `al-${align}`, [{ type: 'text', x: 0, y: 0, w: 100, h: 20, text: 'ab', font: 'body', align }]);
    const L = bbox(r.render({ layout: 'al-left' }));
    const C = bbox(r.render({ layout: 'al-center' }));
    const R = bbox(r.render({ layout: 'al-right' }));
    assert.ok(L.x < C.x && C.x < R.x);
    assert.ok(R.x + R.w <= 100 && R.x + R.w >= 95);
  });

  test('empty text draws nothing', () => {
    one(r, 'empty-text', [{ type: 'text', x: 0, y: 0, text: '{{missing}}' }]);
    assert.equal(ink(r.render({ layout: 'empty-text' })), 0);
  });

  test('ink 0 text punches holes', () => {
    one(r, 'white-text', [{ type: 'rect', x: 0, y: 0, w: 60, h: 20, fill: true }, { type: 'text', x: 2, y: 2, text: 'HI', font: 'body', ink: 0 }]);
    assert.ok(ink(r.render({ layout: 'white-text' })) < 60 * 20);
  });

  test('bar fills proportionally and its label is XORed', () => {
    one(r, 'bar', [{ type: 'bar', x: 0, y: 0, w: 102, h: 20, value: '{{data.v}}', label: '{{data.label}}' }]);
    const at = (v, label = '') => r.render({ layout: 'bar', data: { v, label } });
    const empty = at(0);
    const half = at(50);
    const full = at(100);
    const over = at(250);
    assert.ok(ink(empty) < ink(half) && ink(half) < ink(full));
    assert.ok(over.equals(full), 'values are clamped');
    // half bar: inside left is filled, inside right is not
    assert.equal(half.get(10, 10), 1);
    assert.equal(half.get(90, 10), 0);
    // XOR label: on a full bar the label removes ink, on an empty one it adds ink
    assert.ok(ink(at(100, '88%')) < ink(full));
    assert.ok(ink(at(0, '88%')) > ink(empty));
    // label pixels are exactly the complement of the unlabeled bar
    const lab = at(100, '88%');
    let diff = 0;
    for (let i = 0; i < lab.pixels.length; i++) if (lab.pixels[i] !== full.pixels[i]) { diff++; assert.equal(lab.pixels[i], 0); }
    assert.ok(diff > 0);
  });

  test('bar max', () => {
    one(r, 'bar-max', [{ type: 'bar', x: 0, y: 0, w: 102, h: 20, value: 5, max: 10 }]);
    one(r, 'bar-50', [{ type: 'bar', x: 0, y: 0, w: 102, h: 20, value: 50 }]);
    assert.ok(r.render({ layout: 'bar-max' }).equals(r.render({ layout: 'bar-50' })));
  });

  test('each repeats children with an offset and a loop variable', () => {
    one(r, 'each', [{
      type: 'each', items: '{{data.items}}', as: 'it', x: 2, y: 0, dx: 10, limit: 3,
      children: [{ type: 'rect', x: 0, y: 0, w: 4, h: '{{it.h}}', fill: true }],
    }]);
    const b = r.render({ layout: 'each', data: { items: [{ h: 1 }, { h: 2 }, { h: 3 }, { h: 4 }] } });
    assert.deepEqual(bbox(b, 0, 0, 10, 10), { x: 2, y: 0, w: 4, h: 1 });
    assert.deepEqual(bbox(b, 10, 0, 20, 10), { x: 12, y: 0, w: 4, h: 2 });
    assert.deepEqual(bbox(b, 20, 0, 30, 10), { x: 22, y: 0, w: 4, h: 3 });
    assert.equal(bbox(b, 30, 0, 50, 10), null, 'limit respected');
    assert.equal(ink(r.render({ layout: 'each', data: { items: 'not a list' } })), 0);
  });

  test('each exposes index', () => {
    one(r, 'each-index', [{ type: 'each', items: '{{data.items}}', dy: 5, children: [{ type: 'rect', when: '{{index}}', x: 0, y: 0, w: 2, h: 2, fill: true }] }]);
    const b = r.render({ layout: 'each-index', data: { items: [1, 2] } });
    assert.deepEqual(bbox(b), { x: 0, y: 5, w: 2, h: 2 });
  });

  test('group offsets children', () => {
    one(r, 'grp', [{ type: 'group', x: 10, y: 20, children: [{ type: 'rect', x: 1, y: 1, w: 2, h: 2, fill: true }] }]);
    assert.deepEqual(bbox(r.render({ layout: 'grp' })), { x: 11, y: 21, w: 2, h: 2 });
  });

  test('sprite from inline art, scaled and centered', () => {
    one(r, 'spr', [{ type: 'sprite', art: ['##', '#.'], x: 20, y: 20, scale: 2, anchor: 'center' }]);
    const b = r.render({ layout: 'spr' });
    assert.deepEqual(bbox(b), { x: 18, y: 18, w: 4, h: 4 });
    assert.equal(b.get(20, 20), 0);
  });

  test('registered sprite by name; unknown sprite draws nothing or its fallback', () => {
    r.sprites.register('dot', '#');
    one(r, 'spr-name', [{ type: 'sprite', name: '{{data.s}}', x: 3, y: 4 }]);
    one(r, 'spr-fallback', [{ type: 'sprite', name: '{{data.s}}', fallback: 'dot', x: 3, y: 4 }]);
    assert.deepEqual(bbox(r.render({ layout: 'spr-name', data: { s: 'dot' } })), { x: 3, y: 4, w: 1, h: 1 });
    assert.equal(ink(r.render({ layout: 'spr-name', data: { s: 'ghost' } })), 0);
    assert.deepEqual(bbox(r.render({ layout: 'spr-fallback', data: { s: 'ghost' } })), { x: 3, y: 4, w: 1, h: 1 });
  });

  test('line, dashed line, circle, pattern, invert elements', () => {
    one(r, 'misc', [
      { type: 'line', x1: 0, y1: 0, x2: 9, y2: 0 },
      { type: 'line', x1: 0, y1: 2, x2: 19, y2: 2, dashed: true },
      { type: 'circle', x: 30, y: 30, r: 3, fill: true },
      { type: 'pattern', x: 50, y: 0, w: 4, h: 4 },
      { type: 'invert', x: 60, y: 0, w: 2, h: 2 },
    ]);
    const b = r.render({ layout: 'misc' });
    for (let x = 0; x < 10; x++) assert.equal(b.get(x, 0), 1);
    let dashes = 0;
    for (let x = 0; x < 20; x++) dashes += b.get(x, 2);
    assert.ok(dashes > 0 && dashes < 20, 'dashed line has gaps');
    assert.equal(b.get(30, 30), 1);
    assert.equal(b.get(50, 0) + b.get(51, 0), 1, 'checker');
    assert.equal(b.get(60, 0) && b.get(61, 1), 1);
  });

  test('custom element via defineElement', () => {
    r.defineElement('dot', function (bmp, el, ctx, ox, oy) {
      assert.ok(this instanceof Renderer);
      bmp.set(ox + el.x, oy + el.y);
      bmp.set(ox + el.x + 1, oy + el.y, ctx.data.wide ? 1 : 0);
    });
    one(r, 'custom', [{ type: 'group', x: 5, y: 5, children: [{ type: 'dot', x: '{{data.x}}', y: 1 }] }]);
    const b = r.render({ layout: 'custom', data: { x: 2, wide: true } });
    assert.deepEqual(bbox(b), { x: 7, y: 6, w: 2, h: 1 });
  });

  test('unknown element errors', () => {
    one(r, 'bad-el', [{ type: 'hologram' }]);
    assert.throws(() => r.render({ layout: 'bad-el' }), /unknown element type "hologram"/);
  });

  test('unknown filter in a layout errors', () => {
    one(r, 'bad-filter', [{ type: 'text', text: '{{body | sparkle}}' }]);
    assert.throws(() => r.render({ layout: 'bad-filter', body: 'x' }), /unknown filter "sparkle"/);
  });

  test('renderer filters are available to layouts', () => {
    const r2 = new Renderer({ layouts: new LayoutBook(), sprites: new SpriteBook(), filters: { width: (v) => String(v).length * 10 } });
    one(r2, 'f', [{ type: 'rect', x: 0, y: 0, w: '{{body | width}}', h: 1, fill: true }]);
    assert.deepEqual(bbox(r2.render({ layout: 'f', body: 'abc' })), { x: 0, y: 0, w: 30, h: 1 });
  });

  test('context exposes screen and extras', () => {
    let seen;
    const r2 = new Renderer({ layouts: new LayoutBook(), sprites: new SpriteBook() });
    r2.defineElement('spy', (bmp, el, ctx) => { seen = ctx; });
    one(r2, 'spy', [{ type: 'spy' }]);
    r2.render({ layout: 'spy', title: 't' }, { now: NOW, queue: { size: 4 } });
    assert.deepEqual(seen.screen, SCREEN);
    assert.equal(seen.queue.size, 4);
    assert.equal(seen.title, 't');
  });

  // Regression: Renderer.context() used to set `now: now.toISOString()` and
  // then spread `...extra` on top, so when a caller passes { now: Date } (the Pager
  // always does) ctx.now is a Date, and "{{now}}" renders as
  // "Tue May 05 2026 ..." instead of an ISO string.
  test('ctx.now is an ISO string even when extra.now is a Date', () => {
    let seen;
    const r2 = new Renderer({ layouts: new LayoutBook(), sprites: new SpriteBook() });
    r2.defineElement('spy', (bmp, el, ctx) => { seen = ctx; });
    one(r2, 'spy', [{ type: 'spy' }]);
    r2.render({ layout: 'spy' }, { now: NOW });
    assert.equal(seen.now, NOW.toISOString());
  });
});

describe('Renderer: text that does not fit', () => {
  test('wrap:false ellipsizes a line wider than its box instead of overflowing', () => {
    const r = new Renderer({ layouts: new LayoutBook(), sprites: new SpriteBook() });
    one(r, 'nowrap', [{ type: 'text', x: 0, y: 0, w: 60, h: 20, text: 'a rather long unwrapped headline', font: 'body', wrap: false }]);
    const bmp = r.render({ layout: 'nowrap' });
    // nothing drawn right of the box
    for (let y = 0; y < SCREEN.height; y++) for (let x = 60; x < SCREEN.width; x++) assert.equal(bmp.get(x, y), 0, `(${x},${y})`);
    // and it is the ellipsized text, not just clipped
    const expected = new Bitmap(SCREEN.width, SCREEN.height);
    const fonts = r.fonts;
    let keep = 'a rather long unwrapped headline';
    while (fonts.measure(`${keep}…`, 'body').width > 60) keep = keep.slice(0, -1);
    fonts.draw(expected, `${keep.trimEnd()}…`, 0, 0, 'body', 1);
    assert.ok(bmp.equals(expected));
  });

  test('a line that fits with wrap:false is left alone', () => {
    const r = new Renderer({ layouts: new LayoutBook(), sprites: new SpriteBook() });
    one(r, 'fits', [{ type: 'text', x: 0, y: 0, w: 200, h: 20, text: 'short', font: 'body', wrap: false }]);
    const expected = new Bitmap(SCREEN.width, SCREEN.height);
    r.fonts.draw(expected, 'short', 0, 0, 'body', 1);
    assert.ok(r.render({ layout: 'fits' }).equals(expected));
  });
});
