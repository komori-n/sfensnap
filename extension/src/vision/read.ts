/** Reads one diagram from grey pixels. */

import { CELL, cellSize, completed, findBoards, normalise, pickBoard, type Candidate, type Corners } from "./board.ts";
import { within, type Char } from "./chars.ts";
import { characters, enlarged, type Net } from "./detect.ts";
import { audit, interpret, same as sameHand, squaresOf, type Interpretation, type Squares } from "./hands.ts";
import type { Gray, Point } from "./image.ts";
import { combine, turnWord } from "./text.ts";

/** What the detector saw, before any decision about whose pieces they are. */
export interface Scan {
  corners: Corners;
  canvas: Gray;
  chars: Char[];
  small: Char[] | null;
  /** Characters around the board, read at the larger scale. */
  closer: () => Promise<Char[]>;
}

export interface Reading extends Interpretation {
  squares: Squares;
}

export async function scan(net: Net, original: Gray, corners: Corners): Promise<Scan> {
  const { image, corners: whole } = completed(original, corners);
  const canvas = normalise(image, whole);
  let chars = await characters(net, canvas);
  let small: Char[] | null = null;
  if (cellSize(whole) > CELL * 1.15) {
    small = await enlarged(net, image, whole);
    chars = combine(chars, small);
  }
  let zoomed = small;
  return { corners, canvas, chars, small, closer: async () => (zoomed ??= await enlarged(net, image, whole)) };
}

/**
 * Interprets and checks a scan, with a closer look where that fails.
 *
 * The larger scale keeps small print apart. It replaces the first reading only
 * if it leaves no doubt. Where the totals prove nothing, both have to agree.
 *
 * `view` is the direction chosen by the user: whether gote sits at the bottom.
 */
export async function decide({ chars, canvas, small, closer }: Scan, view?: boolean): Promise<Reading> {
  // Interpretation attaches counts to characters, so work on copies.
  const copy = (list: Char[]) => list.map((c) => ({ ...c, count: undefined }));
  const attempt = (given: Char[], zoomed: Char[] | null) => {
    const result = interpret(given, canvas, zoomed, view);
    const squares = squaresOf(given);
    const left = audit(result.sides, squares);
    const word = turnWord(given);
    if (word) result.texts.push(word);
    return { ...result, squares, left };
  };
  const first = attempt(copy(chars), small && copy(small));
  const held = (r: Reading) => r.sides.b.status === "hold" || r.sides.w.status === "hold";
  if (!held(first) && first.left && Object.values(first.left).every((n) => n === 0)) return first;
  const second = attempt([...copy(chars).filter((c) => within(c)), ...copy(await closer())], null);
  // Print too small for the first reading leaves no trace in it.
  const doubtful = held(first) || (["b", "w"] as const).some((k) => first.sides[k].status === "absent" && second.sides[k].status !== "absent");
  const written = [second.sides.b, second.sides.w].some((s) => s.text && !s.text.startsWith("台:"));
  if (doubtful && written && !held(second)) return second;
  for (const k of ["b", "w"] as const) {
    const [side, other] = [first.sides[k], second.sides[k]];
    const differs = other.status !== "absent" && other.sure && Object.keys(other.hand).length > 0 && !sameHand(side.hand, other.hand);
    if (side.status !== "read" || !differs || first.flip !== second.flip) continue;
    side.others.push(other.hand);
    [side.status, side.reason] = ["hold", "拡大すると読みが変わる"];
  }
  return first;
}

export function locate(image: Gray, near?: Point): { boards: Candidate[]; best: Candidate | null } {
  const boards = findBoards(image);
  return { boards, best: boards.length ? pickBoard(boards, near ?? [image.w / 2, image.h / 2]) : null };
}
