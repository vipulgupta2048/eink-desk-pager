# Writing a plugin

A plugin is one JavaScript file. Drop it in `~/.config/deskpager/plugins/` and it
loads the next time the pager (or the CLI) starts. No build step, no registry,
no restart dance beyond `sudo systemctl restart deskpager`.

```js
// ~/.config/deskpager/plugins/hello.js
export default {
  name: 'hello',
  description: 'Says hello every morning',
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
```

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
| `pager.command(name, { summary, run })` | add a `deskpager <name>` command |
| `pager.on('packet', fn)` | see every incoming packet; return it (changed or not), or `null` to drop it |
| `pager.on('render', fn)` | last chance to swap what's drawn |
| `pager.on('start', fn)` | the daemon is up; you get the `Pager` |
| `pager.send(packet)` | queue a packet (on the pager itself) |
| `pager.options` | your section of `config.pluginOptions` |
| `pager.log(msg)` | log with your plugin's name in front |

## A transport

Anything that can produce JSON can feed the pager. A transport is an object
with `start(onPacket)` and `stop()`:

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

This is the right shape for chat bridges too. A Telegram plugin would long-poll
`getUpdates` from the Bot API and call `onPacket` for each message; an iOS
Shortcut or an Android Tasker profile doesn't even need a plugin, it can POST
straight to `http://pager.local:8080/packets`.

## A display

Got a different panel? A display is `init()`, `show(bitmap)` and `sleep()`.
`bitmap` is a 250x122 `Bitmap` (`bitmap.get(x, y)` is 1 for ink). See
`src/displays/waveshare-2in13-v4.js` for a complete driver in about 200 lines.

```js
pager.display('my-panel', async (options) => ({
  name: 'my-panel',
  width: 250,
  height: 122,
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

Publish it to npm as `deskpager-plugin-whatever` and people add the package
name to `plugins` in their config. That's the whole ecosystem.
