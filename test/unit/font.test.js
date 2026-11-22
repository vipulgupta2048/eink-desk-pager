import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parseBDF, FontBook, defaultFontBook } from '../../src/render/font.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { TINY_BDF } from '../helpers/index.js';

function book() {
  return new FontBook()
    .register('tiny', parseBDF(TINY_BDF))
    .alias('tight', 'tiny', { tight: true })
    .alias('bold', 'tiny', { tight: true, bold: true })
    .alias('double', 'tiny', { scale: 2 })
    .alias('chain', 'tight', { spacing: 2 });
}

describe('parseBDF', () => {
  test('reads metrics and glyphs', () => {
    const f = parseBDF(TINY_BDF);
    assert.equal(f.width, 4);
    assert.equal(f.height, 6);
    assert.equal(f.ascent, 5);
    assert.equal(f.descent, 1);
    assert.equal(f.lineHeight, 6);
    assert.deepEqual([...f.glyphs.keys()].sort((a, b) => a - b), [32, 63, 65, 73]);
    const A = f.glyphs.get(65);
    assert.equal(A.advance, 4);
    assert.equal(A.w, 4);
    assert.equal(A.h, 6);
    assert.equal(A.yoff, -1);
    assert.deepEqual(A.rows, [0x40, 0xa0, 0xe0, 0xa0, 0xa0, 0x00]);
  });

  test('computes ink extents for tight setting', () => {
    const f = parseBDF(TINY_BDF);
    assert.equal(f.glyphs.get(65).inkLeft, 0);
    assert.equal(f.glyphs.get(65).inkWidth, 3);
    assert.equal(f.glyphs.get(73).inkLeft, 1);
    assert.equal(f.glyphs.get(73).inkWidth, 1);
    assert.equal(f.glyphs.get(32).inkWidth, 0);
  });

  test('handles CRLF files', () => {
    const f = parseBDF(TINY_BDF.replace(/\n/g, '\r\n'));
    assert.equal(f.glyphs.size, 4);
  });
});

describe('FontBook', () => {
  test('mono widths use the advance', () => {
    const b = book();
    assert.deepEqual(b.measure('AIA', 'tiny'), { width: 12, height: 6 });
    assert.equal(b.measure('', 'tiny').width, 0);
  });

  test('tight widths use ink width + spacing, minus trailing spacing', () => {
    const b = book();
    // A=3, I=1, spacing 1 each, last spacing removed: 3+1+1+1+3 = 9
    assert.equal(b.measure('AIA', 'tight').width, 9);
    // spaces in tight mode are max(2, width/2)
    assert.equal(b.measure(' ', 'tight').width, 2 - 1);
    // bold adds a pixel per glyph
    assert.equal(b.measure('AIA', 'bold').width, 12);
    // alias chains merge options: spacing 2
    assert.equal(b.measure('AA', 'chain').width, 3 + 2 + 3);
  });

  test('scale multiplies width, height and line height', () => {
    const b = book();
    assert.deepEqual(b.measure('A', 'double'), { width: 8, height: 12 });
    assert.equal(b.lineHeight('double'), 12);
  });

  test('face accepts an object spec', () => {
    const b = book();
    const f = b.face({ name: 'tight', scale: 3 });
    assert.equal(f.tight, true);
    assert.equal(f.scale, 3);
    assert.equal(b.measure('A', { name: 'tiny', scale: 2 }).width, 8);
    assert.equal(b.lineHeight({ name: 'tiny', leading: 2 }), 8);
  });

  test('unknown glyphs fall back to "?"', () => {
    const b = book();
    assert.equal(b.measure('Z', 'tight').width, b.measure('?', 'tight').width);
    const bmp = new Bitmap(8, 8);
    const ref = new Bitmap(8, 8);
    b.draw(bmp, 'Z', 0, 0, 'tiny');
    b.draw(ref, '?', 0, 0, 'tiny');
    assert.ok(bmp.equals(ref));
  });

  test('unknown font error lists the names', () => {
    assert.throws(() => book().measure('x', 'nope'), (err) => /unknown font "nope"/.test(err.message) && /bold, chain, double, tight, tiny/.test(err.message));
  });

  test('draw sets the right pixels (y is the top of the line box)', () => {
    const b = book();
    const bmp = new Bitmap(10, 8);
    const adv = b.draw(bmp, 'A', 1, 1, 'tiny');
    assert.equal(adv, 4);
    assert.equal(bmp.toText(), [
      '..........',
      '..#.......',
      '.#.#......',
      '.###......',
      '.#.#......',
      '.#.#......',
      '..........',
      '..........',
    ].join('\n'));
  });

  test('tight draw strips the left bearing', () => {
    const b = book();
    const bmp = new Bitmap(6, 6);
    b.draw(bmp, 'IA', 0, 0, 'tight');
    // I at x=0, spacing 1, A starts at x=2
    assert.equal(bmp.toText().split('\n')[2], '#.###.');
  });

  test('draw with ink 0 erases', () => {
    const b = book();
    const bmp = new Bitmap(4, 6).fill(1);
    b.draw(bmp, 'I', 0, 0, 'tiny', 0);
    assert.equal(bmp.get(1, 0), 0);
    assert.equal(bmp.get(0, 0), 1);
  });

  test('wrap: greedy, keeps paragraphs, chops long words', () => {
    const b = book();
    // tiny is mono 4px per char
    assert.deepEqual(b.wrap('AA AA AA', 20, 'tiny'), ['AA AA', 'AA']);
    assert.deepEqual(b.wrap('A\nA', 100, 'tiny'), ['A', 'A']);
    assert.deepEqual(b.wrap('AAAAAAAAAA', 16, 'tiny'), ['AAAA', 'AAAA', 'AA']);
    assert.deepEqual(b.wrap('I AAAAAAAAAA I', 16, 'tiny'), ['I', 'AAAA', 'AAAA', 'AA I']);
    assert.deepEqual(b.wrap('', 16, 'tiny'), ['']);
    for (const line of b.wrap('AAAAAAA AAA AAAAAAAAAAAAA A', 18, 'tight')) {
      assert.ok(b.measure(line, 'tight').width <= 18, `"${line}" fits`);
    }
  });

  test('wrap never loops forever when one glyph is wider than the box', () => {
    const b = book();
    assert.deepEqual(b.wrap('AA', 2, 'tiny'), ['A', 'A']);
  });

  test('default font book has the job-named faces', () => {
    const d = defaultFontBook();
    for (const n of ['tiny', 'small', 'body', 'title', 'big', 'huge', 'mono', 'mono-small']) {
      assert.ok(d.names().includes(n), n);
      assert.ok(d.lineHeight(n) > 0);
    }
    assert.ok(d.lineHeight('huge') > d.lineHeight('big'));
    assert.ok(d.lineHeight('big') > d.lineHeight('body'));
    assert.ok(d.lineHeight('body') > d.lineHeight('small'));
    // proportional vs mono: "il" is narrower than "MW" in a tight face, equal in mono
    assert.ok(d.measure('il', 'small').width < d.measure('MW', 'small').width);
    assert.equal(d.measure('il', 'mono').width, d.measure('MW', 'mono').width);
  });
});

describe('FontBook.wrap with long words', () => {
  const book = defaultFontBook();

  test('a very long word wraps quickly (cost follows line width, not word length)', () => {
    const t = Date.now();
    const lines = book.wrap('a'.repeat(5000), 200, 'body');
    assert.ok(Date.now() - t < 1000, `took ${Date.now() - t}ms`);
    assert.equal(lines.join(''), 'a'.repeat(5000));
    assert.ok(lines.every((l) => book.measure(l, 'body').width <= 200));
  });

  test('chopping never splits a surrogate pair', () => {
    const lines = book.wrap('😀'.repeat(40), 30, 'body');
    assert.ok(lines.length > 1);
    for (const l of lines) assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(l), JSON.stringify(l));
  });

  test('a word that fits after a break stays whole', () => {
    const w = book.measure('there', 'body').width;
    assert.deepEqual(book.wrap('hi there', w, 'body'), ['hi', 'there']);
  });
});

// The reader is hand-written, so check it against the real files it ships
// with: every glyph each Spleen file declares, with the bitmap its BBX says.
describe('parseBDF on the bundled Spleen fonts', () => {
  const dir = new URL('../../assets/fonts/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.bdf'))) {
    test(file, () => {
      const source = readFileSync(new URL(file, dir), 'utf8');
      const font = parseBDF(source);
      const declared = Number(source.match(/^CHARS (\d+)$/m)[1]);
      const [w, h] = source.match(/^FONTBOUNDINGBOX (\d+) (\d+)/m).slice(1).map(Number);
      assert.equal(font.glyphs.size, declared, 'CHARS');
      assert.equal(font.width, w);
      assert.equal(font.height, h);
      for (const glyph of font.glyphs.values()) {
        assert.equal(glyph.rows.length, glyph.h, `U+${glyph.code.toString(16)} has as many rows as its BBX`);
        // each row is a whole number of bytes, nothing set past them
        const bits = Math.ceil(glyph.w / 8) * 8;
        assert.ok(glyph.rows.every((r) => Number.isInteger(r) && r >= 0 && r < 2 ** bits), `U+${glyph.code.toString(16)} rows fit ${bits} bits`);
      }
      for (let code = 0x20; code < 0x7f; code++) assert.ok(font.glyphs.has(code), `printable ASCII U+${code.toString(16)}`);
    });
  }
});
