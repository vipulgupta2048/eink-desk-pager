// Why a request never got a response, as short as possible: the socket
// error code when there is one (ECONNREFUSED, ENOTFOUND, ...), else undici's
// own message. A refused "localhost" fails on both addresses at once, which
// arrives as an AggregateError with the codes inside.
export function failureReason(err) {
  if (err?.name === 'TimeoutError') return 'timed out after 10s';
  const cause = err?.cause;
  return cause?.code ?? cause?.errors?.[0]?.code ?? cause?.cause?.code ?? cause?.message ?? err?.message;
}

// Talks to a pager over HTTP. Used by the CLI and by plugins that run on
// your laptop (like the MCP server).
export function client({ url = 'http://pager.local:8080', token = null } = {}) {
  const base = url.replace(/\/$/, '');
  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  async function call(method, path, body, accept = 'json') {
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new Error(`could not reach the pager at ${base} (${failureReason(err)}). Is it on, and is --to / DESKPAGER_URL right?`);
    }
    if (accept === 'buffer') {
      if (!res.ok) throw new Error(`pager said HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    }
    if (accept === 'text') {
      if (!res.ok) throw new Error(`pager said HTTP ${res.status}`);
      return res.text();
    }
    const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok && !json.results) throw new Error(json.error ?? `HTTP ${res.status}`);
    return json;
  }

  return {
    url: base,
    send: (packets) => call('POST', '/packets', packets),
    status: () => call('GET', '/status'),
    queue: () => call('GET', '/packets'),
    layouts: () => call('GET', '/layouts'),
    post: (path) => call('POST', path),
    del: (path) => call('DELETE', path),
    screenPng: (scale = 1) => call('GET', `/screen.png?scale=${scale}`, null, 'buffer'),
    screenText: () => call('GET', '/screen.txt', null, 'text'),
    preview: (packet, { scale = 1, format = 'png' } = {}) =>
      call('POST', `/preview?scale=${scale}&format=${format}`, packet, format === 'text' ? 'text' : 'buffer'),
  };
}
