/** Assigns hands to both players and checks them against the full set. */

import { CELL, MARGIN } from "./board.ts";
import { BASE, DIGITS, HAND, KANJI, MAX, PIECES, SURE, distance, isCoord, isDigit, isHand, within, type Char } from "./chars.ts";
import { components, gray, median, medianBlur, percentile, type Gray } from "./image.ts";
import {
  LABEL, LINE, MARKS, OWNERS, SIGN, coordinates, lines, named, notACount, parseItems, parseNumber, spell, turnedBoard, uneven, widestGap,
  wrapped,
  type Hand, type Run,
} from "./text.ts";

export type Owner = "b" | "w";
export type Status = "read" | "rest" | "hold" | "absent";

export const UNOWNED = "駒台の持ち主が不明";
export const STAIN = "未読の文字";
export const UNTURNED = "向きが不明";

export interface Side {
  status: Status;
  hand: Hand;
  text: string;
  reason: string;
  /** Further readings of the same hand. */
  others: Hand[];
  /** Whether every piece kind was read with confidence. */
  sure: boolean;
  /** Kinds whose images overlap. */
  piled: Set<string>;
  /** Whether it is a guess which player the stand belongs to. */
  adrift: boolean;
  /** Settled by the totals rather than by reading. */
  inferred: boolean;
}

export type Sides = Record<Owner, Side>;

const blankSide = (): Side => ({
  status: "absent", hand: {}, text: "", reason: "", others: [], sure: true, piled: new Set(), adrift: false, inferred: false,
});

/** Piece, orientation and certainty per square, keyed by row * 9 + column as drawn. */
export type Squares = Map<number, { name: string; rot: boolean; p: number; pRot: number }>;

export const same = (a: Hand, b: Hand) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
const sameKinds = (a: Hand, b: Hand) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => k in b);
const sum = (values: Iterable<number>) => [...values].reduce((s, v) => s + v, 0);
const round = (v: number) => Math.round(v);

type Spot = { x: number; y: number };

/** Paper behind each diagram, which is interpreted more than once. */
const papers = new WeakMap<Gray, Gray>();

/** Glyph-sized marks outside the board that no detection covers. */
function unreadInk(canvas: Gray, chars: Char[]): Spot[] {
  const paper = papers.get(canvas) ?? medianBlur(canvas, 61);
  papers.set(canvas, paper);
  const ink = gray(canvas.w, canvas.h);
  const a = Math.trunc(MARGIN * CELL) - 4;
  const b = Math.trunc((MARGIN + 9) * CELL) + 5;
  for (let y = 0; y < canvas.h; y++) {
    for (let x = 0; x < canvas.w; x++) {
      if (a <= y && y < b && a <= x && x < b) continue;
      const i = y * canvas.w + x;
      ink.d[i] = Math.abs(canvas.d[i] - paper.d[i]) > 45 ? 1 : 0;
    }
  }
  return components(ink, 1).flatMap((c) => {
    // Rules and frames are longer than a digit, dust is smaller.
    const size = Math.max(c.w, c.h);
    if (size < 0.13 * CELL || size > CELL || c.area < 0.007 * CELL * CELL) return [];
    const x = c.cx / CELL - MARGIN;
    const y = c.cy / CELL - MARGIN;
    // Digits are narrow, so their neighbour must not count as covered.
    const covered = chars.some(
      (k) =>
        Math.abs(k.y - y) < 0.52 * k.size + 0.03 &&
        Math.abs(k.x - x) < (k.name.length === 1 && "0123456789".includes(k.name) ? 0.3 : 0.52) * k.size + 0.03,
    );
    return covered ? [] : [{ x, y }];
  });
}

/** Whether an unread mark sits where a count would be. */
function missed(run: Char[], vertical: boolean, marks: Spot[]): boolean {
  const items = [...run.filter(isHand), ...run.flatMap((c) => [c, ...(c.count ?? [])]).filter(isDigit)];
  const unit = median(run.map((c) => c.size));
  return items.some((c) => marks.some((m) => Math.abs(m.x - c.x) < 1.35 * unit && Math.abs(m.y - c.y) < (vertical ? 1.35 : 0.9) * unit));
}

export function squaresOf(chars: Char[]): Squares {
  const board: Squares = new Map();
  for (const c of chars) {
    const column = Math.floor(c.x);
    const row = Math.floor(c.y);
    if (column < 0 || column > 8 || row < 0 || row > 8 || Math.max(Math.abs(c.x - column - 0.5), Math.abs(c.y - row - 0.5)) >= 0.36) continue;
    const key = row * 9 + column;
    const old = board.get(key);
    if (!old || old.p < c.p) board.set(key, { name: c.name, rot: c.rot, p: c.p, pRot: c.pRot ?? 1 });
  }
  return board;
}

/** Darkness of a character's strokes against its surroundings. */
function contrast(canvas: Gray, c: Char): number {
  const r = Math.max(3, Math.trunc(c.size * CELL * 0.5));
  const x = round((c.x + MARGIN) * CELL);
  const y = round((c.y + MARGIN) * CELL);
  const patch: number[] = [];
  for (let j = Math.max(0, y - r); j <= Math.min(canvas.h - 1, y + r); j++)
    for (let i = Math.max(0, x - r); i <= Math.min(canvas.w - 1, x + r); i++) patch.push(canvas.d[j * canvas.w + i]);
  return patch.length ? percentile(patch, 60) - percentile(patch, 4) : 0;
}

/** Joins adjacent digits into numbers. */
function numerals(digits: Char[]): [Char[], number | null][] {
  const groups: [Char[], number | null][] = [];
  const left = [...digits].sort((a, b) => a.x - b.x || a.y - b.y);
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  while (left.length) {
    const group = [left.shift()!];
    for (const d of [...left]) {
      const last = group[group.length - 1];
      const size = Math.max(last.size, d.size);
      const dx = Math.abs(d.x - last.x);
      const dy = Math.abs(d.y - last.y);
      const level = dy < 0.3 * size && dx < 1.05 * size;
      const stacked = KANJI.includes(d.name) && dx < 0.3 * size && dy < 1.25 * size;
      if (KANJI.includes(last.name) === KANJI.includes(d.name) && (level || stacked)) {
        group.push(d);
        left.splice(left.indexOf(d), 1);
      }
    }
    const level = spread(group.map((d) => d.x)) >= spread(group.map((d) => d.y));
    group.sort((a, b) => (level ? a.x - b.x : a.y - b.y));
    if (group.filter((d) => d.rot).length * 2 > group.length) group.reverse();
    let text = group.map((d) => d.name).join("");
    if (text === "0") {
      // Only 10 ends in zero, so its narrow 1 was missed.
      text = "10";
      group[0].p = Math.min(group[0].p, 0.5);
    }
    groups.push([group, parseNumber(text)]);
  }
  return groups;
}

/**
 * Counts for stand pieces, and whether all fit well.
 *
 * One stand places every count at the same offset from its piece, which tells
 * apart the two neighbours of a count between pieces.
 */
function counted(pieces: Char[], digits: Char[]): [Map<Char, number>, boolean] {
  const counts = new Map<Char, number>();
  const groups = numerals(digits);
  if (!groups.length || !pieces.length) return [counts, true];
  const unit = median(pieces.map((c) => c.size));
  type Offset = { x: number; y: number; c: Char };
  const options = groups.map(([group]) =>
    pieces
      .map((c): Offset => {
        const reach = (d: Char) => Math.abs(d.x - c.x) + Math.abs(d.y - c.y);
        const d = group.reduce((best, d) => (reach(d) < reach(best) ? d : best));
        return { x: d.x - c.x, y: d.y - c.y, c };
      })
      .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
      .slice(0, 4),
  );
  let best: { cost: number; picks: Offset[]; errors: number[]; clash: number } | null = null;
  for (const at of options.flat()) {
    const reach = Math.hypot(at.x, at.y);
    if (reach > 1.7 * unit) continue;
    const picks = options.map((near) => near.reduce((b, o) => (distance(o, at) < distance(b, at) ? o : b)));
    const errors = picks.map((o) => Math.min(distance(o, at), 1.5 * unit));
    const clash = picks.length - new Set(picks.map((o) => o.c)).size;
    const turned = picks[0].c.rot;
    // Counts normally follow their piece in its own reading direction.
    const before = Math.max(turned ? at.x : -at.x, 0) + Math.max(turned ? at.y : -at.y, 0) * 0.5;
    const cost = sum(errors) / errors.length + 0.45 * reach + 0.3 * before + 2 * unit * clash;
    if (!best || cost < best.cost) best = { cost, picks, errors, clash };
  }
  if (!best) return [counts, true];
  let sure = !best.clash;
  for (const [i, [, value]] of groups.entries()) {
    if (best.errors[i] > 0.9 * unit) continue;
    if (value === null) {
      sure = false;
      continue;
    }
    sure &&= best.errors[i] < 0.55 * unit;
    counts.set(best.picks[i].c, value);
  }
  return [counts, sure];
}

/** Hand shown by the pieces of a stand and whether the counts fit. */
function tally(pieces: Char[], digits: Char[]): [Hand, boolean] {
  const [counts, fits] = counted(pieces, digits);
  const hand: Hand = {};
  for (const c of pieces) hand[c.name] = (hand[c.name] ?? 0) + (counts.get(c) ?? 1);
  return [hand, fits];
}

/** Bare pieces beside the board that belong to one player. */
interface Stand {
  pieces: Char[];
  digits: Char[];
  split: boolean;
}

const stand = (pieces: Char[], split = false): Stand => ({ pieces, digits: [], split });
const upsideDown = (s: Stand) => s.pieces.filter((c) => c.rot).length * 2 > s.pieces.length;
const centre = (s: Stand): Spot => ({
  x: sum(s.pieces.map((c) => c.x)) / s.pieces.length,
  y: sum(s.pieces.map((c) => c.y)) / s.pieces.length,
});
const isFar = (s: Stand) => {
  const { x, y } = centre(s);
  return 0 < x && x < 9 ? y < 4.5 : x < 0;
};

function* combinations<T>(items: T[], k: number, from = 0): Generator<T[]> {
  if (!k) yield [];
  else for (let i = from; i <= items.length - k; i++) for (const rest of combinations(items, k - 1, i + 1)) yield [items[i], ...rest];
}

/** Hands that result from leaving out some of the doubtful characters. */
function variants({ pieces, digits }: Stand): Hand[] {
  const clear = tally(pieces, digits)[1];
  const doubtful = [...pieces, ...digits]
    .filter((c) => c.p < SURE || (!clear && isDigit(c)))
    .sort((a, b) => a.p - b.p)
    .slice(0, 6);
  const found: Hand[] = [];
  for (let k = 1; k <= doubtful.length; k++) {
    for (const drop of combinations(doubtful, k)) {
      const [hand, fits] = tally(pieces.filter((c) => !drop.includes(c)), digits.filter((c) => !drop.includes(c)));
      if (fits && !found.some((h) => same(h, hand))) found.push(hand);
    }
  }
  return found;
}

/** Kinds shown as overlapping images, which are easily miscounted. */
const piles = ({ pieces }: Stand) =>
  new Set(pieces.filter((a) => pieces.some((b) => a !== b && a.name === b.name && distance(a, b) < 0.85 * a.size)).map((a) => a.name));

/** Groups the loose pieces around the board into at most two stands. */
function stands(chars: Char[], canvas: Gray | null): Stand[] {
  const outside = chars.filter((c) => !within(c, 0.1));
  // A neighbour of similar size on the same line makes it a word.
  const adjoins = (c: Char, o: Char) => {
    const dx = Math.abs(o.x - c.x);
    const dy = Math.abs(o.y - c.y);
    return 0.65 < o.size / c.size && o.size / c.size < 1.55 && Math.min(dx, dy) < 0.25 * c.size && Math.max(dx, dy) < 1.15 * c.size;
  };
  // Owner badges sit right next to a stand without being part of a sentence.
  const words = outside.filter(
    (c) =>
      !isHand(c) && !isDigit(c) && !"×枚、".includes(c.name) && c.p > (c.name === ":" ? 0.15 : 0.5) && !"先後上下手攻受方▲△".includes(c.name),
  );
  // A mark followed by a number starts a move such as ▲7六歩.
  const marks = outside.filter((c) => c.name in MARKS);
  let loose = outside.filter(isDigit);
  words.push(...loose.filter((d) => marks.some((m) => adjoins(d, m))));
  loose = loose.filter((d) => !words.includes(d));
  for (const word of words) {
    const joined = loose.filter((c) => adjoins(c, word));
    words.push(...joined);
    loose = loose.filter((c) => !joined.includes(c));
  }
  words.push(...outside.filter((d) => DIGITS.slice(10).includes(d.name) && notACount(d, outside)));
  let pieces = outside.filter((c) => isHand(c) && c.p > 0.3 && c.size > 0.36 && !words.some((w) => adjoins(c, w)));
  if (canvas && pieces.length) {
    const board = chars.filter((c) => within(c) && PIECES.includes(c.name) && c.p > 0.8).map((c) => contrast(canvas, c));
    const full = board.length > 3 ? median(board) : 0;
    // Interfaces show the kinds not in hand as pale pieces.
    pieces = pieces.filter((c) => contrast(canvas, c) > 0.45 * full);
  }
  if (!pieces.length) return [];
  const size = median(pieces.map((c) => c.size));
  pieces = pieces.filter((c) => c.size > 0.6 * size);

  const region = (c: Char) => {
    if (!(-0.1 < c.x && c.x < 9.1) && -0.6 < c.y && c.y < 9.6) return c.x < 0 ? "left" : "right";
    return c.y < 0 ? "above" : "below";
  };
  const turned = pieces.some((c) => c.rot) && !pieces.every((c) => c.rot);
  const groups = new Map<string, { where: string; members: Char[] }>();
  for (const c of pieces) {
    const where = region(c);
    const key = `${where} ${c.rot && turned}`;
    if (!groups.has(key)) groups.set(key, { where, members: [] });
    groups.get(key)!.members.push(c);
  }
  let found: Stand[] = [];
  for (const { where, members } of groups.values()) {
    if ((where === "left" || where === "right") && members.length > 1) {
      // Both stands may share one side, one above the other.
      members.sort((a, b) => a.y - b.y);
      let i = 0;
      const step = (k: number) => members[k + 1].y - members[k].y;
      for (let k = 1; k < members.length - 1; k++) if (step(k) > step(i)) i = k;
      const lone = [...groups.values()].every((g) => g.where === where);
      if (lone && !turned && step(i) > 2.2 * size && members[i].y < 4.5 && 4.5 < members[i + 1].y && members[0].y < 2) {
        // A stand with an empty slot looks the same, so this is a guess.
        found.push(stand(members.slice(0, i + 1), true), stand(members.slice(i + 1), true));
        continue;
      }
    }
    found.push(stand(members));
  }
  if (found.length > 2) {
    // Join parts that lie on the same side of the board or face alike.
    const merged = new Map<boolean, Char[]>();
    for (const s of found) {
      const key = turned ? upsideDown(s) : isFar(s);
      merged.set(key, [...(merged.get(key) ?? []), ...s.pieces]);
    }
    found = [...merged.values()].map((group) => stand(group));
  }
  for (const d of outside) {
    if (!isDigit(d) || d.p <= 0.3 || words.includes(d)) continue;
    const reach = (s: Stand) => Math.min(...s.pieces.map((c) => distance(c, d)));
    const near = found.reduce((best, s) => (reach(s) < reach(best) ? s : best));
    if (reach(near) < 1.9 * size && d.size < 1.3 * size) near.digits.push(d);
  }
  return found;
}

interface Placed {
  stand: Stand;
  far: boolean;
  sure: boolean;
}

/** Which stands belong to the far player. */
function place(found: Stand[]): Placed[] {
  if (found.length === 2 && upsideDown(found[0]) !== upsideDown(found[1])) return found.map((s) => ({ stand: s, far: upsideDown(s), sure: true }));
  if (found.length === 2) {
    const [a, b] = found.map(centre);
    const shared = a.x < 0 === b.x < 0 && [a, b].every((c) => -0.6 < c.y && c.y < 9.6);
    const flags = shared ? [a.y < b.y, b.y <= a.y] : found.map(isFar);
    return found.map((s, i) => ({ stand: s, far: flags[i], sure: flags[0] !== flags[1] && !s.split }));
  }
  // An upright piece on the far side may be either player's.
  return found.map((s) => ({ stand: s, far: upsideDown(s), sure: upsideDown(s) || !isFar(s) }));
}

/** Free-standing 先手 and 後手 written across. */
function badges(chars: Char[]): [Owner, Char][] {
  const loose = chars.filter((c) => !within(c) && c.p > 0.5);
  return loose.flatMap((c): [Owner, Char][] => {
    if (!"先後".includes(c.name) || c.rot) return [];
    const line = loose
      .filter((o) => o !== c && Math.abs(o.y - c.y) < 0.3 * c.size && 0 < o.x - c.x && o.x - c.x < 2.6 * c.size)
      .sort((a, b) => a.x - b.x);
    // 先手番 tells whose turn it is, not whose side.
    const fits = line.length === 1 && line[0].name === "手" && line[0].x - c.x < 1.4 * c.size;
    return fits ? [[c.name === "先" ? "b" : "w", c]] : [];
  });
}

/** Whether the stand holds something that was not counted in. */
function crowded(s: Stand, chars: Char[]): boolean {
  const unit = median(s.pieces.map((c) => c.size));
  const at = centre(s);
  const key = 0 < at.x && at.x < 9 ? "y" : "x";
  const low = Math.min(...s.pieces.map((c) => c[key])) - 0.4;
  const high = Math.max(...s.pieces.map((c) => c[key])) + 0.4;
  return chars.some((c) => {
    if (s.pieces.includes(c) || s.digits.includes(c) || "先後上下手攻受方▲△".includes(c.name) || within(c, 0.1)) return false;
    const near = Math.min(...s.pieces.map((o) => distance(c, o)));
    // A piece-sized unknown in line with the stand may be a piece.
    return (near < 1.2 * unit && c.p > 0.3) || (low < c[key] && c[key] < high && near < 3 * unit && c.size > 0.8 * unit);
  });
}

const other = (o: Owner): Owner => (o === "b" ? "w" : "b");

export interface Interpretation {
  sides: Sides;
  /** Whether the diagram is seen from gote. */
  flip: boolean;
  /** Whether something in the diagram shows the direction. */
  directed: boolean;
  /** Text around the board in reading order. */
  texts: string[];
}

/**
 * Assigns parsed hands to both sides, holding anything uncertain.
 *
 * `view` is the direction chosen by the user, which overrides the evidence.
 */
export function interpret(chars: Char[], canvas: Gray | null = null, small: Char[] | null = null, view?: boolean): Interpretation {
  const sides: Sides = { b: blankSide(), w: blankSide() };
  type Parsed = { m: Record<string, string | undefined>; text: string; weak: number; owner: Owner | undefined; far: boolean; members: Char[]; label: Char[] };
  const parsed: Parsed[] = [];
  const suspicious: { text: string; far: boolean }[] = [];
  const labels: [Owner, Char][] = [];
  const texts: string[] = [];
  const used = new Set<Char>();
  const marks = canvas ? unreadInk(canvas, chars) : [];
  const numbers = coordinates(chars);
  // Away from the rows of coordinates such a sign is an ordinary number.
  for (const c of chars) if (isCoord(c) && !numbers.includes(c)) c.name = c.name[1];
  const runs = lines(chars) as Run[];
  const tails = wrapped(runs);
  const upright = runs.filter((r) => r.vertical && !r.chars.some((c) => c.rot) && /^持ち?駒/.test(spell(r.chars)[0]));
  // Two columns that stand the same way up tell the players apart by side.
  const pair = new Set(upright.map((r) => r.chars[0].x < 0)).size === 2;
  for (const { chars: run, vertical } of runs) {
    const turned = run.filter((c) => c.rot).length * 2 > run.length;
    let ordered = turned ? [...run].reverse() : run;
    // Prewar horizontal text runs from right to left.
    if (!vertical && /駒ち?持/.test(spell(ordered)[0])) ordered = [...ordered].reverse();
    let [text, weak] = spell(ordered);
    const single = text.length === ordered.length;
    const tail = tails.get(ordered[0]) ?? [];
    if (tail.length) {
      const [more, p] = spell(tail);
      [text, weak] = [text + more, Math.min(weak, p)];
    }
    texts.push(text);
    let m = LINE.exec(text)?.groups;
    const [cut, clear] = m ? [null, true] : named(ordered, vertical);
    if (cut) m = LINE.exec((LABEL.exec(text)![0] || "持駒") + text.slice(cut))?.groups;
    const far = turned || (!vertical && run[0].y < 0) || (pair && run[0].x < 0 && upright.some((r) => r.chars === run));
    // Bare pieces are left to the stands.
    if (m && !(m.mark || m.owner || m.word) && m.none !== "なし") continue;
    if (m) {
      let owner: Owner | undefined = MARKS[m.mark ?? ""] ?? OWNERS[m.owner ?? ""];
      const late = cut && !owner ? new RegExp(Object.keys(OWNERS).join("|")).exec(text.slice(0, cut)) : null;
      if (late) owner = OWNERS[late[0]];
      // Items end the line, one character each unless counts stand beside them.
      const from = cut ?? (m.items && single ? text.length - m.items.length : 0);
      const row = ordered.slice(from);
      const part = [...row, ...tail];
      // The print of a label matters less than that of the hand.
      const items = part.filter((c) => isHand(c) || isDigit(c) || c.name === "other");
      if (m.items && items.length && weak > 0.5) weak = Math.min(...items.flatMap((c) => [c, ...(c.count ?? [])]).map((c) => c.p));
      if (m.none && single && weak > 0.5) weak = Math.min(...ordered.slice(-m.none.length).filter((c) => c.name !== "other").map((c) => c.p));
      const spoilt = (p: Char[]) => widestGap(p, vertical) > 1.85 || uneven(p, vertical) || missed(p, vertical, marks);
      // A list that ends in a comma goes on somewhere.
      const blot = !!m.items && (!clear || text.endsWith("、") || spoilt(row) || (tail.length > 0 && spoilt(tail)));
      parsed.push({ m, text, weak: blot && weak >= SURE ? 0 : weak, owner, far, members: part, label: ordered.slice(0, from) });
      for (const c of [...run, ...tail]) for (const d of [c, ...(c.count ?? [])]) used.add(d);
      continue;
    }
    const head = LABEL.exec(text)!;
    const rest = text.slice(head[0].length);
    const owner = MARKS[head.groups!.mark ?? ""] ?? OWNERS[head.groups!.owner ?? ""];
    // An icon may resemble a lone mark.
    if (!rest && head.groups!.mark && run.length === 1) continue;
    if (owner && /^\?*$/.test(rest)) labels.push([owner, run[0]]);
    else if (SIGN.test(text) || (vertical && head[0] && new RegExp(`[${HAND}]`).test(text))) suspicious.push({ text, far });
  }
  const names = badges(small?.length ? small : chars);
  // Sente's label on the far side means the diagram is seen from gote.
  const places = parsed.filter((p) => p.owner);
  const has = (o: Owner, far: boolean) => places.some((p) => p.owner === o && p.far === far);
  let flip = has("b", true) && !has("b", false) && !has("w", true);
  let seen = turnedBoard(numbers);
  if (seen === null && small?.length) seen = turnedBoard(coordinates(small));
  if (seen === null) {
    const kings = chars.filter((c) => c.name === "玉" && within(c));
    // Problems show the king of the defender, who sits on the far side.
    if (kings.length === 1 && kings[0].rot && kings[0].p >= SURE && (kings[0].pRot ?? 1) >= SURE) seen = false;
  }
  // Beside the board the near player is on the right, else below.
  const nearEnd = (c: Char) => (0 < c.x && c.x < 9 ? c.y > 4.5 : c.x > 9);
  const told = (ends: [Owner, boolean][]) => {
    const usual = ends.some(([o, near]) => (o === "b") === near);
    const turned = ends.some(([o, near]) => (o === "b") !== near);
    return usual === turned ? null : turned;
  };
  const namedEnds = told(names.map(([o, c]) => [o, nearEnd(c)]));
  // Without numbers or labels the direction would be a guess.
  let lost = false;
  if (!places.length) {
    const shown = seen ?? namedEnds ?? told(labels.map(([o, c]) => [o, nearEnd(c)]));
    lost = shown === null;
    flip = !!shown;
  } else if (seen !== null) {
    const readEnds = told(places.map((p) => [p.owner!, !p.far]));
    lost = readEnds !== null && readEnds !== seen;
    // A lone label at the turned end agrees with the numbers.
    flip ||= readEnds === true && seen;
  }
  // Two witnesses that disagree leave the direction open.
  lost ||= namedEnds !== null && namedEnds !== flip;
  if (view !== undefined) [flip, lost] = [view, false];

  for (const { m, text, weak, owner, far, members, label } of [...parsed].sort((a, b) => Number(!a.m.word) - Number(!b.m.word))) {
    const side = sides[owner ?? (far !== flip ? "w" : "b")];
    // A player's name may end in the character of a piece.
    if (side.text.includes("持") && !m.word && text.includes("?")) continue;
    if (side.status !== "absent") {
      side.status = "hold";
      side.reason = `複数の候補: ${side.text} / ${text}`;
      continue;
    }
    side.text = text;
    side.sure = weak === 0 || weak >= SURE;
    side.status = m.rest ? "rest" : "read";
    side.hand = parseItems(m.items ?? "");
    if (weak < SURE) {
      side.status = "hold";
      side.reason = weak ? `低い確信度 ${weak.toFixed(2)}` : STAIN;
    }
    const pieces = chars.filter((c) => members.includes(c) && isHand(c));
    const digits = chars.filter((c) => isDigit(c) && !label.includes(c) && !numbers.includes(c) && pieces.some((k) => distance(c, k) < 1.5 * k.size));
    let [shown, fits] = tally(pieces, digits);
    const written = members.some((c) => isDigit(c) || c.count?.length);
    if (digits.length && fits && pieces.length && !written && Math.min(...digits.map((d) => d.p)) >= SURE) {
      // Counts stand below or beside the pieces instead of in the text.
      [shown, side.hand] = [side.hand, shown];
    }
    side.others.push(shown);
  }

  let loose = chars.filter((c) => !used.has(c) && !numbers.includes(c));
  // A diagram that spells out 持駒 does so for both players.
  if (parsed.some((p) => p.m.word)) loose = [];
  const smallNumbers = small ? coordinates(small) : [];
  const second = loose.length ? (small ?? []).filter((c) => !smallNumbers.includes(c)) : [];
  const again = new Map(place(stands(second, canvas)).map((s) => [s.far, s.stand]));
  for (const { stand: s, far, sure } of place(stands(loose, canvas))) {
    const side = sides[far !== flip ? "w" : "b"];
    const [hand, fits] = tally(s.pieces, s.digits);
    const text = "台:" + Object.entries(hand).map(([k, n]) => k + (n > 1 ? n : "")).join("");
    if (side.status !== "absent") {
      if (!same(side.hand, hand)) {
        side.others.push(hand);
        // A stray mark can split a stand in two.
        if (side.text[0] in MARKS && !Object.keys(hand).some((k) => k in side.hand)) side.others.push({ ...side.hand, ...hand });
        side.status = "hold";
        side.reason = `複数の候補: ${side.text} / ${text}`;
      }
      continue;
    }
    side.text = text;
    side.hand = hand;
    side.status = "read";
    side.others = variants(s);
    side.sure = s.pieces.every((c) => c.p >= SURE);
    side.piled = piles(s);
    const closer = again.get(far);
    if (closer) side.others.push(tally(closer.pieces, closer.digits)[0], ...variants(closer));
    const weak = Math.min(...[...s.pieces, ...s.digits].map((c) => c.p));
    const doubt = !sure ? UNOWNED
      : !fits ? "枚数の対応が不明"
      : weak < SURE ? `低い確信度 ${weak.toFixed(2)}`
      : side.piled.size ? "重なった駒"
      : crowded(s, loose) ? "駒台に不明な文字"
      : missed([...s.pieces, ...s.digits], true, marks) ? STAIN
      : "";
    if (doubt) [side.status, side.reason] = ["hold", doubt];
  }
  if (lost && [sides.b, sides.w].some((s) => s.text.startsWith("台:"))) sides.b.adrift = sides.w.adrift = true;
  for (const { text, far } of suspicious) {
    const key: Owner = far !== flip ? "w" : "b";
    const free = [key, other(key)].find((k) => sides[k].status === "absent");
    if (free) sides[free] = { ...blankSide(), status: "hold", text, reason: "解釈できない文字列" };
  }
  return { sides, flip, directed: !lost, texts };
}

const SMALL_HANDICAPS: Hand[] = [{ 香: 1 }, { 角: 1 }, { 飛: 1 }, { 飛: 1, 香: 1 }, { 香: 2 }];
/** Pieces that the stronger player goes without, from two pieces upwards. */
const HANDICAPS: Hand[] = [
  { 飛: 1, 角: 1 },
  { 飛: 1, 角: 1, 香: 2 },
  { 飛: 1, 角: 1, 香: 2, 桂: 1 },
  { 飛: 1, 角: 1, 香: 2, 桂: 2 },
  { 飛: 1, 角: 1, 香: 2, 桂: 2, 銀: 2 },
  { 飛: 1, 角: 1, 香: 2, 桂: 2, 銀: 2, 金: 2 },
];

/** Whether the board and both hands hold every piece exactly once. */
function exact(hands: Hand[], board: Squares, without: Hand = {}, strict = false): boolean {
  const left: Hand = {};
  for (const [k, n] of Object.entries({ ...MAX, 玉: 2 })) left[k] = n - (without[k] ?? 0);
  const unsure: Hand = {};
  for (const { name, p } of board.values()) {
    const kind = BASE[name] ?? name;
    left[kind] = (left[kind] ?? 0) - 1;
    // Promoted minor pieces look much like 金, and vary between fonts.
    if (p < SURE || "全圭杏".includes(name)) unsure[kind] = (unsure[kind] ?? 0) + 1;
  }
  for (const hand of hands) for (const [k, n] of Object.entries(hand)) left[k] -= n;
  if (strict) return Object.values(left).every((n) => n === 0);
  // The kind of a doubtful piece on the board may be off, its presence not.
  return sum(Object.values(left)) === 0 && Object.entries(left).every(([k, n]) => n >= 0 || -n <= (unsure[k] ?? 0));
}

type Pair = [Hand, Hand];
const samePair = (a: Pair, b: Pair) => same(a[0], b[0]) && same(a[1], b[1]);

/**
 * Hands with the size of one pile taken from the total.
 *
 * Only the pile can be short: every other kind is complete already.
 */
function toppedUp({ b, w }: Sides, board: Squares): Pair[] {
  const found: Pair[] = [];
  for (const [side, opponent] of [[b, w], [w, b]]) {
    if (!opponent.sure) continue;
    for (const k of side.piled) {
      if (opponent.piled.has(k)) continue;
      for (const hand of [side.hand, ...side.others]) {
        for (let n = 2; n <= MAX[k]; n++) {
          const grown = { ...hand, [k]: n };
          const pair: Pair = side === b ? [grown, opponent.hand] : [opponent.hand, grown];
          if (exact(pair, board, {}, true) && !found.some((f) => samePair(f, pair))) found.push(pair);
        }
      }
    }
  }
  return found;
}

/** What the board and both hands lack of the full set. */
function missing(hands: Hand[], board: Squares): Hand {
  const left: Hand = { ...MAX, 玉: 2 };
  for (const { name } of board.values()) {
    const kind = BASE[name] ?? name;
    left[kind] = (left[kind] ?? 0) - 1;
  }
  for (const hand of hands) for (const [k, n] of Object.entries(hand)) left[k] -= n;
  return left;
}

/**
 * Hands with a second digit for the pawns taken from the total.
 *
 * Problems may list all that is left for the defender. If every other kind
 * is complete, one digit of the pawns has been missed.
 */
function fullPawns({ b, w }: Sides, board: Squares): Pair[] {
  const { 玉: kings, 歩: short, ...left } = missing([b.hand, w.hand], board);
  if (kings < 0 || kings > 1 || short <= 0 || Object.values(left).some((n) => n !== 0)) return [];
  const grown = (hand: Hand): Hand | null => {
    const n = hand.歩 ?? 0;
    const full = n + short;
    return Object.keys(hand).length >= 4 && n > 0 && n < 10 && full >= 10 && String(full).includes(String(n)) ? { ...hand, 歩: full } : null;
  };
  const [x, y] = [grown(b.hand), grown(w.hand)];
  return [...(x ? [[x, w.hand] as Pair] : []), ...(y ? [[b.hand, y] as Pair] : [])];
}

/** Picks the only combination of readings that makes 40 pieces. */
function settle(sides: Sides, board: Squares): boolean {
  const { b, w } = sides;
  const both = [b, w];
  if (both.some((s) => s.status === "rest" || s.reason === UNOWNED)) return false;
  const pairs = [b.hand, ...b.others].flatMap((x) => [w.hand, ...w.others].map((y): Pair => [x, y]));
  let fits: Pair[] = [];
  // Two missing pieces may simply be unread, so they settle nothing.
  const blank = !(b.text || w.text);
  // Two doubts at once could cancel each other.
  const sure = both.every((s) => s.sure);
  const clean = both.every((s) => s.status === "read" || s.reason === STAIN);
  for (const without of [{}, ...HANDICAPS.slice(clean ? 0 : 1)]) {
    const gone = sum(Object.values(without));
    if ((blank && 0 < gone && gone < 6) || fits.length) continue;
    // Handicaps come in many sizes, so there only counts are in doubt.
    const options = gone ? pairs.filter((p) => sameKinds(p[0], pairs[0][0]) && sameKinds(p[1], pairs[0][1])) : pairs;
    fits = options.filter((p) => exact(p, board, without, true));
    if (fits.some((p) => samePair(p, pairs[0]))) fits = [pairs[0]];
    if (!fits.length && sure) fits = options.filter((p) => exact(p, board, without));
  }
  if (!fits.length && !blank) fits = toppedUp(sides, board);
  if (!fits.length && !blank) fits = fullPawns(sides, board);
  if (!fits.length || fits.some((p) => !samePair(p, fits[0]))) return false;
  both.forEach((side, i) => {
    if (side.status !== "read" || !same(side.hand, fits[0][i])) Object.assign(side, { status: "read", hand: fits[0][i], inferred: true });
  });
  return true;
}

/** Checks the piece totals; returns the pieces left over, or null. */
export function audit(sides: Sides, board: Squares): Hand | null {
  const left = balance(sides, board);
  for (const side of [sides.b, sides.w]) if (side.adrift && side.status === "read") [side.status, side.reason] = ["hold", UNTURNED];
  return left;
}

/**
 * Totals that come to exactly 40 also settle doubtful readings, since a
 * misread piece or count would have to be cancelled by another one.
 */
function balance(sides: Sides, board: Squares): Hand | null {
  const settled = settle(sides, board);
  const both = [sides.b, sides.w];
  const left: Hand = { ...MAX };
  let unknown = 0;
  let kings = 0;
  for (const { name, p } of board.values()) {
    const kind = BASE[name] ?? name;
    if (kind === "玉") kings++;
    if (kind in left) left[kind]--;
    if (p < SURE || !(kind in left || kind === "玉")) unknown++;
  }
  for (const side of both) for (const [k, n] of Object.entries(side.hand)) left[k] -= n;
  if (settled) return unknown ? null : left;

  const hold = (reason: string) => {
    for (const side of both) if (side.status === "read") [side.status, side.reason] = ["hold", reason];
  };
  const listed = (hand: Hand) => Object.entries(hand).map(([k, n]) => `${k}${n}`).join("、");
  const pick = (test: (n: number) => boolean) => Object.fromEntries(Object.entries(left).filter(([, n]) => test(n)));
  for (const side of both)
    if (side.status === "read" && Object.entries(side.hand).some(([k, n]) => n > MAX[k])) [side.status, side.reason] = ["hold", "駒数の超過"];
  // Each unclear square may be misread, so it can account for one piece.
  const over = pick((n) => n < 0);
  if (-sum(Object.values(over)) > unknown) hold(`駒数の超過 ${listed(Object.fromEntries(Object.entries(over).map(([k, n]) => [k, -n])))}`);
  // Ordinary games keep all 40 pieces, so a shortfall means a missed count.
  // Handicaps drop only 飛角桂香, and problems may use fewer pieces.
  const texts = both.map((s) => s.text).join("");
  let short = pick((n) => n > 0);
  if (HANDICAPS.some((h) => same(h, short)) && both.every((s) => s.status === "read")) short = {};
  if (/上手|下手/.test(texts)) short = Object.fromEntries(Object.entries(short).filter(([k]) => !"飛角桂香".includes(k)));
  const stand = texts.includes("台:");
  // One missed count makes one kind short. Many kinds at once mean that the
  // diagram shows only a part of the board.
  const cutOff = /歩[1-9](?![0-9])/.test(texts) && (short.歩 ?? 0) > 8;
  if (!stand && !cutOff) {
    if (Object.keys(short).length >= 3) short = {};
    // A handicap lacks kinds that neither hand holds, so no count is missing.
    const lacking = Object.fromEntries(Object.entries(short).filter(([k]) => "飛角桂香".includes(k) && !both.some((s) => k in s.hand)));
    if ([...SMALL_HANDICAPS, ...HANDICAPS].some((h) => same(h, lacking))) short = Object.fromEntries(Object.entries(short).filter(([k]) => !(k in lacking)));
  }
  const listing = both.some((s) => Object.keys(s.hand).length >= 4 && (s.hand.歩 ?? 0) > 0 && s.hand.歩 < 10);
  if (kings === 1 && listing && Object.keys(short).join("") === "歩") hold(`駒数の不足 ${listed(short)}`);
  // Bare pieces have no label to vouch for them, so they need the full count.
  const slack = stand ? 0 : unknown;
  if (kings === 2 && (stand || both.every((s) => s.status === "read")) && !/攻方|受方|玉方/.test(texts) && sum(Object.values(short)) > slack)
    hold(`駒数の不足 ${listed(short)}`);
  return unknown ? null : left;
}
