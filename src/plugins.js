import { existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Renderer } from './render/layout.js';
import { parseBDF } from './render/font.js';
import { readFileSync } from 'node:fs';
import { builtinDisplays } from './displays/index.js';
import { createNtfyTransport } from './transports/ntfy.js';
import { createMqttTransport } from './transports/mqtt.js';

export const BUILTIN_PLUGIN_DIR = fileURLToPath(new URL('../plugins/', import.meta.url));

// Everything that can be extended lives in one registry. The daemon and the
// CLI both build one, so a plugin's layouts work in `deskpager preview` on
// your laptop exactly like they do on the Pi.
export function createRegistry({ log = () => {} } = {}) {
  const renderer = new Renderer();
  return {
    renderer,
    displays: { ...builtinDisplays },
    transports: {
      ntfy: (cfg, ctx) => createNtfyTransport({ ...cfg, state: ctx.state }),
      mqtt: (cfg) => createMqttTransport(cfg),
    },
    commands: {},
    hooks: { packet: [], render: [], start: [] },
    plugins: [],
    log,
  };
}

// What a plugin's setup() receives. Kept small on purpose.
function pluginApi(registry, plugin, { config, send }) {
  const { renderer } = registry;
  const log = (msg) => registry.log(`${plugin.name}: ${msg}`);
  return {
    name: plugin.name,
    options: config.pluginOptions?.[plugin.name] ?? {},
    config,
    log,
    layout(layout) {
      renderer.layouts.register(layout);
    },
    sprite(name, art) {
      renderer.sprites.register(name, art);
    },
    font(name, bdf, options = {}) {
      const text = bdf.includes('STARTFONT') ? bdf : readFileSync(bdf, 'utf8');
      renderer.fonts.register(name, parseBDF(text));
      if (Object.keys(options).length) renderer.fonts.alias(name, name, options);
    },
    filter(name, fn) {
      renderer.filters[name] = fn;
    },
    element(type, draw) {
      renderer.defineElement(type, draw);
    },
    display(name, factory) {
      registry.displays[name] = factory;
    },
    transport(name, factory) {
      registry.transports[name] = factory;
    },
    command(name, spec) {
      registry.commands[name] = { ...spec, plugin: plugin.name };
    },
    // 'packet': (packet) => packet | null   transform or drop incoming packets
    // 'render': (packet) => packet          last chance to change what's drawn
    // 'start':  (pager) => void             daemon is up
    on(event, fn) {
      if (!registry.hooks[event]) throw new Error(`unknown hook "${event}"`);
      registry.hooks[event].push(fn);
    },
    send: (packet) => send(packet),
  };
}

function resolvePlugin(name, pluginDir) {
  const candidates = [
    path.join(BUILTIN_PLUGIN_DIR, name, 'index.js'),
    pluginDir && path.join(pluginDir, `${name}.js`),
    pluginDir && path.join(pluginDir, name, 'index.js'),
  ].filter(Boolean);
  for (const file of candidates) if (existsSync(file)) return pathToFileURL(file).href;
  return name; // last resort: an npm package
}

function dropIns(pluginDir) {
  if (!pluginDir || !existsSync(pluginDir)) return [];
  return readdirSync(pluginDir)
    .filter((f) => {
      const full = path.join(pluginDir, f);
      return f.endsWith('.js') || (statSync(full).isDirectory() && existsSync(path.join(full, 'index.js')));
    })
    .map((f) => f.replace(/\.js$/, ''));
}

export async function loadPlugins(registry, config, { send = async () => { throw new Error('send() is only available on the pager'); } } = {}) {
  const wanted = [...new Set([...(config.plugins ?? []), ...dropIns(config.pluginDir)])];
  for (const name of wanted) {
    try {
      const mod = await import(resolvePlugin(name, config.pluginDir));
      // copy it: a module namespace object is frozen
      const plugin = { ...(mod.default ?? mod) };
      if (typeof plugin.setup !== 'function') throw new Error('plugin has no setup() function');
      plugin.name ??= name;
      await plugin.setup(pluginApi(registry, plugin, { config, send }));
      registry.plugins.push({ name: plugin.name, description: plugin.description ?? '' });
    } catch (err) {
      registry.log(`plugin "${name}" failed to load: ${err.message}`);
    }
  }
  return registry;
}
