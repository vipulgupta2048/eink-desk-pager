<div align="center">

<img src="docs/teaser.png" alt="E-ink Desk Pager: a tiny e-paper screen showing an agent alert with a progress bar at 64 percent, plus a standup list, a note from home and a focus timer">

# E-ink Desk Pager

**A tiny e-paper pager for your desk.**<br>
Your agents, your reminders and the people you love, without picking up your phone.

[![tests](https://github.com/vipulgupta2048/eink-desk-pager/actions/workflows/test.yml/badge.svg)](https://github.com/vipulgupta2048/eink-desk-pager/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-1f1f23)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-1f1f23?logo=node.js&logoColor=white)](package.json)
[![runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-1f1f23)](docs/design.md)
[![Raspberry Pi Zero 2 W](https://img.shields.io/badge/Raspberry%20Pi-Zero%202%20W-c51a4a?logo=raspberrypi&logoColor=white)](#build-the-real-thing)
[![MCP](https://img.shields.io/badge/MCP-ready-1f1f23)](plugins/mcp-notify)

**[Try it](#try-it-in-5-minutes-no-hardware)** ·
**[Build guide](https://mixster.dev/2026/11/20/eink-desk-pager-build/)** ·
**[Make it talk](https://mixster.dev/2026/11/20/eink-desk-pager-software/)** ·
[Layouts](#layouts) ·
[Plugins](docs/plugins.md) ·
[For agents](AGENTS.md)

</div>

---

A Raspberry Pi Zero 2 W and a 2.13" e-paper HAT sit on your desk and show one
thing at a time: an agent that needs you, a build that broke, a note from home.
When nothing's going on, it shows a quote. No pings, no glowing screen, and the
picture stays on the glass even when you unplug it.

Anything that can send JSON can page it: a coding agent over MCP, a shell
script, a phone shortcut, a cron job.

```bash
deskpager send "Lunch at 1?" --title "Ana"
```

## Try it in 5 minutes, no hardware

The pager runs fine on a laptop with an emulated screen, pixel for pixel what
the real panel would show. You need [Node.js 20 or newer](https://nodejs.org/en/download).
Then [clone the repo](https://docs.github.com/en/repositories/creating-and-managing-repositories/cloning-a-repository)
(or [download the ZIP](https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives),
unzip it and `cd` into `eink-desk-pager-main` instead):

```bash
git clone https://github.com/vipulgupta2048/eink-desk-pager
```

```bash
cd eink-desk-pager
```

Start a pager that only your laptop can reach:

```bash
node bin/deskpager.js start --display png --host 127.0.0.1 --port 8080
```

Open [localhost:8080](http://localhost:8080), then in a second terminal, in
the same folder:

```bash
node bin/deskpager.js send "Hello from my laptop" --title "It works" --to http://localhost:8080
```

`node bin/deskpager.js examples` lists ten more to send with
`--example <name>`. Ctrl+C stops the pager. Or skip the pager and render a
packet straight to a PNG:

```bash
node bin/deskpager.js preview -l big -t "SHIP IT" --frame -o ship.png
```

There's a Docker setup too: `docker compose up --build` runs a pager on
[localhost:8080](http://localhost:8080) and a little sender that cycles
through the examples, and `docker compose run --rm test` runs the test suite.

The emulator redraws as fast as you like. A real panel doesn't: e-paper wears
if you refresh it constantly, so on the Pi new messages show within seconds
but rotation and ticking timers wait about three minutes between redraws, and
the panel sleeps in between. [docs/design.md](docs/design.md#looking-after-the-panel)
has the details and the settings.

## Build the real thing

- Raspberry Pi Zero 2 W, with a soldered header (sold as the "WH")
- Waveshare 2.13" e-Paper HAT, V4, black and white (250x122)
- A microSD card (8 GB is plenty) and a good 5V micro USB power supply

The HAT presses straight onto the header. The build guide takes it from
there: **[Part 1](https://mixster.dev/2026/11/20/eink-desk-pager-build/)**
covers flashing, assembly, a hardware check with Waveshare's own demo and the
first message, and **[Part 2](https://mixster.dev/2026/11/20/eink-desk-pager-software/)**
hooks up your agents, your phone and plugins. The short version is one
installer on the Pi ([read it first](scripts/install.sh)):

```bash
curl -fsSL https://raw.githubusercontent.com/vipulgupta2048/eink-desk-pager/main/scripts/install.sh | bash
```

Flashing with Etcher? [`os/cloud-init`](os/cloud-init) has ready-to-edit
files that do all of that on first boot.

Keep the pager on your home network and use the token the installer prints.
To reach it from anywhere, use
[ntfy](https://mixster.dev/2026/11/20/eink-desk-pager-software/#reaching-it-from-anywhere-ntfy)
rather than forwarding a port on your router.

## Packets

Everything the pager shows is a packet: one small JSON object. Only `title` or
`body` is required.

```json
{
  "title": "Review ready",
  "body": "The search refactor is done, 14 files changed.",
  "layout": "message",
  "priority": 3,
  "ttl": 3600,
  "data": {}
}
```

| field | what it does |
|---|---|
| `layout` | which layout draws it (`deskpager layouts` lists them) |
| `priority` | 1 to 5. Messages take turns; a 5 pins the screen until it's acked or expires |
| `ttl` | seconds until it disappears on its own |
| `replace_key` | a newer packet with the same key replaces the old one, great for live status |
| `data` | anything else; layouts read it as `{{data.whatever}}` |
| `image` | a base64 PNG, if you'd rather draw it yourself |

The full [JSON Schema](https://json-schema.org/learn/getting-started-step-by-step)
is in [`schema/packet.schema.json`](schema/packet.schema.json).
Send one packet, an array, or newline-separated JSON to `POST /packets`, or let
the CLI do it. Packets can also arrive through [ntfy](https://ntfy.sh) (works
from anywhere, no port forwarding) or MQTT (after `npm install mqtt`).

## Layouts

Layouts are JSON files: shapes, text, sprites and progress bars at pixel
coordinates. Fonts shrink to fit and sprites are drawn in plain text. To add
your own, drop a layout `.json` in `~/.config/deskpager/layouts/` or a sprite
`.txt` in `~/.config/deskpager/sprites/` (change the folders with `layoutDir`
and `spriteDir` in `config.json`). `deskpager layouts` shows it straight away;
restart the pager to pick it up there.

<table>
<tr>
<td><img src="docs/gallery/standup.png" alt="list layout"><br><sub><code>list</code></sub></td>
<td><img src="docs/gallery/partner-note.png" alt="heart layout"><br><sub><code>heart</code></sub></td>
<td><img src="docs/gallery/build-failed.png" alt="status layout"><br><sub><code>status</code></sub></td>
</tr>
<tr>
<td><img src="docs/gallery/coffee-break.png" alt="big layout"><br><sub><code>big</code></sub></td>
<td><img src="docs/gallery/review-ready.png" alt="message layout"><br><sub><code>message</code></sub></td>
<td><img src="docs/gallery/idle-quote.png" alt="quote layout"><br><sub><code>quote</code></sub></td>
</tr>
</table>

There are ten [example packets](examples) to copy from. `npm run gallery`
re-renders all of these images.

## Plugins

Three small ones ship in the box, and they double as examples:

- **[mcp-notify](plugins/mcp-notify)**: an [MCP](https://modelcontextprotocol.io/docs/getting-started/intro)
  server, so Command Code, Cursor, Codex or any other MCP client can page you
  when it's done or stuck. Its README has the setup for each one.
- **[countdown](plugins/countdown)**: `deskpager countdown 2026-12-25 "Christmas"`
- **[focus](plugins/focus)**: `deskpager focus 25 "write the report"`

A plugin is one JavaScript file that can add layouts, sprites, fonts, filters,
commands, displays or new ways for packets to arrive.
[Writing a plugin](docs/plugins.md) shows how in about a page. Telegram,
WhatsApp and iMessage bridges are all plugin-shaped and very welcome.

## For agents

If you're an AI agent working on or with this project, start with
[AGENTS.md](AGENTS.md). Commands take `--json` for machine-readable output,
`deskpager preview --text` draws the screen in your terminal, and
`deskpager schema` prints the packet format. [docs/design.md](docs/design.md)
explains why it's built this way.

## Want one?

I'm hand-building a small batch of these. If you'd like one for your desk, or
for someone you love, email me at
[vipulgupta2048@gmail.com](mailto:vipulgupta2048@gmail.com?subject=Desk%20pager).
Whatever they bring in goes to the open source projects this one stands on. No
shop, no pressure. If I've got the time, I'll make you one.

## Thanks

This started as a love letter to
[Inkyshot](https://github.com/balena-io-experimental/inkyshot), balena's 2020
quote-of-the-day display, by Chris Crocker-White, Catherine Tung and friends.
E-ink Desk Pager is a fresh rewrite without balena, but the idea is theirs. Fonts are
[Spleen](https://github.com/fcambus/spleen) by Frederic Cambus. Details in
[NOTICE.md](NOTICE.md).

MIT licensed, see [LICENSE](LICENSE).
