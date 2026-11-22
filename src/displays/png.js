import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { encodePNG } from '../render/png.js';

// The "emulator". Writes every frame to disk as a PNG. Used for tests, for
// developing layouts on a laptop, and by the live preview page at
// http://<pager>:8080/ which simply shows the latest frame.
//
// `panel: false` tells the pager there is no glass to wear out, so only
// minRefreshSeconds applies: a focus timer ticks every minute on a laptop.
export function createPngDisplay({ dir, history = false, log = () => {} } = {}) {
  let count = 0;
  let last = null;
  return {
    name: 'png',
    width: 250,
    height: 122,
    panel: false,
    async init() {
      if (dir) mkdirSync(dir, { recursive: true });
    },
    async show(bitmap) {
      last = encodePNG(bitmap);
      count += 1;
      if (!dir) return;
      const tmp = path.join(dir, '.screen.png.tmp');
      writeFileSync(tmp, last);
      renameSync(tmp, path.join(dir, 'screen.png'));
      if (history) writeFileSync(path.join(dir, `frame-${String(count).padStart(4, '0')}.png`), last);
      log(`png: frame ${count} written to ${path.join(dir, 'screen.png')}`);
    },
    lastPng: () => last,
    frames: () => count,
    async sleep() {},
    async close() {},
  };
}
