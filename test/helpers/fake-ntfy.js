// A tiny stand-in for an ntfy server, enough for the pager's subscriber:
//   GET /<topic>/json?poll=1&since=<id|duration>   -> NDJSON of cached messages
//   GET /<topic>/json[?since=<id>]                  -> streaming NDJSON
// `publish(msg)` adds a message to the cache and pushes it to live streams.
import http from 'node:http';

export async function startFakeNtfy({ topic = 'desk' } = {}) {
  const cache = [];
  const streams = new Set();
  const requests = [];
  let seq = 0;
  let time = 1_800_000_000;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://ntfy');
    requests.push({ path: url.pathname, poll: url.searchParams.get('poll'), since: url.searchParams.get('since'), auth: req.headers.authorization ?? null });
    if (url.pathname !== `/${topic}/json`) {
      res.writeHead(404);
      return res.end();
    }
    const since = url.searchParams.get('since');
    const after = (() => {
      if (!since || /^\d+[smh]$/.test(since) || since === 'all') return cache;
      const i = cache.findIndex((m) => m.id === since);
      return i >= 0 ? cache.slice(i + 1) : cache;
    })();
    if (url.searchParams.get('poll') === '1') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      return res.end(after.map((m) => `${JSON.stringify(m)}\n`).join(''));
    }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(`${JSON.stringify({ id: `open-${++seq}`, time, event: 'open', topic })}\n`);
    streams.add(res);
    req.on('close', () => streams.delete(res));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    topic,
    requests,
    get streams() { return streams.size; },
    // Add a message. `live: true` pushes it to connected streams as well.
    publish(fields, { live = true } = {}) {
      time += 1;
      const msg = { id: `m${++seq}`, time, expires: time + 43200, event: 'message', topic, ...fields };
      cache.push(msg);
      if (live) for (const s of streams) s.write(`${JSON.stringify(msg)}\n`);
      return msg;
    },
    keepalive() {
      for (const s of streams) s.write(`${JSON.stringify({ id: `k${++seq}`, time, event: 'keepalive', topic })}\n`);
    },
    close() {
      for (const s of streams) s.end();
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
