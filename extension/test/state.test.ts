import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSfen, toSfen } from "../src/shogi/position.ts";
import {
  acceptBoard, acceptHand, blankState, fromReading, handsOf, issues, missing, setHand, setSquare, setTurn, swapHands, swapSides, takeMissing, toPosition, turnAround, turnFrom,
} from "../src/app/state.ts";
import type { Char } from "../src/vision/chars.ts";
import { turnWord } from "../src/vision/text.ts";
import type { Side } from "../src/vision/hands.ts";
import type { Reading } from "../src/vision/read.ts";

const side = (given: Partial<Side> = {}): Side => ({
  status: "absent", hand: {}, text: "", reason: "", others: [], sure: true, piled: new Set(), adrift: false, inferred: false, ...given,
});

function reading(sfen: string, given: Partial<Reading> = {}, doubt = -1): Reading {
  const flip = given.flip ?? false;
  const squares: Reading["squares"] = new Map();
  parseSfen(sfen).board.forEach((p, i) => {
    if (p) squares.set(flip ? 80 - i : i, { name: p.name, rot: (p.owner === "w") !== flip, p: i === doubt ? 0.6 : 1, pRot: 1 });
  });
  return { sides: { b: side(), w: side() }, flip, directed: true, texts: [], squares, ...given };
}

const PROBLEM = "4k4/9/4P4/9/9/9/9/9/9 b - 1";
const gold = side({ status: "read", hand: { 金: 1 }, text: "持駒金" });
const fields = (r: ReturnType<typeof fromReading>) => issues(r).map((i) => i.field);

test("a problem without a defender's hand gets the rest, without a warning when it is known to be one", () => {
  const plain = fromReading(reading(PROBLEM, { sides: { b: gold, w: side() } }));
  // Unread, the hand holds the rest but is still pointed out.
  assert.deepEqual(fields(plain), ["w"]);
  assert.equal(handsOf(plain).w.歩, 17);
  const chosen = acceptHand(plain, "w");
  assert.deepEqual(fields(chosen), []);
  assert.equal(toSfen(toPosition(chosen)), "4k4/9/4P4/9/9/9/9/9/9 b G2r2b3g4s4n4l17p 1");
  const titled = fromReading(reading(PROBLEM, { sides: { b: gold, w: side() } }), "1手詰");
  assert.deepEqual(fields(titled), []);
  assert.equal(handsOf(titled).w.歩, 17);
  // An attacker's label alone also appears in the middle of a solution.
  const labelled = fromReading(reading(PROBLEM, { sides: { b: gold, w: side() }, texts: ["攻方持駒金"] }));
  assert.deepEqual(fields(labelled), ["w"]);
});

test("the written rest follows later corrections", () => {
  const state = fromReading(reading(PROBLEM, { sides: { b: gold, w: side({ status: "rest", text: "持駒残り全部" }) } }));
  assert.equal(handsOf(state).w.金, 3);
  assert.equal(handsOf(setHand(state, "b", { 金: 2 })).w.金, 2);
});

test("a hand that failed to read holds the rest and is pointed out", () => {
  const failed = side({ status: "hold", text: "持駒?", reason: "低い確信度 0.40" });
  assert.deepEqual(fields(fromReading(reading(PROBLEM, { sides: { b: gold, w: failed } }), "3手詰")), ["w"]);
  assert.deepEqual(fields(fromReading(reading(PROBLEM), "3手詰")), ["b"]);
  const none = side({ status: "read", text: "持駒なし" });
  assert.deepEqual(handsOf(fromReading(reading(PROBLEM, { sides: { b: gold, w: none } }), "3手詰")).w, {});
});

test("choosing the near side settles the board and the hands at once", () => {
  const sfen = "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPP1/1B5R1/LNSGKGSN1 b - 1";
  const held = side({ status: "hold", hand: { 香: 1, 歩: 1 }, text: "台:香歩", reason: "向きが不明", adrift: true });
  const state = fromReading(reading(sfen, { directed: false, sides: { b: held, w: side({ status: "hold", adrift: true }) } }));
  assert.equal(fields(state)[0], "view");
  const turned = turnAround(state, true, null);
  assert.equal(turned.directed, true);
  // The rest goes to whoever is gote now, which here is the same as what was read.
  assert.deepEqual([turned.hands.b.status, turned.hands.w.status], ["check", "rest"]);
  assert.deepEqual(handsOf(turned).w, { 香: 1, 歩: 1 });
  assert.equal(turned.board[80 - 4]!.owner, "b");
  assert.equal(turned.board[0], null);
  assert.deepEqual(turnAround(turned, false, null).board, state.board);
});

test("naming the near side after a change keeps labelled hands with their owner", () => {
  const silver = side({ status: "read", hand: { 銀: 2 }, text: "持駒銀二" });
  const seen = (flip: boolean, b: Side, w: Side) => fromReading(reading(flip ? "9/9/9/9/9/9/4p4/9/4K4 b - 1" : PROBLEM, { flip, directed: false, sides: { b, w } }));
  const before = seen(false, gold, silver);
  const state = setHand(before, "b", { 金: 2 });
  const labelled = turnAround(state, true, seen(true, gold, silver), true, before);
  assert.deepEqual(handsOf(labelled), { b: { 金: 2 }, w: { 銀: 2 } });
  assert.equal(labelled.flip, true);
  assert.equal(labelled.board[80 - 4]!.owner, "b");
  // Hands told apart only by where they lie go with the side.
  const placed = turnAround(state, true, seen(true, silver, gold), true, before);
  assert.deepEqual(handsOf(placed), { b: { 銀: 2 }, w: { 金: 2 } });
});

test("a view from gote gives the same position", () => {
  const sfen = "l3k2nl/3+R5/p1pp1pppp/9/9/2P6/P2P1PPPP/2+n2+l3/LN1GK1SN1 b - 1";
  assert.deepEqual(fromReading(reading(sfen, { flip: true })).board, parseSfen(sfen).board);
});

test("missing pieces can go to one hand", () => {
  const sfen = "lnsgkgsnl/1r7/ppppppppp/9/9/9/PPPPPP1PP/7R1/LNSGKGSNL b - 1";
  let state = fromReading(reading(sfen, { sides: { b: side({ status: "read", hand: { 角: 1 }, text: "台:角" }), w: side() } }));
  assert.deepEqual(missing(state), {});
  assert.deepEqual(handsOf(state).w, { 角: 1, 歩: 1 });
  state = setHand(state, "w", {});
  assert.deepEqual(missing(state), { 角: 1, 歩: 1 });
  state = takeMissing(state, "w");
  assert.deepEqual(state.hands.w.hand, { 角: 1, 歩: 1 });
  assert.deepEqual(fields(state), []);
  assert.equal(toPosition(setTurn(state, "w")).turn, "w");
});

test("doubtful squares are pointed out", () => {
  const state = setTurn(acceptHand(acceptHand(fromReading(reading(PROBLEM, {}, 4)), "b"), "w"), "b");
  assert.deepEqual(fields(state), ["board"]);
  assert.deepEqual(fields(acceptBoard(state)), []);
});

test("captions tell whose turn it is", () => {
  assert.equal(turnFrom(["図は▲6八飛ま?"]).turn, "w");
  assert.equal(turnFrom(["図は△4五角まで"]).turn, "b");
  assert.equal(turnFrom(["▲先手 角歩"]).turn, null);
  assert.equal(turnFrom(["後手番"]).turn, "w");
});

test("an unknown turn is sente's, and unread hands can be copied", () => {
  const state = fromReading(reading(PROBLEM));
  assert.equal(state.turn, "b");
  assert.deepEqual(fields(state), ["b", "w"]);
  assert.equal(toSfen(toPosition(state)), "4k4/9/4P4/9/9/9/9/9/9 b 2r2b4g4s4n4l17p 1");
  assert.equal(fromReading(reading(PROBLEM, { texts: ["図は▲6八飛まで"] })).turn, "w");
});

test("impossible positions can be entered", () => {
  let state = setHand(blankState(), "b", { 歩: 30, 飛: 3 });
  for (const i of [0, 9]) state = setSquare(state, i, { name: "歩", owner: "b" });
  assert.equal(toSfen(toPosition(state)), "P8/P8/9/9/9/9/9/9/9 b 3R30P 1");
  assert.deepEqual([...new Set(fields(state))], ["pieces"]);
});

test("hands can change sides, and back", () => {
  const read = side({ status: "read", hand: { 金: 1 }, text: "台:金" });
  const sure = fromReading(reading(PROBLEM, { sides: { b: read, w: side({ status: "read", hand: { 歩: 2 }, text: "台:歩2" }) } }));
  const swapped = swapHands(sure);
  assert.deepEqual(handsOf(swapped), { b: { 歩: 2 }, w: { 金: 1 } });
  assert.deepEqual(swapped.board, sure.board);
  assert.equal(swapped.turn, sure.turn);
  assert.deepEqual(fields(swapped), []);
  assert.deepEqual(handsOf(swapHands(swapped)), handsOf(sure));
  // The worked-out rest moves as it stands and still asks for a look.
  const rest = fromReading(reading(PROBLEM, { sides: { b: read, w: side() } }));
  const moved = swapHands(rest);
  assert.deepEqual(handsOf(moved), { b: handsOf(rest).w, w: { 金: 1 } });
  assert.deepEqual(fields(moved), ["b"]);
  assert.deepEqual(handsOf(swapHands(moved)), handsOf(rest));
  assert.deepEqual(missing(moved), {});
});

test("a diagram seen from gote is set right as a whole", () => {
  // Read as if sente were at the bottom, though gote is.
  const silver = side({ status: "read", hand: { 銀: 2 }, text: "持駒銀二" });
  const right = "4k4/9/9/9/9/9/4p4/9/4K4 b - 1";
  const wrong = fromReading(reading("4k4/9/4P4/9/9/9/9/9/4K4 b - 1", { sides: { b: gold, w: silver } }, 22));
  const state = swapSides(wrong);
  assert.deepEqual(state.board, parseSfen(right).board);
  assert.deepEqual(handsOf(state), { b: { 銀: 2 }, w: { 金: 1 } });
  assert.deepEqual([state.flip, state.seen, state.directed, state.turn], [true, false, true, wrong.turn]);
  assert.deepEqual([...state.doubts], [...wrong.doubts].map((i) => 80 - i));
  const back = swapSides(state);
  assert.deepEqual([back.board, handsOf(back), back.flip], [wrong.board, handsOf(wrong), false]);
});

test("full totals clear a doubtful kind but not a doubtful promotion", () => {
  const full = (sfen: string, at: number) => fromReading(reading(sfen, { sides: { b: side({ status: "read", text: "台:" }), w: side({ status: "read", text: "台:" }) } }, at));
  const start = "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1";
  assert.deepEqual([...full(start, 3).doubts], []);
  assert.deepEqual([...full(start, 10).doubts], [10]);
  assert.deepEqual([...full(start.replace("1r5b1", "1+r5b1"), 10).doubts], [10]);
});

test("a turn written beside the board is found, though 番 is unknown", () => {
  const word = (names: string[], down = false): Char[] =>
    names.map((name, i) => ({ name, x: down ? 10 : 9.8 + i * 0.45, y: down ? 1 + i * 0.45 : 1.2, size: 0.45, p: 1, rot: false }));
  assert.equal(turnWord(word(["後", "手", "other"])), "後手番");
  assert.equal(turnWord(word(["先", "手", "other"], true)), "先手番");
  assert.equal(turnWord(word(["先", "手"])), null);
  assert.equal(turnWord(word(["先", "手", "other", "持", "駒"])), null);
  const both = [...word(["先", "手", "other"]), ...word(["後", "手", "other"]).map((c) => ({ ...c, y: 7 }))];
  assert.equal(turnWord(both), null);
  const told = fromReading(reading(PROBLEM, { texts: ["後手番"] }));
  assert.deepEqual([told.turn, told.turnKnown], ["w", true]);
  const unknown = fromReading(reading(PROBLEM));
  assert.deepEqual([unknown.turn, unknown.turnKnown, setTurn(unknown, "b").turnKnown], ["b", false, true]);
});
