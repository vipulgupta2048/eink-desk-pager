import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { client as pagerClient } from '../../src/cli/client.js';

const layout = JSON.parse(readFileSync(new URL('./layout.json', import.meta.url), 'utf8'));

// The minutes on screen move in steps of this size (25, 20, 15...), so the
// picture changes every five minutes instead of every minute. A real panel
// only redraws every few minutes anyway (ambientRefreshSeconds), and a number
// that moves in honest steps beats one that quietly lags the clock.
// pluginOptions.focus.stepMinutes changes it; 1 counts every minute.
export const STEP_MINUTES = 5;

function toTime(v) {
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// Minutes until an ISO end time, rounded up so "0" really means done, then
// up to the next whole step. The steps line up with the end, so "time's up"
// arrives on time; given the start, it never shows more than the session.
export function minutesLeft(endsAt, now = Date.now(), { step = 1, startedAt } = {}) {
  const end = toTime(endsAt);
  if (end === null || now >= end) return 0;
  const size = Number(step) > 0 ? Number(step) : 1;
  const shown = Math.ceil((end - now) / (size * 60_000)) * size;
  const start = toTime(startedAt);
  if (start === null || start >= end) return shown;
  return Math.min(shown, Math.ceil((end - start) / 60_000));
}

// How much of the session has passed, 0 to 100. Takes either
// (start, end) or an object with started_at and ends_at, because filter
// arguments in a layout are plain strings and can't point at data. It moves
// with the minutes on screen, so the bar and the number always agree.
export function elapsedPct(start, end, now = Date.now(), { step = 1 } = {}) {
  if (start && typeof start === 'object') {
    end = start.ends_at;
    start = start.started_at;
  }
  const s = toTime(start);
  const e = toTime(end);
  if (s === null || e === null || e <= s) return 0;
  // the moment at which the minutes on screen were exactly right
  const at = e - minutesLeft(e, now, { step, startedAt: s }) * 60_000;
  return Math.round(Math.min(1, Math.max(0, (at - s) / (e - s))) * 100);
}

const USAGE = 'usage: deskpager focus <minutes> [task words...] [--json]\n       deskpager focus stop';

export default {
  name: 'focus',
  description: 'A pomodoro style focus screen with minutes left and a progress bar.',
  setup(api) {
    api.layout(layout);
    const step = Number(api.options.stepMinutes) > 0 ? Number(api.options.stepMinutes) : STEP_MINUTES;
    // `this` is the render context: its clock (faked in tests) and the packet's data
    const clock = (ctx) => (ctx?.now ? Date.parse(ctx.now) : Date.now());
    api.filter('minutes_left', function (v) { return minutesLeft(v, clock(this), { step, startedAt: this?.data?.started_at }); });
    api.filter('elapsed_pct', function (v, end) { return elapsedPct(v, end, clock(this), { step }); });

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
