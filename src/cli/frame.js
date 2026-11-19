import { encodeRGB } from '../render/png.js';

// Draws the screen inside a little pager-shaped mockup. Only used for
// previews and README images; the real panel never sees this.
const C = {
  bg: [243, 241, 234],
  shadow: [214, 211, 201],
  case: [252, 251, 247],
  edge: [205, 202, 192],
  bezel: [60, 60, 64],
  paper: [226, 224, 214],
  ink: [34, 34, 38],
  led: [120, 190, 140],
};

export function frame(bitmap, { scale = 3, margin = 10, background = true } = {}) {
  const sw = bitmap.width * scale;
  const sh = bitmap.height * scale;
  const pad = 6 * scale;           // case border around the glass
  const bez = 2 * scale;           // dark bezel line
  const caseW = sw + 2 * (pad + bez) + 14 * scale;
  const caseH = sh + 2 * (pad + bez);
  const W = caseW + 2 * margin * scale;
  const H = caseH + 2 * margin * scale + 4 * scale;
  const rgb = Buffer.alloc(W * H * 3);

  const put = (x, y, c) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3;
    rgb[i] = c[0]; rgb[i + 1] = c[1]; rgb[i + 2] = c[2];
  };
  const roundRect = (x0, y0, w, h, r, c) => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const cx = Math.min(Math.max(x, x0 + r), x0 + w - 1 - r);
        const cy = Math.min(Math.max(y, y0 + r), y0 + h - 1 - r);
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) put(x, y, c);
      }
    }
  };

  const bg = background ? C.bg : [255, 255, 255];
  for (let i = 0; i < W * H; i++) { rgb[i * 3] = bg[0]; rgb[i * 3 + 1] = bg[1]; rgb[i * 3 + 2] = bg[2]; }

  const cx = margin * scale;
  const cy = margin * scale;
  roundRect(cx, cy + 4 * scale, caseW, caseH, 9 * scale, C.shadow);
  roundRect(cx, cy, caseW, caseH, 9 * scale, C.edge);
  roundRect(cx + scale, cy + scale, caseW - 2 * scale, caseH - 2 * scale, 8 * scale, C.case);

  const gx = cx + pad;
  const gy = cy + pad;
  roundRect(gx, gy, sw + 2 * bez, sh + 2 * bez, 2 * scale, C.bezel);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      put(gx + bez + x, gy + bez + y, bitmap.get(Math.floor(x / scale), Math.floor(y / scale)) ? C.ink : C.paper);
    }
  }

  // a little status LED and two "buttons" on the right edge
  const rx = gx + sw + 2 * bez + 5 * scale;
  roundRect(rx, gy + 6 * scale, 3 * scale, 3 * scale, Math.ceil(1.5 * scale), C.led);
  roundRect(rx - scale, gy + 30 * scale, 5 * scale, 14 * scale, 2 * scale, C.edge);
  roundRect(rx - scale, gy + 50 * scale, 5 * scale, 14 * scale, 2 * scale, C.edge);

  return encodeRGB(W, H, rgb);
}
