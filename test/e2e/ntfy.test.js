// The ntfy transport against a fake ntfy server, through a real Pager.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { startPager } from '../helpers/pager.js';
import { startFakeNtfy } from '../helpers/fake-ntfy.js';
import { tmpDir, waitFor } from '../helpers/index.js';

describe('ntfy transport', () => {
  let ntfy;
  let tmp;
  before(async () => {
    ntfy = await startFakeNtfy({ topic: 'desk' });
    tmp = await tmpDir();
  });
  after(async () => {
    await ntfy.close();
    await tmp.cleanup();
  });

  const ntfyConfig = () => ({
    transports: { ntfy: { enabled: true, server: ntfy.url, topic: 'desk', token: 'tk', retryMs: 50 } },
  });

  test('catch-up, live stream, JSON and plain bodies, and resume after restart', async () => {
    // sent while the pager was off
    const offline = ntfy.publish({ message: 'missed you', title: 'While away', priority: 4 });
    const offlineJson = ntfy.publish({ message: JSON.stringify({ id: 'json-1', title: 'JSON packet', body: 'from ntfy', data: { n: 1 } }) });

    let lastSeen;
    const ctx = await startPager({ http: false, dir: tmp.dir, config: ntfyConfig() });
    try {
      // the catch-up runs in the background after start()
      await waitFor(() => ctx.pager.queue.items.some((p) => p.id === 'json-1'), { message: 'catch-up' });
      assert.ok(ctx.pager.status().transports.includes('ntfy'));
      // catch-up poll with the default window, with auth
      const poll = ntfy.requests.find((r) => r.poll === '1');
      assert.equal(poll.since, '1h');
      assert.equal(poll.auth, 'Bearer tk');

      const plain = ctx.pager.queue.items.find((p) => p.id === `ntfy-${offline.id}`);
      assert.ok(plain, 'plain text message queued');
      assert.equal(plain.body, 'missed you');
      assert.equal(plain.title, 'While away');
      assert.equal(plain.priority, 4);
      assert.equal(plain.from, 'ntfy/desk');
      assert.equal(plain.ttl, 43200);
      const json = ctx.pager.queue.items.find((p) => p.id === 'json-1');
      assert.ok(json, 'JSON body queued as a packet');
      assert.deepEqual(json.data, { n: 1 });

      // live: stream connects, then a message is pushed
      await waitFor(() => ntfy.streams === 1, { message: 'stream connected' });
      const streamReq = ntfy.requests.find((r) => r.poll === null);
      assert.equal(streamReq.since, offlineJson.id, 'stream resumes after the catch-up');
      ntfy.keepalive();
      const live = ntfy.publish({ message: 'live one' });
      await waitFor(() => ctx.pager.queue.items.some((p) => p.id === `ntfy-${live.id}`), { message: 'live message' });
      const liveJson = ntfy.publish({ message: JSON.stringify({ id: 'json-live', title: 'live JSON', priority: 5 }) });
      await waitFor(() => ctx.pager.queue.items.some((p) => p.id === 'json-live'), { message: 'live JSON message' });
      // urgent ntfy message makes it to the screen
      await waitFor(() => ctx.pager.lastPacket?.id === 'json-live', { message: 'urgent on screen' });

      // a bad packet is dropped, the stream keeps going
      ntfy.publish({ message: JSON.stringify({ priority: 99 }) });
      const after = ntfy.publish({ message: 'still alive' });
      await waitFor(() => ctx.pager.queue.items.some((p) => p.id === `ntfy-${after.id}`), { message: 'message after a bad one' });
      assert.ok(ctx.logs.some((l) => /ntfy: dropped message/.test(l)));

      // last id persisted
      const state = JSON.parse(readFileSync(path.join(tmp.dir, 'state', 'transports.json'), 'utf8'));
      assert.equal(state.ntfy.lastId, after.id);
      lastSeen = after.id;
    } finally {
      await ctx.stop({ keep: true });
    }
    await waitFor(() => ntfy.streams === 0, { message: 'stream closed on stop' });

    // While off: one more message.
    const whileOff = ntfy.publish({ message: 'second absence' }, { live: false });
    const before = ntfy.requests.length;
    const ctx2 = await startPager({ http: false, dir: tmp.dir, config: ntfyConfig() });
    try {
      await waitFor(() => ctx2.pager.queue.items.some((p) => p.id === `ntfy-${whileOff.id}`), { message: 'second catch-up' });
      const poll = ntfy.requests.slice(before).find((r) => r.poll === '1');
      assert.equal(poll.since, lastSeen, 'polls since the last id, not a time window');
      assert.ok(ctx2.pager.queue.items.some((p) => p.id === `ntfy-${whileOff.id}`));
      // nothing from before was queued twice
      const ids = ctx2.pager.queue.items.map((p) => p.id);
      assert.equal(new Set(ids).size, ids.length);
      assert.ok(ids.includes('json-1'), 'queue survived the restart');
      await waitFor(() => ntfy.streams === 1, { message: 'second stream' });
      const streamReq = ntfy.requests.slice(before).find((r) => r.poll === null);
      assert.equal(streamReq.since, whileOff.id);
    } finally {
      await ctx2.stop({ keep: true });
    }
  });

  test('server down: the pager still starts and retries', async (t) => {
    const dead = await startFakeNtfy({ topic: 'other' });
    const url = dead.url;
    await dead.close();
    const tmp2 = await tmpDir();
    const ctx = await startPager({ http: false, dir: tmp2.dir, config: { transports: { ntfy: { enabled: true, server: url, topic: 'other', retryMs: 20 } } } });
    t.after(async () => { await ctx.stop(); await tmp2.cleanup(); });
    await waitFor(() => ctx.logs.filter((l) => /ntfy: .*retrying in/.test(l)).length >= 2, { message: 'retries' });
    assert.equal(ctx.pager.lastPacket.id, 'quote', 'screen unaffected');
  });

  // Regression: createNtfyTransport's loop used to sleep `retryMs` with a plain
  // setTimeout that stop() can't interrupt, and stop() awaits the loop. With
  // the default retryMs (5s) and an unreachable server, SIGTERM takes up to
  // 5s; a stalled stream (fetch hanging before headers) is aborted fine.
  test('stop() is quick even while waiting to retry', async () => {
    const dead = await startFakeNtfy({ topic: 'slow' });
    const url = dead.url;
    await dead.close();
    const tmp3 = await tmpDir();
    const ctx = await startPager({ http: false, dir: tmp3.dir, config: { transports: { ntfy: { enabled: true, server: url, topic: 'slow', retryMs: 1500 } } } });
    try {
      await waitFor(() => ctx.logs.some((l) => /retrying in/.test(l)), { message: 'first failure' });
      const t0 = Date.now();
      await ctx.pager.stop();
      assert.ok(Date.now() - t0 < 500, `stop took ${Date.now() - t0}ms`);
    } finally {
      await ctx.stop();
      await tmp3.cleanup();
    }
  });
});
