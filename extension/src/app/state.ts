/** What the user sees and corrects, free of any page elements. */

import { BASE, PIECES, SURE } from "../vision/chars.ts";
import type { Reading } from "../vision/read.ts";
import { KINDS, faults, listed, remaining, type Hand, type Owner, type Piece, type Position } from "../shogi/position.ts";

export interface HandState {
  /** `rest` is worked out from the other pieces. */
  status: "sure" | "check" | "rest";
  hand: Hand;
  /** Where the value comes from, or why it needs a look. */
  note: string;
  /** Whether the diagram shows nothing for this side. */
  blank: boolean;
  /** Why an unread hand could not be read, while it holds the rest instead. */
  unread?: string;
}

export interface State {
  /** Whether gote sits at the bottom of the diagram. */
  flip: boolean;
  /** Whether the board is shown with gote at the bottom. */
  seen: boolean;
  directed: boolean;
  board: (Piece | null)[];
  /** Squares whose reading needs a look. */
  doubts: Set<number>;
  hands: Record<Owner, HandState>;
  turn: Owner;
  turnNote: string;
  /** Whether the diagram or the user tells the turn. */
  turnKnown: boolean;
}

/** The most of one kind that the hand editor takes. */
export const MOST = 99;

const other = (o: Owner): Owner => (o === "b" ? "w" : "b");

/** Whose turn the text around the board tells. */
export function turnFrom(texts: string[]): { turn: Owner | null; note: string } {
  for (const text of texts) {
    const told = /(先|後)手番/.exec(text);
    if (told) return { turn: told[1] === "先" ? "b" : "w", note: `図の「${told[0]}」` };
  }
  for (const text of texts) {
    // 「図は▲7六歩まで」 leaves the move to the other side.
    const last = /([▲△])[^▲△]{2,7}ま/.exec(text);
    if (last) return { turn: last[1] === "▲" ? "w" : "b", note: `最終手が${last[1] === "▲" ? "先手" : "後手"}` };
  }
  return { turn: null, note: "" };
}

/** An empty position to fill in by hand. */
export function blankState(): State {
  const none = (): HandState => ({ status: "sure", hand: {}, note: "", blank: true });
  return {
    flip: false, seen: false, directed: true, board: Array(81).fill(null), doubts: new Set(), hands: { b: none(), w: none() },
    turn: "b", turnNote: "", turnKnown: true,
  };
}

/** `about` is text that belongs to the diagram on its page, such as its title. */
export function fromReading(reading: Reading, about = ""): State {
  const { flip, sides, squares, texts } = reading;
  const board: State["board"] = Array(81).fill(null);
  const doubts = new Set<number>();
  for (const [at, { name, rot, p, pRot }] of squares) {
    const i = flip ? 80 - at : at;
    const known = PIECES.includes(name);
    if (known) board[i] = { name, owner: rot !== flip ? "w" : "b" };
    if (!known || p < SURE || pRot < SURE) doubts.add(i);
  }
  const all = texts.join(" ");
  const titled = /詰将棋|詰め将棋|[0-9０-９一二三四五六七八九十]手詰/.test(about);
  const tsume = titled || sides.w.status === "rest" || /攻方|玉方|受方/.test(all);
  const turn = tsume ? { turn: "b" as const, note: "攻方の手番" } : turnFrom(texts);
  const state: State = {
    flip,
    seen: flip,
    directed: reading.directed,
    board,
    doubts,
    hands: { b: handFrom(sides.b), w: handFrom(sides.w) },
    turn: turn.turn ?? "b",
    turnNote: turn.turn ? turn.note : "図からは不明",
    turnKnown: !!turn.turn,
  };
  state.hands.w = withRest(state.hands.w);
  // A problem is known to leave the defender's hand out, so there is nothing to look at.
  if ((titled || sides.w.status === "rest") && state.hands.w.blank) state.hands.w.unread = undefined;
  // Totals of exactly 40 vouch for the kinds, though neither for who owns them
  // nor for promotion, which leaves the totals as they are.
  const turnable = (name: string) => name in BASE || Object.values(BASE).includes(name);
  const left = remaining(board, sides.b.hand, sides.w.hand);
  if (Object.values(left).every((n) => n === 0) && board.filter((p) => p?.name === "玉").length === 2)
    for (const [at, s] of squares) if (PIECES.includes(s.name) && !turnable(s.name) && s.pRot >= SURE) doubts.delete(flip ? 80 - at : at);
  return state;
}

function handFrom(side: Reading["sides"]["b"]): HandState {
  const { status, hand, reason, inferred, text } = side;
  const blank = !text;
  if (status === "rest") return { status: "rest", hand: {}, note: "残り全部", blank: false };
  if (status === "read") return { status: "sure", hand: { ...hand }, note: inferred ? "駒の合計から確定" : "", blank };
  return { status: "check", hand: { ...hand }, note: status === "absent" ? "表示が見つかりません" : reason, blank };
}

/** Gives gote every remaining piece while that hand is unread. */
function withRest(hand: HandState): HandState {
  return hand.status === "check" ? { ...hand, status: "rest", note: `${hand.blank ? "表示がない" : "読み取れない"}ため残り全部`, unread: hand.note } : hand;
}

/** Takes that back, as the hand turns out to be sente's. */
function withoutRest(hand: HandState): HandState {
  return hand.status === "rest" ? { ...hand, status: "check", note: hand.unread ?? hand.note, unread: undefined } : hand;
}

/** Hands with the pieces of 残り全部 worked out. */
export function handsOf(state: State): Record<Owner, Hand> {
  const { b, w } = state.hands;
  if (w.status !== "rest") return { b: b.hand, w: w.hand };
  const left = remaining(state.board, b.hand);
  return { b: b.hand, w: Object.fromEntries(Object.entries(left).filter(([, n]) => n > 0)) };
}

/**
 * The user names the side at the bottom; `read` is the diagram read that way.
 *
 * With `edited` the user's own changes stay. `before` is what was read the
 * other way: hands that the diagram labels are the same in both readings.
 */
export function turnAround(state: State, flip: boolean, read: State | null, edited = !read, before: State | null = null): State {
  if (read && !edited) return { ...read, directed: true, turn: state.turn, turnNote: state.turnNote, turnKnown: state.turnKnown };
  if (flip === state.flip) return { ...state, directed: true };
  const swap = (p: Piece | null) => p && { ...p, owner: other(p.owner) };
  const raw = ({ hands: { b, w } }: State) => JSON.stringify([b, w].map((h) => [h.status, KINDS.map((k) => h.hand[k] ?? 0)]));
  const labelled = !!read && !!before && before.flip !== read.flip && raw(before) === raw(read);
  return {
    ...state,
    flip,
    seen: flip,
    directed: true,
    board: [...state.board].reverse().map(swap),
    doubts: new Set([...state.doubts].map((i) => 80 - i)),
    hands: labelled ? state.hands : { b: withoutRest(state.hands.w), w: withRest(state.hands.b) },
  };
}

export function setSquare(state: State, i: number, piece: Piece | null): State {
  const doubts = new Set(state.doubts);
  doubts.delete(i);
  return { ...state, board: state.board.map((p, k) => (k === i ? piece : p)), doubts };
}

export const acceptBoard = (state: State): State => ({ ...state, doubts: new Set() });

export function setHand(state: State, owner: Owner, hand: Hand, note = "入力"): State {
  const kept = Object.fromEntries(KINDS.filter((k) => hand[k] > 0).map((k) => [k, Math.min(hand[k], MOST)]));
  return { ...state, hands: { ...state.hands, [owner]: { ...state.hands[owner], status: "sure", hand: kept, note, unread: undefined } } };
}

export const acceptHand = (state: State, owner: Owner): State => setHand(state, owner, handsOf(state)[owner], "確認済み");

/** Turns the board round and gives every piece to the other side, for a diagram seen from gote. The turn stays. */
export function swapSides(state: State): State {
  // The board on the screen turns with it, which shows that something happened.
  return { ...turnAround(state, !state.flip, null), hands: swapHands(state).hands, seen: state.seen };
}

/** Exchanges the hands alone. One that was not read for certain stays so. */
export function swapHands(state: State): State {
  const now = handsOf(state);
  const moved = (from: Owner): HandState => {
    const { status, note, unread, blank } = state.hands[from];
    const open = status === "check" || unread !== undefined;
    return { status: open ? "check" : "sure", hand: { ...now[from] }, note: open ? (unread ?? note) : "先後を入れ替え", blank };
  };
  return { ...state, hands: { b: moved("w"), w: moved("b") } };
}

/** Pieces found neither on the board nor in a hand. */
export const missing = (state: State): Hand => {
  const hands = handsOf(state);
  return Object.fromEntries(Object.entries(remaining(state.board, hands.b, hands.w)).filter(([, n]) => n > 0));
};

/** Adds every missing piece to one hand. */
export function takeMissing(state: State, owner: Owner): State {
  const hand = { ...handsOf(state)[owner] };
  for (const [k, n] of Object.entries(missing(state))) hand[k] = (hand[k] ?? 0) + n;
  return setHand(state, owner, hand, "残り全部を追加");
}

export const setTurn = (state: State, turn: Owner): State => ({ ...state, turn, turnNote: "選択", turnKnown: true });

export type Issue = { field: "view" | "board" | "b" | "w" | "pieces"; text: string };

/** What deserves a look. None of it keeps the user from copying the position. */
export function issues(state: State): Issue[] {
  const found: Issue[] = [];
  if (!state.directed) found.push({ field: "view", text: "図の手前が先手か後手か分かりません" });
  for (const owner of ["b", "w"] as const) {
    const { status, note, unread } = state.hands[owner];
    if (unread !== undefined) found.push({ field: owner, text: `${owner === "b" ? "先手" : "後手"}の持ち駒は残りの駒からの計算です（${unread}）` });
    if (status === "check") found.push({ field: owner, text: `${owner === "b" ? "先手" : "後手"}の持ち駒が未確認です（${note}）` });
  }
  if (state.doubts.size) found.push({ field: "board", text: `盤上の${state.doubts.size}マスが未確認です` });
  for (const text of faults({ board: state.board, hands: handsOf(state) })) found.push({ field: "pieces", text });
  return found;
}

/** Notes that do not stop the user. */
export function hints(state: State): string[] {
  const left = missing(state);
  return Object.keys(left).length ? [`見つからない駒: ${listed(left)}`] : [];
}

export function toPosition(state: State): Position {
  return { board: state.board, hands: handsOf(state), turn: state.turn };
}
