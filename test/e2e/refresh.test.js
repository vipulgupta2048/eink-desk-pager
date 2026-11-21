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
