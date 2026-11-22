// The real `deskpager` binary against an in-process pager.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { startPager } from '../helpers/pager.js';
import { runCli, tmpDir, freePort } from '../helpers/index.js';
import { decodePNG, grayToBitmap } from '../../src/render/png.js';
import { Renderer } from '../../src/render/layout.js';
import { normalize } from '../../src/packet.js';

describe('deskpager CLI', () => {
  let ctx;
  let tmp;
  let env;
  let to;
  const cli = (args, opts = {}) => runCli(args, { env, ...opts });
  const json = async (args, opts) => {
    const r = await cli([...args, '--json'], opts);
    assert.equal(r.stderr, '', `stderr for ${args.join(' ')}`);
    return { ...r, json: JSON.parse(r.stdout) };
  };

  before(async () => {
    ctx = await startPager();
    tmp = await tmpDir();
    const configFile = path.join(tmp.dir, 'config.json');
    // no plugins, so the CLI only knows the core layouts
    writeFileSync(configFile, JSON.stringify({
      plugins: [],
      pluginDir: path.join(tmp.dir, 'plugins'),
      layoutDir: path.join(tmp.dir, 'layouts'),
      spriteDir: path.join(tmp.dir, 'sprites'),
    }));
    env = { DESKPAGER_CONFIG: configFile, DESKPAGER_STATE_DIR: path.join(tmp.dir, 'state') };
    to = ['--to', ctx.base];
  });
  after(async () => {
    await ctx.stop();
    await tmp.cleanup();
  });

  test('help', async () => {
    for (const args of [['help'], ['--help'], ['-h'], []]) {
      const r = await cli(args);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /^deskpager \d+\.\d+\.\d+, a tiny e-ink pager/);
      assert.match(r.stdout, /usage: deskpager <command>/);
    }
  });

  test('version', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.equal((await cli(['--version'])).stdout.trim(), pkg.version);
  });

  test('version --json is JSON', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.deepEqual((await json(['version'])).json, { ok: true, version: pkg.version });
  });

  test('<command> --help prints usage instead of running the command', async () => {
    for (const args of [['preview', '--help'], ['send', '-h'], ['start', '--help']]) {
      const r = await cli(args, { timeout: 5000 });
      assert.equal(r.code, 0, args.join(' '));
      assert.match(r.stdout, /usage: deskpager <command>/);
    }
  });

  test('a drop-in layout and sprite from the config folder work in preview', async () => {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(path.join(tmp.dir, 'layouts'), { recursive: true });
    mkdirSync(path.join(tmp.dir, 'sprites'), { recursive: true });
    writeFileSync(path.join(tmp.dir, 'sprites', 'dot.txt'), '#\n');
    writeFileSync(path.join(tmp.dir, 'layouts', 'hello.json'), JSON.stringify({ elements: [{ type: 'sprite', name: 'dot', x: 3, y: 4 }] }));
    const r = await json(['preview', '-l', 'hello', '--text']);
    assert.equal(r.json.layout, 'hello');
    const rows = r.json.text.split('\n');
    assert.equal(rows[4][3], '#');
    assert.equal(rows.join('').split('#').length - 1, 1);
  });

  test('unknown command exits 1 with a hint', async () => {
    const r = await cli(['frobnicate']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /unknown command "frobnicate". Run `deskpager help`/);
    const j = await cli(['frobnicate', '--json']);
    assert.equal(j.code, 1);
    assert.equal(JSON.parse(j.stdout).ok, false);
  });

  test('unknown flag exits 1', async () => {
    const r = await cli(['send', '--nope', ...to]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--nope/);
  });

  test('send with flags', async () => {
    const r = await cli(['send', 'lunch?', '-t', 'Ana', '-p', '4', '--id', 'cli-1', '-d', 'n=2', '-d', 'who.name=bo', ...to]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^added\s+cli-1/);
    const p = ctx.pager.queue.items.find((x) => x.id === 'cli-1');
    assert.equal(p.title, 'Ana');
    assert.equal(p.body, 'lunch?');
    assert.equal(p.priority, 4);
    assert.deepEqual(p.data, { n: 2, who: { name: 'bo' } });
  });

  test('send --json output shape', async () => {
    const { code, json: out } = await json(['send', '-b', 'hello', '--id', 'cli-json', '--ttl', '600', '--replace-key', 'rk', ...to]);
    assert.equal(code, 0);
    assert.deepEqual(out, { ok: true, results: [{ id: 'cli-json', status: 'added' }] });
    const p = ctx.pager.queue.items.find((x) => x.id === 'cli-json');
    assert.equal(p.ttl, 600);
    assert.equal(p.replace_key, 'rk');
  });

  test('send a duplicate still exits 0', async () => {
    const { code, json: out } = await json(['send', '-b', 'hello', '--id', 'cli-json', ...to]);
    assert.equal(code, 0);
    assert.equal(out.results[0].status, 'duplicate');
  });

  test('send --file (NDJSON), flags override the file', async () => {
    const file = path.join(tmp.dir, 'batch.ndjson');
    writeFileSync(file, `${JSON.stringify({ id: 'f1', title: 'one' })}\n${JSON.stringify({ id: 'f2', title: 'two', from: 'file' })}\n`);
    const { json: out } = await json(['send', '--file', file, '-f', 'flags', ...to]);
    assert.deepEqual(out.results.map((r) => r.id), ['f1', 'f2']);
    assert.ok(['f1', 'f2'].every((id) => ctx.pager.queue.items.find((x) => x.id === id).from === 'flags'));
  });

  test('send --file - reads stdin', async () => {
    const { json: out } = await json(['send', '--file', '-', ...to], { input: JSON.stringify([{ id: 's1', body: 'piped' }, { id: 's2', body: 'too' }]) });
    assert.deepEqual(out.results.map((r) => r.status), ['added', 'added']);
    const plain = await json(['send', '--file', '-', ...to], { input: 'plain text from a pipe\n' });
    const id = plain.json.results[0].id;
    assert.equal(ctx.pager.queue.items.find((x) => x.id === id).body, 'plain text from a pipe');
  });

  test('send an invalid packet fails before reaching the pager', async () => {
    const r = await cli(['send', '-p', '9', '-t', 'x', ...to]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /invalid packet: "priority"/);
    const j = await cli(['send', '--json', ...to]);
    assert.equal(j.code, 1);
    assert.match(JSON.parse(j.stdout).error, /send at least a "title"/);
  });

  test('send a packet the pager rejects exits 1 with results', async () => {
    const r = await cli(['send', '-t', 'x', '-l', 'no-such-layout', '--json', ...to]);
    assert.equal(r.code, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, false);
    assert.equal(out.results[0].status, 'rejected');
  });

  test('status --json', async () => {
    const { json: s } = await json(['status', ...to]);
    assert.equal(s.ok, true);
    assert.equal(s.display, 'png');
    assert.equal(s.queued, ctx.pager.queue.size);
    const human = await cli(['status', ...to]);
    assert.match(human.stdout, /queued, display png/);
  });

  test('queue --json lists packets', async () => {
    const { json: list } = await json(['queue', ...to]);
    assert.ok(Array.isArray(list));
    assert.ok(list.some((p) => p.id === 'cli-1'));
    const human = await cli(['queue', ...to]);
    assert.match(human.stdout, /cli-1/);
  });

  test('next / ack --json', async () => {
    const { json: n } = await json(['next', ...to]);
    assert.equal(n.ok, true);
    assert.equal(typeof n.showing, 'string');
    const { json: a } = await json(['ack', ...to]);
    assert.equal(a.ok, true);
    assert.ok(!ctx.pager.queue.items.some((p) => p.id === a.dismissed));
  });

  test('rm by id and by replace_key', async () => {
    const { json: r1 } = await json(['rm', 'cli-1', ...to]);
    assert.deepEqual(r1, { ok: true, removed: 1 });
    const { json: r2 } = await json(['rm', 'rk', ...to]);
    assert.equal(r2.removed, 1);
    const missing = await cli(['rm', 'never-was', ...to]);
    assert.equal(missing.code, 1);
    const noArg = await cli(['rm', ...to]);
    assert.equal(noArg.code, 1);
    assert.match(noArg.stderr, /usage: deskpager rm/);
  });

  test('screen prints text and writes a PNG', async () => {
    await ctx.pager.refresh();
    const txt = await cli(['screen', ...to]);
    assert.equal(txt.code, 0);
    assert.equal(txt.stdout, `${ctx.pager.lastFrame.toHalfBlocks()}\n\n`);
    const file = path.join(tmp.dir, 'screen.png');
    const r = await json(['screen', '-o', file, ...to]);
    assert.equal(r.json.file, file);
    const bmp = grayToBitmap(decodePNG(readFileSync(file)), { dither: false });
    assert.ok(bmp.equals(ctx.pager.lastFrame));
  });

  test('clear --json', async () => {
    const { json: c } = await json(['clear', ...to]);
    assert.equal(c.ok, true);
    assert.equal(ctx.pager.queue.size, 0);
  });

  test('preview --text needs no pager', async () => {
    const r = await cli(['preview', 'hi there', '-t', 'Preview', '--text']);
    assert.equal(r.code, 0, r.stderr);
    const expected = new Renderer().render(normalize({ title: 'Preview', body: 'hi there' }));
    assert.equal(r.stdout, `${expected.toHalfBlocks()}\n`);
    const j = await json(['preview', 'hi there', '-t', 'Preview', '--text']);
    assert.equal(j.json.layout, 'message');
    assert.equal(j.json.text, expected.toText());
  });

  test('preview -o writes a PNG that decodes to the rendered frame', async () => {
    const file = path.join(tmp.dir, 'preview.png');
    const { json: out } = await json(['preview', '-b', 'pixels', '-o', file]);
    assert.deepEqual(out, { ok: true, file, layout: 'message' });
    const img = decodePNG(readFileSync(file));
    assert.equal(img.width, 250);
    const expected = new Renderer().render(normalize({ body: 'pixels' }));
    assert.ok(grayToBitmap(img, { dither: false }).equals(expected));
    // --scale and --frame
    const scaled = path.join(tmp.dir, 'scaled.png');
    await json(['preview', '-b', 'pixels', '-o', scaled, '--scale', '2', '--raw']);
    assert.equal(decodePNG(readFileSync(scaled)).width, 500);
    const framed = path.join(tmp.dir, 'framed.png');
    await json(['preview', '-b', 'pixels', '-o', framed, '--frame']);
    assert.ok(decodePNG(readFileSync(framed)).width > 750);
  });

  test('preview defaults to preview.png in the cwd', async () => {
    const r = await cli(['preview', 'x'], { cwd: tmp.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(path.join(tmp.dir, 'preview.png')));
  });

  test('schema prints the JSON schema', async () => {
    const r = await cli(['schema']);
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.stdout).title, 'Desk Pager packet');
  });

  test('layouts --json', async () => {
    const { json: list } = await json(['layouts']);
    const names = list.map((l) => l.name);
    for (const l of ['message', 'quote', 'image']) assert.ok(names.includes(l));
    assert.ok(list.every((l) => typeof l.description === 'string' && typeof l.fields === 'object'));
    const human = await cli(['layouts']);
    assert.match(human.stdout, /^message\s+/m);
  });

  test('an unreachable pager gives a friendly error', async () => {
    const port = await freePort();
    const r = await cli(['status', '--to', `http://127.0.0.1:${port}`]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^deskpager: could not reach the pager at http:\/\/127\.0\.0\.1:\d+ \(ECONNREFUSED\)/);
    assert.ok(!/\n\s+at /.test(r.stderr), 'no stack trace');
    const j = await cli(['send', 'x', '--json', '--to', `http://127.0.0.1:${port}`]);
    assert.equal(j.code, 1);
    assert.match(JSON.parse(j.stdout).error, /could not reach the pager/);
  });

  test('DESKPAGER_URL is used when --to is missing', async () => {
    const r = await runCli(['status', '--json'], { env: { ...env, DESKPAGER_URL: ctx.base } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).ok, true);
  });

  test('blank wipes the display to white', async () => {
    const dir = path.join(tmp.dir, 'blank-screens');
    const r = await json(['blank', '--display', 'png', '--screen-dir', dir]);
    assert.deepEqual(r.json, { ok: true, display: 'png' });
    const img = decodePNG(readFileSync(path.join(dir, 'screen.png')));
    assert.equal(img.width, 250);
    assert.ok(img.gray.every((v) => v === 255), 'all paper');
  });
});

describe('deskpager CLI with a token', () => {
  let ctx;
  let tmp;
  let env;
  before(async () => {
    ctx = await startPager({ config: { token: 'tok' } });
    tmp = await tmpDir();
    const configFile = path.join(tmp.dir, 'config.json');
    writeFileSync(configFile, JSON.stringify({
      plugins: [],
      pluginDir: path.join(tmp.dir, 'plugins'),
      layoutDir: path.join(tmp.dir, 'layouts'),
      spriteDir: path.join(tmp.dir, 'sprites'),
    }));
    env = { DESKPAGER_CONFIG: configFile };
  });
  after(async () => {
    await ctx.stop();
    await tmp.cleanup();
  });

  test('without a token: friendly 401', async () => {
    const r = await runCli(['status', '--to', ctx.base], { env });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /missing or wrong token/);
  });

  test('--token and DESKPAGER_TOKEN', async () => {
    assert.equal((await runCli(['status', '--to', ctx.base, '--token', 'tok'], { env })).code, 0);
    assert.equal((await runCli(['send', 'hi', '--to', ctx.base], { env: { ...env, DESKPAGER_TOKEN: 'tok' } })).code, 0);
  });
});
