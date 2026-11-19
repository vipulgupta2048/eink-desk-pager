import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Bitmap } from '../../src/render/bitmap.js';

const art = (b) => b.toText();
const count = (b) => b.pixels.reduce((a, v) => a + v, 0);

describe('Bitmap', () => {
  test('set/get with bounds and rounding', () => {
    const b = new Bitmap(4, 3);
    b.set(1, 1);
    b.set(2.6, 0.4); // rounds to (3, 0)
    b.set(-1, 0);
    b.set(4, 0);
    b.set(0, 3);
    assert.equal(b.get(1, 1), 1);
    assert.equal(b.get(3, 0), 1);
    assert.equal(b.get(-1, 0), 0);
    assert.equal(b.get(99, 99), 0);
    assert.equal(count(b), 2);
    b.set(1, 1, 0);
    assert.equal(b.get(1, 1), 0);
  });

  test('fill', () => {
    const b = new Bitmap(3, 2).fill(1);
    assert.equal(count(b), 6);
    b.fill();
    assert.equal(count(b), 0);
  });

  test('rect stroke', () => {
    const b = new Bitmap(5, 4);
    b.rect(0, 0, 5, 4);
    assert.equal(art(b), ['#####', '#...#', '#...#', '#####'].join('\n'));
  });

  test('rect fill', () => {
    const b = new Bitmap(5, 4);
    b.rect(1, 1, 3, 2, { fill: true });
    assert.equal(art(b), ['.....', '.###.', '.###.', '.....'].join('\n'));
  });

  test('rect thickness', () => {
    const b = new Bitmap(6, 6);
    b.rect(0, 0, 6, 6, { thickness: 2 });
    assert.equal(art(b), ['######', '######', '##..##', '##..##', '######', '######'].join('\n'));
  });

  test('rect radius clips corners', () => {
    const b = new Bitmap(7, 7);
    b.rect(0, 0, 7, 7, { fill: true, radius: 2 });
    assert.equal(b.get(0, 0), 0);
    assert.equal(b.get(6, 0), 0);
    assert.equal(b.get(0, 6), 0);
    assert.equal(b.get(6, 6), 0);
    assert.equal(b.get(3, 0), 1);
    assert.equal(b.get(3, 3), 1);
    // symmetric
    assert.equal(art(b), art(b.rotate180()));
  });

  test('rect with ink 0 erases', () => {
    const b = new Bitmap(4, 4).fill(1);
    b.rect(1, 1, 2, 2, { fill: true, ink: 0 });
    assert.equal(art(b), ['####', '#..#', '#..#', '####'].join('\n'));
  });

  test('line: horizontal, vertical, diagonal, reversed', () => {
    const b = new Bitmap(5, 5);
    b.line(0, 0, 4, 4);
    assert.equal(art(b), ['#....', '.#...', '..#..', '...#.', '....#'].join('\n'));
    const c = new Bitmap(5, 1);
    c.line(4, 0, 0, 0);
    assert.equal(art(c), '#####');
    const d = new Bitmap(1, 3);
    d.line(0, 2, 0, 0);
    assert.equal(art(d), '#\n#\n#');
  });

  test('hline / vline', () => {
    const b = new Bitmap(3, 3);
    b.hline(0, 1, 3);
    b.vline(1, 0, 3);
    assert.equal(art(b), ['.#.', '###', '.#.'].join('\n'));
  });

  test('circle outline and fill', () => {
    const o = new Bitmap(9, 9);
    o.circle(4, 4, 3);
    assert.equal(o.get(4, 4), 0, 'outline is hollow');
    assert.equal(o.get(4, 1), 1);
    assert.equal(o.get(7, 4), 1);
    assert.equal(o.get(4, 0), 0);
    const f = new Bitmap(9, 9);
    f.circle(4, 4, 3, { fill: true });
    assert.equal(f.get(4, 4), 1);
    assert.ok(count(f) > count(o));
    // every outline pixel is inside the fill
    for (let i = 0; i < o.pixels.length; i++) if (o.pixels[i]) assert.equal(f.pixels[i], 1);
    // symmetric
    assert.equal(art(f), art(f.rotate180()));
  });

  test('invert whole and region (clipped)', () => {
    const b = new Bitmap(3, 2);
    b.invert();
    assert.equal(count(b), 6);
    b.invert(2, 1, 5, 5);
    assert.equal(art(b), ['###', '##.'].join('\n'));
  });

  test('blit: transparent, opaque, scaled, ink 0', () => {
    const src = Bitmap.fromText('#.\n.#');
    const b = new Bitmap(4, 4).fill(0);
    b.blit(src, 0, 0, { scale: 2 });
    assert.equal(art(b), ['##..', '##..', '..##', '..##'].join('\n'));

    const t = new Bitmap(2, 2).fill(1);
    t.blit(src, 0, 0); // paper pixels transparent
    assert.equal(count(t), 4);
    t.blit(src, 0, 0, { opaque: true });
    assert.equal(art(t), '#.\n.#');
    t.blit(src, 0, 0, { opaque: true, ink: 0 });
    assert.equal(art(t), '.#\n#.');
  });

  test('pattern kinds', () => {
    const b = new Bitmap(4, 2);
    b.pattern(0, 0, 4, 2, 'checker');
    assert.equal(art(b), '#.#.\n.#.#');
    const l = new Bitmap(2, 2);
    l.pattern(0, 0, 2, 2, 'lines');
    assert.equal(art(l), '##\n..');
  });

  test('pack() row-major, MSB first, 1 = paper by default', () => {
    const b = new Bitmap(10, 2);
    b.set(0, 0);
    b.set(9, 1);
    const p = b.pack();
    assert.equal(p.length, 4); // 2 bytes per row
    assert.deepEqual([...p], [0x7f, 0xff, 0xff, 0xbf]);
    const inked = b.pack({ inkBit: 1 });
    assert.deepEqual([...inked], [0x80, 0x00, 0x00, 0x40]);
  });

  test('pack({rotate}) turns landscape into portrait', () => {
    const b = new Bitmap(3, 2);
    b.set(0, 0);
    const p = b.pack({ rotate: true, inkBit: 1 });
    // portrait is 2 wide (1 byte/row) x 3 tall
    assert.equal(p.length, 3);
    assert.equal(p.filter(Boolean).length, 1);
  });

  test('rotate180', () => {
    const b = Bitmap.fromText('##.\n...');
    assert.equal(art(b.rotate180()), '...\n.##');
    assert.ok(b.rotate180().rotate180().equals(b));
  });

  test('toText / fromText round trip', () => {
    const b = new Bitmap(7, 5);
    b.rect(0, 0, 7, 5);
    b.set(3, 2);
    const again = Bitmap.fromText(b.toText());
    assert.ok(again.equals(b));
    assert.equal(again.width, 7);
    assert.equal(again.height, 5);
  });

  test('fromText: custom ink chars, ragged rows, trailing blank lines', () => {
    const b = Bitmap.fromText('X.\nXXX\n\n\n', { on: 'X' });
    assert.equal(b.width, 3);
    assert.equal(b.height, 2);
    assert.equal(art(b), '#..\n###');
    assert.equal(Bitmap.fromText('#.\r\n.#').toText(), '#.\n.#');
  });

  test('toText custom chars and toHalfBlocks', () => {
    const b = Bitmap.fromText('#.\n##');
    assert.equal(b.toText({ on: '1', off: '0' }), '10\n11');
    assert.equal(b.toHalfBlocks(), '█▄');
  });

  test('equals and clone', () => {
    const a = Bitmap.fromText('#.');
    const c = a.clone();
    assert.ok(a.equals(c));
    c.set(1, 0);
    assert.ok(!a.equals(c));
    assert.ok(!a.equals(new Bitmap(3, 1)));
    assert.ok(!a.equals(null));
  });
});
