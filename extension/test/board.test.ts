import assert from "node:assert/strict";
import { test } from "node:test";
import { CELL, MARGIN, SPAN, completed, findBoards, normalise, pickBoard } from "../src/vision/board.ts";
import { components, gray, medianBlur, perspective, resize, type Gray } from "../src/vision/image.ts";

function paper(w: number, h: number): Gray {
  const image = gray(w, h);
  image.d.fill(255);
  return image;
}

function drawGrid(image: Gray, x: number, y: number, cell: number) {
  for (let i = 0; i <= 9; i++) {
    for (let k = 0; k <= 9 * cell; k++) {
      image.d[(y + i * cell) * image.w + x + k] = 0;
      image.d[(y + k) * image.w + x + i * cell] = 0;
    }
  }
}

test("finds each board and takes the one at the chosen point", () => {
  const image = paper(900, 420);
  drawGrid(image, 60, 50, 32);
  drawGrid(image, 520, 60, 32);
  const boards = findBoards(image);
  for (const [point, x, y] of [[[100, 100], 60, 50], [[800, 300], 520, 60]] as const) {
    const { corners } = pickBoard(boards, [...point]);
    for (const [i, want] of [[x, y], [x + 288, y], [x + 288, y + 288], [x, y + 288]].entries())
      assert.ok(Math.hypot(corners[i][0] - want[0], corners[i][1] - want[1]) < 2.5, `${corners[i]} is not ${want}`);
  }
  assert.deepEqual(findBoards(paper(400, 300)), []);
});

test("a warped board lands on fixed cells", () => {
  const image = paper(420, 420);
  drawGrid(image, 60, 50, 32);
  const canvas = normalise(image, [[60, 50], [348, 50], [348, 338], [60, 338]]);
  assert.equal(canvas.w, SPAN * CELL);
  const y = (MARGIN + 4.5) * CELL;
  for (let i = 0; i <= 9; i++) assert.ok(canvas.d[y * canvas.w + (MARGIN + i) * CELL] < 120);
  assert.ok(canvas.d[y * canvas.w + (MARGIN + 4.5) * CELL] > 240);
});

test("image operations", () => {
  const back = perspective([[0, 0], [2, 0], [2, 2], [0, 2]], [[10, 20], [14, 20], [14, 24], [10, 24]]);
  assert.ok(Math.abs(back[2] - 10) < 1e-9 && Math.abs(back[0] - 2) < 1e-9);
  const image = paper(9, 9);
  image.d[40] = 0;
  assert.ok(medianBlur(image, 3).d.every((v) => v === 255));
  assert.equal(resize(image, 1 / 9).d[0], Math.round((255 * 80) / 81));
  const marks = { ...image, d: image.d.map((v) => Number(v === 0)) };
  assert.deepEqual(components(marks, 1), [{ x: 4, y: 4, w: 1, h: 1, area: 1, cx: 4, cy: 4 }]);
});

test("fast filters agree with plain ones", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const [w, h, size] of [[23, 31, 9], [40, 12, 61], [1, 17, 3], [64, 50, 21]]) {
    const image = gray(w, h);
    const marks = gray(w, h);
    for (let i = 0; i < image.d.length; i++) [image.d[i], marks.d[i]] = [random(256), random(5) < 2 ? 1 : 0];
    const r = size >> 1;
    const at = (x: number, y: number) => image.d[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    const blurred = medianBlur(image, size);
    for (let i = 0; i < image.d.length; i += 7) {
      const around: number[] = [];
      for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) around.push(at((i % w) + x, Math.floor(i / w) + y));
      assert.equal(blurred.d[i], around.sort((a, b) => a - b)[around.length >> 1]);
    }
    for (const value of [0, 1] as const) {
      // Spreads the lowest number over each connected part.
      const part = Array.from(marks.d, (v, i) => (v === value ? i : -1));
      for (let changed = true; changed; ) {
        changed = false;
        part.forEach((p, i) => {
          if (p < 0) return;
          for (let y = -1; y <= 1; y++)
            for (let x = -1; x <= 1; x++) {
              const [nx, ny] = [(i % w) + x, Math.floor(i / w) + y];
              if ((!value && x && y) || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
              const near = part[ny * w + nx];
              if (near >= 0 && near < part[i]) [part[i], changed] = [near, true];
            }
        });
      }
      const firsts = [...new Set(part.filter((p) => p >= 0))].sort((a, b) => a - b);
      assert.deepEqual(components(marks, value).map((c) => c.area), firsts.map((f) => part.filter((p) => p === f).length));
    }
  }
});

test("a cut board is completed to nine files and ranks", () => {
  const image = paper(200, 200);
  // Six files and six ranks from the upper right corner, cut at the left and below.
  for (let i = 0; i < 7; i++) {
    for (let k = 20; k < 173; k++) image.d[(20 + 24 * i) * 200 + k] = image.d[k * 200 + 28 + 24 * i] = 0;
  }
  image.d[95 * 200 + 8] = 0;
  const [{ corners }] = findBoards(image);
  for (const [i, [x, y]] of [[-44, 20], [172, 20], [172, 236], [-44, 236]].entries())
    assert.ok(Math.hypot(corners[i][0] - x, corners[i][1] - y) < 2.5, `${corners[i]}`);
  const whole = completed(image, corners);
  assert.ok(whole.corners[0][0] > 12);
  assert.equal(whole.image.d[95 * whole.image.w + 8], 0);
});
