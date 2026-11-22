import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { normalize, parseMany, validate } from '../packet.js';
import { createRegistry, loadPlugins } from '../plugins.js';
import { encodePNG } from '../render/png.js';
import { Bitmap } from '../render/bitmap.js';
import { PAPER } from '../transports/http.js';
import { publishNtfy } from '../transports/ntfy.js';
import { Pager } from '../pager.js';
import { client } from './client.js';
import { frame } from './frame.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const EXAMPLES_DIR = path.join(ROOT, 'examples');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// Flags shared by every command that builds a packet.
const PACKET_FLAGS = {
  title: { type: 'string', short: 't' },
  body: { type: 'string', short: 'b' },
  layout: { type: 'string', short: 'l' },
  from: { type: 'string', short: 'f' },
  data: { type: 'string', short: 'd', multiple: true },
  priority: { type: 'string', short: 'p' },
  ttl: { type: 'string' },
  'replace-key': { type: 'string' },
  id: { type: 'string' },
  image: { type: 'string' },
  invert: { type: 'boolean' },
  file: { type: 'string' },
  example: { type: 'string', short: 'e' },
};

const COMMON = {
  json: { type: 'boolean' },
  to: { type: 'string' },
  token: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

function coerce(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  if (/^[[{]/.test(v)) {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return v;
}

// --data usage=64 --data 'tags=["a","b"]' --data '{"a":1}'
export function parseData(list = []) {
  const data = {};
  for (const item of list) {
    if (item.trim().startsWith('{')) {
      Object.assign(data, JSON.parse(item));
      continue;
    }
    const eq = item.indexOf('=');
    if (eq < 1) throw new Error(`--data expects key=value, got "${item}"`);
    const keys = item.slice(0, eq).split('.');
    if (keys.some((k) => k === '__proto__' || k === 'constructor' || k === 'prototype')) {
      throw new Error(`--data key "${item.slice(0, eq)}" is not allowed`);
    }
    let cur = data;
    while (keys.length > 1) {
      const k = keys.shift();
      cur[k] = typeof cur[k] === 'object' && cur[k] ? cur[k] : {};
      cur = cur[k];
    }
    cur[keys[0]] = coerce(item.slice(eq + 1));
  }
  return data;
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

export function exampleFile(name) {
  const file = path.join(EXAMPLES_DIR, name.endsWith('.json') ? name : `${name}.json`);
  if (!existsSync(file)) throw new Error(`no example called "${name}". Run \`deskpager examples\` to list them.`);
  return file;
}

// Build packets from flags, --file, --example, stdin or a bare argument.
export function packetsFromArgs(values, positionals) {
  let packets = [];
  if (values.example) packets = parseMany(readFileSync(exampleFile(values.example), 'utf8'));
  else if (values.file === '-') packets = parseMany(readStdin());
  else if (values.file) packets = parseMany(readFileSync(values.file, 'utf8'));

  const fromFlags = {};
  const text = positionals.join(' ').trim();
  if (text) fromFlags.body = text;
  if (values.title !== undefined) fromFlags.title = values.title;
  if (values.body !== undefined) fromFlags.body = values.body;
  if (values.layout) fromFlags.layout = values.layout;
  if (values.from) fromFlags.from = values.from;
  if (values.id) fromFlags.id = values.id;
  if (values.priority) fromFlags.priority = Number(values.priority);
  if (values.ttl) fromFlags.ttl = Number(values.ttl);
  if (values['replace-key']) fromFlags.replace_key = values['replace-key'];
  if (values.invert) fromFlags.invert = true;
  if (values.image) fromFlags.image = readFileSync(values.image).toString('base64');
  const data = parseData(values.data);

  if (!packets.length) packets = [{}];
  // flags win over whatever came from a file, so you can tweak examples
  return packets.map((p) => ({ ...p, ...fromFlags, data: { ...(p.data ?? {}), ...data } }));
}

function out(values, human, machine = human) {
  if (values.json) process.stdout.write(`${JSON.stringify(machine, null, 2)}\n`);
  else if (human !== undefined) process.stdout.write(`${typeof human === 'string' ? human : JSON.stringify(human, null, 2)}\n`);
}

async function localRegistry(config) {
  const registry = createRegistry({ log: (m) => process.env.DESKPAGER_DEBUG && console.error(m) });
  await loadPlugins(registry, config, {
    send: (p) => client(config).send([p]),
  });
  return registry;
}

const HELP = `deskpager ${pkg.version}, a tiny e-ink pager for your desk

usage: deskpager <command> [options]

on the pager
  start                 run the pager (display + http + any enabled transports)
  doctor                check SPI, GPIO and config on a Raspberry Pi
  blank                 wipe the panel to white before you put it away
                        (stop the pager service first)

sending (from anywhere on your network)
  send [text]           queue a packet:  deskpager send "lunch?" -t "Ana"
  preview [text]        render a packet locally to PNG/terminal, no pager needed
  examples [name]       list the bundled example packets, or print one
  layouts               list layouts and the fields they read
  schema                print the packet JSON schema

managing the queue
  status | queue | next | ack | rm <id> | clear | screen

packet options (send, preview)
  -t, --title           headline            -b, --body      message text
  -l, --layout          layout name         -f, --from      sender label
  -d, --data k=v        layout data, repeatable, values are JSON-ish
  -p, --priority 1-5    5 pins the screen   --ttl <secs>    auto-expire
  --replace-key <k>     replace the previous packet with this key
  --image <file.png>    send a picture      --invert        white on black
  --file <f|->          read packet(s) from JSON / JSON lines / stdin
  -e, --example <name>  start from a bundled example (flags override it)

other options
  --to <url>            pager address (default $DESKPAGER_URL or http://pager.local:8080)
  --token <t>           bearer token if the pager has one
  --via ntfy            publish through ntfy instead of talking to the pager directly
  --json                machine-readable output (agents: use this)
  --out <file>          preview: where to write the PNG
  --scale <n>           preview: pixel scale (default 1)
  --text                preview: draw in the terminal instead of writing a PNG
  --frame               preview: put the screen inside a little device mockup
`;

const BUILTIN_COMMANDS = new Set(['start', 'doctor', 'blank', 'send', 'preview', 'examples', 'layouts', 'schema', 'status', 'queue', 'next', 'ack', 'rm', 'clear', 'screen']);

export async function main(argv = process.argv.slice(2)) {
  const [command = 'help', ...rest] = argv;
  const overrides = {};
  const config = loadConfig({ overrides });

  const parse = (extra = {}, allowPositionals = true) =>
    parseArgs({ args: rest, options: { ...COMMON, ...extra }, allowPositionals, strict: true });

  const withTarget = (values) => {
    if (values.to) config.url = values.to;
    if (values.token) config.token = values.token;
    return client(config);
  };

  // `deskpager <command> --help` prints the usage instead of running the
  // command. Plugin commands get their arguments untouched.
  if (BUILTIN_COMMANDS.has(command) && (rest.includes('--help') || rest.includes('-h'))) return out({}, HELP.trimEnd());

  switch (command) {
    case 'help':
    case '--help':
    case '-h': {
      const registry = await localRegistry(config);
      const extra = Object.entries(registry.commands)
        .map(([name, c]) => `  ${name.padEnd(21)} ${c.summary ?? c.description ?? ''}  [${c.plugin}]`)
        .join('\n');
      return out({}, `${HELP.trimEnd()}${extra ? `\n\nfrom plugins\n${extra}` : ''}`);
    }

    case 'version':
    case '--version':
    case '-v':
      return out({ json: rest.includes('--json') }, pkg.version, { ok: true, version: pkg.version });

    case 'start': {
      const { values } = parse({ display: { type: 'string' }, port: { type: 'string' }, host: { type: 'string' }, 'screen-dir': { type: 'string' } }, false);
      if (values.display) config.display = { ...config.display, type: values.display };
      if (values['screen-dir']) config.display = { ...config.display, dir: values['screen-dir'] };
      if (values.port) config.port = Number(values.port);
      if (values.host) config.host = values.host;
      const pager = new Pager(config, { log: (m) => console.log(`[${new Date().toISOString()}] ${m}`) });
      await pager.start();
      const shutdown = async () => {
        await pager.stop();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    // Waveshare's manual asks for the screen to be cleared before the panel
    // is stored for a long time. The pager service must be stopped first, or
    // its next refresh draws over the blank screen.
    case 'blank': {
      const { values } = parse({ display: { type: 'string' }, 'screen-dir': { type: 'string' } }, false);
      if (values.display) config.display = { ...config.display, type: values.display };
      if (values['screen-dir']) config.display = { ...config.display, dir: values['screen-dir'] };
      const registry = await localRegistry(config);
      const factory = registry.displays[config.display.type];
      if (!factory) throw new Error(`unknown display "${config.display.type}". Known: ${Object.keys(registry.displays).join(', ')}`);
      const display = await factory(config.display, { log: registry.log });
      await display.init();
      try {
        if (display.clear) await display.clear();
        else await display.show(new Bitmap(display.width, display.height));
      } finally {
        await display.close?.();
      }
      return out(values, `wiped the ${display.name} display to white`, { ok: true, display: display.name });
    }

    case 'send': {
      const { values, positionals } = parse({ ...PACKET_FLAGS, via: { type: 'string' } });
      const packets = packetsFromArgs(values, positionals);
      for (const p of packets) {
        const problems = validate(p);
        if (problems.length) throw new Error(`invalid packet: ${problems.join('; ')}`);
      }
      if (values.via === 'ntfy') {
        const ntfy = config.transports.ntfy;
        if (!ntfy?.topic) throw new Error('set transports.ntfy.topic in config (or DESKPAGER_NTFY_TOPIC) to send via ntfy');
        const results = [];
        for (const p of packets) results.push(await publishNtfy(ntfy, normalize(p)));
        return out(values, `sent ${packets.length} packet(s) via ntfy topic ${ntfy.topic}`, { ok: true, via: 'ntfy', results });
      }
      const res = await withTarget(values).send(packets);
      const lines = res.results.map((r) => `${r.status.padEnd(9)} ${r.id ?? ''}${r.error ? `  ${r.error}` : ''}`);
      out(values, lines.join('\n'), res);
      if (!res.ok) process.exitCode = 1;
      return;
    }

    case 'preview': {
      const { values, positionals } = parse({
        ...PACKET_FLAGS,
        out: { type: 'string', short: 'o' },
        scale: { type: 'string' },
        text: { type: 'boolean' },
        frame: { type: 'boolean' },
        raw: { type: 'boolean' },
      });
      const [input] = packetsFromArgs(values, positionals);
      const registry = await localRegistry(config);
      const packet = normalize(input);
      const bitmap = registry.renderer.render(packet);
      if (values.text) {
        out(values, bitmap.toHalfBlocks(), { ok: true, layout: packet.layout, text: bitmap.toText() });
        return;
      }
      const scale = Number(values.scale) || (values.frame ? 3 : 1);
      const png = values.frame ? frame(bitmap, { scale }) : encodePNG(bitmap, { scale, palette: values.raw ? undefined : PAPER });
      const file = values.out ?? 'preview.png';
      writeFileSync(file, png);
      return out(values, `wrote ${file} (${packet.layout})`, { ok: true, file: path.resolve(file), layout: packet.layout });
    }

    case 'examples': {
      const { values, positionals } = parse();
      const files = readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith('.json')).sort();
      if (!positionals.length) {
        const list = files.map((f) => {
          const p = JSON.parse(readFileSync(path.join(EXAMPLES_DIR, f), 'utf8'));
          return { name: f.replace(/\.json$/, ''), layout: p.layout ?? 'message', title: p.title ?? '', note: p.data?._note ?? '' };
        });
        return out(values, list.map((e) => `${e.name.padEnd(18)} ${e.layout.padEnd(14)} ${e.title}`).join('\n'), list);
      }
      return out({ json: true }, undefined, JSON.parse(readFileSync(exampleFile(positionals[0]), 'utf8')));
    }

    case 'layouts': {
      const { values } = parse();
      const registry = await localRegistry(config);
      const list = registry.renderer.layouts.list();
      const human = list.map((l) => `${l.name.padEnd(14)} ${l.description}\n${Object.entries(l.fields).map(([k, v]) => `    ${k.padEnd(16)} ${v}`).join('\n')}`).join('\n\n');
      return out(values, human, list);
    }

    case 'schema':
      return out({}, readFileSync(path.join(ROOT, 'schema', 'packet.schema.json'), 'utf8').trimEnd());

    case 'status':
    case 'queue':
    case 'next':
    case 'ack':
    case 'clear':
    case 'rm':
    case 'screen': {
      const { values, positionals } = parse({ out: { type: 'string', short: 'o' } });
      const c = withTarget(values);
      if (command === 'status') {
        const s = await c.status();
        return out(values, `showing ${s.showing ? `${s.showing.layout} (${s.showing.id})` : 'nothing'}, ${s.queued} queued, display ${s.display}`, s);
      }
      if (command === 'queue') {
        const { packets } = await c.queue();
        return out(values, packets.length ? packets.map((p) => `${String(p.priority).padEnd(2)} ${p.layout.padEnd(12)} ${p.id}  ${p.title || p.body}`.slice(0, 120)).join('\n') : 'queue is empty, showing a quote', packets);
      }
      if (command === 'next') return out(values, 'skipped to the next message', await c.post('/next'));
      if (command === 'ack') return out(values, 'dismissed', await c.post('/ack'));
      if (command === 'clear') return out(values, 'queue cleared', await c.del('/packets'));
      if (command === 'rm') {
        if (!positionals[0]) throw new Error('usage: deskpager rm <id or replace_key>');
        return out(values, 'removed', await c.del(`/packets/${encodeURIComponent(positionals[0])}`));
      }
      if (command === 'screen') {
        if (values.out) {
          writeFileSync(values.out, await c.screenPng());
          return out(values, `wrote ${values.out}`, { ok: true, file: path.resolve(values.out) });
        }
        const text = await c.screenText();
        return out(values, text, { ok: true, text });
      }
      return;
    }

    case 'doctor': {
      const { values } = parse();
      const { doctor } = await import('./doctor.js');
      const checks = await doctor(config);
      out(values, checks.map((c) => `${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.hint ? `\n     ${c.hint}` : ''}`).join('\n'), checks);
      if (checks.some((c) => !c.ok)) process.exitCode = 1;
      return;
    }

    default: {
      // maybe a plugin owns it
      const registry = await localRegistry(config);
      const cmd = registry.commands[command];
      if (!cmd) throw new Error(`unknown command "${command}". Run \`deskpager help\`.`);
      return cmd.run(rest, { config, client: client(config), out: (h, m) => out({ json: rest.includes('--json') }, h, m), registry });
    }
  }
}
