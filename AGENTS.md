# AGENTS.md

Notes for AI coding agents (and humans in a hurry) working on or with E-ink
Desk Pager.

## What this is

A Node.js daemon that runs on a Raspberry Pi Zero 2 W with a Waveshare 2.13"
e-paper HAT (250x122 pixels, 1-bit). It receives JSON packets and draws them
with JSON layouts. Zero runtime dependencies, ESM, Node 20+. Why it's built
this way: [docs/design.md](docs/design.md).

## Sending to a pager

```bash
export DESKPAGER_URL=http://pager.local:8080   # or http://localhost:8080
deskpager send "Tests are green" -t "Done" --json
deskpager send -l status -t "Build failed" -b "3 tests broke" -d icon=cross -d alert=true -p 5 --ttl 1800 --json
deskpager send --file packets.jsonl --json      # many at once
deskpager status --json
deskpager screen                                 # what's on the glass right now, as text
```

Rules of thumb for messages:

- The screen fits about 6 short lines. Say it in under 12 words.
- Use `priority: 5` only when a human is blocking you. It pins the screen.
- Give status updates a `replace_key` so they replace each other instead of piling up.
- Give anything time-bound a `ttl` (seconds).
- Send when something changes, not on a timer. Every refresh wears the panel,
  so the pager holds back updates that come too fast.

## Testing a packet without hardware or a running pager

```bash
deskpager preview --file packet.json --text      # half-block render in the terminal
deskpager preview --file packet.json -o out.png  # PNG, 250x122
deskpager preview --example tweet-replica --frame -o out.png
deskpager layouts --json                          # every layout and the fields it reads
deskpager schema                                  # the packet JSON schema
```

`deskpager preview` uses the same renderer as the Pi, so if it looks right
there, it looks right on the panel. Need a live pager to send to?
`deskpager start --display png --host 127.0.0.1 --port 8080` runs an emulated
one that only this machine can reach.

## MCP

`deskpager mcp` is a stdio MCP server with `notify_pager`, `preview_packet`,
`list_layouts` and `clear_pager`. Set `DESKPAGER_URL` in its environment. It
speaks MCP 2026-07-28 (per-request `_meta`, `server/discover`) and the older
`initialize` handshake (2024-11-05 to 2025-11-25). Setup for each client is in
[plugins/mcp-notify](plugins/mcp-notify).

## Repo map

| path | what |
|---|---|
| `src/packet.js` | packet validation and defaults |
| `src/queue.js` | dedupe, replace_key, ttl, priority and rotation rules |
| `src/pager.js` | the daemon: transports in, queue, render, display out |
| `src/render/` | 1-bit bitmap, BDF fonts, sprites, PNG, layout engine, templates |
| `src/displays/` | `png` (emulator), `waveshare-2in13-v4`, `null` |
| `src/transports/` | HTTP API, ntfy, MQTT |
| `src/plugins.js` | plugin loader and the API plugins get |
| `src/cli/` | the `deskpager` command |
| `layouts/`, `assets/sprites/`, `assets/fonts/` | built-in layouts, text-art sprites, BDF fonts |
| `plugins/` | bundled plugins: mcp-notify, countdown, focus |
| `examples/` | ten example packets |
| `content/quotes.json` | the idle-screen quotes |
| `test/unit`, `test/e2e` | node:test suites |
| `os/`, `scripts/` | Pi setup: cloud-init, installer, systemd unit |

## Making a layout

Copy `layouts/message.json` into `~/.config/deskpager/layouts/` (or the
folder `layoutDir` points at), give it a new `name`, and it loads the next time
the CLI or the pager starts; no plugin needed. Custom sprites go in
`~/.config/deskpager/sprites/` (`spriteDir`) as `<name>.txt`. Elements are drawn in order at pixel coordinates
on a 250x122 canvas: `text`, `rect`, `line`, `circle`, `sprite`, `bar`,
`pattern`, `invert`, `image`, `group`, `each`. Any string can use
`{{path | filter:arg}}`; `when` / `unless` show an element conditionally. Fonts:
`tiny`, `small`, `body`, `title`, `big`, `huge` (give `text` a `fit` list and it
picks the biggest that fits). Sprites are `.txt` files with `#` for ink.

Always fill in `description` and `fields`: other agents read them through
`deskpager layouts --json`. Check your work with `deskpager preview --text`.

## Working on the code

```bash
npm ci               # once: dev-only deps for the interop tests (runtime has none)
npm test             # everything, about 6 seconds
npm run test:unit
npm run gallery      # re-render docs/gallery after touching a layout
```

- Keep runtime dependency-free. Hardware bits (`spi-device`, `mqtt`) are optional and loaded lazily. Dev dependencies are fine for tests (the official MCP SDK clients and `pngjs` check our hand-written MCP server and PNG code). See [docs/design.md](docs/design.md).
- Tests use `node:test` and `node:assert/strict`. Inject `now` instead of sleeping.
- Every layout, example and quote is rendered in `test/unit/content.test.js`.
- No em dashes in code, docs or content.
- Commits are signed off (`git commit -s`).
