import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Bitmap } from './bitmap.js';

const SPRITE_DIR = fileURLToPath(new URL('../../assets/sprites/', import.meta.url));

// Sprites are text files: '#' is ink, '.' (or anything else) is paper.
// That way anyone can draw an icon in a text editor and diff it in git.
export class SpriteBook {
  constructor() {
    this.sprites = new Map();
  }

  register(name, art) {
    const bmp = art instanceof Bitmap ? art : Bitmap.fromText(Array.isArray(art) ? art.join('\n') : art);
    this.sprites.set(name, bmp);
    return this;
  }

  loadDir(dir) {
    if (!existsSync(dir)) return this;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.txt')) continue;
      this.register(path.basename(file, '.txt'), readFileSync(path.join(dir, file), 'utf8'));
    }
    return this;
  }

  get(name) {
    const s = this.sprites.get(name);
    if (!s) throw new Error(`unknown sprite "${name}". Try one of: ${this.names().join(', ')}`);
    return s;
  }

  has(name) {
    return this.sprites.has(name);
  }

  names() {
    return [...this.sprites.keys()].sort();
  }
}

export function defaultSpriteBook() {
  return new SpriteBook().loadDir(SPRITE_DIR);
}
