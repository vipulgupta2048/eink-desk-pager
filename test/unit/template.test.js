import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { render, lookup, truthy, builtinFilters } from '../../src/render/template.js';

const ctx = { title: 'hello', n: 3, one: 1, zero: 0, pi: 3.14159, empty: '', nil: null, data: { a: { b: 'deep' }, list: [1, 2] } };

describe('lookup', () => {
  test('dotted paths', () => {
    assert.equal(lookup(ctx, 'data.a.b'), 'deep');
    assert.equal(lookup(ctx, 'data.list.1'), 2);
    assert.equal(lookup(ctx, 'data.missing.x'), undefined);
    assert.equal(lookup(ctx, 'nil.x'), undefined);
    assert.equal(lookup(ctx, ''), undefined);
  });
});

describe('render', () => {
  test('non-strings pass straight through', () => {
    assert.equal(render(5, ctx), 5);
    assert.equal(render(null, ctx), null);
    const arr = [1];
    assert.equal(render(arr, ctx), arr);
  });

  test('interpolation inside text', () => {
    assert.equal(render('Hi {{title}}, {{data.a.b}}!', ctx), 'Hi hello, deep!');
    assert.equal(render('[{{missing}}][{{nil}}]', ctx), '[][]');
    assert.equal(render('no templates', ctx), 'no templates');
  });

  test('a whole-expression keeps its type', () => {
    assert.equal(render('{{n}}', ctx), 3);
    assert.equal(render('  {{ n }}  ', ctx), 3);
    assert.deepEqual(render('{{data.list}}', ctx), [1, 2]);
    assert.equal(render('{{missing}}', ctx), undefined);
    assert.equal(render('{{n}}{{n}}', ctx), '33');
    assert.equal(render('{{n}} ', ctx), 3);
    assert.equal(render('x{{n}}', ctx), 'x3');
  });

  test('string literals', () => {
    assert.equal(render('{{ "lit" | upper }}', ctx), 'LIT');
    assert.equal(render("{{ 'x' }}", ctx), 'x');
  });

  test('upper / lower', () => {
    assert.equal(render('{{title | upper}}', ctx), 'HELLO');
    assert.equal(render('{{missing | upper}}', ctx), '');
    assert.equal(render('{{ "AbC" | lower }}', ctx), 'abc');
  });

  test('default', () => {
    assert.equal(render('{{missing | default:fallback}}', ctx), 'fallback');
    assert.equal(render('{{empty | default:"a, b"}}', ctx), 'a, b');
    assert.equal(render('{{nil | default:x}}', ctx), 'x');
    assert.equal(render('{{zero | default:x}}', ctx), 0, '0 is a value, not missing');
    assert.equal(render('{{title | default:x}}', ctx), 'hello');
    assert.equal(render("{{missing | default:''}}", ctx), '');
  });

  test('fixed / round', () => {
    assert.equal(render('{{pi | fixed:2}}', ctx), '3.14');
    assert.equal(render('{{pi | fixed}}', ctx), '3');
    assert.equal(render('{{title | fixed:2}}', ctx), 'hello');
    assert.equal(render('{{pi | round}}', ctx), 3);
  });

  test('truncate', () => {
    assert.equal(render('{{title | truncate:4}}', ctx), 'hel…');
    assert.equal(render('{{title | truncate:5}}', ctx), 'hello');
    assert.equal(render('{{title | truncate:1}}', ctx), '…');
    assert.equal(builtinFilters.truncate('a'.repeat(30)).length, 20);
  });

  test('plural', () => {
    assert.equal(render('{{n}} item{{n | plural}}', ctx), '3 items');
    assert.equal(render('{{one}} item{{one | plural}}', ctx), '1 item');
    assert.equal(render('{{n | plural:y,ies}}', ctx), 'ies');
    assert.equal(render('{{one | plural:child,children}}', ctx), 'child');
  });

  test('clamp', () => {
    assert.equal(render('{{n | clamp:0,2}}', ctx), 2);
    assert.equal(render('{{n | clamp:5,10}}', ctx), 5);
    assert.equal(render('{{title | clamp}}', ctx), 0);
    assert.equal(builtinFilters.clamp(150), 100);
  });

  test('pad', () => {
    assert.equal(render('{{n | pad}}', ctx), '03');
    assert.equal(render('{{n | pad:4}}', ctx), '0003');
    assert.equal(render('{{n | pad:3,"x"}}', ctx), 'xx3');
    assert.equal(render('{{missing | pad}}', ctx), '00');
  });

  test('time / date filters are formatted', () => {
    assert.match(render('{{ "2026-01-02T03:04:00" | time }}', ctx), /^03:04$/);
    assert.match(String(render('{{ "2026-01-02T03:04:00" | date }}', ctx)), /Fri.*2.*Jan/);
  });

  test('filter chains', () => {
    assert.equal(render('{{missing | default:abcdef | upper | truncate:3}}', ctx), 'AB…');
  });

  test('custom filters win over built-ins', () => {
    const filters = { upper: () => 'custom', twice: (v) => `${v}${v}` };
    assert.equal(render('{{title | upper}}', ctx, filters), 'custom');
    assert.equal(render('{{title | twice}}', ctx, filters), 'hellohello');
  });

  test('unknown filter throws', () => {
    assert.throws(() => render('{{title | nope}}', ctx), /unknown filter "nope"/);
  });
});

describe('truthy', () => {
  test('falsy values', () => {
    for (const v of [undefined, null, false, 0, '', '  ', 'false', 'FALSE', '0', 'no', 'No']) assert.equal(truthy(v), false, JSON.stringify(v));
  });
  test('truthy values', () => {
    for (const v of [true, 1, -1, 'x', 'yes', 'true', '00', {}]) assert.equal(truthy(v), true, JSON.stringify(v));
  });
});
