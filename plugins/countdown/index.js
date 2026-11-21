import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { client as pagerClient } from '../../src/cli/client.js';

const layout = JSON.parse(readFileSync(new URL('./layout.json', import.meta.url), 'utf8'));

const DAY_MS = 86_400_000;

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// "2026-12-25" means that day where the pager sits, not midnight UTC, so
// date-only strings are read as local time. Anything else goes to Date.
export function parseDay(value) {
  const m = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (value === undefined || value === null || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : startOfDay(d);
}

// Whole days from today to the given date. Never negative, "?" if the date
// makes no sense. Rounding (not flooring) keeps DST days honest.
export function daysUntil(value, now = new Date()) {
  const day = parseDay(value);
  if (!day) return '?';
  return Math.max(0, Math.round((day - startOfDay(now)) / DAY_MS));
}

const USAGE = 'usage: deskpager countdown <YYYY-MM-DD> [label words...] [-p 1-5] [--json] [--to <url>]';

export default {
  name: 'countdown',
  description: 'A "N days until <thing>" screen that counts down on its own.',
  setup(api) {
    api.layout(layout);
    // `this` is the render context, so a faked clock in tests works too
    api.filter('days_until', function (v) { return daysUntil(v, this?.now ? new Date(this.now) : new Date()); });

    api.command('countdown', {
      description: 'count the days to a date: deskpager countdown 2026-12-25 "Christmas"',
      async run(args, { client, config, out }) {
        const { values, positionals } = parseArgs({
          args,
          options: {
            json: { type: 'boolean' },
            to: { type: 'string' },
            token: { type: 'string' },
            priority: { type: 'string', short: 'p' },
            help: { type: 'boolean', short: 'h' },
          },
          allowPositionals: true,
        });
        if (values.help) return out(USAGE);

        const [date, ...words] = positionals;
        const day = parseDay(date);
        if (!day) throw new Error(`"${date ?? ''}" is not a date. ${USAGE}`);
        if (day.getTime() + DAY_MS <= Date.now()) throw new Error(`${date} has already been. ${USAGE}`);
        const label = words.join(' ').trim() || date;

        // Expire at the end of the day itself, so "TODAY" shows for a day
        // and then the screen goes back to normal.
        const ttl = Math.max(60, Math.round((day.getTime() + DAY_MS - Date.now()) / 1000));
        const packet = {
          layout: 'countdown',
          title: label,
          from: 'countdown',
          replace_key: `countdown:${label}`,
          ttl,
          data: { date, label },
        };
        if (values.priority) packet.priority = Number(values.priority);

        const c = values.to || values.token ? pagerClient({ url: values.to ?? config.url, token: values.token ?? config.token }) : client;
        const res = await c.send([packet]);
        const n = daysUntil(date);
        const [r] = res.results ?? [];
        if (!res.ok) process.exitCode = 1;
        return out(
          r?.error ? `rejected: ${r.error}` : `${n === 0 ? `${label} is today` : `${n} day${n === 1 ? '' : 's'} until ${label}`} (${r?.status ?? 'sent'})`,
          { ...res, days: n, label, date },
        );
      },
    });
  },
};
