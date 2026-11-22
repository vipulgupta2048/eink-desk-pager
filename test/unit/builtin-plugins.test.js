// The three plugins that ship in plugins/.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { daysUntil } from '../../plugins/countdown/index.js';
import { minutesLeft, elapsedPct } from '../../plugins/focus/index.js';
import { createServer } from '../../plugins/mcp-notify/server.js';
import { Renderer } from '../../src/render/layout.js';
import { createRegistry, loadPlugins } from '../../src/plugins.js';
import { loadConfig } from '../../src/config.js';
import { normalize } from '../../src/packet.js';

describe('countdown', () => {
  test('counts whole days and never goes negative', () => {
    const now = new Date(2026, 10, 20, 9, 0);
    assert.equal(daysUntil('2026-12-25', now), 35);
    assert.equal(daysUntil('2026-11-20', now), 0);
    assert.equal(daysUntil('2026-01-01', now), 0);
  });

  test('the layout follows the render clock, not the wall clock', async () => {
    const registry = createRegistry();
    await loadPlugins(registry, loadConfig({ file: '/nonexistent', overrides: { plugins: ['countdown'], pluginDir: null } }));
    const p = normalize({ layout: 'countdown', data: { date: '2026-12-25', label: 'Christmas' } });
    const a = registry.renderer.render(p, { now: new Date(2026, 10, 20, 12) });
    const b = registry.renderer.render(p, { now: new Date(2026, 10, 21, 12) });
    assert.ok(!a.equals(b), 'a day later the number changes');
  });
});

describe('focus', () => {
  test('minutes left rounds up and stops at zero', () => {
    const end = Date.parse('2026-11-20T10:00:00Z');
    assert.equal(minutesLeft('2026-11-20T10:00:00Z', end - 61_000), 2);
    assert.equal(minutesLeft('2026-11-20T10:00:00Z', end + 5000), 0);
  });

  test('elapsed percent from a start and an end', () => {
    const s = '2026-11-20T10:00:00Z';
    const e = '2026-11-20T10:20:00Z';
    assert.equal(elapsedPct(s, e, Date.parse('2026-11-20T10:05:00Z')), 25);
    assert.equal(elapsedPct({ started_at: s, ends_at: e }, undefined, Date.parse(e)), 100);
  });

  // A 23 minute session at 5 minute steps.
  const start = Date.parse('2026-11-20T10:00:00Z');
  const end = start + 23 * 60_000;
  const at = (minutes) => start + minutes * 60_000;
  const opts = { step: 5, startedAt: new Date(start).toISOString() };
  const ends = new Date(end).toISOString();

  test('with a step, minutes left moves in steps that line up with the end', () => {
    const shown = [0, 1, 2.5, 3, 3.01, 8, 12.9, 13.5, 18, 22.99, 23, 30].map((m) => minutesLeft(ends, at(m), opts));
    // never more than the session, then 20, 15, 10, 5, and 0 exactly at the end
    assert.deepEqual(shown, [23, 23, 23, 20, 20, 15, 15, 10, 5, 5, 0, 0]);
    // without the start the first step rounds up
    assert.equal(minutesLeft(ends, at(0), { step: 5 }), 25);
    // a step of 1 is the plain minute count
    assert.equal(minutesLeft(ends, at(0.5), { step: 1, startedAt: opts.startedAt }), minutesLeft(ends, at(0.5)));
  });

  test('with a step, the bar moves with the number', () => {
    const data = { started_at: opts.startedAt, ends_at: ends };
    const pct = (m) => elapsedPct(data, undefined, at(m), { step: 5 });
    assert.equal(pct(0), 0);
    assert.equal(pct(2.9), 0, 'still showing 23 minutes');
    assert.equal(pct(3), Math.round((3 / 23) * 100));
    assert.equal(pct(7.9), pct(3), 'no change inside a step');
    assert.equal(pct(23), 100);
  });

  test('the focus screen changes once per step, not once a minute', async () => {
    const registry = createRegistry();
    await loadPlugins(registry, loadConfig({ file: '/nonexistent', overrides: { plugins: ['focus'], pluginDir: null } }));
    const p = normalize({ layout: 'focus', data: { started_at: opts.startedAt, ends_at: ends, task: 'report' } });
    const frames = Array.from({ length: 24 }, (_, m) => registry.renderer.render(p, { now: new Date(at(m)) }));
    const changes = frames.filter((f, m) => m > 0 && !f.equals(frames[m - 1])).length;
    // 23 -> 20 -> 15 -> 10 -> 5 -> time's up
    assert.equal(changes, 5);
  });

  test('pluginOptions.focus.stepMinutes: 1 brings back the minute by minute count', async () => {
    const registry = createRegistry();
    await loadPlugins(registry, loadConfig({ file: '/nonexistent', overrides: { plugins: ['focus'], pluginDir: null, pluginOptions: { focus: { stepMinutes: 1 } } } }));
    const p = normalize({ layout: 'focus', data: { started_at: opts.startedAt, ends_at: ends } });
    const a = registry.renderer.render(p, { now: new Date(at(1)) });
    const b = registry.renderer.render(p, { now: new Date(at(2)) });
    assert.ok(!a.equals(b));
  });
});

describe('mcp-notify', () => {
  const sent = [];
  const client = {
    send: async (packets) => {
      sent.push(...packets);
      return { ok: true, results: packets.map((p) => ({ id: p.id ?? 'generated', status: 'added' })) };
    },
    preview: async () => 'screen',
    layouts: async () => ({ layouts: [] }),
    del: async () => ({ ok: true, removed: 0 }),
  };
  const server = createServer({ client, renderer: new Renderer() });
  const call = (method, params, id = 1) => server.handle({ jsonrpc: '2.0', id, method, params });

  test('handshake', async () => {
    const res = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(res.result.protocolVersion, '2025-06-18');
    assert.equal(res.result.serverInfo.name, 'deskpager');
    assert.ok(res.result.capabilities.tools);
  });

  test('lists its tools with descriptions and schemas', async () => {
    const { result } = await call('tools/list', {});
    const names = result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['clear_pager', 'list_layouts', 'notify_pager', 'preview_packet']);
    for (const t of result.tools) {
      assert.ok(t.description.length > 20, t.name);
      assert.equal(t.inputSchema.type, 'object');
    }
  });

  test('notify_pager sends a packet from the agent', async () => {
    const { result } = await call('tools/call', { name: 'notify_pager', arguments: { title: 'Done', body: 'Tests are green' } });
    assert.ok(!result.isError);
    assert.equal(sent.at(-1).title, 'Done');
    assert.equal(sent.at(-1).from, 'agent/mcp');
  });

  test('bad arguments come back as a tool error, not a crash', async () => {
    const { result } = await call('tools/call', { name: 'notify_pager', arguments: { body: 'x', priority: 9 } });
    assert.equal(result.isError, true);
  });

  test('unknown methods are JSON-RPC errors', async () => {
    const res = await call('does/not/exist', {});
    assert.equal(res.error.code, -32601);
  });

  test('notifications get no reply', async () => {
    assert.ok((await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })) == null);
  });

  describe('2026-07-28 requests', () => {
    const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    const modern = (method, params = {}) => call(method, { ...params, _meta: meta });

    test('server/discover names the version, capabilities, identity and cache hints', async () => {
      const { result } = await modern('server/discover');
      assert.equal(result.resultType, 'complete');
      assert.deepEqual(result.supportedVersions, ['2026-07-28']);
      assert.ok(result.capabilities.tools);
      assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'deskpager');
      assert.equal(typeof result.ttlMs, 'number');
      assert.equal(result.cacheScope, 'public');
    });

    test('tools/list carries cache hints, tools/call does not', async () => {
      const list = (await modern('tools/list')).result;
      assert.equal(list.resultType, 'complete');
      assert.ok(list.ttlMs >= 0);
      assert.equal(list.cacheScope, 'public');
      const sent = (await modern('tools/call', { name: 'notify_pager', arguments: { body: 'modern' } })).result;
      assert.equal(sent.resultType, 'complete');
      assert.equal(sent.ttlMs, undefined);
      assert.equal(sent._meta['io.modelcontextprotocol/serverInfo'].name, 'deskpager');
    });

    test('an unknown version gets UnsupportedProtocolVersionError', async () => {
      const res = await call('tools/list', { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
      assert.equal(res.error.code, -32022);
      assert.deepEqual(res.error.data, { supported: ['2026-07-28'], requested: '1900-01-01' });
    });

    test('missing or broken required _meta is invalid params', async () => {
      for (const broken of [{ 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }, { ...meta, 'io.modelcontextprotocol/clientCapabilities': null }]) {
        assert.equal((await call('tools/list', { _meta: broken })).error.code, -32602);
      }
      assert.equal((await call('server/discover', {})).error.code, -32602);
    });

    test('initialize and ping are not part of 2026-07-28', async () => {
      assert.equal((await modern('initialize')).error.code, -32601);
      assert.equal((await modern('ping')).error.code, -32601);
      assert.deepEqual((await call('ping', {})).result, {}, 'legacy clients can still ping');
    });
  });
});
