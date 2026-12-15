import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { client as pagerClient } from '../../src/cli/client.js';
import { createServer, serveStdio } from './server.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

export default {
  name: 'mcp-notify',
  description: 'An MCP server (deskpager mcp) so coding agents can page you.',
  setup(api) {
    api.command('mcp', {
      description: 'run an MCP server on stdio for Command Code, Cursor, Codex and friends',
      async run(args, { client, config, registry }) {
        const { values } = parseArgs({
          args,
          options: {
            to: { type: 'string' },
            token: { type: 'string' },
            from: { type: 'string' },
            json: { type: 'boolean' },
          },
          allowPositionals: false,
        });
        const c = values.to || values.token ? pagerClient({ url: values.to ?? config.url, token: values.token ?? config.token }) : client;
        const log = (m) => process.stderr.write(`deskpager mcp: ${m}\n`);
        const server = createServer({
          client: c,
          renderer: registry?.renderer,
          from: values.from ?? api.options.from ?? 'agent/mcp',
          version: pkg.version,
          log,
        });
        log(`ready, sending to ${c.url}`);
        await serveStdio(server);
      },
    });
  },
};
