import { createInterface } from 'node:readline';
import { normalize, validate } from '../../src/packet.js';

// A small MCP server over stdio: one JSON-RPC 2.0 message per line in,
// one per line out. stdout belongs to the protocol, so anything a human
// should read goes to stderr.
//
// It speaks both eras of MCP, which the spec allows a "dual-era" server to do
// (https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning):
//  - modern, 2026-07-28: no handshake. Every request carries its protocol
//    version and client capabilities in _meta, every result says
//    resultType "complete", and clients may probe with server/discover.
//  - legacy, 2024-11-05 to 2025-11-25: an initialize handshake first.
// Either way the same four tools answer. test/e2e/mcp-sdk.test.js drives it
// with the official TypeScript SDK clients in both eras.

export const MODERN_VERSIONS = ['2026-07-28'];
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

const META = 'io.modelcontextprotocol/';
// initialize is the legacy handshake; 2026-07-28 removed ping
const LEGACY_ONLY = new Set(['initialize', 'ping']);
// Modern list results must say how long a client may cache them. The tools
// never change while this process runs and hold nothing private.
const CACHEABLE = new Set(['server/discover', 'tools/list']);
const CACHE_HINTS = { ttlMs: 3_600_000, cacheScope: 'public' };
const INSTRUCTIONS = 'Use notify_pager to tap the user on the shoulder via their e-ink desk pager when a long task finishes, you need input, or something fails. Keep messages very short.';

const PACKET_PROPERTIES = {
  title: { type: 'string', description: 'Short headline, a few words. Shown in the top bar.' },
  body: { type: 'string', description: 'The message. Keep it under ~80 characters: the screen is 250x122 pixels and long text shrinks to a tiny font.' },
  layout: { type: 'string', description: 'Layout name, default "message". Call list_layouts to see the others and which data fields they read.' },
  priority: { type: 'integer', minimum: 1, maximum: 5, description: '1 low to 5 urgent, default 3. 5 pins the screen until acknowledged, so use it only when you are blocked and need the human now.' },
  ttl: { type: 'integer', minimum: 0, description: 'Seconds until the message expires. 0 means never.' },
  data: { type: 'object', description: 'Extra fields for the layout, e.g. {"usage": 64} for a meter layout.' },
  replace_key: { type: 'string', description: 'Reuse the same key to update a message in place instead of stacking new ones, e.g. "build:myrepo".' },
  from: { type: 'string', description: 'Sender label shown in the corner. Defaults to "agent/mcp".' },
};

const TOOLS = [
  {
    name: 'notify_pager',
    description: [
      'Show a short message on the user\'s e-ink desk pager, a tiny 250x122 screen next to their keyboard.',
      'Use it when the user is likely looking away and would want to know: a long task finished, you need their input or approval to continue, or something failed.',
      'Do not use it for routine progress or chatty updates.',
      'Keep it short: a 2 to 4 word title and a body of one short sentence.',
      'Use priority 5 only for blocking issues where you cannot continue without the human; it pins the screen.',
      'Use replace_key to update one status line instead of sending many messages.',
    ].join(' '),
    inputSchema: { type: 'object', properties: PACKET_PROPERTIES, required: ['body'], additionalProperties: false },
  },
  {
    name: 'preview_packet',
    description: [
      'Render a message without sending it and get back a text picture of the pager screen (half-block characters, one per pixel column).',
      'Use it to check that a message fits before calling notify_pager, especially for custom layouts or longer text.',
    ].join(' '),
    inputSchema: { type: 'object', properties: PACKET_PROPERTIES, required: ['body'], additionalProperties: false },
  },
  {
    name: 'list_layouts',
    description: 'List the layouts the pager knows, with the data fields each one reads. Use it before sending with a layout other than "message".',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'clear_pager',
    description: 'Remove every queued message from the pager. Only do this when the user asks for it.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

function packetFrom(args = {}, from) {
  const packet = {};
  for (const key of Object.keys(PACKET_PROPERTIES)) {
    if (args[key] !== undefined && args[key] !== null) packet[key] = args[key];
  }
  packet.from ??= from;
  return packet;
}

export function createServer({ client, renderer = null, from = 'agent/mcp', version = '0.0.0', log = () => {} }) {
  const tools = {
    async notify_pager(args) {
      const packet = packetFrom(args, from);
      const problems = validate(packet);
      if (problems.length) return text(`Not sent: ${problems.join('; ')}`, true);
      const res = await client.send([packet]);
      const [r] = res.results ?? [];
      if (!r || r.status === 'rejected') return text(`The pager rejected it: ${r?.error ?? 'unknown error'}`, true);
      return text(`${r.status} on the pager, id ${r.id}`);
    },

    async preview_packet(args) {
      const packet = packetFrom(args, from);
      const problems = validate(packet);
      if (problems.length) return text(`Can't render: ${problems.join('; ')}`, true);
      let screen;
      let where = 'rendered by the pager';
      try {
        screen = await client.preview(packet, { format: 'text' });
      } catch (err) {
        // No pager on the network? Render here with the same layouts.
        if (!renderer) throw err;
        screen = renderer.render(normalize(packet)).toHalfBlocks();
        where = `rendered locally, not by the pager (${err.message})`;
      }
      return text(`${screen}\n\nThis is the 250x122 screen, ${where}. Each character is one pixel wide and two tall. Nothing was sent; call notify_pager to send it.`);
    },

    async list_layouts() {
      try {
        const res = await client.layouts();
        return text(JSON.stringify(res.layouts ?? res, null, 2));
      } catch (err) {
        // No pager? The local layouts match unless the pager runs extra plugins.
        if (!renderer) throw err;
        return text(`${JSON.stringify(renderer.layouts.list(), null, 2)}\n\nThese are the local layouts; the pager could not be reached (${err.message}).`);
      }
    },

    async clear_pager() {
      const res = await client.del('/packets');
      return text(`Cleared ${res.removed ?? 0} message(s) from the pager.`);
    },
  };

  const serverInfo = { name: 'deskpager', version };

  const methods = {
    // legacy handshake (2025-11-25 and earlier)
    initialize(params = {}) {
      const asked = params.protocolVersion;
      return {
        protocolVersion: LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo,
        instructions: INSTRUCTIONS,
      };
    },
    // modern probe (2026-07-28 and later)
    'server/discover': () => ({
      supportedVersions: MODERN_VERSIONS,
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
    }),
    // legacy keep-alive
    ping: () => ({}),
    'tools/list': () => ({ tools: TOOLS }),
    async 'tools/call'(params = {}) {
      const tool = tools[params.name];
      if (!tool) throw new RpcError(-32602, `Unknown tool: ${params.name}`);
      try {
        return await tool(params.arguments ?? {});
      } catch (err) {
        // Tool failures go back as results so the agent can read and react.
        log(`${params.name} failed: ${err.message}`);
        return text(err.message, true);
      }
    },
  };

  const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });

  // Returns the response object, or null when nothing should be written.
  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      // a response to something we never asked, or junk
      if (msg && typeof msg === 'object' && 'id' in msg && !('method' in msg)) return null;
      return fail(msg?.id ?? null, -32600, 'invalid request');
    }
    // notifications/initialized, notifications/cancelled and friends never
    // get a reply, and none of them need us to do anything
    if (!('id' in msg)) return null;

    // A modern request names its protocol version in _meta; a legacy one
    // relies on the initialize handshake instead. A modern request missing
    // either required field is malformed (-32602), and an unknown version
    // gets UnsupportedProtocolVersionError (-32022) listing what we speak.
    const meta = msg.params?._meta ?? {};
    const asked = meta[`${META}protocolVersion`];
    const capabilities = meta[`${META}clientCapabilities`];
    const modern = asked !== undefined || msg.method === 'server/discover';
    if (modern) {
      if (typeof asked !== 'string' || !capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) {
        return fail(msg.id, -32602, `requests need _meta["${META}protocolVersion"] and _meta["${META}clientCapabilities"]`);
      }
      if (!MODERN_VERSIONS.includes(asked)) {
        return fail(msg.id, -32022, 'Unsupported protocol version', { supported: MODERN_VERSIONS, requested: asked });
      }
      if (LEGACY_ONLY.has(msg.method)) return fail(msg.id, -32601, `${msg.method} is not part of protocol version ${asked}`);
    }

    const fn = methods[msg.method];
    if (!fn) return fail(msg.id, -32601, `method not found: ${msg.method}`);
    try {
      const result = await fn(msg.params);
      if (!modern) return reply(msg.id, result);
      return reply(msg.id, {
        resultType: 'complete',
        ...(CACHEABLE.has(msg.method) ? CACHE_HINTS : {}),
        ...result,
        _meta: { [`${META}serverInfo`]: serverInfo },
      });
    } catch (err) {
      return fail(msg.id, err.code ?? -32603, err.message);
    }
  }

  async function handleLine(line) {
    if (!line.trim()) return null;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } };
    }
    // Older clients may batch. Answer with an array, minus notifications.
    if (Array.isArray(msg)) {
      if (!msg.length) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'empty batch' } };
      const replies = (await Promise.all(msg.map(handle))).filter(Boolean);
      return replies.length ? replies : null;
    }
    return handle(msg);
  }

  return { handle, handleLine, tools: TOOLS };
}

// Wire the server to stdin and stdout. Resolves when stdin closes and
// every pending reply has been written.
export function serveStdio(server, { input = process.stdin, output = process.stdout } = {}) {
  const pending = new Set();
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const job = server.handleLine(line).then((reply) => {
      if (reply) output.write(`${JSON.stringify(reply)}\n`);
    });
    pending.add(job);
    job.finally(() => pending.delete(job));
  });
  return new Promise((resolve) => {
    rl.on('close', () => Promise.allSettled([...pending]).then(() => resolve()));
  });
}
