# Writing a plugin

Just want a new screen? You may not need a plugin at all. Drop a layout
`.json` in `~/.config/deskpager/layouts/` or a sprite `.txt` in
`~/.config/deskpager/sprites/` (the folders are `layoutDir` and `spriteDir` in
`config.json`) and it's there next time the CLI or the pager starts. Copy one
from [`layouts/`](../layouts) to get going, and check it with
`deskpager preview -l <name> --text`.

Reach for a plugin when you need code: a filter, a command, a new way for
packets to arrive, a different display.

A plugin is one JavaScript file, an ordinary
[ES module](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules).
Drop it in `~/.config/deskpager/plugins/` and it loads the next time the pager
(or the CLI) starts. No build step and no registry; on the Pi,
`sudo systemctl restart deskpager` picks it up. Plugins run with the pager's
permissions, so only install ones you've read.

```js
// ~/.config/deskpager/plugins/hello.js
export default {
  name: 'hello',
  description: 'A big hello, and a command to send one',
  setup(pager) {
    pager.layout({
      name: 'hello',
      description: 'A big wave',
      fields: { title: 'who to greet' },
      elements: [
        { type: 'text', x: 0, y: 0, w: 250, h: 122, text: 'hi {{title}}!', font: 'huge', align: 'center', valign: 'middle' },
      ],
    });

    pager.command('hello', {
      summary: 'deskpager hello <name>',
      run: async (args, { client, out }) => out(`sent`, await client.send([{ layout: 'hello', title: args[0] ?? 'you' }])),
    });
  },
};
```

```bash
deskpager hello Ana
deskpager preview -l hello -t Ana --text   # no pager needed
```

The command runs wherever you type it, but the pager draws the layout, so put
the file on the pager too (and in the same folder on your laptop, if you send
from there).

## What `setup(pager)` gets

| call | what it does |
|---|---|
| `pager.layout(json)` | add a layout (same format as `layouts/*.json`) |
| `pager.sprite(name, art)` | add a sprite, `art` is text with `#` for ink |
| `pager.font(name, bdfTextOrPath, options)` | add a BDF bitmap font |
| `pager.filter(name, fn)` | add a template filter: `{{data.x \| myfilter:arg}}` |
| `pager.element(type, draw)` | add a new layout element type |
| `pager.display(name, factory)` | add a display driver (see below) |
| `pager.transport(name, factory)` | add a way for packets to arrive |
| `pager.command(name, { summary, run })` | add a `deskpager <name>` command. `summary` is its line in `deskpager help`; `run(args, { client, config, out, registry })` gets the raw arguments, a pager client and `out(human, json)`, which prints JSON when `--json` was passed |
| `pager.on('packet', fn)` | see every incoming packet; return it (changed or not), or `null` to drop it |
| `pager.on('render', fn)` | last chance to swap what's drawn |
| `pager.on('start', fn)` | the daemon is up; you get the `Pager` |
| `pager.send(packet)` | queue a packet (straight in on the pager, over HTTP from the CLI) |
| `pager.options` | your section of `config.pluginOptions` |
| `pager.log(msg)` | log with your plugin's name in front |

## A transport

Anything that can produce JSON can feed the pager. The factory gets your
section of `config.transports` and returns an object with `start(onPacket)`
and `stop()`:

```js
pager.transport('every-hour', (options) => {
  let timer;
  return {
    name: 'every-hour',
    async start(onPacket) {
      timer = setInterval(() => onPacket({ title: 'Stretch', body: 'Stand up for a minute', ttl: 600 }), 3600_000);
    },
    async stop() {
      clearInterval(timer);
    },
  };
});
```

Then turn it on in `config.json`:

```json
{ "transports": { "every-hour": { "enabled": true } } }
```

Send when something actually changes, not on a fast timer. Every refresh
wears an e-paper panel ([Waveshare's precautions](https://www.waveshare.com/wiki/2.13inch_e-Paper_HAT_Manual#Precautions)),
and the pager holds back updates that come too fast anyway: after a burst of
about ten quick refreshes it settles to one every few minutes.

This is the right shape for chat bridges too. A Telegram plugin would long-poll
[`getUpdates`](https://core.telegram.org/bots/api#getupdates) from the Bot API
and call `onPacket` for each message; an iOS Shortcut or an Android Tasker
profile doesn't even need a plugin, it can POST straight to
`http://pager.local:8080/packets`
([how](https://mixster.dev/2026/11/20/eink-desk-pager-software/#texts-from-home)).

## A display

Got a different panel? A display is `init()`, `show(bitmap)` and `sleep()`.
`bitmap` is a 250x122 `Bitmap` (`bitmap.get(x, y)` is 1 for ink). See
`src/displays/waveshare-2in13-v4.js` for a complete driver in about 200 lines.

```js
pager.display('my-panel', async (options) => ({
  name: 'my-panel',
  width: 250,
  height: 122,
  panel: true, // set false for screens that don't wear (a browser, a log); they skip the e-paper refresh limits
  async init() {},
  async show(bitmap) { /* push pixels */ },
  async sleep() {},
  async close() {},
}));
```

```json
{ "display": { "type": "my-panel" } }
```

## Sharing it

[Publish it to npm](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages)
as `deskpager-plugin-whatever`. People install it next to deskpager
(`npm install -g deskpager-plugin-whatever`) and add it to `plugins` in their
config. That list replaces the default one, so keep the bundled plugins in it:

```json
{ "plugins": ["countdown", "focus", "mcp-notify", "deskpager-plugin-whatever"] }
```

That's the whole ecosystem.
