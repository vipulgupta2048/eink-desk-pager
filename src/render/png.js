import { deflateSync, inflateSync } from 'node:zlib';
import { Bitmap } from './bitmap.js';

// Just enough PNG to write 1-bit screens and read the images people send.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The screen is 250x122. Anything much bigger than a phone photo is either
// a mistake or a decompression bomb, and a Pi Zero has 512 MB to lose.
export const MAX_PIXELS = 2048 * 2048;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// Encode a Bitmap. `scale` blows pixels up (nearest neighbour) so previews
// stay crisp in READMEs and chat windows. `palette` lets the preview look
// like real e-paper instead of pure black on pure white.
export function encodePNG(bitmap, { scale = 1, palette } = {}) {
  scale = Math.max(1, Math.floor(scale) || 1);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  const ink = palette?.ink ?? [0, 0, 0];
  const paper = palette?.paper ?? [255, 255, 255];

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 3; // indexed colour
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = Buffer.from([...paper, ...ink]);
  const rowBytes = Math.ceil(w / 8);
  const raw = Buffer.alloc((rowBytes + 1) * h);
  for (let y = 0; y < h; y++) {
    const off = y * (rowBytes + 1);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      if (bitmap.get(Math.floor(x / scale), Math.floor(y / scale))) {
        raw[off + 1 + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

// Decode to { width, height, gray: Uint8Array } (0-255 luminance, alpha
// composited onto white). Handles the common cases: 8-bit grey/RGB/RGBA,
// palette images and 1/2/4-bit depths, non-interlaced.
export function decodePNG(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');

  let pos = 8;
  let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];

  while (pos < buf.length) {
    if (pos + 12 > buf.length) throw new Error('truncated PNG');
    const len = buf.readUInt32BE(pos);
    if (pos + 12 + len > buf.length) throw new Error('truncated PNG');
    const kind = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (kind === 'PLTE') palette = data;
    else if (kind === 'tRNS') trns = data;
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
  }

  if (!width || !height) throw new Error('PNG has no image header');
  if (width * height > MAX_PIXELS) throw new Error(`PNG is ${width}x${height}, too big; send something near 250x122`);
  if (interlace) throw new Error('interlaced PNGs are not supported, save it without interlacing');
  if (depth === 16) throw new Error('16-bit PNGs are not supported, use 8-bit');

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) throw new Error(`unsupported PNG colour type ${type}`);
  if (type === 3 && !palette) throw new Error('palette PNG without a PLTE chunk');
  const bpp = Math.max(1, (channels * depth) >> 3);
  const stride = Math.ceil((width * channels * depth) / 8);
  // capped at the size the header promises, so a bomb fails fast
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  } catch (err) {
    throw new Error(err.code === 'ERR_BUFFER_TOO_LARGE' ? 'PNG image data is bigger than its header says' : `corrupt PNG image data (${err.message})`);
  }
  const pixels = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      out[i] = v & 0xff;
    }
  }

  const sample = (row, index) => {
    if (depth === 8) return row[index];
    const bitPos = index * depth;
    const byte = row[bitPos >> 3];
    const shift = 8 - depth - (bitPos & 7);
    return (byte >> shift) & ((1 << depth) - 1);
  };
  const maxVal = (1 << depth) - 1;
  const gray = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x++) {
      let r, g, b, a = 255;
      if (type === 3) {
        const idx = sample(row, x);
        r = palette[idx * 3]; g = palette[idx * 3 + 1]; b = palette[idx * 3 + 2];
        if (trns && idx < trns.length) a = trns[idx];
      } else if (type === 0 || type === 4) {
        const v = Math.round((sample(row, x * channels) / maxVal) * 255);
        r = g = b = v;
        if (type === 4) a = sample(row, x * channels + 1);
      } else {
        r = sample(row, x * channels);
        g = sample(row, x * channels + 1);
        b = sample(row, x * channels + 2);
        if (type === 6) a = sample(row, x * channels + 3);
      }
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[y * width + x] = Math.round((lum * a + 255 * (255 - a)) / 255);
    }
  }
  return { width, height, gray };
}

// Floyd-Steinberg down to 1 bit, so photos still look like something.
export function grayToBitmap({ width, height, gray }, { dither = true, threshold = 128 } = {}) {
  const bmp = new Bitmap(width, height);
  const err = Float32Array.from(gray);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = err[i];
      const on = old < threshold;
      if (on) bmp.set(x, y, 1);
      if (!dither) continue;
      const e = old - (on ? 0 : 255);
      if (x + 1 < width) err[i + 1] += (e * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) err[i + width - 1] += (e * 3) / 16;
        err[i + width] += (e * 5) / 16;
        if (x + 1 < width) err[i + width + 1] += e / 16;
      }
    }
  }
  return bmp;
}

export function pngToBitmap(buf, options) {
  return grayToBitmap(decodePNG(buf), options);
}

// Truecolour encoder for the device mockups. `rgb` is width*height*3 bytes.
export function encodeRGB(width, height, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    rgb.copy ? rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3)
      : raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
