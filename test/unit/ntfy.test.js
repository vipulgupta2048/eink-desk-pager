import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ntfyMessageToPacket, createNtfyTransport, publishNtfy } from '../../src/transports/ntfy.js';
import { normalize } from '../../src/packet.js';

describe('ntfyMessageToPacket', () => {
  test('plain text becomes a message packet', () => {
    const p = ntfyMessageToPacket({ id: 'abc', time: 1700000000, topic: 'desk', message: 'lunch?', title: 'Ana' });
    assert.deepEqual(p, {
      id: 'ntfy-abc',
      from: 'ntfy/desk',
      body: 'lunch?',
      title: 'Ana',
      created_at: new Date(1700000000 * 1000).toISOString(),
    });
    assert.doesNotThrow(() => normalize(p));
  });

  test('JSON body is taken as the packet', () => {
    const body = { title: 'Deploy', body: 'done', layout: 'message', data: { n: 1 } };
    // an id is filled in from ntfy's own, so replays de-duplicate
    assert.deepEqual(ntfyMessageToPacket({ id: 'x', message: `  ${JSON.stringify(body)}` }), { ...body, id: 'ntfy-x' });
  });

  test('a JSON body keeps its own id', () => {
    assert.equal(ntfyMessageToPacket({ id: 'x', message: JSON.stringify({ id: 'mine', body: 'hi' }) }).id, 'mine');
  });

  test('broken JSON falls back to text', () => {
    const p = ntfyMessageToPacket({ id: 'x', message: '{not json' });
    assert.equal(p.body, '{not json');
    assert.equal(p.id, 'ntfy-x');
  });

  test('priority is clamped to 1..5', () => {
    assert.equal(ntfyMessageToPacket({ id: 'a', message: 'x', priority: 9 }).priority, 5);
    assert.equal(ntfyMessageToPacket({ id: 'a', message: 'x', priority: -2 }).priority, 1);
    assert.equal(ntfyMessageToPacket({ id: 'a', message: 'x', priority: 4 }).priority, 4);
    assert.ok(!('priority' in ntfyMessageToPacket({ id: 'a', message: 'x' })));
  });

  test('expires becomes ttl', () => {
    assert.equal(ntfyMessageToPacket({ id: 'a', message: 'x', time: 1000, expires: 1600 }).ttl, 600);
    assert.equal(ntfyMessageToPacket({ id: 'a', message: 'x', time: 1000, expires: 900 }).ttl, 0);
    assert.ok(!('ttl' in ntfyMessageToPacket({ id: 'a', message: 'x', expires: 1600 })));
  });

  test('missing message and topic', () => {
    const p = ntfyMessageToPacket({ id: 'a' });
    assert.equal(p.body, '');
    assert.equal(p.from, 'ntfy/topic');
  });
});

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const r = responses.shift();
    if (!r) throw new Error('no more fake responses');
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, text: async () => r.body ?? '' };
  };
  fn.calls = calls;
  return fn;
}

describe('createNtfyTransport', () => {
  test('needs a topic', () => {
    assert.throws(() => createNtfyTransport({}), /needs a "topic"/);
  });

  test('catchUp polls since the default window, skips non-messages, remembers last id', async () => {
    const lines = [
      JSON.stringify({ id: 'o1', event: 'open', topic: 't' }),
      JSON.stringify({ id: 'm1', event: 'message', topic: 't', message: 'hello', time: 1 }),
      'not json at all',
      '',
      JSON.stringify({ id: 'k1', event: 'keepalive' }),
      JSON.stringify({ id: 'm2', event: 'message', topic: 't', message: '{"title":"json","id":"p2"}', time: 2 }),
    ].join('\n');
    const fetchImpl = fakeFetch([{ body: lines }]);
    const state = {};
    const t = createNtfyTransport({ server: 'http://ntfy.test/', topic: 'my topic', token: 'tk', state, fetchImpl });
    const got = [];
    await t.catchUp(async (p, meta) => got.push({ p, meta }), () => {});
    assert.equal(fetchImpl.calls[0].url, 'http://ntfy.test/my%20topic/json?poll=1&since=1h');
    assert.deepEqual(fetchImpl.calls[0].opts.headers, { Authorization: 'Bearer tk' });
    assert.deepEqual(got.map((g) => g.p.id), ['ntfy-m1', 'p2']);
    assert.deepEqual(got[0].meta, { transport: 'ntfy' });
    assert.equal(state.lastId, 'm2');
  });

  test('catchUp resumes from state.lastId', async () => {
    const fetchImpl = fakeFetch([{ body: '' }]);
    const t = createNtfyTransport({ server: 'http://ntfy.test', topic: 't', state: { lastId: 'abc' }, fetchImpl });
    await t.catchUp(async () => {}, () => {});
    assert.equal(fetchImpl.calls[0].url, 'http://ntfy.test/t/json?poll=1&since=abc');
    assert.deepEqual(fetchImpl.calls[0].opts.headers, {});
  });

  test('a packet the pager rejects is logged and does not stop the catch-up', async () => {
    const lines = [
      JSON.stringify({ id: 'a', event: 'message', message: 'bad' }),
      JSON.stringify({ id: 'b', event: 'message', message: 'good' }),
    ].join('\n');
    const state = {};
    const t = createNtfyTransport({ topic: 't', state, fetchImpl: fakeFetch([{ body: lines }]) });
    const logs = [];
    const got = [];
    await t.catchUp(async (p) => { if (p.body === 'bad') throw new Error('nope'); got.push(p.body); }, (m) => logs.push(m));
    assert.deepEqual(got, ['good']);
    assert.match(logs.join('\n'), /dropped message a: nope/);
    assert.equal(state.lastId, 'b');
  });

  test('HTTP errors from the poll throw', async () => {
    const t = createNtfyTransport({ topic: 't', fetchImpl: fakeFetch([{ status: 403 }]) });
    await assert.rejects(t.catchUp(async () => {}, () => {}), /ntfy poll failed: HTTP 403/);
  });
});

describe('publishNtfy', () => {
  test('POSTs the packet as JSON with auth', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, json: async () => ({ id: 'n1' }) };
    };
    const res = await publishNtfy({ server: 'http://ntfy.test/', topic: 'a/b', token: 'tk', fetchImpl }, { title: 'x' });
    assert.deepEqual(res, { id: 'n1' });
    assert.equal(calls[0].url, 'http://ntfy.test/a%2Fb');
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer tk');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { title: 'x' });
  });

  test('failure includes the server message', async () => {
    const fetchImpl = async () => ({ ok: false, status: 429, text: async () => 'slow down' });
    await assert.rejects(publishNtfy({ topic: 't', fetchImpl }, {}), /HTTP 429 slow down/);
  });
});
