import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { quoteFor, quotePacket, loadQuotes } from '../../src/quotes.js';
import { validate } from '../../src/packet.js';

const QUOTES = Array.from({ length: 40 }, (_, i) => ({ text: `quote ${i}`, author: `author ${i}` }));
const H = 3600 * 1000;
const BUCKET0 = Date.UTC(2026, 0, 1); // a multiple of 6h

describe('quotes', () => {
  test('stable within a bucket', () => {
    const first = quoteFor(new Date(BUCKET0), 6, QUOTES);
    for (const off of [1, 60_000, 3 * H, 6 * H - 1]) {
      assert.equal(quoteFor(new Date(BUCKET0 + off), 6, QUOTES), first);
    }
  });

  test('changes across buckets and does not walk the list in order', () => {
    const picks = [];
    for (let i = 0; i < 20; i++) picks.push(QUOTES.indexOf(quoteFor(new Date(BUCKET0 + i * 6 * H), 6, QUOTES)));
    assert.ok(picks.every((i) => i >= 0));
    assert.ok(new Set(picks).size >= 10, `distinct picks: ${picks}`);
    const sequential = picks.every((p, i) => i === 0 || p === (picks[i - 1] + 1) % QUOTES.length);
    assert.ok(!sequential);
  });

  test('bucket size follows everyHours', () => {
    const a = quoteFor(new Date(BUCKET0), 1, QUOTES);
    const changed = [1, 2, 3, 4, 5].some((i) => quoteFor(new Date(BUCKET0 + i * H), 1, QUOTES) !== a);
    assert.ok(changed);
  });

  test('works with a single quote', () => {
    assert.equal(quoteFor(new Date(), 6, [QUOTES[0]]), QUOTES[0]);
  });

  test('quotePacket is a quote-layout packet below every real priority', () => {
    const d = new Date(BUCKET0);
    const p = quotePacket(d, 6, QUOTES);
    // priority 0 is below anything a sender can use (1-5); that's on purpose
    assert.deepEqual(validate({ ...p, priority: 1 }), []);
    assert.equal(p.id, 'quote');
    assert.equal(p.layout, 'quote');
    assert.equal(p.priority, 0);
    assert.equal(p.created_at, d.toISOString());
    const q = quoteFor(d, 6, QUOTES);
    assert.equal(p.body, q.text);
    assert.equal(p.data.author, q.author);
  });

  test('missing author becomes empty string', () => {
    assert.equal(quotePacket(new Date(), 6, [{ text: 'x' }]).data.author, '');
  });

  test('bundled quotes file loads and has the right shape', () => {
    const quotes = loadQuotes();
    assert.ok(Array.isArray(quotes) && quotes.length > 0);
    assert.ok(quotes.every((q) => typeof q.text === 'string' && q.text.length > 0));
    assert.equal(loadQuotes(), quotes, 'cached');
  });
});
