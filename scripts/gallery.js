#!/usr/bin/env node
// Renders every example packet to docs/gallery/ as a framed PNG, plus the
// raw 250x122 screen. Run it after touching a layout:  npm run gallery
//
// Everything is drawn by the same renderer the Pi uses, so what you see
// here is pixel for pixel what the panel shows.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRegistry, loadPlugins } from '../src/plugins.js';
import { loadConfig } from '../src/config.js';
import { normalize } from '../src/packet.js';
import { encodePNG } from '../src/render/png.js';
import { frame } from '../src/cli/frame.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = path.join(ROOT, 'docs', 'gallery');
// a fixed clock so countdowns and timers render the same every time
const NOW = new Date(process.env.GALLERY_NOW ?? '2026-11-20T09:41:00Z');

const config = loadConfig({ file: '/nonexistent', overrides: { pluginDir: null } });
const registry = createRegistry();
await loadPlugins(registry, config);
mkdirSync(OUT, { recursive: true });

const extra = process.argv.slice(2);
const files = readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.json')).sort();
const rendered = [];

for (const file of files) {
  const name = file.replace(/\.json$/, '');
  if (extra.length && !extra.includes(name)) continue;
  const packet = normalize(JSON.parse(readFileSync(path.join(ROOT, 'examples', file), 'utf8')), { now: NOW });
  const bitmap = registry.renderer.render(packet, { now: NOW });
  writeFileSync(path.join(OUT, `${name}.png`), frame(bitmap, { scale: 3 }));
  writeFileSync(path.join(OUT, `${name}.screen.png`), encodePNG(bitmap));
  rendered.push(name);
}

// the idle screen, for the README
const idle = registry.renderer.render(
  normalize({ layout: 'quote', body: 'Well done is better than well said.', data: { author: 'Benjamin Franklin' } }, { now: NOW }),
  { now: NOW },
);
writeFileSync(path.join(OUT, 'idle-quote.png'), frame(idle, { scale: 3 }));

console.log(`rendered ${rendered.length + 1} screens to ${path.relative(process.cwd(), OUT) || OUT}`);
