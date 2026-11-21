import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { parseData, packetsFromArgs } from '../../src/cli/index.js';
import { encodePNG } from '../../src/render/png.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { client, failureReason } from '../../src/cli/client.js';
import { doctor } from '../../src/cli/doctor.js';
import { tmpDir, freePort } from '../helpers/index.js';

describe('parseData', () => {
  test('empty', () => {
    assert.deepEqual(parseData(), {});
    assert.deepEqual(parseData([]), {});
  });

  test('k=v with JSON-ish values', () => {
    assert.deepEqual(parseData(['name=Ana', 'n=64', 'f=1.5', 'neg=-3', 'yes=true', 'no=false', 'empty=', 'eq=a=b']), {
      name: 'Ana', n: 64, f: 1.5, neg: -3, yes: true, no: false, empty: '', eq: 'a=b',
    });
  });

  test('arrays and objects as values', () => {
    assert.deepEqual(parseData(['tags=["a","b"]', 'o={"x":1}', 'broken=[nope']), { tags: ['a', 'b'], o: { x: 1 }, broken: '[nope' });
  });

  test('nested keys', () => {
    assert.deepEqual(parseData(['a.b=1', 'a.c=two', 'x.y.z=true']), { a: { b: 1, c: 'two' }, x: { y: { z: true } } });
  });

  test('nested key replaces a scalar', () => {
    assert.deepEqual(parseData(['a=1', 'a.b=2']), { a: { b: 2 } });
  });

  test('a JSON object is merged', () => {
    assert.deepEqual(parseData(['{"a":1,"b":{"c":2}}', 'd=3']), { a: 1, b: { c: 2 }, d: 3 });
  });

  test('later values win', () => {
    assert.deepEqual(parseData(['a=1', 'a=2']), { a: 2 });
  });

  test('bad items throw', () => {
    assert.throws(() => parseData(['novalue']), /expects key=value, got "novalue"/);
    assert.throws(() => parseData(['=x']), /expects key=value/);
    assert.throws(() => parseData(['{bad json']), SyntaxError);
  });

  // Regression: coerce() used to turn any string Number() accepts into a
  // number, and Number(' ') === 0, so `--data sep=' '` arrived as 0.
  test('a whitespace value stays a string', () => {
    assert.deepEqual(parseData(['sep= ']), { sep: ' ' });
  });

  // Regression: `a.b=1` used to walk keys with plain property access, so a
  // key of "__proto__" walked into Object.prototype and polluted every object in
  // the CLI process.
  test('__proto__ keys do not pollute Object.prototype', () => {
    try {
      assert.throws(() => parseData(['__proto__.zzPolluted=1']), /not allowed/);
      assert.throws(() => parseData(['a.constructor.x=1']), /not allowed/);
      assert.equal({}.zzPolluted, undefined);
    } finally {
      delete Object.prototype.zzPolluted;
    }
  });
});

describe('packetsFromArgs', () => {
  let tmp;
  before(async () => { tmp = await tmpDir(); });
  after(() => tmp.cleanup());

  test('flags only', () => {
    const [p] = packetsFromArgs({ title: 'T', body: 'B', layout: 'message', from: 'me', id: 'i', priority: '4', ttl: '60', 'replace-key': 'k', invert: true, data: ['a=1'] }, []);
    assert.deepEqual(p, { title: 'T', body: 'B', layout: 'message', from: 'me', id: 'i', priority: 4, ttl: 60, replace_key: 'k', invert: true, data: { a: 1 } });
  });

  test('positionals become the body, --body wins', () => {
    assert.equal(packetsFromArgs({}, ['lunch', 'now?'])[0].body, 'lunch now?');
    assert.equal(packetsFromArgs({ body: 'b' }, ['lunch'])[0].body, 'b');
  });

  test('nothing given gives one empty packet', () => {
    assert.deepEqual(packetsFromArgs({}, []), [{ data: {} }]);
  });

  test('empty title is kept (so a file title can be blanked)', () => {
    const file = path.join(tmp.dir, 'titled.json');
    writeFileSync(file, JSON.stringify({ title: 'from file', body: 'x' }));
    assert.equal(packetsFromArgs({ file, title: '' }, [])[0].title, '');
  });

  test('flags override every packet in the file, data is merged', () => {
    const file = path.join(tmp.dir, 'many.ndjson');
    writeFileSync(file, [
      JSON.stringify({ title: 'one', priority: 1, data: { a: 1, b: 1 } }),
      JSON.stringify({ title: 'two', layout: 'quote' }),
    ].join('\n'));
    const out = packetsFromArgs({ file, priority: '5', data: ['b=2', 'c=3'] }, []);
    assert.deepEqual(out, [
      { title: 'one', priority: 5, data: { a: 1, b: 2, c: 3 } },
      { title: 'two', layout: 'quote', priority: 5, data: { b: 2, c: 3 } },
    ]);
  });

  test('--file with a JSON array and plain text', () => {
    const arr = path.join(tmp.dir, 'arr.json');
    writeFileSync(arr, JSON.stringify([{ title: 'a' }, { title: 'b' }]));
    assert.equal(packetsFromArgs({ file: arr }, []).length, 2);
    const txt = path.join(tmp.dir, 'note.txt');
    writeFileSync(txt, 'just words\n');
    assert.deepEqual(packetsFromArgs({ file: txt }, []), [{ body: 'just words', data: {} }]);
  });

  test('--image reads a file as base64', () => {
    const file = path.join(tmp.dir, 'pic.png');
    const png = encodePNG(new Bitmap(2, 2));
    writeFileSync(file, png);
    assert.equal(packetsFromArgs({ image: file }, [])[0].image, png.toString('base64'));
  });

  test('missing file is an error', () => {
    assert.throws(() => packetsFromArgs({ file: path.join(tmp.dir, 'nope.json') }, []), /ENOENT/);
  });
});

describe('client failureReason', () => {
  test('digs the socket error code out of undici\'s wrapper', () => {
    assert.equal(failureReason(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) })), 'ENOTFOUND');
    const agg = new AggregateError([Object.assign(new Error('a'), { code: 'ECONNREFUSED' })]);
    assert.equal(failureReason(new TypeError('fetch failed', { cause: agg })), 'ECONNREFUSED');
    assert.equal(failureReason(new TypeError('fetch failed', { cause: new Error('bad port') })), 'bad port');
    assert.equal(failureReason(Object.assign(new Error('aborted'), { name: 'TimeoutError' })), 'timed out after 10s');
  });

  test('a real refused connection names ECONNREFUSED, not "fetch failed"', async () => {
    const port = await freePort();
    await assert.rejects(client({ url: `http://127.0.0.1:${port}` }).status(), /ECONNREFUSED/);
  });
});

describe('doctor', () => {
  test('flags a missing spi-device for the waveshare display, with a fix', async () => {
    const checks = await doctor({ display: { type: 'waveshare-2in13-v4' }, port: 8080, configFile: '/nonexistent' });
    const spi = checks.find((c) => c.name.startsWith('spi-device'));
    assert.equal(spi.ok, false);
    assert.match(spi.hint, /125 MHz/);
    assert.match(checks.find((c) => c.name.startsWith('pinctrl')).hint ?? '', /raspi-utils-core|^$/);
  });
});
