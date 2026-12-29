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
    if (rgba[j + 3] === 255) {
      out.d[i] = Math.round(0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]);
      continue;
    }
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

/** The last sizes made of each picture, which several steps ask for. */
const resized = new WeakMap<Gray, { scale: number; image: Gray }[]>();

/** Cubic enlargement, or area averaging when shrinking. The result is shared, so it must not be changed. */
export function resize(image: Gray, scale: number): Gray {
  const known = resized.get(image) ?? [];
  let entry = known.find((k) => k.scale === scale);
  if (!entry) {
    entry = { scale, image: resample(image, scale) };
    // The boards are sought at one size, the characters at one or two others.
    resized.set(image, [entry, ...known].slice(0, 3));
  }
  return entry.image;
}

function resample(image: Gray, scale: number): Gray {
  const w = Math.max(1, Math.round(image.w * scale));
  const h = Math.max(1, Math.round(image.h * scale));
  const across = taps(image.w, w, scale);
  const down = taps(image.h, h, scale);
  // Weights and source columns of all target columns, one after another.
  const weights = Float64Array.from(across.flatMap((t) => t.weights));
  const places = Int32Array.from(across.flatMap((t) => t.weights.map((_, k) => clamp(t.from + k, 0, image.w - 1))));
  const ends = new Int32Array(w);
  let used = 0;
  for (let x = 0; x < w; x++) ends[x] = used += across[x].weights.length;
  const rows = new Float32Array(w * image.h);
  for (let y = 0; y < image.h; y++) {
    const base = y * image.w;
    for (let x = 0; x < w; x++) {
      const end = ends[x];
      let sum = 0;
      for (let k = ends[x - 1] | 0; k < end; k++) sum += weights[k] * image.d[base + places[k]];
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
      const weight = weights[k];
      for (let x = 0; x < w; x++) line[x] += weight * rows[base + x];
    }
    for (let x = 0; x < w; x++) out.d[y * w + x] = clamp(Math.round(line[x]), 0, 255);
  }
  return out;
}

/** Gaussian surroundings by picture, since several depths are tried on each. */
const surroundings = new WeakMap<Gray, Int16Array>();

/** Gaussian blur, 31 pixels wide. */
function blurred(image: Gray): Int16Array {
  const known = surroundings.get(image);
  if (known) return known;
  const { w, h, d } = image;
  const r = 15;
  const kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / 50));
  const sum = kernel.reduce((s, v) => s + v, 0);
  const k = Float64Array.from(kernel, (v) => v / sum);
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
  const out = new Int16Array(w * h);
  const line = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    line.fill(0);
    for (let i = -r; i <= r; i++) {
      const base = clamp(y + i, 0, h - 1) * w;
      const v = k[r + i];
      for (let x = 0; x < w; x++) line[x] += v * rows[base + x];
    }
    for (let x = 0; x < w; x++) out[y * w + x] = Math.round(line[x]);
  }
  surroundings.set(image, out);
  return out;
}

/** Marks pixels darker than their surroundings. */
export function darker(image: Gray, by: number): Mask {
  const around = blurred(image);
  const out = gray(image.w, image.h);
  for (let i = 0; i < out.d.length; i++) out.d[i] = image.d[i] - around[i] <= -by ? 1 : 0;
  return out;
}

/** Erosion (`all`) or dilation along one axis; the window is clipped at the border. */
function slide(mask: Mask, size: number, vertical: boolean, all: boolean): Mask {
  const { w, h, d } = mask;
  const out = gray(w, h);
  const before = size >> 1;
  const after = size - before - 1;
  if (!vertical) {
    for (let base = 0; base < d.length; base += w) {
      let count = 0;
      for (let i = 0; i < Math.min(after, w); i++) count += d[base + i];
      for (let i = 0; i < w; i++) {
        if (i + after < w) count += d[base + i + after];
        if (i - before > 0) count -= d[base + i - before - 1];
        out.d[base + i] = (all ? count === Math.min(w, i + after + 1) - Math.max(0, i - before) : count > 0) ? 1 : 0;
      }
    }
    return out;
  }
  // All columns at once, since a picture lies in memory row by row.
  const counts = new Int32Array(w);
  const add = (y: number, sign: number) => {
    const base = y * w;
    for (let x = 0; x < w; x++) counts[x] += sign * d[base + x];
  };
  for (let y = 0; y < Math.min(after, h); y++) add(y, 1);
  for (let y = 0; y < h; y++) {
    if (y + after < h) add(y + after, 1);
    if (y - before > 0) add(y - before - 1, -1);
    const least = all ? Math.min(h, y + after + 1) - Math.max(0, y - before) : 1;
    const base = y * w;
    for (let x = 0; x < w; x++) out.d[base + x] = counts[x] >= least ? 1 : 0;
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
  // Joins whole runs of a row instead of single pixels: their starts, ends and parents.
  const from: number[] = [];
  const to: number[] = [];
  const parent: number[] = [];
  const row: number[] = [];
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const reach = value ? 1 : 0;
  let above = 0;
  for (let y = 0; y < h; y++) {
    const first = from.length;
    const base = y * w;
    for (let x = 0; x < w; x++) {
      if (d[base + x] !== value) continue;
      const start = x;
      while (x + 1 < w && d[base + x + 1] === value) x++;
      const run = from.push(start) - 1;
      to.push(x);
      row.push(y);
      parent.push(run);
      while (above < first && to[above] + reach < start) above++;
      for (let k = above; k < first && from[k] <= x + reach; k++) {
        const [p, q] = [root(k), root(run)];
        // The earliest run stands for all, which keeps the order of the first pixels.
        if (p < q) parent[q] = p;
        else parent[p] = q;
      }
    }
    above = first;
  }
  const found: (Blob & { right: number; down: number })[] = [];
  const index = new Int32Array(from.length);
  for (let i = 0; i < from.length; i++) {
    const [a, b, y] = [from[i], to[i], row[i]];
    const n = b - a + 1;
    const r = root(i);
    if (r === i) index[i] = found.push({ x: a, y, w: 0, h: 0, area: 0, cx: 0, cy: 0, right: b, down: y }) - 1;
    const blob = found[index[r]];
    if (a < blob.x) blob.x = a;
    if (b > blob.right) blob.right = b;
    blob.down = y;
    blob.area += n;
    blob.cx += ((a + b) * n) / 2;
    blob.cy += y * n;
  }
  return found.map(({ x, y, area, cx, cy, right, down }) => ({ x, y, w: right - x + 1, h: down - y + 1, area, cx: cx / area, cy: cy / area }));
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

/** Cubic weights for every 1/32 of a pixel. */
const CUBIC = Float64Array.from(Array.from({ length: 32 }, (_, i) => cubic(i / 32)).flat());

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
        const a = tx * 128;
        const b = ty * 128;
        const inside = ix > 0 && iy > 0 && ix + 2 < image.w && iy + 2 < image.h;
        for (let j = 0; j < 4; j++) {
          const base = (iy + j - 1) * image.w + ix - 1;
          const wy = CUBIC[b + j];
          for (let i = 0; i < 4; i++) v += CUBIC[a + i] * wy * (inside ? image.d[base + i] : at(ix + i - 1, iy + j - 1));
        }
      } else {
        v = (1 - ty) * ((1 - tx) * at(ix, iy) + tx * at(ix + 1, iy)) + ty * ((1 - tx) * at(ix, iy + 1) + tx * at(ix + 1, iy + 1));
      }
      out.d[y * w + x] = clamp(Math.round(v), 0, 255);
    }
  }
  return out;
}

/**
 * Median of a square window, with the edge pixels repeated outside.
 *
 * Keeps a histogram per column, so that the work does not grow with the
 * window (Perreault and Hebert, 2007). Sixteen coarse levels find the part of
 * the fine histogram that matters, and only that part is brought up to date.
 */
export function medianBlur(image: Gray, size: number): Gray {
  const { w, h, d } = image;
  const r = size >> 1;
  const half = (size * size + 1) / 2;
  const out = gray(w, h);
  const fine = new Uint16Array(w * 256);
  const coarse = new Uint16Array(w * 16);
  const add = (y: number, by: number) => {
    const base = clamp(y, 0, h - 1) * w;
    for (let x = 0; x < w; x++) {
      const v = d[base + x];
      fine[x * 256 + v] += by;
      coarse[x * 16 + (v >> 4)] += by;
    }
  };
  for (let y = -r - 1; y < r; y++) add(y, 1);
  const levels = new Int32Array(16);
  const counts = new Int32Array(256);
  /** Column in the middle of the window for which each part of the counts holds. */
  const at = new Int32Array(16);
  const column = (x: number) => (x < 0 ? 0 : x >= w ? w - 1 : x);
  for (let y = 0; y < h; y++) {
    add(y - r - 1, -1);
    add(y + r, 1);
    levels.fill(0);
    for (let i = -r - 1; i < r; i++) for (let k = 0, c = column(i) * 16; k < 16; k++) levels[k] += coarse[c + k];
    at.fill(-size - 1);
    for (let x = 0; x < w; x++) {
      const [gone, fresh] = [column(x - r - 1), column(x + r)];
      for (let k = 0; k < 16; k++) levels[k] += coarse[fresh * 16 + k] - coarse[gone * 16 + k];
      let below = 0;
      let part = 0;
      while (below + levels[part] < half) below += levels[part++];
      const low = part * 16;
      if (x - at[part] > r) {
        counts.fill(0, low, low + 16);
        for (let i = x - r; i <= x + r; i++) for (let k = low, c = column(i) * 256; k < low + 16; k++) counts[k] += fine[c + k];
      } else {
        for (let m = at[part] + 1; m <= x; m++) {
          const [a, b] = [column(m - r - 1) * 256, column(m + r) * 256];
          for (let k = low; k < low + 16; k++) counts[k] += fine[b + k] - fine[a + k];
        }
      }
      at[part] = x;
      let level = low;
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
  const at = ((values.length - 1) * q) / 100;
  if (values instanceof Uint8Array && values.length) {
    // Counting takes far less time than sorting a whole picture.
    const counts = new Uint32Array(256);
    for (let i = 0; i < values.length; i++) counts[values[i]]++;
    const nth = (n: number) => {
      let level = 0;
      for (let seen = counts[0]; seen <= n; seen += counts[level]) level++;
      return level;
    };
    const i = Math.floor(at);
    const low = nth(i);
    return i + 1 < values.length ? low + (nth(i + 1) - low) * (at - i) : low;
  }
  const sorted = Float64Array.from(values).sort();
  const i = Math.floor(at);
  return i + 1 < sorted.length ? sorted[i] + (sorted[i + 1] - sorted[i]) * (at - i) : sorted[i];
}
