// src/render/png.js is a hand-written PNG encoder and decoder. Here it is
// checked against pngjs, a PNG library that has nothing to do with ours:
// pngjs must read what we write pixel for pixel, and we must read what
// pngjs writes (every colour type it can write, every filter it picks).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { encodePNG, encodeRGB, decodePNG } from '../../src/render/png.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { PAPER } from '../../src/transports/http.js';
import { makePalettePNG } from '../helpers/index.js';

// Small, seeded PRNG so every run checks the same "random" images.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

function noise(width, height, seed) {
  const next = random(seed);
  const b = new Bitmap(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (next() < 0.5) b.set(x, y);
  return b;
}

// What decodePNG promises for one pixel: luminance, alpha composited onto white.
const grayOf = (r, g, b, a = 255) => Math.round(((0.299 * r + 0.587 * g + 0.114 * b) * a + 255 * (255 - a)) / 255);

// Every pixel of pngjs's decoded RGBA, as decodePNG would report it.
function grayFromPngjs(buf) {
  const img = PNG.sync.read(buf);
  const gray = new Uint8Array(img.width * img.height);
  for (let i = 0; i < gray.length; i++) gray[i] = grayOf(...img.data.subarray(i * 4, i * 4 + 4));
  return { width: img.width, height: img.height, gray };
}

describe('pngjs reads what we write', () => {
  const cases = [
    ['odd width, so rows end mid-byte', noise(13, 7, 1), {}],
    ['the full 250x122 screen', noise(250, 122, 2), {}],
    ['scaled up 3x', noise(31, 9, 3), { scale: 3 }],
    ['the paper palette of the live preview', noise(40, 12, 4), { palette: PAPER }],
  ];
  for (const [name, bitmap, options] of cases) {
    test(`encodePNG: ${name}`, () => {
      const img = PNG.sync.read(encodePNG(bitmap, options));
      const scale = options.scale ?? 1;
      const ink = options.palette?.ink ?? [0, 0, 0];
      const paper = options.palette?.paper ?? [255, 255, 255];
      assert.equal(img.width, bitmap.width * scale);
      assert.equal(img.height, bitmap.height * scale);
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const want = bitmap.get(Math.floor(x / scale), Math.floor(y / scale)) ? ink : paper;
          const i = (y * img.width + x) * 4;
          assert.deepEqual([...img.data.subarray(i, i + 4)], [...want, 255], `pixel ${x},${y}`);
        }
      }
    });
  }

  test('encodeRGB: truecolour, byte for byte', () => {
    const width = 37;
    const height = 11;
    const next = random(5);
    const rgb = Buffer.from(Array.from({ length: width * height * 3 }, () => Math.floor(next() * 256)));
    const img = PNG.sync.read(encodeRGB(width, height, rgb));
    assert.equal(img.width, width);
    assert.equal(img.height, height);
    for (let p = 0; p < width * height; p++) {
      assert.deepEqual([...img.data.subarray(p * 4, p * 4 + 4)], [...rgb.subarray(p * 3, p * 3 + 3), 255], `pixel ${p}`);
    }
  });
});

describe('we read what pngjs writes', () => {
  const width = 29;
  const height = 17;

  // RGBA source pixels with smooth runs and noise, so pngjs's adaptive
  // filtering ends up using all five filter types somewhere.
  function source(seed) {
    const next = random(seed);
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const smooth = (x * 9 + y * 5) & 0xff;
        data[i] = next() < 0.3 ? Math.floor(next() * 256) : smooth;
        data[i + 1] = (smooth * 3) & 0xff;
        data[i + 2] = next() < 0.5 ? 255 - smooth : y * 15;
        data[i + 3] = next() < 0.2 ? Math.floor(next() * 256) : 255;
      }
    }
    return data;
  }

  // pngjs writes from RGBA input; colorType picks what goes in the file.
  const write = (data, options) => PNG.sync.write({ width, height, data }, options);

  for (const filterType of [0, 1, 2, 3, 4, -1]) {
    test(`RGBA, filter ${filterType === -1 ? 'adaptive' : filterType}`, () => {
      const data = source(10 + filterType);
      const back = decodePNG(write(data, { colorType: 6, filterType }));
      assert.equal(back.width, width);
      assert.equal(back.height, height);
      for (let p = 0; p < width * height; p++) {
        assert.equal(back.gray[p], grayOf(...data.subarray(p * 4, p * 4 + 4)), `pixel ${p}`);
      }
    });
  }

  test('RGB', () => {
    const rgba = source(20);
    const rgb = Buffer.alloc(width * height * 3);
    for (let p = 0; p < width * height; p++) rgba.copy(rgb, p * 3, p * 4, p * 4 + 3);
    const back = decodePNG(PNG.sync.write({ width, height, data: rgb }, { colorType: 2, inputColorType: 2, filterType: -1 }));
    for (let p = 0; p < width * height; p++) assert.equal(back.gray[p], grayOf(...rgb.subarray(p * 3, p * 3 + 3)), `pixel ${p}`);
  });

  test('greyscale, and greyscale with alpha', () => {
    const next = random(30);
    const grey = Buffer.from(Array.from({ length: width * height }, () => Math.floor(next() * 256)));
    const plain = decodePNG(PNG.sync.write({ width, height, data: grey }, { colorType: 0, inputColorType: 0 }));
    assert.deepEqual([...plain.gray], [...grey]);

    const withAlpha = Buffer.from(Array.from({ length: width * height * 2 }, () => Math.floor(next() * 256)));
    const back = decodePNG(PNG.sync.write({ width, height, data: withAlpha }, { colorType: 4, inputColorType: 4, filterType: -1 }));
    for (let p = 0; p < width * height; p++) {
      const [g, a] = withAlpha.subarray(p * 2, p * 2 + 2);
      assert.equal(back.gray[p], grayOf(g, g, g, a), `pixel ${p}`);
    }
  });

  test('our decoder and pngjs agree on what pngjs wrote', () => {
    const png = write(source(40), { colorType: 6 });
    assert.deepEqual(decodePNG(png), grayFromPngjs(png));
  });
});

// pngjs can't write palette images, so these are built by hand and both
// decoders have to agree on them.
describe('palette images: we and pngjs agree', () => {
  const palette = [[0, 0, 0], [255, 255, 255], [200, 30, 40], [20, 120, 220], [90, 90, 90], [250, 240, 10], [0, 160, 60], [130, 0, 130]];
  for (const depth of [1, 2, 4, 8]) {
    for (const filter of [0, 1, 2]) {
      test(`${depth}-bit, filter ${filter}`, () => {
        const colours = Math.min(palette.length, 2 ** depth);
        const next = random(depth * 10 + filter);
        const rows = Array.from({ length: 9 }, () => Array.from({ length: 21 }, () => Math.floor(next() * colours)));
        const png = makePalettePNG(rows, { palette: palette.slice(0, colours), depth, filter });
        const ours = decodePNG(png);
        assert.deepEqual(ours, grayFromPngjs(png));
        // and both are the palette colour, not something near it
        assert.equal(ours.gray[0], grayOf(...palette[rows[0][0]]));
      });
    }
  }

  test('tRNS alpha on palette entries', () => {
    const rows = [[0, 1, 2, 3], [3, 2, 1, 0]];
    // black but fully transparent, white, red at half, and the last entry
    // left out of tRNS, which means opaque
    const png = makePalettePNG(rows, { palette: palette.slice(0, 4), alpha: [0, 255, 128], depth: 2 });
    const ours = decodePNG(png);
    assert.deepEqual(ours, grayFromPngjs(png));
    assert.deepEqual([...ours.gray.subarray(0, 4)], [255, 255, grayOf(200, 30, 40, 128), grayOf(20, 120, 220)]);
  });
});
