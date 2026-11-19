// {{ path | filter:arg | filter }} - deliberately tiny. If you need real
// logic, write a plugin and register a filter.

const builtinFilters = {
  upper: (v) => String(v ?? '').toUpperCase(),
  lower: (v) => String(v ?? '').toLowerCase(),
  default: (v, fallback = '') => (v === undefined || v === null || v === '' ? fallback : v),
  fixed: (v, digits = 0) => (Number.isFinite(+v) ? (+v).toFixed(+digits) : v),
  round: (v) => (Number.isFinite(+v) ? Math.round(+v) : v),
  clamp: (v, lo = 0, hi = 100) => Math.min(+hi, Math.max(+lo, +v || 0)),
  truncate: (v, n = 20) => {
    const s = String(v ?? '');
    return s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s;
  },
  plural: (v, one = '', many = 's') => (+v === 1 ? one : many),
  pad: (v, n = 2, ch = '0') => String(v ?? '').padStart(+n, ch),
  time: (v) => {
    const d = v ? new Date(v) : new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  },
  date: (v) => {
    const d = v ? new Date(v) : new Date();
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  },
};

export function lookup(obj, path) {
  if (!path) return undefined;
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

function splitArgs(s) {
  // filter:arg1,arg2 - commas inside quotes are kept
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ',') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}

function evaluate(expr, ctx, filters) {
  const parts = expr.split('|').map((p) => p.trim());
  const head = parts.shift();
  let value = /^(["']).*\1$/.test(head) ? head.slice(1, -1) : lookup(ctx, head);
  for (const part of parts) {
    const idx = part.indexOf(':');
    const name = idx === -1 ? part : part.slice(0, idx);
    const args = idx === -1 ? [] : splitArgs(part.slice(idx + 1));
    const fn = filters[name] ?? builtinFilters[name];
    if (!fn) throw new Error(`unknown filter "${name}"`);
    // filters get the render context as `this`, so they can read `this.now`
    value = fn.call(ctx, value, ...args);
  }
  return value;
}

// A string that is exactly one {{ }} keeps its type (numbers stay numbers),
// anything else becomes a string.
export function render(template, ctx, filters = {}) {
  if (typeof template !== 'string') return template;
  const whole = template.match(/^\s*\{\{([^}]+)\}\}\s*$/);
  if (whole) return evaluate(whole[1], ctx, filters);
  return template.replace(/\{\{([^}]+)\}\}/g, (_, expr) => {
    const v = evaluate(expr, ctx, filters);
    return v === undefined || v === null ? '' : String(v);
  });
}

export function truthy(v) {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === 'number') return v !== 0;
  const s = String(v).trim().toLowerCase();
  return s !== '' && s !== 'false' && s !== '0' && s !== 'no';
}

export { builtinFilters };
