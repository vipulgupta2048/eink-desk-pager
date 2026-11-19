import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { Queue } from '../../src/queue.js';
import { normalize } from '../../src/packet.js';
import { tmpDir } from '../helpers/index.js';

const T0 = Date.parse('2026-03-01T12:00:00.000Z');
let n = 0;
// created_at increases with every packet so ordering is deterministic
function pkt(fields = {}, at = T0 + n++ * 1000) {
  return normalize({ title: fields.title ?? `p${n}`, ...fields }, { now: new Date(at) });
}

describe('Queue', () => {
  test('add / dedupe by id', () => {
    const q = new Queue();
    const a = pkt({ id: 'a' });
    assert.equal(q.add(a, T0), 'added');
    assert.equal(q.add({ ...a, title: 'again' }, T0), 'duplicate');
    assert.equal(q.size, 1);
    assert.equal(q.items[0].title, a.title);
  });

  test('an id stays "seen" after removal (no resurrection)', () => {
    const q = new Queue();
    q.add(pkt({ id: 'a' }), T0);
    q.remove('a');
    assert.equal(q.add(pkt({ id: 'a' }), T0), 'duplicate');
  });

  test('replace_key replaces in place', () => {
    const q = new Queue();
    q.add(pkt({ id: 'x' }), T0);
    q.add(pkt({ id: 'b1', replace_key: 'build', title: 'building' }), T0);
    q.add(pkt({ id: 'y' }), T0);
    assert.equal(q.add(pkt({ id: 'b2', replace_key: 'build', title: 'passed' }), T0), 'replaced');
    assert.equal(q.size, 3);
    assert.deepEqual(q.items.map((p) => p.id), ['x', 'b2', 'y']);
    assert.equal(q.items[1].title, 'passed');
  });

  test('expired packets are refused and pruned', () => {
    const q = new Queue();
    const old = pkt({ id: 'old', ttl: 5 }, T0);
    assert.equal(q.add(old, T0 + 5000), 'expired');
    assert.equal(q.add(old, T0 + 1000), 'added');
    q.add(pkt({ id: 'keep' }), T0);
    assert.deepEqual(q.list(T0 + 6000).map((p) => p.id), ['keep']);
    assert.equal(q.size, 2, 'list() filters but does not prune');
    assert.equal(q.prune(T0 + 6000), 1);
    assert.equal(q.size, 1);
    assert.equal(q.prune(T0 + 6000), 0);
  });

  test('list orders by priority then newest first', () => {
    const q = new Queue();
    q.add(pkt({ id: 'low', priority: 1 }), T0);
    q.add(pkt({ id: 'mid-old', priority: 3 }), T0);
    q.add(pkt({ id: 'mid-new', priority: 3 }), T0);
    q.add(pkt({ id: 'high', priority: 4 }), T0);
    assert.deepEqual(q.list(T0).map((p) => p.id), ['high', 'mid-new', 'mid-old', 'low']);
  });

  test('current() on an empty queue is null', () => {
    assert.equal(new Queue().current(T0), null);
  });

  test('priority 5 pins the screen, newest urgent wins', () => {
    const q = new Queue({ rotateSeconds: 1 });
    q.add(pkt({ id: 'a' }), T0);
    q.add(pkt({ id: 'u1', priority: 5 }), T0);
    q.add(pkt({ id: 'u2', priority: 5 }), T0);
    for (let i = 0; i < 5; i++) assert.equal(q.current(T0 + i * 10_000).id, 'u2');
    q.ack(T0);
    assert.equal(q.current(T0).id, 'u1');
    q.ack(T0);
    assert.equal(q.current(T0).id, 'a');
  });

  test('urgent packet stops pinning when it expires', () => {
    const q = new Queue();
    q.add(pkt({ id: 'a' }), T0);
    q.add(pkt({ id: 'u', priority: 5, ttl: 10 }, T0), T0);
    assert.equal(q.current(T0 + 1000).id, 'u');
    assert.equal(q.current(T0 + 11_000).id, 'a');
  });

  test('rotation honours rotateSeconds', () => {
    const q = new Queue({ rotateSeconds: 60 });
    q.add(pkt({ id: 'a' }), T0);
    q.add(pkt({ id: 'b' }), T0);
    q.add(pkt({ id: 'c' }), T0);
    // list order is newest first: c, b, a
    const seen = [];
    seen.push(q.current(T0).id);
    seen.push(q.current(T0 + 59_000).id); // not yet
    seen.push(q.current(T0 + 60_000).id); // rotate
    seen.push(q.current(T0 + 61_000).id);
    seen.push(q.current(T0 + 120_000).id); // rotate
    seen.push(q.current(T0 + 180_000).id); // rotate (wraps)
    assert.deepEqual(seen, ['c', 'c', 'b', 'b', 'a', 'c']);
  });

  test('low priority chatter does not rotate over a higher priority packet', () => {
    const q = new Queue({ rotateSeconds: 1 });
    q.add(pkt({ id: 'important', priority: 4 }), T0);
    q.add(pkt({ id: 'chatter1', priority: 1 }), T0);
    q.add(pkt({ id: 'chatter2', priority: 2 }), T0);
    for (let i = 0; i < 6; i++) assert.equal(q.current(T0 + i * 5000).id, 'important');
  });

  test('when only low-priority packets exist they still rotate among the top band', () => {
    const q = new Queue({ rotateSeconds: 1 });
    q.add(pkt({ id: 'l1', priority: 2 }), T0);
    q.add(pkt({ id: 'l2', priority: 2 }), T0);
    q.add(pkt({ id: 'l0', priority: 1 }), T0);
    const ids = new Set();
    for (let i = 0; i < 6; i++) ids.add(q.current(T0 + i * 2000).id);
    assert.deepEqual([...ids].sort(), ['l1', 'l2']);
  });

  test('next() skips immediately and resets the rotation clock', () => {
    const q = new Queue({ rotateSeconds: 60 });
    q.add(pkt({ id: 'a' }), T0);
    q.add(pkt({ id: 'b' }), T0);
    assert.equal(q.current(T0).id, 'b');
    assert.equal(q.next(T0 + 1000).id, 'a');
    assert.equal(q.current(T0 + 30_000).id, 'a');
    assert.equal(q.current(T0 + 61_000).id, 'b');
  });

  test('ack() removes what is showing and returns it', () => {
    const q = new Queue();
    q.add(pkt({ id: 'a' }), T0);
    assert.equal(q.ack(T0).id, 'a');
    assert.equal(q.size, 0);
    assert.equal(q.ack(T0), null);
  });

  test('remove by id and by replace_key', () => {
    const q = new Queue();
    q.add(pkt({ id: 'a' }), T0);
    q.add(pkt({ id: 'b', replace_key: 'deploy' }), T0);
    assert.equal(q.remove('nope'), 0);
    assert.equal(q.remove('deploy'), 1);
    assert.equal(q.remove('a'), 1);
    assert.equal(q.size, 0);
  });

  test('clear()', () => {
    const q = new Queue();
    q.add(pkt(), T0);
    q.add(pkt(), T0);
    assert.equal(q.clear(), 2);
    assert.equal(q.size, 0);
  });

  test('maxSize evicts the lowest priority, oldest first', () => {
    const q = new Queue({ maxSize: 3 });
    q.add(pkt({ id: 'hi-old', priority: 4 }), T0);
    q.add(pkt({ id: 'lo-old', priority: 1 }), T0);
    q.add(pkt({ id: 'lo-new', priority: 1 }), T0);
    q.add(pkt({ id: 'mid', priority: 3 }), T0);
    assert.deepEqual(q.items.map((p) => p.id).sort(), ['hi-old', 'lo-new', 'mid']);
    q.add(pkt({ id: 'mid2', priority: 3 }), T0);
    assert.deepEqual(q.items.map((p) => p.id).sort(), ['hi-old', 'mid', 'mid2']);
  });

  describe('persistence', () => {
    let tmp;
    before(async () => { tmp = await tmpDir(); });
    after(() => tmp.cleanup());

    test('saves to disk and reloads', () => {
      const file = path.join(tmp.dir, 'nested', 'queue.json');
      const q = new Queue({ file });
      q.add(pkt({ id: 'a', replace_key: 'k' }), T0);
      q.add(pkt({ id: 'b' }), T0);
      assert.ok(existsSync(file));
      assert.ok(!existsSync(`${file}.tmp`), 'atomic write leaves no temp file');
      const again = new Queue({ file });
      assert.deepEqual(again.items, q.items);
      // dedupe survives a restart
      assert.equal(again.add(pkt({ id: 'a' }), T0), 'duplicate');
      // removal is persisted too
      again.remove('k');
      assert.deepEqual(new Queue({ file }).items.map((p) => p.id), ['b']);
    });

    test('a corrupt file is tolerated', () => {
      const file = path.join(tmp.dir, 'corrupt.json');
      writeFileSync(file, '{"items": [ oops');
      const q = new Queue({ file });
      assert.equal(q.size, 0);
      assert.equal(q.add(pkt({ id: 'z' }), T0), 'added');
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).items[0].id, 'z');
    });

    test('a file with the wrong shape is tolerated', () => {
      const file = path.join(tmp.dir, 'shape.json');
      writeFileSync(file, '{"items": "nope", "seen": 3}');
      const q = new Queue({ file });
      assert.deepEqual(q.items, []);
      assert.deepEqual(q.seen, []);
    });

    test('seen list is bounded on disk', () => {
      const file = path.join(tmp.dir, 'seen.json');
      const q = new Queue({ file, maxSize: 5 });
      for (let i = 0; i < 450; i++) q.add(pkt({ id: `s${i}` }), T0);
      assert.ok(q.seen.length <= 400);
      assert.ok(JSON.parse(readFileSync(file, 'utf8')).seen.length <= 200);
      assert.equal(q.size, 5);
    });
  });
});
