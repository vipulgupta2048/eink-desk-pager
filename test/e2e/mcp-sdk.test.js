// `deskpager mcp` is a hand-written MCP server. These tests drive it with the
// official TypeScript SDK clients over stdio, the way an agent would, so a
// misreading of the spec shows up here and not in somebody's editor:
//  - @modelcontextprotocol/sdk (v1), which opens with the initialize
//    handshake (protocol 2025-11-25), like most agents in the wild today
//  - @modelcontextprotocol/client (v2), which probes with server/discover and
//    speaks the stateless 2026-07-28 protocol, or the handshake if told to
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as StdioV1 } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Client as ClientV2 } from '@modelcontextprotocol/client';
import { StdioClientTransport as StdioV2 } from '@modelcontextprotocol/client/stdio';
import { startPager } from '../helpers/pager.js';
import { BIN, ROOT, cleanEnv } from '../helpers/index.js';

const TOOLS = ['clear_pager', 'list_layouts', 'notify_pager', 'preview_packet'];
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

describe('deskpager mcp with the official MCP SDK', () => {
  let ctx;
  let env;

  before(async () => {
    ctx = await startPager();
    // only the plugin that provides `deskpager mcp`, and nothing from the
    // developer's own ~/.config
    const configFile = path.join(ctx.dir, 'mcp-config.json');
    mkdirSync(path.join(ctx.dir, 'plugins'), { recursive: true });
    writeFileSync(configFile, JSON.stringify({
      plugins: ['mcp-notify'],
      pluginDir: path.join(ctx.dir, 'plugins'),
      layoutDir: path.join(ctx.dir, 'layouts'),
      spriteDir: path.join(ctx.dir, 'sprites'),
    }));
    env = { ...cleanEnv(), DESKPAGER_URL: ctx.base, DESKPAGER_CONFIG: configFile };
  });
  after(() => ctx.stop());

  // Connects, and closes again when the test ends. stderr is kept so a
  // failure can say what the server printed.
  async function connect(t, Client, Stdio, options) {
    const transport = new Stdio({ command: process.execPath, args: [BIN, 'mcp'], env, cwd: ROOT, stderr: 'pipe' });
    let stderr = '';
    transport.stderr?.on('data', (d) => (stderr += d));
    const client = new Client({ name: 'deskpager-test', version: '1.0.0' }, options);
    t.after(() => client.close());
    await client.connect(transport).catch((err) => {
      throw new Error(`${err.message}\nserver stderr:\n${stderr}`);
    });
    return client;
  }

  // Calls notify_pager and checks the packet is in the pager's queue.
  async function notifyLands(client, title) {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOLS);
    const notify = tools.find((tool) => tool.name === 'notify_pager');
    assert.equal(notify.inputSchema.type, 'object');
    assert.deepEqual(notify.inputSchema.required, ['body']);

    const result = await client.callTool({ name: 'notify_pager', arguments: { title, body: 'sent through the SDK', priority: 4 } });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const [line] = result.content;
    assert.equal(line.type, 'text');
    const id = line.text.match(/^added on the pager, id (\S+)$/)?.[1];
    assert.ok(id, line.text);

    const packet = ctx.pager.queue.items.find((p) => p.id === id);
    assert.ok(packet, `packet ${id} is queued`);
    assert.equal(packet.title, title);
    assert.equal(packet.body, 'sent through the SDK');
    assert.equal(packet.priority, 4);
    assert.equal(packet.from, 'agent/mcp');
  }

  test('v1 SDK client: initialize handshake, list tools, notify_pager lands', async (t) => {
    const client = await connect(t, ClientV1, StdioV1);
    assert.deepEqual(client.getServerVersion(), { name: 'deskpager', version: PKG.version });
    assert.match(client.getInstructions(), /notify_pager/);
    await notifyLands(client, 'v1 handshake');
  });

  test('v1 SDK client: bad arguments come back as a tool error the agent can read', async (t) => {
    const client = await connect(t, ClientV1, StdioV1);
    const result = await client.callTool({ name: 'notify_pager', arguments: { body: 'too loud', priority: 9 } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /priority/);
  });

  test('v2 client, auto negotiation: server/discover probe, then 2026-07-28 requests', async (t) => {
    const client = await connect(t, ClientV2, StdioV2, { versionNegotiation: { mode: 'auto' } });
    assert.equal(client.getProtocolEra(), 'modern');
    assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28');
    assert.deepEqual(client.getServerVersion(), { name: 'deskpager', version: PKG.version });
    assert.deepEqual(client.getDiscoverResult().supportedVersions, ['2026-07-28']);
    await notifyLands(client, 'v2 modern');
  });

  test('v2 client, default settings: the legacy handshake still works', async (t) => {
    const client = await connect(t, ClientV2, StdioV2);
    assert.equal(client.getProtocolEra(), 'legacy');
    assert.equal(client.getNegotiatedProtocolVersion(), '2025-11-25');
    await notifyLands(client, 'v2 legacy');
  });
});
