// A tiny 1-bit canvas. 1 = ink (black), 0 = paper (white).
// E-paper panels only care about two colours, so there's no point dragging
// a full canvas implementation onto a Pi Zero for this.

export class Bitmap {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height);
  }

  get(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.pixels[y * this.width + x];
  }

  set(x, y, ink = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.pixels[y * this.width + x] = ink ? 1 : 0;
  }

  fill(ink = 0) {
    this.pixels.fill(ink ? 1 : 0);
    return this;
  }

  hline(x, y, w, ink = 1) {
    for (let i = 0; i < w; i++) this.set(x + i, y, ink);
  }

  vline(x, y, h, ink = 1) {
    for (let i = 0; i < h; i++) this.set(x, y + i, ink);
  }

  // Bresenham, nothing fancy.
  line(x0, y0, x1, y1, ink = 1) {
    x0 = Math.round(x0); y0 = Math.round(y0);
    x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x0, y0, ink);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  // Rounded corners are just clipped pixels; at this resolution a radius of
  // 1-4 is all you ever want.
  rect(x, y, w, h, { fill = false, stroke = true, ink = 1, radius = 0, thickness = 1 } = {}) {
    const inside = (px, py) => {
      if (px < x || py < y || px >= x + w || py >= y + h) return false;
      if (radius <= 0) return true;
      const cx = px < x + radius ? x + radius : px > x + w - 1 - radius ? x + w - 1 - radius : px;
      const cy = py < y + radius ? y + radius : py > y + h - 1 - radius ? y + h - 1 - radius : py;
      return (px - cx) ** 2 + (py - cy) ** 2 <= (radius + 0.25) ** 2;
    };

    // distance (in pixels) from the outside of the shape, capped at thickness
    const depth = (px, py) => {
      for (let d = 0; d < thickness; d++) {
        if (!inside(px - d - 1, py) || !inside(px + d + 1, py) ||
            !inside(px, py - d - 1) || !inside(px, py + d + 1)) return d;
      }
      return thickness;
    };

    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        if (!inside(px, py)) continue;
        if (fill) this.set(px, py, ink);
        else if (stroke && depth(px, py) < thickness) this.set(px, py, ink);
      }
    }
  }

  // Midpoint circle. Used for dots, heads and the odd bubble.
  circle(cx, cy, r, { fill = false, ink = 1 } = {}) {
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        const d = x * x + y * y;
        const inside = d <= r * r + r;
        const onEdge = inside && d > (r - 1) * (r - 1) + (r - 1);
        if (fill ? inside : onEdge) this.set(cx + x, cy + y, ink);
      }
    }
  }

  invert(x = 0, y = 0, w = this.width, h = this.height) {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        if (px >= 0 && py >= 0 && px < this.width && py < this.height) {
          this.pixels[py * this.width + px] ^= 1;
        }
      }
    }
  }

  // Copy another bitmap on top. Paper pixels in the source are transparent
  // unless `opaque` is set.
  blit(src, dx, dy, { scale = 1, opaque = false, ink = 1 } = {}) {
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const on = src.get(x, y);
        if (!on && !opaque) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            this.set(dx + x * scale + sx, dy + y * scale + sy, on ? ink : 1 - ink);
          }
        }
      }
    }
  }

  // Dithered fill for "grey" areas. 50% checkerboard by default.
  pattern(x, y, w, h, kind = 'checker') {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        let on = false;
        if (kind === 'checker') on = (px + py) % 2 === 0;
        else if (kind === 'dots') on = px % 2 === 0 && py % 2 === 0;
        else if (kind === 'lines') on = py % 2 === 0;
        else if (kind === 'diagonal') on = (px + py) % 4 === 0;
        if (on) this.set(px, py, 1);
      }
    }
  }

  clone() {
    const b = new Bitmap(this.width, this.height);
    b.pixels.set(this.pixels);
    return b;
  }

  equals(other) {
    if (!other || other.width !== this.width || other.height !== this.height) return false;
    for (let i = 0; i < this.pixels.length; i++) if (this.pixels[i] !== other.pixels[i]) return false;
    return true;
  }

  rotate180() {
    const b = new Bitmap(this.width, this.height);
    const n = this.pixels.length;
    for (let i = 0; i < n; i++) b.pixels[n - 1 - i] = this.pixels[i];
    return b;
  }

  // Pack into bytes, MSB first, one row at a time. `rowBytes` lets the
  // driver pad rows (the 2.13" panel is 122 wide -> 16 bytes per row).
  pack({ rotate = false, inkBit = 0 } = {}) {
    const w = rotate ? this.height : this.width;
    const h = rotate ? this.width : this.height;
    const rowBytes = Math.ceil(w / 8);
    const out = new Uint8Array(rowBytes * h).fill(inkBit ? 0x00 : 0xff);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // rotate 90deg clockwise when the panel is mounted in landscape
        const on = rotate ? this.get(y, this.height - 1 - x) : this.get(x, y);
        if (!on) continue;
        const i = y * rowBytes + (x >> 3);
        const bit = 0x80 >> (x & 7);
        if (inkBit) out[i] |= bit;
        else out[i] &= ~bit;
      }
    }
    return out;
  }

  // Text art: '#' is ink, anything else is paper. Handy in tests and for
  // agents who want to "see" the screen without opening a PNG.
  toText({ on = '#', off = '.' } = {}) {
    const rows = [];
    for (let y = 0; y < this.height; y++) {
      let row = '';
      for (let x = 0; x < this.width; x++) row += this.get(x, y) ? on : off;
      rows.push(row);
    }
    return rows.join('\n');
  }

  // Two pixel rows per terminal line using half blocks. A 250x122 screen
  // fits in a 250x61 terminal, which is surprisingly readable.
  toHalfBlocks() {
    const lines = [];
    for (let y = 0; y < this.height; y += 2) {
      let line = '';
      for (let x = 0; x < this.width; x++) {
        const top = this.get(x, y);
        const bottom = this.get(x, y + 1);
        line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
      }
      lines.push(line.replace(/\s+$/, ''));
    }
    return lines.join('\n');
  }

  static fromText(text, { on = '#' } = {}) {
    const rows = text.replace(/\r/g, '').split('\n').filter((r, i, all) => r.length || i < all.length - 1);
    while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
    const width = Math.max(0, ...rows.map((r) => r.length));
    const b = new Bitmap(width, rows.length);
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) if (on.includes(row[x])) b.set(x, y, 1);
    });
    return b;
  }
}
