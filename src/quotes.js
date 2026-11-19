import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const QUOTES_FILE = fileURLToPath(new URL('../content/quotes.json', import.meta.url));

let cache = null;

export function loadQuotes(file = QUOTES_FILE) {
  if (!cache || file !== QUOTES_FILE) {
    const quotes = JSON.parse(readFileSync(file, 'utf8'));
    if (file !== QUOTES_FILE) return quotes;
    cache = quotes;
  }
  return cache;
}

// Same quote for everyone within a time bucket, so the screen doesn't
// flicker to a new one on every restart.
export function quoteFor(date = new Date(), everyHours = 6, quotes = loadQuotes()) {
  const bucket = Math.floor(date.getTime() / (everyHours * 3600 * 1000));
  // cheap integer hash so consecutive buckets don't walk the list in order
  let h = bucket ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return quotes[Math.abs(h) % quotes.length];
}

export function quotePacket(date, everyHours, quotes) {
  const q = quoteFor(date, everyHours, quotes);
  return {
    v: 1,
    id: 'quote',
    from: 'deskpager',
    layout: 'quote',
    title: '',
    body: q.text,
    data: { author: q.author ?? '' },
    priority: 0,
    ttl: 0,
    created_at: date.toISOString(),
  };
}
