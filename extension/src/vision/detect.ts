/** Turns the maps of the character detector into characters. */

import { CELL, MARGIN, cellSize, normalise, type Corners, type Window } from "./board.ts";
import { CLASSES, HAND, type Char } from "./chars.ts";
import { median, type Gray } from "./image.ts";

const STRIDE = 4;

/** Class, orientation and size maps, one after another, for a grey image. */
export type Net = (image: Gray) => Promise<Float32Array>;

export async function characters(net: Net, canvas: Gray, packed = false): Promise<Char[]> {
  const out = await net(canvas);
  const w = canvas.w / STRIDE;
  const h = canvas.h / STRIDE;
  const area = w * h;
  const n = CLASSES.length;
  const p = new Float32Array(n * area);
  // Map by map, as they lie in memory.
  const top = new Float32Array(area).fill(-Infinity);
  const sum = new Float64Array(area);
  for (let k = 0, at = 0; k < n; k++) for (let i = 0; i < area; i++, at++) if (out[at] > top[i]) top[i] = out[at];
  for (let k = 0, at = 0; k < n; k++) for (let i = 0; i < area; i++, at++) sum[i] += p[at] = Math.exp(out[at] - top[i]);
  for (let k = 0, at = 0; k < n; k++) for (let i = 0; i < area; i++, at++) p[at] /= sum[i];
  // Only the neighbourhoods of peaks need more than the background map.
  const mirror = (v: number, size: number) => (v < 0 ? -v : v >= size ? 2 * size - 2 - v : v);
  const smooth = (k: number, x: number, y: number) => {
    let sum = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) sum += p[k * area + mirror(y + j, h) * w + mirror(x + i, w)];
    return sum / 9;
  };
  // The raw map separates small neighbours; the smooth one breaks ties.
  const score = new Float32Array(area);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) score[y * w + x] = 1 - (p[y * w + x] + smooth(0, x, y)) / 2;
  const found: Char[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const at = y * w + x;
      if (score[at] <= 0.12) continue;
      let peak = true;
      let [weight, sx, sy] = [0, 0, 0];
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const near = at + j * w + i;
          if (score[near] > score[at]) peak = false;
          const v = 1 - p[near];
          weight += v;
          sx += v * (x + i);
          sy += v * (y + j);
        }
      }
      if (!peak) continue;
      let k = 1;
      let level = -1;
      for (let c = 1; c < n; c++) {
        const v = smooth(c, x, y);
        if (v > level) [k, level] = [c, v];
      }
      const turn = 1 / (1 + Math.exp(-out[n * area + at]));
      const unit = STRIDE / CELL;
      found.push({
        x: (sx / weight + 0.5) * unit - MARGIN,
        y: (sy / weight + 0.5) * unit - MARGIN,
        size: (16 * Math.exp(Math.min(1.5, Math.max(-1.5, out[(n + 1) * area + at])))) / CELL,
        name: CLASSES[k],
        p: Math.max(p[k * area + at], level),
        rot: turn > 0.5,
        pRot: Math.max(turn, 1 - turn),
      });
    }
  }
  const digit = (c: Char) => c.name.length === 1 && "0123456789".includes(c.name);
  const kept: Char[] = [];
  for (const c of found.sort((a, b) => b.p - a.p)) {
    const apart = (k: Char) => {
      const size = Math.min(c.size, k.size);
      const across = Math.abs(c.x - k.x);
      const level = Math.abs(c.y - k.y) < 0.12 * c.size;
      // Interfaces fan out equal pieces so that they overlap.
      if (packed && c.name === k.name && HAND.includes(c.name) && level) return across > 0.2 * size + 0.06;
      // Digits of one number stand half a size apart.
      if (digit(c) && digit(k) && level) return across > 0.36 * size;
      return across + Math.abs(c.y - k.y) > 0.42 * size + 0.06;
    };
    if (kept.every(apart)) kept.push(c);
  }
  return kept;
}

const ZOOM = 64;
/** For print about a quarter of a cell high. */
const FINE = 96;
/** Left, right, above and below the board, overlapping it by half a cell. */
const STRIPS: Window[] = [[-3.5, -3.5, 4, 16], [8.5, -3.5, 4, 16], [-0.5, -3.5, 10, 4], [-0.5, 8.5, 10, 4]];

/** Characters around the board, read at a larger scale. */
export async function enlarged(net: Net, image: Gray, corners: Corners, zoom = ZOOM): Promise<Char[]> {
  const found: Char[] = [];
  const strip = new Map<Char, Window>();
  const ratio = zoom / CELL;
  for (const window of STRIPS) {
    for (const c of await characters(net, normalise(image, corners, zoom, window), true)) {
      c.x = (c.x + MARGIN) / ratio + window[0];
      c.y = (c.y + MARGIN) / ratio + window[1];
      c.size /= ratio;
      if (0 < c.x && c.x < 9 && 0 < c.y && c.y < 9) continue;
      found.push(c);
      strip.set(c, window);
    }
  }
  // The strips overlap at the corners, where an edge may shift a reading.
  const unique: Char[] = [];
  for (const c of found.sort((a, b) => b.p - a.p)) {
    const reach = (u: Char) => (strip.get(c) === strip.get(u) ? 0.1 * u.size + 0.02 : 0.3 * u.size + 0.04);
    if (unique.every((u) => Math.hypot(c.x - u.x, c.y - u.y) >= reach(u))) unique.push(c);
  }
  const text = unique.filter((c) => (HAND + "持駒").includes(c.name)).map((c) => c.size);
  if (zoom < FINE && text.length > 1 && median(text) < 0.36 && cellSize(corners) > ZOOM) return enlarged(net, image, corners, FINE);
  return unique;
}
