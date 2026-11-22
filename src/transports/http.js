import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { parseMany, PacketError } from '../packet.js';
import { encodePNG } from '../render/png.js';

const SCHEMA_FILE = fileURLToPath(new URL('../../schema/packet.schema.json', import.meta.url));
const MAX_BODY = 2 * 1024 * 1024; // images are small at 250x122, this is plenty

// The paper-ish palette the live preview uses, so it looks like the panel
// on your desk and not like a black and white bitmap.
export const PAPER = { ink: [34, 34, 38], paper: [226, 224, 214] };

function send(res, status, body, type = 'application/json') {
  const payload = type === 'application/json' ? JSON.stringify(body, null, 2) : body;
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(payload);
}

// Rejects with a 413 once the body passes MAX_BODY. The rest of the upload
// is drained and thrown away rather than the socket destroyed, so the client
// finishes sending and gets to read the error instead of a broken pipe.
// Memory stays flat; the server's request timeout bounds how long it takes.
function readBody(req) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => Object.assign(new Error(`request body too large (max ${MAX_BODY} bytes)`), { status: 413 });
    if (Number(req.headers['content-length']) > MAX_BODY) {
      req.resume();
      reject(tooLarge());
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        req.removeAllListeners('data');
        req.resume();
        reject(tooLarge());
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function authorised(req, url, token) {
  if (!token) return true;
  const header = req.headers.authorization ?? '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : url.searchParams.get('token') ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Only this machine can reach a loopback address, so a token is optional
// there. "[::1]" style brackets are allowed because people copy them from URLs.
export function isLoopback(host) {
  const h = String(host ?? '').toLowerCase().replace(/^\[(.*)\]$/, '$1');
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(h);
}

// One line for the log when anyone on the network could use the pager.
export function exposureWarning({ host, token }) {
  if (token || isLoopback(host)) return null;
  return `warning: no token is set, so anyone who can reach ${host || 'this machine'} can send to this pager, clear its queue and see its screen. Set "token" in config.json or DESKPAGER_TOKEN to require one.`;
}

// The token only ends up in the page if it was the right one (we checked
// before getting here), and even then it's URL-encoded, never raw.
const PREVIEW_PAGE = (rawToken) => {
  const token = rawToken ? encodeURIComponent(rawToken) : '';
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Desk Pager</title>
<style>
  :root { color-scheme: light dark; --bg: #f3f1ea; --fg: #222; --muted: #777; --case: #fbfbf8; }
  @media (prefers-color-scheme: dark) { :root { --bg: #17171a; --fg: #eee; --muted: #999; --case: #2a2a2e; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 14px/1.4 ui-monospace, Menlo, monospace; }
  .pager { background: var(--case); padding: 18px 22px; border-radius: 14px; box-shadow: 0 10px 30px #0003, inset 0 0 0 1px #0001; }
  img { display: block; width: min(750px, 90vw); image-rendering: pixelated; border-radius: 4px; }
  p { color: var(--muted); text-align: center; margin: 14px 0 0; }
</style>
<div>
  <div class="pager"><img id="screen" src="/screen.png?scale=3${token ? `&token=${token}` : ''}" alt="current screen"></div>
  <p id="status">live preview, refreshes every 2s</p>
</div>
<script>
  const q = ${JSON.stringify(token ? `&token=${token}` : '').replace(/</g, '\\u003c')};
  setInterval(async () => {
    try {
      const s = await (await fetch('/status?x=1' + q)).json();
      document.getElementById('screen').src = '/screen.png?scale=3&n=' + s.refreshes + q;
      document.getElementById('status').textContent = (s.showing ? s.showing.layout + ' · ' : '') + s.queued + ' queued · ' + s.refreshes + ' refreshes';
    } catch {}
  }, 2000);
</script>
</html>`;
};

export function startHttp(pager, { host = '0.0.0.0', port = 8080, token = null } = {}) {
  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://pager');
    } catch {
      return send(res, 400, { ok: false, error: 'bad request URL' });
    }
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;

    if (!authorised(req, url, token)) return send(res, 401, { ok: false, error: 'missing or wrong token' });

    try {
      if (route === 'GET /') return send(res, 200, PREVIEW_PAGE(token ? url.searchParams.get('token') : null), 'text/html; charset=utf-8');

      if (route === 'GET /status') return send(res, 200, pager.status());

      if (route === 'GET /screen.png') {
        if (!pager.lastFrame) return send(res, 404, { ok: false, error: 'nothing drawn yet' });
        const scale = Math.min(8, Math.max(1, Number(url.searchParams.get('scale')) || 1));
        const raw = url.searchParams.get('raw') === '1';
        return send(res, 200, encodePNG(pager.lastFrame, { scale, palette: raw ? undefined : PAPER }), 'image/png');
      }

      if (route === 'GET /screen.txt') {
        if (!pager.lastFrame) return send(res, 404, { ok: false, error: 'nothing drawn yet' });
        return send(res, 200, `${pager.lastFrame.toHalfBlocks()}\n`, 'text/plain; charset=utf-8');
      }

      if (route === 'GET /packets') return send(res, 200, { ok: true, packets: pager.queue.list() });

      if (route === 'POST /packets') {
        const list = parseMany(await readBody(req));
        if (!list.length) return send(res, 400, { ok: false, error: 'empty body, send a packet' });
        const results = [];
        for (const p of list) {
          try {
            results.push(await pager.receive(p, { transport: 'http' }));
          } catch (err) {
            results.push({ id: p?.id ?? null, status: 'rejected', error: err.message, problems: err.problems });
          }
        }
        const allBad = results.every((r) => r.status === 'rejected');
        return send(res, allBad ? 400 : 202, { ok: !allBad, results });
      }

      // Checked before the clear-all route below, which `/packets/` would
      // otherwise reach once the trailing slash is trimmed.
      if (req.method === 'DELETE' && url.pathname.startsWith('/packets/')) {
        let id;
        try {
          id = decodeURIComponent(url.pathname.slice('/packets/'.length));
        } catch {
          return send(res, 400, { ok: false, error: 'bad packet id in the URL' });
        }
        if (!id) return send(res, 400, { ok: false, error: 'no packet id, use DELETE /packets to clear the queue' });
        const removed = pager.queue.remove(id);
        if (!removed) return send(res, 404, { ok: false, removed, error: `nothing queued with id or replace_key "${id}"` });
        pager.scheduleRefresh();
        return send(res, 200, { ok: true, removed });
      }

      if (route === 'DELETE /packets') {
        const removed = pager.queue.clear();
        pager.scheduleRefresh();
        return send(res, 200, { ok: true, removed });
      }

      if (route === 'POST /next') return send(res, 200, { ok: true, showing: (await pager.next())?.id ?? null });
      if (route === 'POST /ack') return send(res, 200, { ok: true, dismissed: (await pager.ack())?.id ?? null });

      if (route === 'POST /preview') {
        const [packet] = parseMany(await readBody(req));
        const frame = pager.preview(packet);
        if (url.searchParams.get('format') === 'text') return send(res, 200, `${frame.toHalfBlocks()}\n`, 'text/plain; charset=utf-8');
        const scale = Math.min(8, Math.max(1, Number(url.searchParams.get('scale')) || 1));
        return send(res, 200, encodePNG(frame, { scale, palette: PAPER }), 'image/png');
      }

      if (route === 'GET /layouts') return send(res, 200, { ok: true, layouts: pager.renderer.layouts.list() });
      if (route === 'GET /schema') return send(res, 200, JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')));

      return send(res, 404, { ok: false, error: `no route for ${route}` });
    } catch (err) {
      const status = err.status ?? (err instanceof PacketError || err instanceof SyntaxError ? 400 : 500);
      return send(res, status, { ok: false, error: err.message, problems: err.problems });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
      });
    });
  });
}
