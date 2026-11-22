import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startPager } from '../helpers/pager.js';
import { req, waitFor } from '../helpers/index.js';
import { decodePNG, grayToBitmap, encodePNG } from '../../src/render/png.js';
import { Renderer } from '../../src/render/layout.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { exposureWarning, isLoopback } from '../../src/transports/http.js';

describe('HTTP API', () => {
  let ctx;
  let base;
  before(async () => {
    ctx = await startPager();
    base = ctx.base;
  });
  after(() => ctx.stop());

  // Bring the screen up to date now instead of waiting for the 250ms
  // debounce (minRefreshSeconds is 0 in tests).
  const settle = () => ctx.pager.refresh();

  test('GET / serves the live preview page', async () => {
    const r = await req(base, '/', { as: 'text' });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(r.text, /<img id="screen" src="\/screen.png\?scale=3"/);
  });

  test('GET /status', async () => {
    const r = await req(base, '/status');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.display, 'png');
    assert.deepEqual(r.json.transports, ['http']);
    assert.deepEqual(r.json.plugins, []);
    for (const l of ['message', 'quote', 'image']) assert.ok(r.json.layouts.includes(l));
    assert.ok(r.json.refreshes >= 1, 'start() draws a first frame');
    assert.equal(r.json.showing.id, 'quote', 'empty queue shows a quote');
    assert.ok(r.json.started_at);
  });

  test('POST a single packet, then it is on screen', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: { id: 'single', title: 'Hello', body: 'World' } });
    assert.equal(r.status, 202);
    assert.deepEqual(r.json, { ok: true, results: [{ id: 'single', status: 'added' }] });
    await waitFor(async () => (await req(base, '/status')).json.showing?.id === 'single', { message: 'packet on screen' });
  });

  test('duplicate POST is reported', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: { id: 'single', title: 'Hello' } });
    assert.equal(r.json.results[0].status, 'duplicate');
  });

  test('GET /screen.png matches the renderer output', async () => {
    await settle();
    const r = await req(base, '/screen.png', { as: 'buffer' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    const img = decodePNG(r.buffer);
    assert.equal(img.width, 250);
    assert.equal(img.height, 122);
    const fromHttp = grayToBitmap(img, { dither: false });
    assert.ok(fromHttp.equals(ctx.pager.lastFrame));
    const packet = ctx.pager.queue.list().find((p) => p.id === 'single');
    const expected = new Renderer({ layouts: ctx.pager.renderer.layouts }).render(packet, { now: new Date(), queue: { size: ctx.pager.queue.size } });
    assert.ok(fromHttp.equals(expected), 'same pixels as rendering the packet directly');
    // raw and scaled variants
    const raw = decodePNG((await req(base, '/screen.png?raw=1&scale=2', { as: 'buffer' })).buffer);
    assert.equal(raw.width, 500);
    assert.ok([...raw.gray].every((v) => v === 0 || v === 255));
    const huge = decodePNG((await req(base, '/screen.png?scale=99', { as: 'buffer' })).buffer);
    assert.equal(huge.width, 250 * 8, 'scale capped at 8');
  });

  test('GET /screen.txt', async () => {
    const r = await req(base, '/screen.txt', { as: 'text' });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/plain/);
    assert.equal(r.text, `${ctx.pager.lastFrame.toHalfBlocks()}\n`);
    assert.equal(r.text.split('\n').length, 62);
  });

  test('POST an array', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: [{ id: 'arr1', body: 'a' }, { id: 'arr2', body: 'b', replace_key: 'rk' }] });
    assert.equal(r.status, 202);
    assert.deepEqual(r.json.results.map((x) => x.status), ['added', 'added']);
  });

  test('POST NDJSON', async () => {
    const body = `${JSON.stringify({ id: 'nd1', body: 'a' })}\n${JSON.stringify({ id: 'nd2', body: 'b' })}\n`;
    const r = await req(base, '/packets', { method: 'POST', body, headers: { 'Content-Type': 'application/x-ndjson' } });
    assert.deepEqual(r.json.results.map((x) => x.id), ['nd1', 'nd2']);
  });

  test('POST plain text', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: 'coffee is ready', headers: { 'Content-Type': 'text/plain' } });
    assert.equal(r.status, 202);
    const id = r.json.results[0].id;
    const { json } = await req(base, '/packets');
    assert.equal(json.packets.find((p) => p.id === id).body, 'coffee is ready');
  });

  test('replace_key replaces through the API', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: { id: 'arr3', body: 'c', replace_key: 'rk' } });
    assert.equal(r.json.results[0].status, 'replaced');
    const ids = (await req(base, '/packets')).json.packets.map((p) => p.id);
    assert.ok(ids.includes('arr3'));
    assert.ok(!ids.includes('arr2'));
  });

  test('invalid packets -> 400 with problems', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: { priority: 9 } });
    assert.equal(r.status, 400);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.results[0].status, 'rejected');
    assert.equal(r.json.results[0].problems.length, 2);
  });

  test('unknown layout -> rejected', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: { layout: 'no-such-layout', title: 'x' } });
    assert.equal(r.status, 400);
    assert.match(r.json.results[0].error, /unknown layout "no-such-layout"/);
  });

  test('mixed valid and invalid -> 202, each result reported', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: [{ id: 'mix-ok', title: 'ok' }, { title: 3 }] });
    assert.equal(r.status, 202);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.results.map((x) => x.status), ['added', 'rejected']);
  });

  test('broken JSON and empty body -> 400', async () => {
    const bad = await req(base, '/packets', { method: 'POST', body: '{"title": ', headers: { 'Content-Type': 'application/json' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.ok, false);
    const empty = await req(base, '/packets', { method: 'POST', body: '  ' });
    assert.equal(empty.status, 400);
    assert.match(empty.json.error, /empty body/);
  });

  test('GET /packets lists in display order', async () => {
    await req(base, '/packets', { method: 'POST', body: { id: 'p4', title: 'high', priority: 4 } });
    const { json } = await req(base, '/packets');
    assert.equal(json.ok, true);
    assert.equal(json.packets[0].id, 'p4');
    const prios = json.packets.map((p) => p.priority);
    assert.deepEqual(prios, [...prios].sort((a, b) => b - a));
  });

  test('POST /preview renders without queueing (png and text)', async () => {
    const before = (await req(base, '/packets')).json.packets.length;
    const packet = { title: 'Preview', body: 'only a preview' };
    const png = await req(base, '/preview', { method: 'POST', body: packet, as: 'buffer' });
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-type'), 'image/png');
    const bmp = grayToBitmap(decodePNG(png.buffer), { dither: false });
    const expected = new Renderer({ layouts: ctx.pager.renderer.layouts }).render({ layout: 'message', data: {}, ...packet, from: '' });
    assert.ok(bmp.equals(expected));
    const scaled = decodePNG((await req(base, '/preview?scale=2', { method: 'POST', body: packet, as: 'buffer' })).buffer);
    assert.equal(scaled.width, 500);
    const txt = await req(base, '/preview?format=text', { method: 'POST', body: packet, as: 'text' });
    assert.equal(txt.text, `${expected.toHalfBlocks()}\n`);
    assert.equal((await req(base, '/packets')).json.packets.length, before, 'nothing queued');
  });

  test('POST /preview of an image packet', async () => {
    const src = new Bitmap(250, 122);
    src.rect(10, 10, 50, 50, { fill: true });
    const r = await req(base, '/preview', { method: 'POST', body: { image: encodePNG(src).toString('base64') }, as: 'buffer' });
    assert.ok(grayToBitmap(decodePNG(r.buffer), { dither: false }).equals(src));
  });

  test('POST /preview of an invalid packet -> 400', async () => {
    const r = await req(base, '/preview', { method: 'POST', body: { priority: 0 } });
    assert.equal(r.status, 400);
    assert.ok(r.json.problems.length > 0);
  });

  // Regression: Pager.preview() called renderer.render(), which throws a plain Error
  // for an unknown layout (or an undecodable image), and http.js maps
  // anything that isn't a PacketError/SyntaxError to 500.
  test('POST /preview with an unknown layout is a client error', async () => {
    const r = await req(base, '/preview', { method: 'POST', body: { layout: 'no-such-layout', title: 'x' } });
    assert.equal(r.status, 400);
    const img = await req(base, '/preview', { method: 'POST', body: { image: 'bm90IGEgcG5n' } });
    assert.equal(img.status, 400);
  });

  test('POST /next and /ack', async () => {
    await req(base, '/packets', { method: 'POST', body: { id: 'urgent', title: 'URGENT', priority: 5 } });
    await settle();
    const next = await req(base, '/next', { method: 'POST' });
    assert.equal(next.status, 200);
    assert.equal(next.json.showing, 'urgent', 'priority 5 stays pinned through next');
    const ack = await req(base, '/ack', { method: 'POST' });
    assert.deepEqual(ack.json, { ok: true, dismissed: 'urgent' });
    assert.ok(!(await req(base, '/packets')).json.packets.some((p) => p.id === 'urgent'));
    const showing = (await req(base, '/status')).json.showing.id;
    assert.notEqual(showing, 'urgent');
    const n2 = await req(base, '/next', { method: 'POST' });
    assert.equal(typeof n2.json.showing, 'string');
  });

  test('DELETE /packets/:id and by replace_key', async () => {
    const del = await req(base, '/packets/mix-ok', { method: 'DELETE' });
    assert.deepEqual(del.json, { ok: true, removed: 1 });
    const byKey = await req(base, `/packets/${encodeURIComponent('rk')}`, { method: 'DELETE' });
    assert.equal(byKey.json.removed, 1);
    const missing = await req(base, '/packets/never-was', { method: 'DELETE' });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.ok, false);
    assert.equal(missing.json.removed, 0);
    assert.match(missing.json.error, /nothing queued with id or replace_key "never-was"/);
  });

  test('GET /layouts', async () => {
    const { status, json } = await req(base, '/layouts');
    assert.equal(status, 200);
    const names = json.layouts.map((l) => l.name);
    for (const l of ['message', 'quote', 'image']) assert.ok(names.includes(l));
    const msg = json.layouts.find((l) => l.name === 'message');
    assert.ok(msg.description && msg.fields.body);
  });

  test('GET /schema', async () => {
    const { status, json } = await req(base, '/schema');
    assert.equal(status, 200);
    assert.equal(json.title, 'Desk Pager packet');
    assert.equal(json.properties.priority.maximum, 5);
  });

  test('unknown routes -> 404', async () => {
    const r = await req(base, '/nope');
    assert.equal(r.status, 404);
    assert.match(r.json.error, /no route for GET \/nope/);
    assert.equal((await req(base, '/status/')).status, 200, 'trailing slash tolerated');
  });

  test('DELETE /packets clears the queue and goes back to a quote', async () => {
    const r = await req(base, '/packets', { method: 'DELETE' });
    assert.equal(r.json.ok, true);
    assert.ok(r.json.removed > 0);
    assert.deepEqual((await req(base, '/packets')).json.packets, []);
    await waitFor(async () => (await req(base, '/status')).json.showing?.id === 'quote', { message: 'quote back on screen' });
  });

  // Regression: with no token configured, GET /?token=... used to reflect the query
  // parameter straight into the HTML (an attribute and a <script>), so a
  // crafted link runs script on the pager's origin.
  test('the preview page does not reflect ?token= unescaped', async () => {
    const evil = '"><script>alert(1)</script>';
    const r = await req(base, `/?token=${encodeURIComponent(evil)}`, { as: 'text' });
    assert.ok(!r.text.includes('<script>alert(1)</script>'));
  });
});

describe('HTTP API with a token', () => {
  let ctx;
  before(async () => { ctx = await startPager({ config: { token: 's3cret' } }); });
  after(() => ctx.stop());

  test('401 without the token', async () => {
    for (const [method, path] of [['GET', '/status'], ['GET', '/'], ['POST', '/packets'], ['GET', '/screen.png']]) {
      const r = await fetch(`${ctx.base}${path}`, { method, body: method === 'POST' ? '{"title":"x"}' : undefined });
      assert.equal(r.status, 401, `${method} ${path}`);
      assert.deepEqual(await r.json(), { ok: false, error: 'missing or wrong token' });
    }
  });

  test('401 with the wrong token, including a prefix of the right one', async () => {
    for (const t of ['nope', 's3cre', 's3cret!', '']) {
      assert.equal((await req(ctx.base, '/status', { headers: { Authorization: `Bearer ${t}` } })).status, 401, t);
    }
  });

  test('200 with the bearer header', async () => {
    const r = await req(ctx.base, '/status', { headers: { Authorization: 'Bearer s3cret' } });
    assert.equal(r.status, 200);
    const p = await req(ctx.base, '/packets', { method: 'POST', body: { title: 'authed' }, headers: { Authorization: 'Bearer s3cret' } });
    assert.equal(p.status, 202);
  });

  test('200 with ?token=, and the preview page carries it along', async () => {
    assert.equal((await req(ctx.base, '/status?token=s3cret')).status, 200);
    const page = await req(ctx.base, '/?token=s3cret', { as: 'text' });
    assert.equal(page.status, 200);
    assert.match(page.text, /screen\.png\?scale=3&token=s3cret/);
  });
});

describe('HTTP API edge cases', () => {
  let ctx;
  let base;
  before(async () => {
    ctx = await startPager();
    base = ctx.base;
  });
  after(() => ctx.stop());

  const raw = (text) => new Promise((resolve, reject) => {
    const sock = net.connect(ctx.pager.http.port, '127.0.0.1');
    let out = '';
    sock.on('data', (d) => (out += d));
    sock.on('end', () => resolve(out));
    sock.on('error', reject);
    sock.end(text);
  });

  test('an unparseable request URL is a 400, and the server stays up', async () => {
    const res = await raw('GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    assert.match(res, /^HTTP\/1\.1 400/);
    assert.match(res, /bad request URL/, 'answered by our handler, not the HTTP parser');
    assert.equal((await req(base, '/status')).status, 200);
  });

  test('DELETE /packets/ with no id does not clear the queue', async () => {
    await req(base, '/packets', { method: 'POST', body: { id: 'keep-me', title: 'x' } });
    const r = await req(base, '/packets/', { method: 'DELETE' });
    assert.equal(r.status, 400);
    assert.ok((await req(base, '/packets')).json.packets.some((p) => p.id === 'keep-me'));
  });

  test('a malformed %-escape in a packet id is a 400, not a 500', async () => {
    const r = await req(base, '/packets/%E0%A4%A', { method: 'DELETE' });
    assert.equal(r.status, 400);
  });

  test('an oversized body gets a readable 413', async () => {
    const r = await req(base, '/packets', { method: 'POST', body: 'x'.repeat(3 * 1024 * 1024) });
    assert.equal(r.status, 413);
    assert.match(r.json.error, /too large/);
  });

  test('an oversized chunked body (no content-length) gets a readable 413 too', async () => {
    const body = new ReadableStream({
      start(c) {
        for (let i = 0; i < 48; i++) c.enqueue(new Uint8Array(64 * 1024).fill(120));
        c.close();
      },
    });
    const res = await fetch(`${base}/packets`, { method: 'POST', body, duplex: 'half' });
    assert.equal(res.status, 413);
  });
});

describe('the warning when anyone on the network can use the pager', () => {
  test('warns only for a non-loopback host without a token', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.50', 'pager.local', '', undefined]) {
      const warning = exposureWarning({ host, token: null });
      assert.match(warning, /no token is set/, String(host));
      assert.match(warning, /DESKPAGER_TOKEN/);
      assert.ok(!warning.includes('\n'), 'one line');
    }
    for (const host of ['127.0.0.1', '127.0.1.1', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1']) {
      assert.equal(exposureWarning({ host, token: null }), null, host);
      assert.equal(isLoopback(host), true, host);
    }
    assert.equal(exposureWarning({ host: '0.0.0.0', token: 's3cret' }), null);
    assert.equal(isLoopback('127.0.0.1.example.com'), false);
  });

  test('a pager on 127.0.0.1 starts without it', async (t) => {
    const ctx = await startPager();
    t.after(() => ctx.stop());
    assert.ok(ctx.logs.some((l) => l.startsWith('http: listening')));
    assert.ok(!ctx.logs.some((l) => l.includes('no token is set')));
  });
});
