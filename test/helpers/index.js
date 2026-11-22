// Shared test helpers. No dependencies, just node built-ins.
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const BIN = path.join(ROOT, 'bin', 'deskpager.js');

// A temp dir that the test cleans up with t.after / after().
export async function tmpDir(prefix = 'deskpager-test-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Poll until fn() returns something truthy (or a resolved truthy promise).
export async function waitFor(fn, { timeout = 2000, interval = 10, message = 'condition' } = {}) {
  const start = Date.now();
  let lastErr;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`timed out after ${timeout}ms waiting for ${message}${lastErr ? ` (last error: ${lastErr.message})` : ''}`);
    }
    await sleep(interval);
  }
}

// ---------------------------------------------------------------------------
// Fake hardware for the waveshare driver. Every call is recorded in order in
// a shared `log` so tests can assert on the exact wire sequence.
export function fakeHardware({ busy = () => 0 } = {}) {
  const log = [];
  const gpio = {
    async output(pin, value) { log.push({ op: 'output', pin, value }); },
    async input(pin) { log.push({ op: 'input', pin }); },
    async read(pin) { log.push({ op: 'read', pin }); return busy(pin); },
  };
  let dc = null;
  const spi = {
    async write(bytes) { log.push({ op: 'spi', dc, bytes: Uint8Array.from(bytes) }); },
    async close() { log.push({ op: 'close' }); },
  };
  // Track the D/C line so spi writes know whether they were commands or data.
  const realOutput = gpio.output;
  gpio.output = async (pin, value) => {
    if (pin === 25) dc = value;
    return realOutput(pin, value);
  };
  // Commands are 1-byte writes with D/C low; data is anything with D/C high.
  const commands = () => log.filter((e) => e.op === 'spi' && e.dc === 0).map((e) => e.bytes[0]);
  return { gpio, spi, log, commands };
}

// ---------------------------------------------------------------------------
// Hand-rolled PNG writer (any colour type, 8-bit) so png decoding can be
// tested against images that did not come from our own encoder.
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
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

// pixels: array of rows, each row an array of per-pixel arrays of channel
// values ([g], [g,a], [r,g,b] or [r,g,b,a]). `filter` is applied to every
// row (0 none, 1 sub, 2 up) so the decoder's unfiltering gets exercised.
export function makePNG(pixels, { colorType = 2, filter = 0, interlace = 0, depth = 8 } = {}) {
  const height = pixels.length;
  const width = pixels[0].length;
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = colorType;
  ihdr[12] = interlace;
  const stride = width * ch;
  const rows = pixels.map((row) => Buffer.from(row.flat()));
  const raw = Buffer.alloc((stride + 1) * height);
  rows.forEach((row, y) => {
    const off = y * (stride + 1);
    raw[off] = filter;
    for (let i = 0; i < stride; i++) {
      let v = row[i];
      if (filter === 1) v -= i >= ch ? row[i - ch] : 0;
      else if (filter === 2) v -= y ? rows[y - 1][i] : 0;
      raw[off + 1 + i] = v & 0xff;
    }
  });
  return Buffer.concat([
    SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Palette image (colour type 3) at 1, 2, 4 or 8 bits per pixel. `rows` are
// arrays of palette indexes, `palette` is [[r,g,b], ...] and `alpha` is the
// optional tRNS list, one value per palette entry from the start. pngjs can
// read these but not write them, hence this.
export function makePalettePNG(rows, { palette, alpha, depth = 8, filter = 0 }) {
  const height = rows.length;
  const width = rows[0].length;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = 3;
  const stride = Math.ceil((width * depth) / 8);
  const packed = rows.map((row) => {
    const line = Buffer.alloc(stride);
    row.forEach((index, x) => {
      const bit = x * depth;
      line[bit >> 3] |= index << (8 - depth - (bit & 7));
    });
    return line;
  });
  const raw = Buffer.alloc((stride + 1) * height);
  packed.forEach((line, y) => {
    const off = y * (stride + 1);
    raw[off] = filter;
    for (let i = 0; i < stride; i++) {
      let v = line[i];
      if (filter === 1) v -= i ? line[i - 1] : 0; // palette rows are one byte per "pixel" for filtering
      else if (filter === 2) v -= y ? packed[y - 1][i] : 0;
      raw[off + 1 + i] = v & 0xff;
    }
  });
  return Buffer.concat([
    SIG,
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.from(palette.flat())),
    ...(alpha ? [chunk('tRNS', Buffer.from(alpha))] : []),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// A tiny BDF font: 4x6 cell, glyphs for 'A' (3px wide ink), 'I' (1px wide
// ink), space and '?' (fallback).
export const TINY_BDF = `STARTFONT 2.1
FONT -test-tiny
SIZE 6 75 75
FONTBOUNDINGBOX 4 6 0 -1
STARTPROPERTIES 2
FONT_ASCENT 5
FONT_DESCENT 1
ENDPROPERTIES
CHARS 4
STARTCHAR space
ENCODING 32
DWIDTH 4 0
BBX 4 6 0 -1
BITMAP
00
00
00
00
00
00
ENDCHAR
STARTCHAR A
ENCODING 65
DWIDTH 4 0
BBX 4 6 0 -1
BITMAP
40
A0
E0
A0
A0
00
ENDCHAR
STARTCHAR I
ENCODING 73
DWIDTH 4 0
BBX 4 6 0 -1
BITMAP
40
40
40
40
40
00
ENDCHAR
STARTCHAR question
ENCODING 63
DWIDTH 4 0
BBX 4 6 0 -1
BITMAP
E0
20
40
00
40
00
ENDCHAR
ENDFONT
`;

// ---------------------------------------------------------------------------
// Only the three core layouts, so tests do not depend on whatever other
// layouts happen to be in layouts/ right now.
export async function coreLayoutBook() {
  const { LayoutBook } = await import('../../src/render/layout.js');
  const book = new LayoutBook();
  for (const name of ['message', 'quote', 'image']) {
    book.register(JSON.parse(await readFile(path.join(ROOT, 'layouts', `${name}.json`), 'utf8')));
  }
  return book;
}

// ---------------------------------------------------------------------------
// Run the CLI as a real child process. stdin is ignored unless `input` is
// given. Resolves with { code, stdout, stderr }.
export function runCli(args, { env = {}, input, cwd = ROOT, timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...cleanEnv(), ...env },
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`deskpager ${args.join(' ')} timed out\n${stderr}`));
    }, timeout);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// The parent env minus anything deskpager reads, so a developer's own
// DESKPAGER_* settings never leak into the tests.
export function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('DESKPAGER_')) delete env[k];
  delete env.NODE_TEST_CONTEXT; // otherwise child `node` thinks it's a test runner child
  return env;
}

// Fetch helper that returns { status, headers, json|text|buffer }.
export async function req(base, pathname, { method = 'GET', body, headers = {}, as = 'json' } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { ...(typeof body === 'object' && body !== null && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const out = { status: res.status, headers: res.headers };
  if (as === 'json') out.json = await res.json();
  else if (as === 'text') out.text = await res.text();
  else out.buffer = Buffer.from(await res.arrayBuffer());
  return out;
}
