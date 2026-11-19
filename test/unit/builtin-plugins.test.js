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
});
