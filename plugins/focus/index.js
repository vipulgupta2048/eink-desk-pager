import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { client as pagerClient } from '../../src/cli/client.js';

const layout = JSON.parse(readFileSync(new URL('./layout.json', import.meta.url), 'utf8'));

function toTime(v) {
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

// Minutes until an ISO end time, rounded up so "0" really means done.
export function minutesLeft(endsAt, now = Date.now()) {
  const end = toTime(endsAt);
  if (end === null) return 0;
  return Math.max(0, Math.ceil((end - now) / 60_000));
}

// How much of the session has passed, 0 to 100. Takes either
// (start, end) or an object with started_at and ends_at, because filter
// arguments in a layout are plain strings and can't point at data.
export function elapsedPct(start, end, now = Date.now()) {
  if (start && typeof start === 'object') {
    end = start.ends_at;
    start = start.started_at;
  }
  const s = toTime(start);
  const e = toTime(end);
  if (s === null || e === null || e <= s) return 0;
  return Math.round(Math.min(1, Math.max(0, (now - s) / (e - s))) * 100);
}

const USAGE = 'usage: deskpager focus <minutes> [task words...] [--json]\n       deskpager focus stop';

export default {
  name: 'focus',
  description: 'A pomodoro style focus screen with minutes left and a progress bar.',
  setup(api) {
    api.layout(layout);
    api.filter('minutes_left', function (v) { return minutesLeft(v, this?.now ? Date.parse(this.now) : Date.now()); });
    api.filter('elapsed_pct', function (v, end) { return elapsedPct(v, end, this?.now ? Date.parse(this.now) : Date.now()); });

    api.command('focus', {
      description: 'start a focus timer: deskpager focus 25 "write the report"',
      async run(args, { client, config, out }) {
        const { values, positionals } = parseArgs({
          args,
          options: {
            json: { type: 'boolean' },
            to: { type: 'string' },
            token: { type: 'string' },
            help: { type: 'boolean', short: 'h' },
          },
          allowPositionals: true,
        });
        if (values.help || !positionals.length) return out(USAGE);

        const c = values.to || values.token ? pagerClient({ url: values.to ?? config.url, token: values.token ?? config.token }) : client;
        const [first, ...words] = positionals;

        if (first === 'stop') {
          // DELETE /packets/<key> also matches replace_key, so this finds it
          // A 404 only means nothing was running. Ask the queue rather than
          // parse the error text; that throws too if the pager is unreachable.
          const res = await c.del('/packets/focus').catch(async (err) => {
            const { packets = [] } = await c.queue();
            if (packets.some((p) => p.replace_key === 'focus')) throw err;
            return { ok: false, removed: 0 };
          });
          return out(res.removed ? 'focus stopped' : 'no focus session running', res);
        }

        const minutes = Number(first);
        if (!Number.isFinite(minutes) || minutes <= 0) throw new Error(`"${first}" is not a number of minutes. ${USAGE}`);

        const task = words.join(' ').trim();
        const started = new Date();
        const ends = new Date(started.getTime() + minutes * 60_000);
        const packet = {
          layout: 'focus',
          title: 'Focus',
          body: task || `${minutes} min`,
          from: 'focus',
          priority: 4,
          ttl: Math.round(minutes * 60),
          replace_key: 'focus',
          data: { started_at: started.toISOString(), ends_at: ends.toISOString(), task },
        };

        const res = await c.send([packet]);
        const [r] = res.results ?? [];
        if (!res.ok) process.exitCode = 1;
        const until = `${String(ends.getHours()).padStart(2, '0')}:${String(ends.getMinutes()).padStart(2, '0')}`;
        return out(
          r?.error ? `rejected: ${r.error}` : `focusing for ${minutes} min, until ${until}${task ? `: ${task}` : ''}`,
          { ...res, minutes, ends_at: packet.data.ends_at, task },
        );
      },
    });
  },
};
