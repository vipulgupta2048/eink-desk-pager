import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { encodePNG, decodePNG, grayToBitmap, pngToBitmap, encodeRGB } from '../../src/render/png.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { makePNG } from '../helpers/index.js';

function sample() {
  const b = new Bitmap(13, 7); // odd width exercises row padding
  b.rect(0, 0, 13, 7);
  b.line(0, 0, 12, 6);
  return b;
}

describe('encodePNG / decodePNG', () => {
  test('1-bit round trip', () => {
    const b = sample();
    const png = encodePNG(b);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const img = decodePNG(png);
    assert.equal(img.width, 13);
    assert.equal(img.height, 7);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 13; x++) assert.equal(img.gray[y * 13 + x], b.get(x, y) ? 0 : 255);
    }
    assert.ok(grayToBitmap(img, { dither: false }).equals(b));
    assert.ok(pngToBitmap(png).equals(b), 'pure black/white survives dithering unchanged');
  });

  test('scale blows pixels up', () => {
    const b = sample();
    const img = decodePNG(encodePNG(b, { scale: 3 }));
    assert.equal(img.width, 39);
    assert.equal(img.height, 21);
    for (let y = 0; y < 21; y++) {
      for (let x = 0; x < 39; x++) assert.equal(img.gray[y * 39 + x] === 0, b.get(Math.floor(x / 3), Math.floor(y / 3)) === 1);
    }
  });

  test('palette colours are used', () => {
    const b = new Bitmap(2, 1);
    b.set(0, 0);
    const img = decodePNG(encodePNG(b, { palette: { ink: [100, 100, 100], paper: [200, 200, 200] } }));
    assert.deepEqual([...img.gray], [100, 200]);
  });

  test('accepts a Uint8Array', () => {
    const png = encodePNG(sample());
    assert.equal(decodePNG(new Uint8Array(png)).width, 13);
  });

  test('rejects non-PNG input', () => {
    assert.throws(() => decodePNG(Buffer.from('GIF89a......')), /not a PNG/);
    assert.throws(() => decodePNG(Buffer.alloc(0)), /not a PNG/);
  });

  test('rejects interlaced and 16-bit PNGs with a helpful message', () => {
    assert.throws(() => decodePNG(makePNG([[[0, 0, 0]]], { interlace: 1 })), /interlaced/);
    assert.throws(() => decodePNG(makePNG([[[0, 0, 0, 0, 0, 0]]], { depth: 16 })), /16-bit/);
  });
});

describe('decodePNG of 8-bit images we did not write', () => {
  const W = [255, 255, 255];
  const K = [0, 0, 0];
  const R = [255, 0, 0];

  for (const filter of [0, 1, 2]) {
    test(`RGB, filter ${filter}`, () => {
      const img = decodePNG(makePNG([[K, W, R], [W, K, W]], { colorType: 2, filter }));
      assert.equal(img.width, 3);
      assert.equal(img.height, 2);
      assert.deepEqual([...img.gray], [0, 255, Math.round(0.299 * 255), 255, 0, 255]);
    });
  }

  test('RGBA composites alpha onto white', () => {
    const img = decodePNG(makePNG([[[0, 0, 0, 255], [0, 0, 0, 0], [0, 0, 0, 128]]], { colorType: 6, filter: 1 }));
    assert.equal(img.gray[0], 0);
    assert.equal(img.gray[1], 255);
    assert.equal(img.gray[2], Math.round((255 * 127) / 255));
  });

  test('greyscale and grey+alpha', () => {
    assert.deepEqual([...decodePNG(makePNG([[[0], [77], [255]]], { colorType: 0 })).gray], [0, 77, 255]);
    assert.deepEqual([...decodePNG(makePNG([[[0, 0], [0, 255]]], { colorType: 4 })).gray], [255, 0]);
  });

  test('encodeRGB output decodes', () => {
    const rgb = Buffer.from([0, 0, 0, 255, 255, 255]);
    assert.deepEqual([...decodePNG(encodeRGB(2, 1, rgb)).gray], [0, 255]);
  });
});

describe('grayToBitmap', () => {
  const ramp = (w) => ({ width: w, height: 1, gray: Uint8Array.from({ length: w }, (_, i) => Math.round((i / (w - 1)) * 255)) });

  test('threshold without dithering', () => {
    const b = grayToBitmap({ width: 4, height: 1, gray: Uint8Array.from([0, 127, 128, 255]) }, { dither: false });
    assert.equal(b.toText(), '##..');
    const t = grayToBitmap({ width: 4, height: 1, gray: Uint8Array.from([0, 127, 128, 255]) }, { dither: false, threshold: 200 });
    assert.equal(t.toText(), '###.');
  });

  test('dithering a mid grey gives roughly half ink', () => {
    const w = 32;
    const img = { width: w, height: w, gray: new Uint8Array(w * w).fill(128) };
    const b = grayToBitmap(img);
    const ink = b.pixels.reduce((a, v) => a + v, 0);
    assert.ok(ink > w * w * 0.4 && ink < w * w * 0.6, `ink ${ink}`);
    // without dithering a flat 128 is all paper
    assert.equal(grayToBitmap(img, { dither: false }).pixels.reduce((a, v) => a + v, 0), 0);
  });

  test('dithered ramp gets lighter left to right', () => {
    const w = 64;
    const img = { width: w, height: 8, gray: new Uint8Array(w * 8) };
    for (let y = 0; y < 8; y++) img.gray.set(ramp(w).gray, y * w);
    const b = grayToBitmap(img);
    let left = 0;
    let right = 0;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) { left += b.get(x, y); right += b.get(w - 1 - x, y); }
    assert.ok(left > right);
  });
});

describe('decodePNG of hostile or broken files', () => {
  const ihdr = (w, h, depth = 8, type = 0) => {
    const b = Buffer.alloc(13);
    b.writeUInt32BE(w, 0);
    b.writeUInt32BE(h, 4);
    b[8] = depth;
    b[9] = type;
    return b;
  };
  // swap the IHDR of a real file for one that says something else
  const withHeader = (png, header) => {
    const out = Buffer.from(png);
    header.copy(out, 16);
    return out;
  };

  test('a truncated file is reported as truncated, not a RangeError', () => {
    const png = makePNG([[[0], [255]]], { colorType: 0 });
    assert.throws(() => decodePNG(png.subarray(0, png.length - 20)), /truncated PNG/);
  });

  test('huge declared dimensions are refused before anything is allocated', () => {
    const png = makePNG([[[0]]], { colorType: 0 });
    assert.throws(() => decodePNG(withHeader(png, ihdr(50_000, 50_000))), /too big/);
  });

  test('image data bigger than the header says is refused (decompression bomb)', () => {
    // 1000x1000 of pixel data claiming to be 2x2
    const big = makePNG(Array.from({ length: 1000 }, () => Array.from({ length: 1000 }, () => [255])), { colorType: 0 });
    assert.throws(() => decodePNG(withHeader(big, ihdr(2, 2))), /bigger than its header says/);
  });

  test('a palette image without PLTE is a clear error', () => {
    const png = makePNG([[[0]]], { colorType: 0 });
    assert.throws(() => decodePNG(withHeader(png, ihdr(1, 1, 8, 3))), /without a PLTE chunk/);
  });
});

describe('encodePNG scale', () => {
  test('a fractional scale is floored so the header matches the data', () => {
    const b = new Bitmap(10, 7);
    b.set(9, 6);
    const back = decodePNG(encodePNG(b, { scale: 2.6 }));
    assert.equal(back.width, 20);
    assert.equal(back.height, 14);
    assert.ok(encodePNG(b, { scale: 0.3 }).equals(encodePNG(b)));
  });
});
