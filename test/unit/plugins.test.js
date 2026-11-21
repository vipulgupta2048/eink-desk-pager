import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRegistry, loadPlugins } from '../../src/plugins.js';
import { tmpDir, TINY_BDF } from '../helpers/index.js';

// Names are deliberately odd so they never collide with bundled plugins.
const GOOD = `
export default {
  name: 'zz-test-good',
  description: 'a test plugin',
  setup(api) {
    api.layout({ name: 'zz-test-layout', elements: [{ type: 'rect', x: 0, y: 0, w: 4, h: 4, fill: true }] });
    api.filter('zzshout', (v) => String(v).toUpperCase() + '!');
    api.command('zz-hello', { summary: 'say hi', run: () => 'hi ' + api.options.who });
    api.on('packet', (p) => (p.title === 'drop me' ? null : { ...p, title: p.title + ' (seen)' }));
    api.on('render', (p) => p);
    api.on('start', () => {});
    api.sprite('zz-dot', '#');
    api.element('zz-el', () => {});
    api.display('zz-display', async () => ({}));
    api.transport('zz-transport', async () => ({}));
    api.log('loaded');
  },
};
`;

const DIR_PLUGIN = `
export default {
  setup(api) {
    api.layout({ name: 'zz-dir-layout', elements: [] });
  },
};
`;

const BROKEN = `
export default {
  name: 'zz-test-broken',
  setup() { throw new Error('kaboom'); },
};
`;

const NO_SETUP = `export default { name: 'zz-test-nosetup' };`;

const SYNTAX = `export default {{{`;

// Only named exports, no default. A perfectly reasonable way to write one.
const NAMED = `
export const description = 'named exports only';
export function setup(api) {
  api.layout({ name: 'zz-named-layout', elements: [] });
}
`;

describe('loadPlugins', () => {
  let tmp;
  let registry;
  let logs;
  before(async () => {
    tmp = await tmpDir();
    const dir = path.join(tmp.dir, 'plugins');
    mkdirSync(path.join(dir, 'zz-test-dir'), { recursive: true });
    writeFileSync(path.join(dir, 'zz-test-good.js'), GOOD);
    writeFileSync(path.join(dir, 'zz-test-dir', 'index.js'), DIR_PLUGIN);
    writeFileSync(path.join(dir, 'zz-test-broken.js'), BROKEN);
    writeFileSync(path.join(dir, 'zz-test-nosetup.js'), NO_SETUP);
    writeFileSync(path.join(dir, 'zz-test-syntax.js'), SYNTAX);
    writeFileSync(path.join(dir, 'README.md'), 'not a plugin');
    mkdirSync(path.join(dir, 'empty-folder'));
    logs = [];
    registry = createRegistry({ log: (m) => logs.push(m) });
    await loadPlugins(registry, {
      plugins: ['zz-test-good', 'zz-definitely-not-installed'],
      pluginDir: dir,
      pluginOptions: { 'zz-test-good': { who: 'ana' } },
    });
  });
  after(() => tmp.cleanup());

  test('drop-in plugins load, listed once even if also named in config', () => {
    const names = registry.plugins.map((p) => p.name).sort();
    assert.deepEqual(names, ['zz-test-dir', 'zz-test-good']);
    assert.equal(registry.plugins.find((p) => p.name === 'zz-test-good').description, 'a test plugin');
  });

  test('a plugin registers layouts, filters, sprites, elements, displays, transports', () => {
    const r = registry.renderer;
    assert.ok(r.layouts.has('zz-test-layout'));
    assert.ok(r.layouts.has('zz-dir-layout'));
    assert.equal(r.filters.zzshout('hey'), 'HEY!');
    assert.ok(r.sprites.has('zz-dot'));
    assert.equal(typeof r.elements['zz-el'], 'function');
    assert.equal(typeof registry.displays['zz-display'], 'function');
    assert.equal(typeof registry.transports['zz-transport'], 'function');
    // the registered layout really renders
    const b = r.render({ layout: 'zz-test-layout' });
    assert.equal(b.get(1, 1), 1);
  });

  test('commands carry their plugin name and see options', () => {
    const cmd = registry.commands['zz-hello'];
    assert.equal(cmd.plugin, 'zz-test-good');
    assert.equal(cmd.summary, 'say hi');
    assert.equal(cmd.run(), 'hi ana');
  });

  test('hooks are registered', async () => {
    assert.equal(registry.hooks.packet.length, 1);
    assert.equal(registry.hooks.render.length, 1);
    assert.equal(registry.hooks.start.length, 1);
    const hook = registry.hooks.packet[0];
    assert.equal((await hook({ title: 'x' })).title, 'x (seen)');
    assert.equal(await hook({ title: 'drop me' }), null);
  });

  test('plugin log lines are prefixed', () => {
    assert.ok(logs.includes('zz-test-good: loaded'));
  });

  test('failing plugins are logged, not thrown', () => {
    const failed = (name) => logs.find((l) => l.startsWith(`plugin "${name}" failed to load`));
    assert.match(failed('zz-test-broken'), /kaboom/);
    assert.match(failed('zz-test-nosetup'), /no setup\(\) function/);
    assert.ok(failed('zz-test-syntax'));
    assert.ok(failed('zz-definitely-not-installed'));
    assert.ok(!failed('README'));
    assert.ok(!failed('empty-folder'));
  });

  test('missing pluginDir is fine', async () => {
    const reg = createRegistry();
    await loadPlugins(reg, { plugins: [], pluginDir: path.join(tmp.dir, 'nope') });
    assert.deepEqual(reg.plugins, []);
  });

  test('send() is only available on the pager', async () => {
    const dir = path.join(tmp.dir, 'send');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'zz-sender.js'), `export default { setup(api) { globalThis.__zzSend = api.send; } };`);
    const reg = createRegistry();
    await loadPlugins(reg, { plugins: [], pluginDir: dir });
    await assert.rejects(globalThis.__zzSend({ title: 'x' }), /only available on the pager/);
    const got = [];
    await loadPlugins(createRegistry(), { plugins: [], pluginDir: dir }, { send: async (p) => got.push(p) });
    await globalThis.__zzSend({ title: 'y' });
    assert.deepEqual(got, [{ title: 'y' }]);
    delete globalThis.__zzSend;
  });

  test('api.font registers a BDF font from text and from a file', async () => {
    const dir = path.join(tmp.dir, 'fonts');
    mkdirSync(dir);
    const file = path.join(tmp.dir, 'tiny.bdf');
    writeFileSync(file, TINY_BDF);
    writeFileSync(path.join(dir, 'zz-fonts.js'), `
      export default { setup(api) {
        api.font('zz-inline', ${JSON.stringify(TINY_BDF)});
        api.font('zz-file', ${JSON.stringify(file)}, { tight: true });
      } };`);
    const reg = createRegistry();
    await loadPlugins(reg, { plugins: [], pluginDir: dir });
    assert.equal(reg.renderer.fonts.measure('A', 'zz-inline').width, 4);
    assert.equal(reg.renderer.fonts.measure('A', 'zz-file').width, 3);
  });

  test('unknown hook names are rejected', async () => {
    const dir = path.join(tmp.dir, 'hooks');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'zz-hook.js'), `export default { setup(api) { api.on('teatime', () => {}); } };`);
    const msgs = [];
    await loadPlugins(createRegistry({ log: (m) => msgs.push(m) }), { plugins: [], pluginDir: dir });
    assert.match(msgs.join('\n'), /unknown hook "teatime"/);
  });

  // Regression: loadPlugins used to do `const plugin = mod.default ?? mod; plugin.name ??= name;`
  // For a plugin with only named exports `mod` is the frozen ES module
  // namespace, so assigning .name throws "Cannot add property name, object
  // is not extensible" and the plugin is reported as failed.
  test('a plugin with only named exports loads', async () => {
    const dir = path.join(tmp.dir, 'named');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'zz-named.js'), NAMED);
    const msgs = [];
    const reg = createRegistry({ log: (m) => msgs.push(m) });
    await loadPlugins(reg, { plugins: [], pluginDir: dir });
    assert.deepEqual(msgs, []);
    assert.ok(reg.renderer.layouts.has('zz-named-layout'));
    assert.deepEqual(reg.plugins, [{ name: 'zz-named', description: 'named exports only' }]);
  });
});

describe('drop-in layouts and sprites', () => {
  let tmp;
  before(async () => { tmp = await tmpDir(); });
  after(() => tmp.cleanup());

  test('every *.json in layoutDir and *.txt in spriteDir is loaded, named after the file', async () => {
    const layoutDir = path.join(tmp.dir, 'layouts');
    const spriteDir = path.join(tmp.dir, 'sprites');
    mkdirSync(layoutDir);
    mkdirSync(spriteDir);
    writeFileSync(path.join(layoutDir, 'hello.json'), JSON.stringify({ elements: [{ type: 'sprite', name: 'blob', x: 0, y: 0 }] }));
    writeFileSync(path.join(layoutDir, 'message.json'), JSON.stringify({ description: 'mine', elements: [] }));
    writeFileSync(path.join(layoutDir, 'broken.json'), '{ nope');
    writeFileSync(path.join(layoutDir, 'notes.md'), 'ignored');
    writeFileSync(path.join(spriteDir, 'blob.txt'), '##\n##\n');
    const logs = [];
    const reg = createRegistry({ log: (m) => logs.push(m) });
    await loadPlugins(reg, { plugins: [], pluginDir: null, layoutDir, spriteDir });
    const { renderer } = reg;
    assert.ok(renderer.layouts.has('hello'));
    assert.equal(renderer.layouts.get('message').description, 'mine', 'overrides a built-in by name');
    assert.ok(!renderer.layouts.has('broken') && !renderer.layouts.has('notes'));
    assert.match(logs.join('\n'), /could not load .*broken\.json/);
    const bmp = renderer.render({ layout: 'hello' });
    assert.deepEqual([bmp.get(0, 0), bmp.get(1, 1), bmp.get(2, 2)], [1, 1, 0]);
  });

  test('missing folders are fine', async () => {
    const reg = createRegistry();
    await loadPlugins(reg, { plugins: [], layoutDir: path.join(tmp.dir, 'nope'), spriteDir: path.join(tmp.dir, 'nope2') });
    assert.ok(reg.renderer.layouts.has('message'));
  });
});
