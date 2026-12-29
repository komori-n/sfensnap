/** Image operations that match the OpenCV calls of tools/reader.py. */

export interface Gray {
  w: number;
  h: number;
  d: Uint8Array;
}

/** A zero or one per pixel. */
export type Mask = Gray;

export type Point = [number, number];

export const gray = (w: number, h: number): Gray => ({ w, h, d: new Uint8Array(w * h) });

const clamp = (v: number, low: number, high: number) => (v < low ? low : v > high ? high : v);

/** Grey levels of RGBA pixels laid over white paper. */
export function fromRgba(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): Gray {
  const out = gray(w, h);
  for (let i = 0, j = 0; i < out.d.length; i++, j += 4) {
    const a = rgba[j + 3] / 255;
    const paper = 255 * (1 - a);
    const v = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
    out.d[i] = Math.round(v * a + paper);
  }
  return out;
}

/** Weights of the four pixels around a sample, for cubic interpolation. */
function cubic(t: number): [number, number, number, number] {
  const a = -0.75;
  const w0 = ((a * (t + 1) - 5 * a) * (t + 1) + 8 * a) * (t + 1) - 4 * a;
  const w1 = ((a + 2) * t - (a + 3)) * t * t + 1;
  const w2 = ((a + 2) * (1 - t) - (a + 3)) * (1 - t) * (1 - t) + 1;
  return [w0, w1, w2, 1 - w0 - w1 - w2];
}

type Taps = { from: number; weights: number[] }[];

function taps(n: number, size: number, scale: number): Taps {
  const out: Taps = [];
  for (let i = 0; i < size; i++) {
    if (scale > 1) {
      const at = (i + 0.5) / scale - 0.5;
      const from = Math.floor(at);
      out.push({ from: from - 1, weights: cubic(at - from) });
      continue;
    }
    // Average the source pixels that the target pixel covers.
    const a = i / scale;
    const b = Math.min((i + 1) / scale, n);
    const from = Math.min(Math.floor(a), n - 1);
    const weights = [];
    for (let k = from; k < b - 1e-9; k++) weights.push(Math.min(k + 1, b) - Math.max(k, a));
    const sum = weights.reduce((s, v) => s + v, 0) || 1;
    out.push({ from, weights: weights.length ? weights.map((v) => v / sum) : [1] });
  }
  return out;
}

/** Cubic enlargement, or area averaging when shrinking. */
export function resize(image: Gray, scale: number): Gray {
  const w = Math.max(1, Math.round(image.w * scale));
  const h = Math.max(1, Math.round(image.h * scale));
  const across = taps(image.w, w, scale);
  const down = taps(image.h, h, scale);
  const rows = new Float32Array(w * image.h);
  for (let y = 0; y < image.h; y++) {
    const base = y * image.w;
    for (let x = 0; x < w; x++) {
      const { from, weights } = across[x];
      let sum = 0;
      for (let k = 0; k < weights.length; k++) sum += weights[k] * image.d[base + clamp(from + k, 0, image.w - 1)];
      rows[y * w + x] = sum;
    }
  }
  const out = gray(w, h);
  const line = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    line.fill(0);
    const { from, weights } = down[y];
    for (let k = 0; k < weights.length; k++) {
      const base = clamp(from + k, 0, image.h - 1) * w;
      for (let x = 0; x < w; x++) line[x] += weights[k] * rows[base + x];
    }
    for (let x = 0; x < w; x++) out.d[y * w + x] = clamp(Math.round(line[x]), 0, 255);
  }
  return out;
}

/** Marks pixels darker than their Gaussian surroundings (31 pixels wide). */
export function darker(image: Gray, by: number): Mask {
  const { w, h, d } = image;
  const r = 15;
  const kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / 50));
  const sum = kernel.reduce((s, v) => s + v, 0);
  const k = kernel.map((v) => v / sum);
  const rows = new Float32Array(w * h);
  const padded = new Float32Array(w + 2 * r);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < padded.length; x++) padded[x] = d[y * w + clamp(x - r, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      let s = k[r] * padded[x + r];
      for (let i = 1; i <= r; i++) s += k[r + i] * (padded[x + r - i] + padded[x + r + i]);
      rows[y * w + x] = s;
    }
  }
  const out = gray(w, h);
  const line = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    line.fill(0);
    for (let i = -r; i <= r; i++) {
      const base = clamp(y + i, 0, h - 1) * w;
      const v = k[r + i];
      for (let x = 0; x < w; x++) line[x] += v * rows[base + x];
    }
    for (let x = 0; x < w; x++) out.d[y * w + x] = d[y * w + x] - Math.round(line[x]) <= -by ? 1 : 0;
  }
  return out;
}

/** Erosion (`all`) or dilation along one axis; the window is clipped at the border. */
function slide(mask: Mask, size: number, vertical: boolean, all: boolean): Mask {
  const { w, h, d } = mask;
  const out = gray(w, h);
  const [n, lines, step, stride] = vertical ? [h, w, w, 1] : [w, h, 1, w];
  const before = size >> 1;
  const after = size - before - 1;
  const total = new Int32Array(n + 1);
  for (let l = 0; l < lines; l++) {
    const base = l * stride;
    for (let i = 0; i < n; i++) total[i + 1] = total[i] + d[base + i * step];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - before);
      const b = Math.min(n, i + after + 1);
      const count = total[b] - total[a];
      out.d[base + i * step] = (all ? count === b - a : count > 0) ? 1 : 0;
    }
  }
  return out;
}

export const dilate = (mask: Mask, across: number, down: number): Mask => {
  const out = across > 1 ? slide(mask, across, false, false) : mask;
  return down > 1 ? slide(out, down, true, false) : out;
};

/** Keeps only runs at least `size` long in one direction. */
export const runs = (mask: Mask, size: number, vertical: boolean): Mask =>
  slide(slide(mask, size, vertical, true), size, vertical, false);

export function crop(mask: Gray, x: number, y: number, w: number, h: number): Gray {
  const out = gray(w, h);
  for (let j = 0; j < h; j++) out.d.set(mask.d.subarray((y + j) * mask.w + x, (y + j) * mask.w + x + w), j * w);
  return out;
}

export function transpose(mask: Gray): Gray {
  const out = gray(mask.h, mask.w);
  for (let y = 0; y < mask.h; y++) for (let x = 0; x < mask.w; x++) out.d[x * mask.h + y] = mask.d[y * mask.w + x];
  return out;
}

export interface Blob {
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
  cx: number;
  cy: number;
}

/** Connected pixels of one value: 8-connected ink or 4-connected background. */
export function components(mask: Mask, value: 0 | 1): Blob[] {
  const { w, h, d } = mask;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const found: Blob[] = [];
  const steps = value ? [-1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, -1, -1, 1, 1, 1] : [-1, 0, 1, 0, 0, -1, 0, 1];
  for (let start = 0; start < d.length; start++) {
    if (d[start] !== value || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let [left, right, up, down, area, sx, sy] = [w, -1, h, -1, 0, 0, 0];
    while (top) {
      const at = stack[--top];
      const x = at % w;
      const y = (at - x) / w;
      area++;
      sx += x;
      sy += y;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < up) up = y;
      if (y > down) down = y;
      for (let s = 0; s < steps.length; s += 2) {
        const nx = x + steps[s];
        const ny = y + steps[s + 1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const next = ny * w + nx;
        if (d[next] === value && !seen[next]) {
          seen[next] = 1;
          stack[top++] = next;
        }
      }
    }
    found.push({ x: left, y: up, w: right - left + 1, h: down - up + 1, area, cx: sx / area, cy: sy / area });
  }
  return found;
}

/** Bounding boxes of all contours, outer ones and those around holes. */
export function contours(mask: Mask): [number, number, number, number][] {
  const boxes: [number, number, number, number][] = components(mask, 1).map((c) => [c.x, c.y, c.w, c.h]);
  for (const c of components(mask, 0)) {
    if (c.x > 0 && c.y > 0 && c.x + c.w < mask.w && c.y + c.h < mask.h) boxes.push([c.x - 1, c.y - 1, c.w + 2, c.h + 2]);
  }
  return boxes;
}

/** Row-major 3x3 matrix that maps the four source points to the targets. */
export function perspective(from: Point[], to: Point[]): number[] {
  const rows: number[][] = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    rows.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u], [0, 0, 0, x, y, 1, -x * v, -y * v, v]);
  });
  for (let c = 0; c < 8; c++) {
    let best = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[best][c])) best = r;
    [rows[c], rows[best]] = [rows[best], rows[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = rows[r][c] / rows[c][c];
      for (let k = c; k < 9; k++) rows[r][k] -= f * rows[c][k];
    }
  }
  return [...rows.map((r, i) => r[8] / r[i]), 1];
}

/** Maps each target pixel back through `back` and samples the image. */
export function warp(image: Gray, back: number[], w: number, h: number, border: number, smooth: boolean): Gray {
  const out = gray(w, h);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= image.w || y >= image.h ? border : image.d[y * image.w + x]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const z = back[6] * x + back[7] * y + back[8];
      // OpenCV samples at 1/32 of a pixel.
      const sx = Math.round(((back[0] * x + back[1] * y + back[2]) / z) * 32) / 32;
      const sy = Math.round(((back[3] * x + back[4] * y + back[5]) / z) * 32) / 32;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const tx = sx - ix;
      const ty = sy - iy;
      let v = 0;
      if (smooth) {
        const wx = cubic(tx);
        const wy = cubic(ty);
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) v += wx[i] * wy[j] * at(ix + i - 1, iy + j - 1);
      } else {
        v = (1 - ty) * ((1 - tx) * at(ix, iy) + tx * at(ix + 1, iy)) + ty * ((1 - tx) * at(ix, iy + 1) + tx * at(ix + 1, iy + 1));
      }
      out.d[y * w + x] = clamp(Math.round(v), 0, 255);
    }
  }
  return out;
}

/** Median of a square window, with the edge pixels repeated outside. */
export function medianBlur(image: Gray, size: number): Gray {
  const { w, h, d } = image;
  const r = size >> 1;
  const half = (size * size + 1) / 2;
  const out = gray(w, h);
  const counts = new Int32Array(256);
  for (let y = 0; y < h; y++) {
    counts.fill(0);
    const bases = Array.from({ length: size }, (_, j) => clamp(y + j - r, 0, h - 1) * w);
    for (const base of bases) for (let i = -r; i <= r; i++) counts[d[base + clamp(i, 0, w - 1)]]++;
    let level = 0;
    let below = 0;
    for (let x = 0; x < w; x++) {
      if (x) {
        const gone = clamp(x - r - 1, 0, w - 1);
        const fresh = clamp(x + r, 0, w - 1);
        for (const base of bases) {
          const a = d[base + gone];
          const b = d[base + fresh];
          counts[a]--;
          counts[b]++;
          if (a < level) below--;
          if (b < level) below++;
        }
      }
      while (below >= half) below -= counts[--level];
      while (below + counts[level] < half) below += counts[level++];
      out.d[y * w + x] = level;
    }
  }
  return out;
}

export function median(values: ArrayLike<number>): number {
  return percentile(values, 50);
}

/** Percentile with linear interpolation. */
export function percentile(values: ArrayLike<number>, q: number): number {
  const sorted = Float64Array.from(values).sort();
  const at = ((sorted.length - 1) * q) / 100;
  const i = Math.floor(at);
  return i + 1 < sorted.length ? sorted[i] + (sorted[i + 1] - sorted[i]) * (at - i) : sorted[i];
}
