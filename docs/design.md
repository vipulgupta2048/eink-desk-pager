# Design notes

Why the pager is built the way it is, what we wrote ourselves, and how each
hand-written piece is checked against something we didn't write.

## No runtime dependencies

`npm install -g eink-desk-pager` installs one package and nothing else.

- **The Pi Zero 2 W is small.** 512 MB of RAM, an SD card, four slow cores.
  A dependency tree of a few hundred packages takes minutes to install there,
  fills the card, and every native module needs a compiler and a fresh build
  for each Node version.
- **Nothing to audit or update** beyond Node itself, and no supply chain to
  worry about on a device that sits on your home network.
- **One optional native module:** [spi-device](https://www.npmjs.com/package/spi-device),
  so the SPI clock can be set to the 4 MHz Waveshare uses. If it fails to
  build, npm carries on without it, the pager writes to `/dev/spidev0.0`
  directly, and `deskpager doctor` tells you.

There are dev dependencies, used only by the tests, to check our code against
the real thing (see below). `npm install -g` and the installer never install
dev dependencies, so they never reach the Pi.

## What we wrote ourselves, and what checks it

| Piece | Where | Checked against |
| --- | --- | --- |
| Waveshare driver | `src/displays/waveshare-2in13-v4.js` | Waveshare's own Python driver |
| MCP server | `plugins/mcp-notify/server.js` | the official MCP TypeScript SDK clients |
| PNG encoder and decoder | `src/render/png.js` | pngjs |
| BDF font reader | `src/render/font.js` | the Spleen font files themselves |
| 1-bit canvas | `src/render/bitmap.js` | unit tests and the rendered gallery |

### Waveshare driver

A line by line port of [`epd2in13_V4.py`](https://github.com/waveshareteam/e-Paper/blob/master/RaspberryPi_JetsonNano/python/lib/waveshare_epd/epd2in13_V4.py)
and the power-off in its [`epdconfig.py`](https://github.com/waveshareteam/e-Paper/blob/master/RaspberryPi_JetsonNano/python/lib/waveshare_epd/epdconfig.py):
the same reset pulse, init commands, full refresh (`0x22 0xF7`, `0x20`),
deep sleep (`0x10 0x01`) and power-off after a 2 second wait. GPIO goes
through `pinctrl`, which ships with Raspberry Pi OS, so nothing needs
compiling.

*Why not use theirs:* it needs Python, Pillow, spidev and gpiozero on the Pi
next to Node.

*Checked by:* `test/unit/waveshare.test.js` runs the driver against fake GPIO
and SPI and asserts the exact command and data bytes, in order, against the
official sequence.

### MCP server

A JSON-RPC 2.0 server over stdio with four tools, speaking both the current
[2026-07-28 spec](https://modelcontextprotocol.io/specification/2026-07-28)
(no handshake, `server/discover`, protocol version in every request's `_meta`)
and the older `initialize` handshake (2024-11-05 to 2025-11-25), as the
[versioning page](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)
allows.

*Why not use the SDK at runtime:* the official
[`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk)
brings 95 packages (26 MB: an HTTP framework, a schema validator, OAuth
helpers) for a server that reads lines from stdin. The plugin ships in the
same package as the daemon, so that would land on every Pi.

*Checked by:* `test/e2e/mcp-sdk.test.js` starts `deskpager mcp` the way an
agent does and drives it with the official clients:
`@modelcontextprotocol/sdk` (v1, initialize handshake) and
`@modelcontextprotocol/client` (v2, `server/discover` probe and 2026-07-28
requests, plus its legacy mode). Each one lists the tools, calls
`notify_pager` and the test checks the packet reached the pager's queue. This
test found two real gaps, both fixed: 2026-07-28 requires `ttlMs` and
`cacheScope` on `tools/list` and `server/discover` results
([caching](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching)),
and it removed `ping`.

### PNG encoder and decoder

Writes 1-bit palette PNGs (the screen) and 8-bit RGB (device mockups). Reads
8-bit and smaller greyscale, RGB, RGBA and palette images, non-interlaced, as
in the [PNG spec](https://www.w3.org/TR/png/). It refuses anything with more
pixels than 2048x2048 before allocating memory for it, and caps decompression
at the size the header promises, so a hostile file can't eat a Pi Zero's
memory.

*Why not use a library:* [pngjs](https://github.com/pngjs/pngjs) would also
do (one pure-JS package, 700 KB). Ours is 240 lines, has the size limits
built in, and keeps the install at one package.

*Checked by:* `test/unit/png-interop.test.js`. pngjs must read everything we
write pixel for pixel, we must read everything pngjs writes (RGBA, RGB,
greyscale, greyscale with alpha, every filter type), and for palette images,
which pngjs can read but not write, both decoders must agree exactly.

### BDF font reader

About 80 lines that read the [BDF 2.1](https://adobe-type-tools.github.io/font-tech-notes/pdfs/5005.BDF_Spec.pdf)
text format. Any bitmap font can be exported to BDF, so people can drop in
their own.

*Checked by:* `test/unit/font.test.js` parses every bundled Spleen file and
checks it found exactly the glyphs the file declares, each with the bitmap
size its `BBX` line gives, plus all of printable ASCII.

### 1-bit canvas

Pixels, lines, rectangles, circles, blits and text on a 250x122 black and
white bitmap. The panel can't show grey, so there's nothing to gain from a
real graphics library, and the usual ones (`canvas`, `sharp`) are native
builds.

*Checked by:* `test/unit/bitmap.test.js` and `test/unit/layout.test.js`, and
by eye in [docs/gallery](gallery).

## Looking after the panel

The "Precautions" section of Waveshare's
[2.13inch e-Paper HAT manual](https://www.waveshare.com/wiki/2.13inch_e-Paper_HAT_Manual)
and the "Precautions for e-Paper screen refresh" answer in its FAQ ask for
four things:

- put the panel in sleep mode, or power it off, whenever it isn't
  refreshing; left in its high voltage state it is damaged for good
- leave at least 180 seconds between refreshes
- refresh at least once every 24 hours
- clear the screen before storing the panel for a long time

What the pager does about it:

- **Sleep after every refresh.** Each refresh wakes the panel with a reset
  and a full init, draws, and puts it straight back into deep sleep. On
  shutdown it also cuts the panel's power, like Waveshare's `sleep()`.
- **At least 180s between refreshes nobody asked for.** Rotation between
  queued messages, a message expiring, the quote or a countdown changing:
  these wait `ambientRefreshSeconds` (180). Something you just sent, or
  `next` and `ack`, still shows within `minRefreshSeconds` (5), from a budget
  of ten quick refreshes that refills at one per `ambientRefreshSeconds`, so a
  script sending in a loop can't wear the panel out. Rotation is never faster
  than `ambientRefreshSeconds`.
- **The focus timer counts in 5 minute steps** (25, 20, 15...) so a 25 minute
  session is 6 refreshes, not 25. `pluginOptions.focus.stepMinutes` changes it.
- **At least one refresh a day.** A picture that hasn't changed for
  `idleRefreshHours` (24) is redrawn anyway, after quiet hours if it falls in
  them.
- **Clear before storage.** `deskpager blank` wipes the panel to white; stop
  the pager service first.
- **No partial refresh.** Waveshare's partial refresh needs a full refresh
  every few rounds to stop ghosting (their FAQ says to clear the screen
  after five), and their demo never sleeps between partial refreshes. The pager changes the picture a few times an hour at
  most, so full refreshes cost little and are the safe choice.

The `png` and `null` displays have no glass, so only `minRefreshSeconds`
applies to them. A display from a plugin is treated as a panel unless it sets
`panel: false`.

## What we deliberately reuse

- **[Raspberry Pi OS](https://www.raspberrypi.com/software/) (Trixie):** the
  OS, Node 20 from apt, and `pinctrl` for GPIO.
- **[cloud-init](https://docs.cloud-init.io/en/latest/):** first-boot setup
  (Wi-Fi, user, SSH key, SPI, running the installer). See `os/cloud-init`.
- **[systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html):**
  starts the pager at boot and restarts it if it crashes.
- **[ntfy](https://docs.ntfy.sh/):** reaching the pager from anywhere without
  port forwarding.
- **[Spleen](https://github.com/fcambus/spleen):** the bitmap fonts.
- **[MCP](https://modelcontextprotocol.io/):** how coding agents talk to it.
- **Node's built-ins:** `http` for the API, `zlib` for PNG compression,
  `crypto` for comparing tokens, `node:test` for the tests.
