# mcp-notify

Lets any MCP-capable coding agent (Claude Code, Command Code, Cursor, Codex, ...) tap you on the shoulder through the pager. It's a tiny MCP server that speaks JSON-RPC over stdio, written by hand, no SDK and no dependencies.

Run it as `deskpager mcp`. You never start it yourself; your agent does, from the config below.

It speaks both kinds of MCP client: the current spec (2026-07-28, where every request carries its version in `_meta` and clients may probe with `server/discover`) and the older `initialize` handshake (2024-11-05 through 2025-11-25).

## Point it at your pager

The server talks to the pager over HTTP, using the same settings as the rest of the CLI:

- `DESKPAGER_URL`, e.g. `http://pager.local:8080` (that's also the default)
- `DESKPAGER_TOKEN` or `--token`, if your pager has a token
- `--to <url>` works too, if you'd rather put it in the args

## Claude Code

```sh
claude mcp add deskpager -- deskpager mcp
```

With a different address:

```sh
claude mcp add deskpager -e DESKPAGER_URL=http://192.168.1.50:8080 -- deskpager mcp
```

Or check it into a project as `.mcp.json`:

```json
{
  "mcpServers": {
    "deskpager": {
      "command": "deskpager",
      "args": ["mcp"],
      "env": { "DESKPAGER_URL": "http://pager.local:8080" }
    }
  }
}
```

## Everything else (Command Code, Cursor, Claude Desktop, ...)

Most clients take the same `mcpServers` block, just in their own file (Cursor reads `~/.cursor/mcp.json`, for example):

```json
{
  "mcpServers": {
    "deskpager": {
      "command": "deskpager",
      "args": ["mcp"],
      "env": { "DESKPAGER_URL": "http://pager.local:8080" }
    }
  }
}
```

Codex uses TOML in `~/.codex/config.toml`:

```toml
[mcp_servers.deskpager]
command = "deskpager"
args = ["mcp"]
env = { DESKPAGER_URL = "http://pager.local:8080" }
```

If `deskpager` isn't on your PATH, use `"command": "node"` and `"args": ["/path/to/eink-desk-pager/bin/deskpager.js", "mcp"]`.

## Tools

| tool | what it does |
| --- | --- |
| `notify_pager` | queue a message: `title`, `body`, and optionally `layout`, `priority`, `ttl`, `data`, `replace_key`, `from` |
| `preview_packet` | render the same fields without sending, returns the screen as half-block text so the agent can see it |
| `list_layouts` | the layouts the pager knows and the data fields each one reads |
| `clear_pager` | empty the queue |

Messages are signed `agent/mcp` unless the agent passes `from`, or you start the server with `deskpager mcp --from claude`. You can also set it once in config with `pluginOptions: { "mcp-notify": { "from": "claude" } }`.

If the pager can't be reached, `preview_packet` and `list_layouts` still work: they use the local layouts and say so.

## Try it without an agent

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"notify_pager","arguments":{"title":"Build done","body":"All tests pass"}}}' \
  | deskpager mcp
```

The same call the 2026-07-28 way, no handshake:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"notify_pager","arguments":{"title":"Build done","body":"All tests pass"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}' \
  | deskpager mcp
```

Only JSON-RPC goes to stdout. Log lines go to stderr.
