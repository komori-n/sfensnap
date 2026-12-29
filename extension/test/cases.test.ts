/** The port must agree with every input of tools/test_reader.py. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Char } from "../src/vision/chars.ts";
import { audit, interpret, squaresOf, type Sides } from "../src/vision/hands.ts";

type Row = [number, number, number, string, number, boolean];
type Outcome = { flip: boolean } & Record<"b" | "w", { status: string; hand: Record<string, number> }>;
const cases: { chars: Row[]; before: Outcome; after: Outcome }[] = JSON.parse(
  readFileSync(new URL("fixtures/cases.json", import.meta.url), "utf8"),
);

const view = (sides: Sides, flip: boolean) => ({
  flip,
  b: { status: sides.b.status, hand: sides.b.hand },
  w: { status: sides.w.status, hand: sides.w.hand },
});
const strip = ({ flip, b, w }: Outcome) => ({ flip, b: { status: b.status, hand: b.hand }, w: { status: w.status, hand: w.hand } });

test("reads the same hands as the Python reader", () => {
  assert.ok(cases.length > 30);
  for (const [i, { chars: rows, before, after }] of cases.entries()) {
    const chars = rows.map(([x, y, size, name, p, rot]): Char => ({ x, y, size, name, p, rot }));
    const { sides, flip } = interpret(chars);
    assert.deepEqual(view(sides, flip), strip(before), `case ${i}`);
    audit(sides, squaresOf(chars));
    assert.deepEqual(view(sides, flip), strip(after), `case ${i} after the totals`);
  }
});
