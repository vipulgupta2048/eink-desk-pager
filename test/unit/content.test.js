// The bundled layouts, sprites, examples and quotes are part of the product,
// so they get checked too: everything renders, nothing points at a sprite
// that doesn't exist, and the quotes fit on the screen.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers/index.js';
import { createRegistry, loadPlugins } from '../../src/plugins.js';
import { loadConfig } from '../../src/config.js';
import { normalize } from '../../src/packet.js';

const NOW = new Date('2026-11-20T09:41:00Z');
const registry = createRegistry();
await loadPlugins(registry, loadConfig({ file: '/nonexistent', overrides: { pluginDir: null } }));
const { renderer } = registry;

const examples = readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.json'));
const json = (...p) => JSON.parse(readFileSync(path.join(ROOT, ...p), 'utf8'));

describe('examples', () => {
  test('there are ten', () => assert.equal(examples.length, 10));

  for (const file of examples) {
    test(`${file} renders and puts ink on the screen`, () => {
      const p = json('examples', file);
      assert.ok(p.data?._note, 'every example explains itself in data._note');
      const bmp = renderer.render(normalize(p, { now: NOW }), { now: NOW });
      const ink = bmp.pixels.reduce((a, b) => a + b, 0);
      assert.ok(ink > 200, `only ${ink} ink pixels`);
    });
  }

  test('the tweet replica says what the photo says', () => {
    const p = json('examples', 'tweet-replica.json');
    assert.equal(p.layout, 'agent-alert');
    assert.equal(p.data.usage, 64);
    assert.match(p.body, /3 agents waiting on you/);
  });

  test('only the tweet replica mentions money', () => {
    for (const file of examples) {
      if (file === 'tweet-replica.json') continue;
      assert.doesNotMatch(readFileSync(path.join(ROOT, 'examples', file), 'utf8'), /\$\d/, file);
    }
  });
});

describe('layouts', () => {
  for (const l of renderer.layouts.list()) {
    test(`${l.name} documents itself and renders an empty packet`, () => {
      assert.ok(l.description, 'needs a description');
      assert.ok(Object.keys(l.fields).length, 'needs fields docs for agents');
      if (l.name === 'image') return;
      renderer.render(normalize({ layout: l.name }, { now: NOW }), { now: NOW });
    });
  }

  test('every sprite a layout names exists', () => {
    const walk = (els, out) => {
      for (const el of els ?? []) {
        if (el.type === 'sprite' && el.name && !el.name.includes('{{')) out.push(el.name);
        walk(el.children, out);
      }
      return out;
    };
    for (const name of renderer.layouts.names()) {
      for (const sprite of walk(renderer.layouts.get(name).elements, [])) {
        assert.ok(renderer.sprites.has(sprite), `${name} uses missing sprite "${sprite}"`);
      }
    }
  });
});

describe('quotes', () => {
  const quotes = json('content', 'quotes.json');
  test('fifty of them, each with an author', () => {
    assert.equal(quotes.length, 50);
    for (const q of quotes) assert.ok(q.text && q.author, JSON.stringify(q));
  });
  test('short enough for a 250x122 screen', () => {
    for (const q of quotes) assert.ok(q.text.length <= 90, q.text);
  });
  test('every quote fits the quote layout without an ellipsis', () => {
    // the quote layout's text box is 226x86 and falls back to "small"
    const lh = renderer.fonts.lineHeight('small');
    for (const q of quotes) {
      const lines = renderer.fonts.wrap(`“${q.text}”`, 226, 'small');
      assert.ok(lines.length * lh <= 86, `${q.text} needs ${lines.length} lines`);
    }
  });
});

describe('no em dashes', () => {
  test('anywhere in the shipped text', () => {
    const dirs = ['src', 'layouts', 'examples', 'plugins', 'content', 'docs', 'os', 'scripts'];
    const bad = [];
    const visit = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) visit(full);
        else if (/\.(js|json|md|txt|sh|service|yml)$|user-data|network-config/.test(e.name) && readFileSync(full, 'utf8').includes('\u2014')) bad.push(full);
      }
    };
    for (const d of dirs) visit(path.join(ROOT, d));
    assert.deepEqual(bad, []);
  });
});
