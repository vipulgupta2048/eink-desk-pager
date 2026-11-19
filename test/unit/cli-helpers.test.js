import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { parseData, packetsFromArgs } from '../../src/cli/index.js';
import { encodePNG } from '../../src/render/png.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { tmpDir } from '../helpers/index.js';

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

  // BUG: coerce() turns any string Number() accepts into a number, and
  // Number(' ') === 0, so `--data sep=' '` arrives as 0.
  test('a whitespace value stays a string', () => {
    assert.deepEqual(parseData(['sep= ']), { sep: ' ' });
  });

  // BUG: `a.b=1` walks keys with plain property access, so a key of
  // "__proto__" walks into Object.prototype and pollutes every object in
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
