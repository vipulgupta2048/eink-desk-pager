import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { merge, loadConfig, inQuietHours, DEFAULTS } from '../../src/config.js';
import { tmpDir } from '../helpers/index.js';

const ENV_KEYS = [
  'DESKPAGER_CONFIG', 'DESKPAGER_URL', 'DESKPAGER_TOKEN', 'DESKPAGER_PORT', 'DESKPAGER_HOST', 'DESKPAGER_DISPLAY',
  'DESKPAGER_SCREEN_DIR', 'DESKPAGER_STATE_DIR', 'DESKPAGER_NTFY_TOPIC', 'DESKPAGER_NTFY_SERVER', 'DESKPAGER_NTFY_TOKEN', 'DESKPAGER_MQTT_URL',
];

describe('merge', () => {
  test('deep merges objects, replaces everything else', () => {
    const base = { a: 1, o: { x: 1, y: { z: 1 } }, list: [1, 2], keep: 'k' };
    const out = merge(base, { a: 2, o: { y: { w: 2 } }, list: [3] });
    assert.deepEqual(out, { a: 2, o: { x: 1, y: { z: 1, w: 2 } }, list: [3], keep: 'k' });
    assert.deepEqual(base, { a: 1, o: { x: 1, y: { z: 1 } }, list: [1, 2], keep: 'k' }, 'base untouched');
  });

  test('null and undefined extras', () => {
    assert.deepEqual(merge({ a: 1 }, null), { a: 1 });
    assert.deepEqual(merge({ a: 1 }, undefined), { a: 1 });
    assert.deepEqual(merge({ a: { b: 1 } }, { a: null }), { a: null });
    assert.deepEqual(merge({ a: 1 }, { a: { b: 1 } }), { a: { b: 1 } });
  });
});

describe('loadConfig', () => {
  let tmp;
  const saved = {};
  before(async () => { tmp = await tmpDir(); });
  after(() => tmp.cleanup());
  beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  });
  afterEach(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  test('defaults when there is no file', () => {
    const cfg = loadConfig({ file: path.join(tmp.dir, 'missing.json') });
    assert.equal(cfg.port, DEFAULTS.port);
    assert.equal(cfg.display.type, 'png');
    assert.equal(cfg.configFile, path.join(tmp.dir, 'missing.json'));
  });

  test('file is merged over defaults, overrides over file', () => {
    const file = path.join(tmp.dir, 'config.json');
    writeFileSync(file, JSON.stringify({ port: 9000, display: { rotate: true }, transports: { ntfy: { topic: 'mine' } } }));
    const cfg = loadConfig({ file, overrides: { port: 9001 } });
    assert.equal(cfg.port, 9001);
    assert.equal(cfg.display.rotate, true);
    assert.equal(cfg.display.type, 'png', 'nested defaults kept');
    assert.equal(cfg.transports.ntfy.topic, 'mine');
    assert.equal(cfg.transports.ntfy.server, 'https://ntfy.sh');
  });

  test('DESKPAGER_CONFIG picks the file', () => {
    const file = path.join(tmp.dir, 'from-env.json');
    writeFileSync(file, JSON.stringify({ rotateSeconds: 42 }));
    process.env.DESKPAGER_CONFIG = file;
    assert.equal(loadConfig().rotateSeconds, 42);
  });

  test('a broken file is a clear error', () => {
    const file = path.join(tmp.dir, 'broken.json');
    writeFileSync(file, '{ nope');
    assert.throws(() => loadConfig({ file }), (err) => err.message.startsWith(`could not read ${file}`));
  });

  test('env overrides beat the file', () => {
    const file = path.join(tmp.dir, 'env.json');
    writeFileSync(file, JSON.stringify({ url: 'http://file:1', token: 'file', port: 1 }));
    Object.assign(process.env, {
      DESKPAGER_URL: 'http://env:2',
      DESKPAGER_TOKEN: 'secret',
      DESKPAGER_PORT: '8123',
      DESKPAGER_HOST: '127.0.0.1',
      DESKPAGER_DISPLAY: 'null',
    });
    const cfg = loadConfig({ file });
    assert.equal(cfg.url, 'http://env:2');
    assert.equal(cfg.token, 'secret');
    assert.equal(cfg.port, 8123);
    assert.equal(cfg.host, '127.0.0.1');
    assert.equal(cfg.display.type, 'null');
    assert.equal(cfg.display.rotate, false, 'other display settings kept');
  });

  test('DESKPAGER_STATE_DIR moves the queue and screens', () => {
    process.env.DESKPAGER_STATE_DIR = tmp.dir;
    const cfg = loadConfig({ file: path.join(tmp.dir, 'none.json') });
    assert.equal(cfg.queueFile, path.join(tmp.dir, 'queue.json'));
    assert.equal(cfg.display.dir, path.join(tmp.dir, 'screens'));
    process.env.DESKPAGER_SCREEN_DIR = path.join(tmp.dir, 'elsewhere');
    assert.equal(loadConfig({ file: path.join(tmp.dir, 'none.json') }).display.dir, path.join(tmp.dir, 'elsewhere'));
  });

  test('DESKPAGER_NTFY_TOPIC enables ntfy', () => {
    process.env.DESKPAGER_NTFY_TOPIC = 'desk-123';
    let cfg = loadConfig({ file: path.join(tmp.dir, 'none.json') });
    assert.equal(cfg.transports.ntfy.enabled, true);
    assert.equal(cfg.transports.ntfy.topic, 'desk-123');
    assert.equal(cfg.transports.ntfy.server, 'https://ntfy.sh');
    assert.equal(cfg.transports.http.enabled, true, 'http untouched');
    process.env.DESKPAGER_NTFY_SERVER = 'http://ntfy.lan';
    process.env.DESKPAGER_NTFY_TOKEN = 'tk';
    cfg = loadConfig({ file: path.join(tmp.dir, 'none.json') });
    assert.equal(cfg.transports.ntfy.server, 'http://ntfy.lan');
    assert.equal(cfg.transports.ntfy.token, 'tk');
  });

  test('DESKPAGER_MQTT_URL enables mqtt', () => {
    process.env.DESKPAGER_NTFY_TOPIC = 't';
    process.env.DESKPAGER_MQTT_URL = 'mqtt://broker:1883';
    const cfg = loadConfig({ file: path.join(tmp.dir, 'none.json') });
    assert.equal(cfg.transports.mqtt.enabled, true);
    assert.equal(cfg.transports.mqtt.url, 'mqtt://broker:1883');
    assert.equal(cfg.transports.mqtt.topic, 'deskpager/packets');
    assert.equal(cfg.transports.ntfy.enabled, true, 'both survive');
  });

  // Regression: merge() used to copy only the branches it recurses into, so a config
  // loaded with no file/env/overrides for a section shares that nested
  // object with DEFAULTS. Mutating cfg.display (or transports.*) then
  // silently changes DEFAULTS for every later loadConfig() in the process.
  test('loaded config does not share nested objects with DEFAULTS', () => {
    const origDir = DEFAULTS.display.dir;
    const origTopic = DEFAULTS.transports.ntfy.topic;
    const a = loadConfig({ file: path.join(tmp.dir, 'none.json') });
    a.display.dir = '/mutated';
    a.transports.ntfy.topic = 'mutated';
    const b = loadConfig({ file: path.join(tmp.dir, 'none.json') });
    try {
      assert.notEqual(b.display.dir, '/mutated');
      assert.notEqual(b.transports.ntfy.topic, 'mutated');
    } finally {
      // undo the damage so other tests are unaffected
      DEFAULTS.display.dir = origDir;
      DEFAULTS.transports.ntfy.topic = origTopic;
    }
  });
});

describe('inQuietHours', () => {
  const at = (h, m = 0) => new Date(2026, 0, 15, h, m);

  test('off when not configured or malformed', () => {
    assert.equal(inQuietHours(null, at(3)), false);
    assert.equal(inQuietHours([], at(3)), false);
    assert.equal(inQuietHours(['23:00'], at(23, 30)), false);
    assert.equal(inQuietHours('23:00-07:00', at(23, 30)), false);
  });

  test('same-day window', () => {
    const q = ['12:30', '14:00'];
    assert.equal(inQuietHours(q, at(12, 29)), false);
    assert.equal(inQuietHours(q, at(12, 30)), true);
    assert.equal(inQuietHours(q, at(13, 59)), true);
    assert.equal(inQuietHours(q, at(14, 0)), false);
  });

  test('window across midnight', () => {
    const q = ['23:00', '07:00'];
    assert.equal(inQuietHours(q, at(22, 59)), false);
    assert.equal(inQuietHours(q, at(23, 0)), true);
    assert.equal(inQuietHours(q, at(0, 0)), true);
    assert.equal(inQuietHours(q, at(3, 15)), true);
    assert.equal(inQuietHours(q, at(6, 59)), true);
    assert.equal(inQuietHours(q, at(7, 0)), false);
    assert.equal(inQuietHours(q, at(12, 0)), false);
  });

  test('hours without minutes', () => {
    assert.equal(inQuietHours(['22', '6'], at(23)), true);
    assert.equal(inQuietHours(['22', '6'], at(7)), false);
  });

  test('empty window (start == end) is never quiet', () => {
    assert.equal(inQuietHours(['09:00', '09:00'], at(9)), false);
  });
});
