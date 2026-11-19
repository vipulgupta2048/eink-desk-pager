// `deskpager start` as a real process: boots, draws, survives a restart.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { BIN, ROOT, cleanEnv, freePort, tmpDir, waitFor, req } from '../helpers/index.js';
import { decodePNG, grayToBitmap } from '../../src/render/png.js';

function startDaemon({ env, port }) {
  const child = spawn(process.execPath, [BIN, 'start', '--display', 'png', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: ROOT,
    env: { ...cleanEnv(), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, exited, output: () => output };
}

describe('deskpager start (daemon)', () => {
  let tmp;
  let env;
  let stateDir;
  let daemon;
  before(async () => {
    tmp = await tmpDir();
    stateDir = path.join(tmp.dir, 'state');
    const configFile = path.join(tmp.dir, 'config.json');
    writeFileSync(configFile, JSON.stringify({ plugins: [], pluginDir: path.join(tmp.dir, 'plugins'), minRefreshSeconds: 0 }));
    env = { DESKPAGER_CONFIG: configFile, DESKPAGER_STATE_DIR: stateDir };
  });
  after(async () => {
    if (daemon && daemon.child.exitCode === null) daemon.child.kill('SIGKILL');
    await tmp.cleanup();
  });

  test('boots, draws, takes packets, shuts down on SIGTERM, keeps the queue', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    daemon = startDaemon({ env, port });
    const status = await waitFor(async () => (await req(base, '/status')).json, { timeout: 5000, message: `daemon on ${base}` }).catch((err) => {
      throw new Error(`${err.message}\n${daemon.output()}`);
    });
    assert.equal(status.ok, true);
    assert.equal(status.display, 'png');
    assert.deepEqual(status.plugins, []);
    assert.equal(status.showing.id, 'quote');

    const screen = path.join(stateDir, 'screens', 'screen.png');
    assert.ok(existsSync(screen), 'first frame written to the state dir');
    const firstFrame = readFileSync(screen);
    const firstMtime = statSync(screen).mtimeMs;

    const sent = await req(base, '/packets', { method: 'POST', body: { id: 'daemon-1', title: 'From a test', body: 'hello daemon', priority: 4 } });
    assert.equal(sent.status, 202);
    await waitFor(() => !readFileSync(screen).equals(firstFrame), { message: 'screen.png to change' });
    assert.ok(statSync(screen).mtimeMs >= firstMtime);
    // the file on disk is the frame the API reports
    const onDisk = grayToBitmap(decodePNG(readFileSync(screen)), { dither: false });
    const viaApi = grayToBitmap(decodePNG((await req(base, '/screen.png?raw=1', { as: 'buffer' })).buffer), { dither: false });
    assert.ok(onDisk.equals(viaApi));
    assert.equal((await req(base, '/status')).json.showing.id, 'daemon-1');

    daemon.child.kill('SIGTERM');
    const { code } = await daemon.exited;
    assert.equal(code, 0, daemon.output());
    assert.ok(existsSync(path.join(stateDir, 'queue.json')));
    assert.ok(existsSync(path.join(stateDir, 'transports.json')));
    assert.ok(!existsSync(path.join(stateDir, 'screens', '.screen.png.tmp')));

    // restart on a new port: the packet is still there and on screen
    const port2 = await freePort();
    const base2 = `http://127.0.0.1:${port2}`;
    daemon = startDaemon({ env, port: port2 });
    await waitFor(async () => (await req(base2, '/status')).json.ok, { timeout: 5000, message: 'restarted daemon' }).catch((err) => {
      throw new Error(`${err.message}\n${daemon.output()}`);
    });
    const { json } = await req(base2, '/packets');
    assert.deepEqual(json.packets.map((p) => p.id), ['daemon-1']);
    assert.equal((await req(base2, '/status')).json.showing.id, 'daemon-1');
    // dedupe survives the restart too
    const again = await req(base2, '/packets', { method: 'POST', body: { id: 'daemon-1', title: 'again' } });
    assert.equal(again.json.results[0].status, 'duplicate');

    daemon.child.kill('SIGINT');
    assert.equal((await daemon.exited).code, 0);
  });

  test('a port already in use is a clear error', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const first = startDaemon({ env, port });
    try {
      await waitFor(async () => (await req(base, '/status')).json.ok, { timeout: 5000, message: 'first daemon' });
      const second = startDaemon({ env, port });
      const { code } = await second.exited;
      assert.equal(code, 1);
      assert.match(second.output(), /deskpager: .*EADDRINUSE/);
    } finally {
      first.child.kill('SIGTERM');
      await first.exited;
    }
  });
});
