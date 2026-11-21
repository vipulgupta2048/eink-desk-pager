import { randomUUID } from 'node:crypto';

// One envelope for everything the pager can show. Whoever sends it (a
// laptop, an agent, a phone shortcut, a cron job) the pager reads the same
// shape. Only `title` or `body` (or `image`) is really needed.

export const PACKET_VERSION = 1;

const FIELDS = {
  v: 'number',
  id: 'string',
  from: 'string',
  layout: 'string',
  title: 'string',
  body: 'string',
  data: 'object',
  priority: 'number',
  ttl: 'number',
  replace_key: 'string',
  created_at: 'string',
  image: 'string',
  invert: 'boolean',
};

export class PacketError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'PacketError';
    this.problems = problems;
  }
}

export function validate(input) {
  const problems = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return ['a packet must be a JSON object'];
  }
  for (const [key, type] of Object.entries(FIELDS)) {
    const v = input[key];
    if (v === undefined || v === null) continue;
    const actual = Array.isArray(v) ? 'array' : typeof v;
    if (actual !== type) problems.push(`"${key}" should be a ${type}, got ${actual}`);
  }
  if (input.v !== undefined && input.v !== PACKET_VERSION) problems.push(`unsupported packet version ${input.v}, expected ${PACKET_VERSION}`);
  if (typeof input.priority === 'number' && (input.priority < 1 || input.priority > 5 || !Number.isInteger(input.priority))) {
    problems.push('"priority" should be a whole number from 1 (low) to 5 (urgent)');
  }
  if (typeof input.ttl === 'number' && !(input.ttl >= 0)) problems.push('"ttl" should be 0 (never expires) or more seconds');
  if (typeof input.created_at === 'string' && Number.isNaN(Date.parse(input.created_at))) {
    problems.push('"created_at" should be an ISO 8601 date');
  }
  if (!input.title && !input.body && !input.image && !input.layout) {
    problems.push('send at least a "title", a "body", an "image" or a "layout"');
  }
  return problems;
}

// Fill in the boring bits. Throws PacketError if the packet is nonsense.
export function normalize(input, { defaultTtl = 0, now = new Date() } = {}) {
  if (typeof input === 'string') input = { body: input };
  const problems = validate(input);
  if (problems.length) throw new PacketError(`invalid packet: ${problems.join('; ')}`, problems);

  const p = {
    v: PACKET_VERSION,
    id: input.id || randomUUID(),
    from: input.from || '',
    layout: input.layout || (input.image ? 'image' : 'message'),
    title: input.title ?? '',
    body: input.body ?? '',
    data: input.data ?? {},
    priority: input.priority ?? 3,
    ttl: input.ttl ?? defaultTtl,
    created_at: input.created_at ?? now.toISOString(),
  };
  if (input.replace_key) p.replace_key = input.replace_key;
  if (input.image) p.image = input.image;
  if (input.invert) p.invert = true;
  return p;
}

export function expiresAt(packet) {
  if (!packet.ttl) return Infinity;
  return Date.parse(packet.created_at) + packet.ttl * 1000;
}

export function isExpired(packet, now = Date.now()) {
  return expiresAt(packet) <= now;
}

// Senders sometimes POST a single packet, sometimes an array, sometimes
// newline separated JSON. Accept all three.
export function parseMany(text) {
  const trimmed = String(text).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) return JSON.parse(trimmed);
  if (trimmed.startsWith('{')) {
    try {
      return [JSON.parse(trimmed)];
    } catch {
      return trimmed.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    }
  }
  return [{ body: trimmed }];
}
