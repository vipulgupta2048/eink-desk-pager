// ntfy (https://ntfy.sh) as a relay. The pager subscribes to a topic, so it
// works from anywhere without opening ports on your router.
//
// On start it first *polls* for anything it missed while it was off
// (?poll=1&since=<last id>), then keeps a streaming connection open.
// Message bodies that are JSON are treated as packets; plain text becomes
// a simple message.

export function ntfyMessageToPacket(msg) {
  const text = msg.message ?? '';
  if (text.trim().startsWith('{')) {
    try {
      const packet = JSON.parse(text);
      // so a replayed message is recognised as the same one
      packet.id ??= `ntfy-${msg.id}`;
      return packet;
    } catch {
      // not JSON after all, fall through
    }
  }
  const packet = { id: `ntfy-${msg.id}`, from: `ntfy/${msg.topic ?? 'topic'}`, body: text };
  if (msg.title) packet.title = msg.title;
  if (msg.priority) packet.priority = Math.min(5, Math.max(1, msg.priority));
  if (msg.expires && msg.time) packet.ttl = Math.max(0, msg.expires - msg.time);
  if (msg.time) packet.created_at = new Date(msg.time * 1000).toISOString();
  return packet;
}

export function createNtfyTransport({ server = 'https://ntfy.sh', topic, token = null, since = '1h', state = {}, fetchImpl = fetch, retryMs = 5000 } = {}) {
  if (!topic) throw new Error('ntfy transport needs a "topic"');
  const base = `${server.replace(/\/$/, '')}/${encodeURIComponent(topic)}/json`;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let controller = null;
  let stopped = false;
  let wakeUp = null;

  async function handleLine(line, onPacket, log) {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.event !== 'message') return;
    state.lastId = msg.id;
    try {
      await onPacket(ntfyMessageToPacket(msg), { transport: 'ntfy' });
    } catch (err) {
      log(`ntfy: dropped message ${msg.id}: ${err.message}`);
    }
  }

  async function catchUp(onPacket, log) {
    const url = `${base}?poll=1&since=${encodeURIComponent(state.lastId ?? since)}`;
    const res = await fetchImpl(url, { headers });
    if (!res.ok) throw new Error(`ntfy poll failed: HTTP ${res.status}`);
    for (const line of (await res.text()).split('\n')) await handleLine(line, onPacket, log);
  }

  async function stream(onPacket, log) {
    controller = new AbortController();
    const url = state.lastId ? `${base}?since=${encodeURIComponent(state.lastId)}` : base;
    const res = await fetchImpl(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`ntfy subscribe failed: HTTP ${res.status}`);
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        await handleLine(line, onPacket, log);
      }
    }
  }

  return {
    name: 'ntfy',
    async start(onPacket, { log = () => {} } = {}) {
      stopped = false;
      const loop = async () => {
        while (!stopped) {
          try {
            await catchUp(onPacket, log);
            log(`ntfy: listening on ${server}/${topic}`);
            await stream(onPacket, log);
          } catch (err) {
            if (stopped) return;
            log(`ntfy: ${err.message}, retrying in ${Math.round(retryMs / 1000)}s`);
          }
          if (!stopped) {
            await new Promise((r) => {
              const timer = setTimeout(r, retryMs);
              wakeUp = () => { clearTimeout(timer); r(); };
            });
          }
        }
      };
      this.running = loop();
    },
    async stop() {
      stopped = true;
      controller?.abort();
      wakeUp?.();
      await this.running?.catch(() => {});
    },
    catchUp,
  };
}

// Publish a packet to ntfy (used by `deskpager send --via ntfy`).
export async function publishNtfy({ server = 'https://ntfy.sh', topic, token = null, fetchImpl = fetch }, packet) {
  const res = await fetchImpl(`${server.replace(/\/$/, '')}/${encodeURIComponent(topic)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(packet),
  });
  if (!res.ok) throw new Error(`ntfy publish failed: HTTP ${res.status} ${await res.text()}`);
  return res.json().catch(() => ({}));
}
