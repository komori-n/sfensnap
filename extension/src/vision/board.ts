/** Finds the 9x9 grid and warps the diagram to a fixed cell size. */

import { components, contours, crop, gray, darker, dilate, perspective, resize, runs, transpose, warp, median, type Gray, type Mask, type Point } from "./image.ts";

export const CELL = 40;
/** Cells kept on each side of the board. */
export const MARGIN = 3.5;
export const SPAN = 16;

/** Upper left, upper right, lower right and lower left corner of the board. */
export type Corners = [Point, Point, Point, Point];

export interface Candidate {
  score: number;
  corners: Corners;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function columnMeans(mask: Mask): Float64Array {
  const out = new Float64Array(mask.w);
  for (let y = 0; y < mask.h; y++) for (let x = 0; x < mask.w; x++) out[x] += mask.d[y * mask.w + x];
  return out.map((v) => v / mask.h);
}

/** Lines out of eight that cross a box where a board would have them. */
function ruled(profile: Float64Array): number {
  const cell = profile.length / 9;
  return range(8).filter((i) => {
    const part = profile.slice(Math.trunc((i + 1 - 0.22) * cell), Math.trunc((i + 1 + 0.22) * cell));
    return Math.max(...part) > 0.38;
  }).length;
}

/**
 * Part of a box that is ruled like a board, or null.
 *
 * Print that touches the frame widens the box beyond the board.
 */
function trimmed(profile: Float64Array): [number, number] | null {
  const n = profile.length;
  const cuts = range(25).map((i) => [Math.trunc(i / 5), i % 5]).sort((p, q) => p[0] + p[1] - q[0] - q[1]);
  for (const [a, b] of cuts) {
    const [lo, hi] = [Math.floor((n * a * 3) / 100), n - Math.floor((n * b * 3) / 100)];
    if (ruled(profile.slice(lo, hi)) === 8) return [lo, hi];
  }
  return null;
}

type Box = [number, number, number, number];

/** Boxes whose inside is crossed by evenly spaced lines. */
function grids(image: Gray, dilation: number, depth: number, trim: boolean): Box[] {
  const ink = darker(image, depth);
  const across = runs(ink, 20, false);
  const down = runs(ink, 20, true);
  for (let i = 0; i < across.d.length; i++) across.d[i] |= down.d[i];
  const joined = dilate(across, dilation, dilation);
  return contours(joined).flatMap(([x, y, w, h]): Box[] => {
    if (Math.min(w, h) < 135 || w / h <= 0.62 || w / h >= 1.3) return [];
    const patch = crop(joined, x, y, w, h);
    const [columns, rows] = [columnMeans(patch), columnMeans(transpose(patch))];
    if (!trim) return Math.min(ruled(columns), ruled(rows)) >= 6 ? [[x, y, w, h]] : [];
    const [c, r] = [trimmed(columns), trimmed(rows)];
    return c && r ? [[x + c[0], y + r[0], c[1] - c[0], r[1] - r[0]]] : [];
  });
}

/** Score, offset and pitch of ten equally spaced lines near an estimate. */
function lattice(profile: Float64Array, start: number, length: number): [number, number, number] {
  // A frame may enclose the board and a caption, so allow a smaller board.
  const first = start - (length / 9) * 0.35;
  const low = (length / 9) * 0.72;
  const step = ((length / 9) * 0.3) / 99;
  let best: [number, number, number] = [-1, first, low];
  for (let at = first; at < start + length * 0.3; at += 0.5) {
    if (Math.round(at) < 0) continue;
    for (let j = 0; j < 100; j++) {
      const pitch = low + step * j;
      if (Math.round(at + 9 * pitch) >= profile.length) break;
      let sum = 0;
      let least = Infinity;
      for (let i = 0; i < 10; i++) {
        const v = profile[Math.round(at + i * pitch)];
        sum += v;
        if (v < least) least = v;
      }
      const score = sum + 2 * least;
      if (score > best[0]) best = [score, at, pitch];
    }
  }
  return best;
}

/**
 * Shifts a board by whole cells to where its crossing lines run.
 *
 * A stand as deep as one cell adds an edge that looks like another rank, but
 * the files do not continue through it.
 */
function align(ink: Mask, start: Corners): Corners {
  const cell = 24;
  const pad = 2;
  const a = pad * cell;
  const b = (pad + 9) * cell;
  const n = (2 * pad + 9) * cell;
  const bright: Gray = { ...ink, d: ink.d.map((v) => v * 255) };
  let corners = start;
  for (const axis of [0, 1]) {
    const back = perspective([[a, a], [b, a], [b, b], [a, b]], corners);
    let flat = warp(bright, back, n, n, 0, false);
    if (axis) flat = transpose(flat);
    const depth = range(9 + 2 * pad).map((j) =>
      median(
        range(8).map((i) => {
          const x = a + (i + 1) * cell;
          let sum = 0;
          for (let y = j * cell + 4; y < (j + 1) * cell - 3; y++) sum += Math.max(...flat.d.subarray(y * n + x - 2, y * n + x + 3));
          return sum / (cell - 7) / 255;
        }),
      ),
    );
    const totals = range(2 * pad + 1).map((i) => depth.slice(i, i + 9).reduce((s, v) => s + v, 0));
    const best = totals.indexOf(Math.max(...totals));
    if (best !== pad && totals[best] > totals[pad] + 0.38) {
      const [from, to] = axis ? [corners[0], corners[1]] : [corners[0], corners[3]];
      const shift = [0, 1].map((k) => ((to[k] - from[k]) / 9) * (best - pad));
      corners = corners.map(([x, y]) => [x + shift[0], y + shift[1]]) as Corners;
    }
  }
  return corners;
}

/** Candidate boards, best first. */
export function findBoards(image: Gray): Candidate[] {
  const scale = 1200 / Math.max(image.w, image.h);
  const big = resize(image, scale);
  let boxes: Box[] = [];
  let floor = 8;
  // The pale grid of a spreadsheet joins the board to its surroundings.
  for (const [depth, faint, trim] of [[12, 8, false], [48, 48, false], [12, 8, true], [48, 48, true]] as const) {
    if (boxes.length) break;
    floor = faint;
    for (const dilation of [5, 3, 9]) if (!boxes.length) boxes = grids(big, dilation, depth, trim);
  }
  const ink = darker(big, floor);
  // Pale lines may go on beyond the board, dark ones do not.
  const dark = darker(big, 48);
  const turned = transpose(ink);
  const found = boxes.map(([x, y, w, h]) => {
    const scores: number[] = [];
    // Start, end and middle of the lines in the first and second half.
    const fits: [number, number, number][][] = [];
    for (const [axis, [s, n, t0, m0]] of [[x, w, y, h], [y, h, x, w]].entries()) {
      const source = axis ? turned : ink;
      const t = Math.max(t0, 0);
      const m = Math.min(m0, source.h - t);
      const fit = (low: number, high: number): [number, [number, number, number]] => {
        const line = runs(crop(source, 0, low, source.w, high - low), Math.max(3, Math.floor(m / 24)), true);
        const [score, at, pitch] = lattice(columnMeans(dilate(line, 3, 1)), s, n);
        return [score / 12, [at, at + 9 * pitch, (low + high) / 2]];
      };
      const middle = t + Math.floor(m / 2);
      const whole = fit(t, t + m);
      const halves = [fit(t, middle), fit(middle, t + m)];
      const tilted = (halves[0][0] + halves[1][0]) / 2 > whole[0] * 1.15;
      scores.push(tilted ? Math.min(halves[0][0], halves[1][0]) : whole[0]);
      // Follow a small tilt only where it explains the lines better.
      fits.push(halves.map(([, f]) => (tilted ? f : [whole[1][0], whole[1][1], f[2]])));
    }
    const edge = (axis: number, end: number) => {
      const [a, b] = fits[axis];
      const slope = (b[end] - a[end]) / (b[2] - a[2]);
      return [a[end] - slope * a[2], slope];
    };
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([ex, ey]): Point => {
      const [cx, sx] = edge(0, ex);
      const [cy, sy] = edge(1, ey);
      const px = (cx + sx * cy) / (1 - sx * sy);
      return [px, cy + sy * px];
    }) as Corners;
    return { score: Math.min(...scores), corners: align(dark, align(ink, corners)).map(([a, b]) => [a / scale, b / scale]) as Corners };
  });
  found.sort((a, b) => b.score - a.score);
  const largest = Math.max(0, ...found.map((f) => cellSize(f.corners)));
  if (largest * 9 < Math.max(image.w, image.h) / 2) {
    const part = cutBoard(image);
    // Without its missing squares only a single cell would look like a board.
    if (part && largest < 0.6 * part.pitch[0]) return [{ score: 1, corners: part.corners }];
  }
  return found;
}

/** A board of which only some files or ranks are printed. */
interface Part {
  /** Corners of the whole board, partly outside the diagram. */
  corners: Corners;
  pitch: [number, number];
  /** Left, top, right and bottom of the printed lines. */
  box: number[];
  /** Files or ranks cut off at the left, top, right and bottom. */
  missing: [number, number, number, number];
}

/** Finds a board whose lines run on past its last square, as a crop leaves them. */
function cutBoard(image: Gray): Part | null {
  const scale = 1200 / Math.max(image.w, image.h);
  const ink = darker(resize(image, scale), 12);
  // Lines cross several squares, strokes of characters do not.
  const across = runs(ink, 240, false);
  const down = runs(ink, 240, true);
  const both = { ...across, d: across.d.map((v, i) => v | down.d[i]) };
  const parts = components(dilate(both, 5, 5), 1);
  if (!parts.length) return null;
  const { x, y, w, h } = parts.reduce((best, c) => (c.w * c.h > best.w * best.h ? c : best));
  const spans: { from: number; to: number; pitch: number; before: number; after: number; low: number; high: number }[] = [];
  for (const [means, start, size] of [
    [columnMeans(crop(down, x, y, w, h)), x, w],
    [columnMeans(transpose(crop(across, x, y, w, h))), y, h],
  ] as const) {
    const at: number[] = [];
    let group: number[] = [];
    for (let i = 0; i <= size; i++) {
      if (i < size && Math.max(...means.slice(Math.max(0, i - 2), i + 3)) > 0.6) group.push(i);
      else if (group.length) {
        at.push((group[0] + group[group.length - 1]) / 2);
        group = [];
      }
    }
    const steps = at.slice(1).map((v, i) => v - at[i]);
    if (steps.length < 4 || steps.length > 9 || Math.max(...steps) > 1.12 * Math.min(...steps)) return null;
    const last = at[at.length - 1];
    const pitch = (last - at[0]) / steps.length;
    const ends = [at[0] / pitch, (size - 1 - last) / pitch];
    const lost = 9 - steps.length;
    const [short, long] = [Math.min(...ends), Math.max(...ends)];
    // Lines end at the frame of the board and stick out where it is cut.
    if (lost && (long < 0.08 || long < 2 * short || long > 1)) return null;
    const first = ends[0] > ends[1];
    spans.push({ from: start + at[0], to: start + last, pitch, before: first ? lost : 0, after: first ? 0 : lost, low: start, high: start + size });
  }
  const [c, r] = spans;
  const ratio = c.pitch / r.pitch;
  if (!(c.before || c.after || r.before || r.after) || ratio <= 0.8 || ratio >= 1.25) return null;
  const [x0, x1] = [c.from - c.before * c.pitch, c.to + c.after * c.pitch].map((v) => v / scale);
  const [y0, y1] = [r.from - r.before * r.pitch, r.to + r.after * r.pitch].map((v) => v / scale);
  return {
    corners: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
    pitch: [c.pitch / scale, r.pitch / scale],
    box: [c.before ? c.low : c.from, r.before ? r.low : r.from, c.after ? c.high : c.to, r.after ? r.high : r.to].map((v) => v / scale),
    missing: [c.before, r.before, c.after, r.after],
  };
}

/** Draws the missing squares, moving what stands beside a cut out of the way. */
export function completed(image: Gray, corners: Corners): { image: Gray; corners: Corners } {
  const part = cellSize(corners) * 9 < Math.max(image.w, image.h) / 2 ? null : cutBoard(image);
  if (!part || part.corners.flat().some((v, i) => Math.abs(v - corners.flat()[i]) > 0.3 * part.pitch[0])) return { image, corners };
  const [px, py] = part.pitch;
  const [left, top, right, bottom] = part.missing.map((n, i) => Math.ceil(n * (i % 2 ? py : px)));
  const [x0, y0, x1, y1] = part.box.map(Math.round);
  const { w, h } = image;
  const out = gray(w + left + right, h + top + bottom);
  const paper = median(image.d);
  out.d.fill(paper);
  const fill = (x: number, y: number, x2: number, y2: number, value: number) => {
    for (let v = Math.max(0, y); v < Math.min(out.h, y2); v++) out.d.fill(value, v * out.w + Math.max(0, x), v * out.w + Math.min(out.w, x2));
  };
  const copy = (sx: number, sy: number, sx2: number, sy2: number, x: number, y: number) => {
    for (let v = sy; v < sy2; v++) out.d.set(image.d.subarray(v * w + sx, v * w + sx2), (y + v - sy) * out.w + x);
  };
  copy(0, 0, w, h, left, top);
  // Hands beside a cut edge keep their distance to the completed board.
  if (left) {
    fill(0, top, left + x0, top + h, paper);
    copy(0, 0, x0, h, 0, top);
  }
  if (right) {
    fill(left + x1, top, out.w, top + h, paper);
    copy(x1, 0, w, h, left + x1 + right, top);
  }
  if (top) {
    fill(left + x0, 0, left + x1, top + y0, paper);
    copy(x0, 0, x1, y0, left + x0, 0);
  }
  if (bottom) {
    fill(left + x0, top + y1, left + x1, out.h, paper);
    copy(x0, y1, x1, h, left + x0, top + y1 + bottom);
  }
  const whole = part.corners.map(([x, y]) => [x + left, y + top]) as Corners;
  const [[a, b], , [c, d]] = whole;
  const [cutLeft, cutTop, cutRight, cutBottom] = part.missing;
  const spansOf = (hidden: boolean, from: number, to: number, before: number, after: number, low: number, high: number) =>
    (hidden ? [[from, to]] : [...(before ? [[from, low]] : []), ...(after ? [[high, to]] : [])]).map((s) => s.map(Math.round));
  for (let i = 0; i < 10; i++) {
    const x = Math.round(a + ((c - a) * i) / 9);
    const y = Math.round(b + ((d - b) * i) / 9);
    for (const [lo, hi] of spansOf(i < cutLeft || i > 9 - cutRight, b, d, top, bottom, top + y0, top + y1)) fill(x, lo, x + 1, hi + 1, 0);
    for (const [lo, hi] of spansOf(i < cutTop || i > 9 - cutBottom, a, c, left, right, left + x0, left + x1)) fill(lo, y, hi + 1, y + 1, 0);
  }
  return { image: out, corners: whole };
}

export const middle = (corners: Corners): Point => [
  corners.reduce((s, c) => s + c[0], 0) / 4,
  corners.reduce((s, c) => s + c[1], 0) / 4,
];

export const cellSize = (corners: Corners) => Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]) / 9;

/** The clear board that lies closest to a point. */
export function pickBoard(boards: Candidate[], [x, y]: Point): Candidate {
  const distance = (b: Candidate) => {
    const [cx, cy] = middle(b.corners);
    return Math.hypot(cx - x, cy - y);
  };
  const good = boards.filter((b) => b.score > 0.9 * boards[0].score);
  return good.reduce((best, b) => (distance(b) < distance(best) ? b : best));
}

/** Left, top, width and height in board cells. */
export type Window = [number, number, number, number];

/** Warps a window around the board to a fixed cell size. */
export function normalise(image: Gray, corners: Corners, cell = CELL, window: Window = [-MARGIN, -MARGIN, SPAN, SPAN]): Gray {
  const side = cellSize(corners);
  let shrink = 1;
  let source = image;
  if (side > cell * 1.2) {
    shrink = (cell * 1.1) / side;
    source = resize(image, shrink);
  }
  const [left, top, width, height] = window;
  const x = -left * cell;
  const y = -top * cell;
  const n = 9 * cell;
  const back = perspective([[x, y], [x + n, y], [x + n, y + n], [x, y + n]], corners.map(([a, b]) => [a * shrink, b * shrink]) as Point[]);
  return warp(source, back, Math.round(width * cell), Math.round(height * cell), median(source.d), true);
}
