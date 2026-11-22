import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
const xdgState = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');

export const CONFIG_DIR = path.join(xdgConfig, 'deskpager');
export const STATE_DIR = path.join(xdgState, 'deskpager');

export const DEFAULTS = {
  // where the pager listens (on the Pi)
  host: '0.0.0.0',
  port: 8080,
  // set this and every request needs "Authorization: Bearer <token>"
  token: null,

  // where `deskpager send` delivers to (on your laptop)
  url: 'http://pager.local:8080',

  display: {
    type: 'png', // png | waveshare-2in13-v4 | anything a plugin registers
    dir: path.join(STATE_DIR, 'screens'),
    rotate: false, // true if your Pi is upside down on the desk
  },

  transports: {
    http: { enabled: true },
    ntfy: { enabled: false, server: 'https://ntfy.sh', topic: null, token: null },
    mqtt: { enabled: false, url: 'mqtt://localhost:1883', topic: 'deskpager/packets' },
  },

  // queued messages take turns this often (never faster than
  // ambientRefreshSeconds on a real panel)
  rotateSeconds: 300,
  // E-paper wears with every refresh. Waveshare asks for at least 180s
  // between refreshes and at least one a day. Something you send still
  // shows within minRefreshSeconds, though more than ten in a row slow down
  // to one per ambientRefreshSeconds. Redraws nobody asked for (rotation, a
  // focus timer, the quote changing) wait ambientRefreshSeconds. Only for
  // real panels: the png and null displays just use minRefreshSeconds.
  minRefreshSeconds: 5,
  ambientRefreshSeconds: 180,
  // redraw a picture that hasn't changed after this long (0 = never)
  idleRefreshHours: 24,
  // how long a message stays if the sender doesn't say (0 = until removed)
  defaultTtl: 0,
  // the quote changes this often when nothing else is queued
  quoteEveryHours: 6,
  // no refreshes between these hours, e.g. ["23:00", "07:00"]
  quietHours: null,

  plugins: ['countdown', 'focus', 'mcp-notify'],
  pluginDir: path.join(CONFIG_DIR, 'plugins'),
  // drop-in *.json layouts and *.txt sprites, loaded after the built-in ones
  layoutDir: path.join(CONFIG_DIR, 'layouts'),
  spriteDir: path.join(CONFIG_DIR, 'sprites'),
  queueFile: path.join(STATE_DIR, 'queue.json'),
};

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function merge(base, extra) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] = isObject(v) && isObject(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

// config.json first, then environment variables on top. Env vars are what
// agents and systemd units find easiest to set.
export function loadConfig({ file = process.env.DESKPAGER_CONFIG || path.join(CONFIG_DIR, 'config.json'), overrides = {} } = {}) {
  let cfg = DEFAULTS;
  if (existsSync(file)) {
    try {
      cfg = merge(cfg, JSON.parse(readFileSync(file, 'utf8')));
    } catch (err) {
      throw new Error(`could not read ${file}: ${err.message}`);
    }
  }

  const env = process.env;
  const fromEnv = {};
  if (env.DESKPAGER_URL) fromEnv.url = env.DESKPAGER_URL;
  if (env.DESKPAGER_TOKEN) fromEnv.token = env.DESKPAGER_TOKEN;
  if (env.DESKPAGER_PORT) fromEnv.port = Number(env.DESKPAGER_PORT);
  if (env.DESKPAGER_HOST) fromEnv.host = env.DESKPAGER_HOST;
  if (env.DESKPAGER_DISPLAY) fromEnv.display = { type: env.DESKPAGER_DISPLAY };
  if (env.DESKPAGER_SCREEN_DIR) fromEnv.display = { ...fromEnv.display, dir: env.DESKPAGER_SCREEN_DIR };
  if (env.DESKPAGER_STATE_DIR) {
    fromEnv.queueFile = path.join(env.DESKPAGER_STATE_DIR, 'queue.json');
    fromEnv.display = { ...fromEnv.display, dir: env.DESKPAGER_SCREEN_DIR || path.join(env.DESKPAGER_STATE_DIR, 'screens') };
  }
  if (env.DESKPAGER_NTFY_TOPIC) {
    fromEnv.transports = {
      ntfy: {
        enabled: true,
        topic: env.DESKPAGER_NTFY_TOPIC,
        ...(env.DESKPAGER_NTFY_SERVER ? { server: env.DESKPAGER_NTFY_SERVER } : {}),
        ...(env.DESKPAGER_NTFY_TOKEN ? { token: env.DESKPAGER_NTFY_TOKEN } : {}),
      },
    };
  }
  if (env.DESKPAGER_MQTT_URL) fromEnv.transports = { ...fromEnv.transports, mqtt: { enabled: true, url: env.DESKPAGER_MQTT_URL } };

  cfg = merge(cfg, fromEnv);
  cfg = merge(cfg, overrides);
  cfg.configFile = file;
  return cfg;
}

export function inQuietHours(quietHours, date = new Date()) {
  if (!Array.isArray(quietHours) || quietHours.length !== 2) return false;
  const toMin = (s) => {
    const [h, m] = String(s).split(':').map(Number);
    return h * 60 + (m || 0);
  };
  const start = toMin(quietHours[0]);
  const end = toMin(quietHours[1]);
  const now = date.getHours() * 60 + date.getMinutes();
  return start <= end ? now >= start && now < end : now >= start || now < end;
}
