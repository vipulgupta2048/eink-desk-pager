import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validate, normalize, parseMany, PacketError, PACKET_VERSION, expiresAt, isExpired } from '../../src/packet.js';

const NOW = new Date('2026-01-02T03:04:05.000Z');

describe('validate', () => {
  test('accepts a minimal packet', () => {
    assert.deepEqual(validate({ title: 'hi' }), []);
    assert.deepEqual(validate({ body: 'hi' }), []);
    assert.deepEqual(validate({ image: 'AAAA' }), []);
    assert.deepEqual(validate({ layout: 'quote' }), []);
  });

  test('rejects non-objects', () => {
    for (const v of [null, undefined, 'x', 3, [], [{ title: 'x' }]]) {
      assert.deepEqual(validate(v), ['a packet must be a JSON object']);
    }
  });

  test('needs some content', () => {
    const p = validate({ from: 'me' });
    assert.equal(p.length, 1);
    assert.match(p[0], /at least a "title"/);
  });

  test('type checks every field and reports arrays as arrays', () => {
    const p = validate({ title: 1, body: [], data: 'x', priority: '3', invert: 'yes' });
    assert.ok(p.some((m) => m === '"title" should be a string, got number'));
    assert.ok(p.some((m) => m === '"body" should be a string, got array'));
    assert.ok(p.some((m) => m === '"data" should be a object, got string'));
    assert.ok(p.some((m) => m === '"priority" should be a number, got string'));
    assert.ok(p.some((m) => m === '"invert" should be a boolean, got string'));
  });

  test('null fields are treated as missing', () => {
    assert.deepEqual(validate({ title: 'x', body: null, data: null }), []);
  });

  test('priority bounds', () => {
    for (const ok of [1, 2, 3, 4, 5]) assert.deepEqual(validate({ title: 'x', priority: ok }), []);
    for (const bad of [0, 6, -1, 2.5]) {
      assert.match(validate({ title: 'x', priority: bad }).join(), /whole number from 1/);
    }
  });

  test('ttl must be >= 0', () => {
    assert.deepEqual(validate({ title: 'x', ttl: 0 }), []);
    assert.deepEqual(validate({ title: 'x', ttl: 30 }), []);
    assert.match(validate({ title: 'x', ttl: -1 }).join(), /"ttl"/);
  });

  test('created_at must parse', () => {
    assert.deepEqual(validate({ title: 'x', created_at: '2026-01-01T00:00:00Z' }), []);
    assert.match(validate({ title: 'x', created_at: 'yesterday' }).join(), /ISO 8601/);
  });

  test('version must be 1', () => {
    assert.deepEqual(validate({ title: 'x', v: 1 }), []);
    assert.match(validate({ title: 'x', v: 2 }).join(), /unsupported packet version 2/);
  });
});

describe('normalize', () => {
  test('fills defaults', () => {
    const p = normalize({ title: 'Hi' }, { now: NOW });
    assert.equal(p.v, PACKET_VERSION);
    assert.match(p.id, /^[0-9a-f-]{36}$/);
    assert.equal(p.from, '');
    assert.equal(p.layout, 'message');
    assert.equal(p.title, 'Hi');
    assert.equal(p.body, '');
    assert.deepEqual(p.data, {});
    assert.equal(p.priority, 3);
    assert.equal(p.ttl, 0);
    assert.equal(p.created_at, NOW.toISOString());
    assert.ok(!('replace_key' in p));
    assert.ok(!('image' in p));
    assert.ok(!('invert' in p));
  });

  test('keeps what the sender gave', () => {
    const p = normalize(
      { id: 'a', from: 'bot', layout: 'quote', title: 't', body: 'b', data: { n: 1 }, priority: 5, ttl: 9, replace_key: 'k', created_at: '2020-01-01T00:00:00.000Z', invert: true },
      { now: NOW },
    );
    assert.deepEqual(p, {
      v: 1, id: 'a', from: 'bot', layout: 'quote', title: 't', body: 'b', data: { n: 1 }, priority: 5, ttl: 9,
      created_at: '2020-01-01T00:00:00.000Z', replace_key: 'k', invert: true,
    });
  });

  test('a bare string becomes a body', () => {
    const p = normalize('lunch?', { now: NOW });
    assert.equal(p.body, 'lunch?');
    assert.equal(p.layout, 'message');
  });

  test('image defaults to the image layout, unless a layout is given', () => {
    assert.equal(normalize({ image: 'AAAA' }).layout, 'image');
    assert.equal(normalize({ image: 'AAAA' }).image, 'AAAA');
    assert.equal(normalize({ image: 'AAAA', layout: 'message' }).layout, 'message');
  });

  test('defaultTtl applies only when ttl is missing', () => {
    assert.equal(normalize({ title: 'x' }, { defaultTtl: 60 }).ttl, 60);
    assert.equal(normalize({ title: 'x', ttl: 0 }, { defaultTtl: 60 }).ttl, 0);
  });

  test('invert:false is dropped', () => {
    assert.ok(!('invert' in normalize({ title: 'x', invert: false })));
  });

  test('throws PacketError with problems', () => {
    assert.throws(
      () => normalize({ priority: 9 }),
      (err) => err instanceof PacketError && err.problems.length === 2 && /invalid packet:/.test(err.message),
    );
  });

  test('ids are unique', () => {
    assert.notEqual(normalize({ title: 'x' }).id, normalize({ title: 'x' }).id);
  });
});

describe('expiry', () => {
  test('ttl 0 never expires', () => {
    const p = normalize({ title: 'x' }, { now: NOW });
    assert.equal(expiresAt(p), Infinity);
    assert.equal(isExpired(p, NOW.getTime() + 1e12), false);
  });

  test('ttl counts from created_at', () => {
    const p = normalize({ title: 'x', ttl: 10 }, { now: NOW });
    assert.equal(expiresAt(p), NOW.getTime() + 10_000);
    assert.equal(isExpired(p, NOW.getTime() + 9_999), false);
    assert.equal(isExpired(p, NOW.getTime() + 10_000), true);
  });
});

describe('parseMany', () => {
  test('empty', () => {
    assert.deepEqual(parseMany(''), []);
    assert.deepEqual(parseMany('  \n '), []);
  });

  test('single object', () => {
    assert.deepEqual(parseMany(' {"title":"a"} '), [{ title: 'a' }]);
  });

  test('pretty printed object (multi-line, not NDJSON)', () => {
    assert.deepEqual(parseMany('{\n  "title": "a",\n  "body": "b"\n}\n'), [{ title: 'a', body: 'b' }]);
  });

  test('array', () => {
    assert.deepEqual(parseMany('[{"title":"a"},{"title":"b"}]'), [{ title: 'a' }, { title: 'b' }]);
  });

  test('NDJSON, blank lines ignored', () => {
    assert.deepEqual(parseMany('{"title":"a"}\n\n{"title":"b"}\r\n{"title":"c"}\n'), [{ title: 'a' }, { title: 'b' }, { title: 'c' }]);
  });

  test('plain text becomes a body', () => {
    assert.deepEqual(parseMany('  coffee is ready  '), [{ body: 'coffee is ready' }]);
  });

  test('broken JSON throws SyntaxError', () => {
    assert.throws(() => parseMany('[{"title":'), SyntaxError);
    assert.throws(() => parseMany('{"title":"a"}\n{nope}'), SyntaxError);
  });

  test('accepts buffers / non-strings', () => {
    assert.deepEqual(parseMany(Buffer.from('{"title":"a"}')), [{ title: 'a' }]);
  });
});

describe('validate: ttl', () => {
  test('a ttl that is not a number of seconds is rejected (e.g. --ttl abc)', () => {
    assert.ok(validate({ title: 'x', ttl: Number('abc') }).some((p) => /"ttl"/.test(p)));
    assert.deepEqual(validate({ title: 'x', ttl: 0 }), []);
  });
});
