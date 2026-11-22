// Start a real Pager in-process for e2e tests, isolated in a temp dir and
// with no plugins so other people's plugins can't change the results.
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { DEFAULTS, merge } from '../../src/config.js';
import { Pager } from '../../src/pager.js';
import { createRegistry } from '../../src/plugins.js';
import { tmpDir } from './index.js';

export function testConfig(dir, overrides = {}) {
  return merge(
    merge(DEFAULTS, {
      host: '127.0.0.1',
      port: 0,
      token: null,
      display: { type: 'png', dir: null, rotate: false },
      transports: { http: { enabled: true }, ntfy: { enabled: false }, mqtt: { enabled: false } },
      // no refresh limits unless a test is about them
      minRefreshSeconds: 0,
      ambientRefreshSeconds: 0,
      quietHours: null,
      plugins: [],
      pluginDir: path.join(dir, 'plugins'),
      layoutDir: path.join(dir, 'layouts'),
      spriteDir: path.join(dir, 'sprites'),
      queueFile: path.join(dir, 'state', 'queue.json'),
    }),
    overrides,
  );
}

// A display that records every frame it is asked to show.
export function recordingDisplay() {
  const frames = [];
  let shown = 0;
  return {
    frames,
    get shown() { return shown; },
    factory: async () => ({
      name: 'recorder',
      width: 250,
      height: 122,
      async init() {},
      async show(bitmap) { shown += 1; frames.push(bitmap.clone()); },
      async sleep() {},
      async close() {},
    }),
  };
}

// Returns { pager, base, dir, display, stop }. `display: 'recorder'` swaps in
// a recording display; anything else is passed through as display.type.
export async function startPager({ config = {}, now, http = true, recorder = false, dir: given } = {}) {
  const tmp = given ? { dir: given, cleanup: async () => {} } : await tmpDir();
  await mkdir(path.join(tmp.dir, 'plugins'), { recursive: true });
  const logs = [];
  const log = (m) => logs.push(m);
  const registry = createRegistry({ log });
  let display = null;
  const cfg = testConfig(tmp.dir, config);
  if (recorder) {
    display = recordingDisplay();
    registry.displays.recorder = display.factory;
    cfg.display = { ...cfg.display, type: 'recorder' };
  }
  const pager = new Pager(cfg, { registry, log, ...(now ? { now } : {}) });
  await pager.start({ http });
  const base = pager.http ? `http://127.0.0.1:${pager.http.port}` : null;
  let stopped = false;
  return {
    pager,
    base,
    dir: tmp.dir,
    display,
    logs,
    config: cfg,
    async stop({ keep = false } = {}) {
      if (!stopped) await pager.stop();
      stopped = true;
      if (!keep) await tmp.cleanup();
    },
  };
}
