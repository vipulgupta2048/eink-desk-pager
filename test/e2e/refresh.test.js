// When does the pager actually touch the (slow, flashy) e-paper?
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startPager } from '../helpers/pager.js';
import { waitFor, sleep } from '../helpers/index.js';

// A clock the test moves by hand.
function clock(start) {
  let t = new Date(start).getTime();
  const now = () => new Date(t);
  now.advance = (ms) => { t += ms; };
  return now;
}

describe('display refresh rules', () => {
  test('start() draws once, identical frames are not sent again', async (t) => {
    const ctx = await startPager({ http: false, recorder: true });
    t.after(() => ctx.stop());
    assert.equal(ctx.display.shown, 1);
    assert.equal(await ctx.pager.refresh(), false);
    assert.equal(await ctx.pager.refresh(), false);
    assert.equal(ctx.display.shown, 1);
    assert.equal(ctx.pager.refreshes, 1);
  });

  test('a new packet refreshes once; a duplicate does not schedule a refresh', async (t) => {
    const ctx = await startPager({ http: false, recorder: true });
    t.after(() => ctx.stop());
    let scheduled = 0;
    const orig = ctx.pager.scheduleRefresh.bind(ctx.pager);
    ctx.pager.scheduleRefresh = () => { scheduled += 1; orig(); };

    assert.deepEqual(await ctx.pager.receive({ id: 'a', title: 'A' }), { id: 'a', status: 'added' });
    assert.equal(scheduled, 1);
    await waitFor(() => ctx.display.shown === 2, { message: 'debounced refresh' });
    assert.equal(ctx.pager.lastPacket.id, 'a');

    assert.deepEqual(await ctx.pager.receive({ id: 'a', title: 'A' }), { id: 'a', status: 'duplicate' });
    assert.equal(scheduled, 1, 'duplicate did not schedule');
    assert.equal(await ctx.pager.refresh(), false);
    assert.equal(ctx.display.shown, 2);
  });

  test('a packet that does not change the picture does not refresh', async (t) => {
    const ctx = await startPager({ http: false, recorder: true });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'p1', title: 'Same', body: 'pixels' });
    await waitFor(() => ctx.display.shown === 2);
    // a lower priority packet does not displace what's showing
    await ctx.pager.receive({ id: 'p2', title: 'hidden', priority: 1 });
    await ctx.pager.refresh();
    assert.equal(ctx.display.shown, 2);
  });

  test('a burst of 10 packets collapses into one refresh', async (t) => {
    const ctx = await startPager({ http: false, recorder: true });
    t.after(() => ctx.stop());
    for (let i = 0; i < 10; i++) await ctx.pager.receive({ id: `b${i}`, title: `burst ${i}`, priority: 4 });
    await waitFor(() => ctx.display.shown >= 2, { message: 'burst refresh' });
    await sleep(350); // longer than the 250ms debounce: nothing else should land
    assert.equal(ctx.display.shown, 2);
    assert.equal(ctx.pager.queue.size, 10);
  });

  test('minRefreshSeconds is respected, then the refresh happens', async (t) => {
    const now = clock('2026-06-01T12:00:00Z');
    const ctx = await startPager({ http: false, recorder: true, now, config: { minRefreshSeconds: 60 } });
    t.after(() => ctx.stop());
    assert.equal(ctx.display.shown, 1);
    await ctx.pager.receive({ id: 'm1', title: 'too soon' });
    now.advance(10_000);
    assert.equal(await ctx.pager.refresh(), false, 'held back');
    assert.equal(ctx.display.shown, 1);
    now.advance(50_000);
    assert.equal(await ctx.pager.refresh(), true);
    assert.equal(ctx.display.shown, 2);
    assert.equal(ctx.pager.lastPacket.id, 'm1');
    // and the clock starts again
    await ctx.pager.receive({ id: 'm2', title: 'again', priority: 4 });
    now.advance(1000);
    assert.equal(await ctx.pager.refresh(), false);
    assert.equal(await ctx.pager.refresh({ force: true }), true, 'force ignores the limit');
    assert.equal(ctx.display.shown, 3);
  });

  test('a held-back refresh is retried by itself', async (t) => {
    const ctx = await startPager({ http: false, recorder: true, config: { minRefreshSeconds: 0.4 } });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'later', title: 'later' });
    // debounce (250ms) fires inside the 400ms window, gets deferred, then lands
    await waitFor(() => ctx.display.shown === 2, { timeout: 1500, message: 'deferred refresh' });
    assert.equal(ctx.pager.lastPacket.id, 'later');
  });

  test('quiet hours suppress refreshes (across midnight)', async (t) => {
    const now = clock(new Date(2026, 5, 1, 23, 30)); // local 23:30
    const ctx = await startPager({ http: false, recorder: true, now, config: { quietHours: ['23:00', '07:00'] } });
    t.after(() => ctx.stop());
    assert.equal(ctx.display.shown, 1, 'start() still draws once');
    await ctx.pager.receive({ id: 'q', title: 'shh' });
    assert.equal(await ctx.pager.refresh(), false);
    now.advance(3 * 3600 * 1000); // 02:30
    assert.equal(await ctx.pager.refresh(), false);
    assert.equal(ctx.display.shown, 1);
    now.advance(5 * 3600 * 1000); // 07:30
    assert.equal(await ctx.pager.refresh(), true);
    assert.equal(ctx.pager.lastPacket.id, 'q');
  });

  test('expired packets drop off the screen', async (t) => {
    const now = clock('2026-06-01T12:00:00Z');
    const ctx = await startPager({ http: false, recorder: true, now });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'brief', title: 'brief', ttl: 30 });
    assert.equal(await ctx.pager.refresh(), true);
    assert.equal(ctx.pager.lastPacket.id, 'brief');
    now.advance(31_000);
    assert.equal(await ctx.pager.refresh(), true);
    assert.equal(ctx.pager.lastPacket.id, 'quote');
    assert.equal(ctx.pager.queue.size, 0, 'pruned');
  });

  test('packet hooks can transform or drop; render hooks run before drawing', async (t) => {
    const ctx = await startPager({ http: false, recorder: true });
    t.after(() => ctx.stop());
    ctx.pager.registry.hooks.packet.push((p) => (p.title === 'spam' ? null : { ...p, from: 'hooked' }));
    let rendered = null;
    ctx.pager.registry.hooks.render.push((p) => { rendered = p.id; return undefined; });
    assert.deepEqual(await ctx.pager.receive({ id: 's', title: 'spam' }), { id: 's', status: 'dropped' });
    await ctx.pager.receive({ id: 'h', title: 'ham' });
    assert.equal(ctx.pager.queue.list()[0].from, 'hooked');
    await ctx.pager.refresh();
    assert.equal(rendered, 'h');
  });

  test('a packet that fails to render shows a "Layout error" frame instead of crashing', async (t) => {
    const ctx = await startPager({ http: false, recorder: true });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'bad-img', image: 'bm90IGEgcG5n' });
    assert.equal(await ctx.pager.refresh(), true);
    assert.ok(ctx.logs.some((l) => /could not render bad-img/.test(l)));
    const expected = ctx.pager.renderPacket({ layout: 'message', title: 'Layout error', body: 'not a PNG', data: {} });
    assert.ok(ctx.display.frames.at(-1).equals(expected));
  });

  // Regression: Pager.refresh() used to assign a new deferred timer to this.renderTimer
  // without clearing the previous one. Two throttled refreshes (e.g. the
  // 15s tick and a debounced packet) leave an orphan timer that stop()
  // can't clear, so the display is drawn to after stop()/sleep().
  test('no refresh reaches the display after stop()', async () => {
    const ctx = await startPager({ http: false, recorder: true, config: { minRefreshSeconds: 0.3 } });
    await ctx.pager.receive({ id: 'x', title: 'x' });
    await ctx.pager.refresh(); // throttled -> timer A
    await ctx.pager.refresh(); // throttled -> timer B, A orphaned
    const shownAtStop = ctx.display.shown;
    await ctx.stop();
    await sleep(500);
    assert.equal(ctx.display.shown, shownAtStop);
  });
});

// Waveshare: at least 180s between refreshes, at least one every 24 hours.
describe('protecting the panel', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  // The test decides when refreshes run: packets still mark the pager as
  // having somebody waiting, but no debounce timer races the fake clock.
  async function panelPager(config, { now = clock('2026-06-01T12:00:00Z'), recorder = true } = {}) {
    const ctx = await startPager({ http: false, recorder, now, config: { ambientRefreshSeconds: 180, ...config } });
    ctx.pager.scheduleRefresh = () => { ctx.pager.prompt = true; };
    return { ...ctx, now };
  }

  // Urgent packets pin the screen, newest first, so each one is a new
  // picture even while the test clock stands still.
  const urgent = (ctx, i) => ({
    id: `loop-${i}`,
    title: `loop ${i}`,
    priority: 5,
    created_at: new Date(ctx.now().getTime() + i * 1000).toISOString(),
  });

  test('a new packet shows within minRefreshSeconds; a redraw nobody asked for waits ambientRefreshSeconds', async (t) => {
    const ctx = await panelPager({ minRefreshSeconds: 5 });
    t.after(() => ctx.stop());
    assert.equal(ctx.display.shown, 1);

    ctx.now.advance(5000);
    await ctx.pager.receive({ id: 'brief', title: 'brief', ttl: 30 });
    assert.equal(await ctx.pager.refresh(), true, 'new packet: 5s is enough');

    ctx.now.advance(31_000); // it expired, the quote is due back
    assert.equal(await ctx.pager.refresh(), false, 'held back');
    ctx.now.advance(148_000); // 179s after the last refresh
    assert.equal(await ctx.pager.refresh(), false, 'still held back');
    ctx.now.advance(1000);
    assert.equal(await ctx.pager.refresh(), true);
    assert.equal(ctx.pager.lastPacket.id, 'quote');

    ctx.now.advance(5000);
    await ctx.pager.receive({ id: 'news', title: 'news' });
    assert.equal(await ctx.pager.refresh(), true, 'a packet does not wait for the ambient limit');
    assert.equal(ctx.display.shown, 4);
  });

  test('next and ack are prompt, so they skip the ambient limit too', async (t) => {
    const ctx = await panelPager({});
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'a', title: 'A' });
    await ctx.pager.receive({ id: 'b', title: 'B' });
    assert.equal(await ctx.pager.refresh(), true);
    const first = ctx.pager.lastPacket.id;
    ctx.now.advance(1000);
    await ctx.pager.next();
    assert.notEqual(ctx.pager.lastPacket.id, first);
    ctx.now.advance(1000);
    await ctx.pager.ack();
    assert.equal(ctx.display.shown, 4);
  });

  test('a 23 minute focus timer refreshes the panel 6 times, not 23', async (t) => {
    const ctx = await panelPager({ plugins: ['focus'] });
    t.after(() => ctx.stop());
    const start = ctx.now();
    await ctx.pager.receive({
      layout: 'focus',
      title: 'Focus',
      priority: 4,
      ttl: 23 * 60,
      replace_key: 'focus',
      data: { started_at: start.toISOString(), ends_at: new Date(start.getTime() + 23 * MIN).toISOString(), task: 'write' },
    });
    assert.equal(await ctx.pager.refresh(), true);
    const shownAt = [];
    // the 15s tick, for half an hour
    for (let s = 15; s <= 30 * 60; s += 15) {
      ctx.now.advance(15_000);
      if (await ctx.pager.refresh()) shownAt.push(s / 60);
    }
    // 23 -> 20 at 3 min, then 15, 10, 5, and the quote back when it expires
    assert.deepEqual(shownAt, [3, 8, 13, 18, 23]);
    assert.equal(ctx.pager.lastPacket.id, 'quote');
  });

  test('after a burst of quick refreshes, packets wait for the budget to refill', async (t) => {
    const ctx = await panelPager({ minRefreshSeconds: 0 });
    t.after(() => ctx.stop());
    // start-up spent one refresh of the burst budget
    const results = [];
    for (let i = 0; i < 12; i++) {
      await ctx.pager.receive(urgent(ctx, i));
      results.push(await ctx.pager.refresh());
    }
    assert.deepEqual(results, [...Array(9).fill(true), false, false, false]);
    ctx.now.advance(179_000);
    assert.equal(await ctx.pager.refresh(), false);
    ctx.now.advance(1000);
    assert.equal(await ctx.pager.refresh(), true, 'one refresh earned back after ambientRefreshSeconds');
    assert.equal(ctx.pager.lastPacket.id, 'loop-11');
  });

  test('a picture that never changes is still refreshed once a day', async (t) => {
    const ctx = await panelPager({});
    t.after(() => ctx.stop());
    // a pinned packet, so the quote changing every 6h doesn't count
    await ctx.pager.receive({ id: 'still', title: 'still', priority: 5 });
    assert.equal(await ctx.pager.refresh(), true);
    ctx.now.advance(24 * HOUR - 1000);
    assert.equal(await ctx.pager.refresh(), false);
    ctx.now.advance(1000);
    assert.equal(await ctx.pager.refresh(), true);
    assert.ok(ctx.display.frames.at(-1).equals(ctx.display.frames.at(-2)), 'same picture');
    assert.ok(ctx.logs.some((l) => /nothing changed for 24h/.test(l)));
    assert.equal(await ctx.pager.refresh(), false, 'and then not again for a day');
  });

  test('the daily refresh waits for quiet hours to end', async (t) => {
    const now = clock(new Date(2026, 5, 1, 2, 0)); // local 02:00, start-up still draws
    // one quote for the whole test, so the picture really doesn't change
    const ctx = await panelPager({ quietHours: ['23:00', '07:00'], quoteEveryHours: 1e6 }, { now });
    t.after(() => ctx.stop());
    now.advance(24 * HOUR); // 02:00 the next day
    assert.equal(await ctx.pager.refresh(), false);
    now.advance(5 * HOUR); // 07:00
    assert.equal(await ctx.pager.refresh(), true);
    assert.ok(ctx.display.frames.at(-1).equals(ctx.display.frames[0]));
  });

  test('idleRefreshHours: 0 turns the daily refresh off', async (t) => {
    const ctx = await panelPager({ idleRefreshHours: 0 });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'still', title: 'still', priority: 5 });
    await ctx.pager.refresh();
    ctx.now.advance(48 * HOUR);
    assert.equal(await ctx.pager.refresh(), false);
  });

  test('rotation never outruns ambientRefreshSeconds on a panel', async (t) => {
    const ctx = await panelPager({ rotateSeconds: 60 });
    t.after(() => ctx.stop());
    assert.equal(ctx.pager.queue.rotateSeconds, 180);
    for (const id of ['a', 'b', 'c']) await ctx.pager.receive({ id, title: id });
    await ctx.pager.refresh();
    const seen = [ctx.pager.lastPacket.id];
    for (let s = 15; s <= 600; s += 15) {
      ctx.now.advance(15_000);
      if (await ctx.pager.refresh()) seen.push(ctx.pager.lastPacket.id);
    }
    assert.deepEqual([...new Set(seen)].sort(), ['a', 'b', 'c'], `every message had a turn: ${seen.join(' ')}`);
  });

  test('png and null displays have no glass to wear out: only minRefreshSeconds applies', async (t) => {
    for (const type of ['png', 'null']) {
      const ctx = await panelPager({ rotateSeconds: 60, display: { type } }, { recorder: false });
      t.after(() => ctx.stop());
      assert.equal(ctx.pager.queue.rotateSeconds, 60);
      await ctx.pager.receive({ id: 'brief', title: 'brief', ttl: 30 });
      assert.equal(await ctx.pager.refresh(), true);
      ctx.now.advance(31_000);
      assert.equal(await ctx.pager.refresh(), true, `${type}: no ambient wait`);
      for (let i = 0; i < 15; i++) {
        await ctx.pager.receive(urgent(ctx, i));
        assert.equal(await ctx.pager.refresh(), true, `${type}: no burst budget`);
      }
      ctx.now.advance(48 * HOUR);
      assert.equal(await ctx.pager.refresh(), false, `${type}: no daily refresh`);
    }
  });

  test('a clock that jumps backwards never holds a refresh longer than the limit', async (t) => {
    const ctx = await panelPager({});
    t.after(() => ctx.stop());
    ctx.now.advance(-HOUR); // start-up drew an hour "from now"
    const t0 = ctx.now().getTime();
    assert.equal(ctx.pager.holdFor(t0, ctx.pager.limits()), 180_000, 'one ambient wait, not an hour more');
    ctx.pager.prompt = true;
    assert.ok(ctx.pager.holdFor(t0, ctx.pager.limits()) <= 0, 'and nothing for something somebody sent');
  });
});

describe('pager controls and shutdown', () => {
  test('ack dismisses what is on the glass, even after the rotation moved on', async (t) => {
    let clock = Date.parse('2026-05-05T10:00:00Z');
    const ctx = await startPager({ http: false, recorder: true, now: () => new Date(clock), config: { rotateSeconds: 60 } });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'one', title: 'one', created_at: '2026-05-05T09:59:00Z' });
    await ctx.pager.receive({ id: 'two', title: 'two', created_at: '2026-05-05T09:58:00Z' });
    await ctx.pager.refresh();
    const showing = ctx.pager.lastPacket.id;
    clock += 61_000; // the queue would now pick the other one
    const gone = await ctx.pager.ack();
    assert.equal(gone.id, showing);
    assert.deepEqual(ctx.pager.queue.items.map((p) => p.id), [showing === 'one' ? 'two' : 'one']);
  });

  test('next() reports the packet it moved to even when the refresh is held back', async (t) => {
    const ctx = await startPager({ http: false, recorder: true, config: { minRefreshSeconds: 60 } });
    t.after(() => ctx.stop());
    await ctx.pager.receive({ id: 'a', title: 'A' });
    await ctx.pager.receive({ id: 'b', title: 'B' });
    const first = ctx.pager.queue.current();
    const moved = await ctx.pager.next();
    assert.notEqual(moved.id, first.id);
    assert.equal(moved.id, ctx.pager.queue.current().id);
  });

  test('stop() closes the display, even after a failed refresh', async () => {
    const ctx = await startPager({ http: false, recorder: true });
    const calls = [];
    ctx.pager.display.show = async () => { throw new Error('panel unplugged'); };
    ctx.pager.display.close = async () => { calls.push('close'); };
    ctx.pager.display.sleep = async () => { calls.push('sleep'); };
    await assert.rejects(ctx.pager.refresh({ force: true }), /panel unplugged/);
    await ctx.stop();
    assert.deepEqual(calls, ['close']);
  });

  test('stop() falls back to sleep() for displays without close()', async () => {
    const ctx = await startPager({ http: false, recorder: true });
    const calls = [];
    delete ctx.pager.display.close;
    ctx.pager.display.sleep = async () => { calls.push('sleep'); };
    await ctx.stop();
    assert.deepEqual(calls, ['sleep']);
  });
});
