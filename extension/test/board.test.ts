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
