/** Joins characters into lines and reads the grammar of hands. */

import { DIGITS, HAND, KANJI, SURE, distance, isCoord, isDigit, isHand, within, type Char } from "./chars.ts";
import { median } from "./image.ts";

export const OWNERS: Record<string, "b" | "w"> = { 先手: "b", 下手: "b", 攻方: "b", 後手: "w", 上手: "w", 受方: "w", 玉方: "w" };
export const MARKS: Record<string, "b" | "w"> = { "▲": "b", "△": "w" };
const NUMBER = "(?:十[一二三四五六七八九]?|[一二三四五六七八九]|[1-9][0-9]?)";
const ITEM = `([${HAND}])(?:×?(${NUMBER})[枚つ]?)?、?`;
const OWNER = Object.keys(OWNERS).join("|");
/** No number stands before a piece, so one there is a misread equals sign. */
const EQUALS = `(?::|[二一1](?=[${HAND}な]))?`;
export const LINE = new RegExp(
  `^(?:(?<mark>[▲△])?(?:(?<owner>${OWNER})方?|(?<name>[^持]{1,8}?)(?=の?持))?の?` +
    `(?<word>持ち?駒|持)?${EQUALS}(?:(?<none>なし|無し?|(?<=[手方駒持▲△])な|(?<=[駒持])\\??し)|(?<rest>残り[駒全部すべて?]{0,5}|残駒|残[り駒全部すべて?]{2,6})|(?<items>(?:${ITEM})+)))$`,
);
/** Player names stand between a mark and the pieces, set apart by a gap. */
export const LABEL = new RegExp(`^(?<mark>[▲△])?(?:(?<owner>${OWNER})方?)?の?(?<word>持ち?駒|持(?![ち駒]))?:?`);
const ITEMS = new RegExp(`^(?:(?:${ITEM})+|なし)$`);
/** A lone 持 or 駒 is usually a misread caption, not the start of a hand. */
export const SIGN = new RegExp(`持ち?駒|駒ち?持|[持駒]{1,2}[?]?(?:[${HAND}]|な|無|残)`);

export type Hand = Record<string, number>;

const isNumber = new RegExp(`^${NUMBER}$`);
export const parseNumber = (text: string): number | null => (isNumber.test(text) ? number(text) : null);

function number(text: string | undefined): number {
  if (!text) return 1;
  if (/^\d+$/.test(text)) return parseInt(text, 10);
  if (text[0] === "十") return 10 + (text.length > 1 ? KANJI.indexOf(text[1]) + 1 : 0);
  return KANJI.indexOf(text) + 1;
}

export function parseItems(text: string): Hand {
  const hand: Hand = {};
  for (const [, kind, count] of text.matchAll(new RegExp(ITEM, "g"))) hand[kind] = (hand[kind] ?? 0) + number(count);
  return hand;
}

export const steps = (values: number[]) => values.slice(1).map((v, i) => v - values[i]);

/** Whether a digit belongs to a clock, a sentence or a long number. */
export function notACount(digit: Char, chars: Char[]): boolean {
  const run = [digit];
  let rest = chars.filter((c) => c !== digit && (isDigit(c) || (c.name === "other" && c.p > 0.5) || c.name === ":"));
  for (const d of run) {
    const near = rest.filter(
      (c) => Math.abs(c.y - d.y) < 0.35 * d.size && Math.abs(c.x - d.x) < 1.2 * d.size && 0.6 < c.size / d.size && c.size / d.size < 1.7,
    );
    run.push(...near);
    rest = rest.filter((c) => !near.includes(c));
  }
  return run.some((c) => c.name === "other" || c.name === ":") || run.filter((c) => c.p > 0.3).length > 2;
}

/**
 * Takes counts beside loose pieces from the enlarged reading.
 *
 * Everything else needs the surroundings that the strips cut off.
 */
export function combine(chars: Char[], small: Char[]): Char[] {
  const outside = (c: Char) => !within(c, 0.1);
  const pieces = chars.filter((c) => outside(c) && isHand(c) && c.size > 0.36 && c.p > 0.5);
  const numbers = coordinates(chars);
  let taken: Char[] = [];
  for (const d of [...small].sort((a, b) => b.p - a.p)) {
    if (!isDigit(d) || d.p < 0.5 || !outside(d) || notACount(d, small)) continue;
    if (chars.some((c) => distance(d, c) < 0.3 * d.size + 0.03 && c.p >= SURE && isDigit(c))) continue;
    if (numbers.some((n) => distance(d, n) < 0.3)) continue;
    if (!pieces.some((c) => 0.2 * c.size < distance(d, c) && distance(d, c) < 1.6 * c.size)) continue;
    if (taken.every((t) => distance(d, t) > 0.36 * Math.min(d.size, t.size))) taken.push(d);
  }
  const rest: Char[] = [];
  for (const c of chars) {
    const over = taken.filter((d) => distance(c, d) < 0.45 * Math.max(c.size, d.size));
    if (outside(c) && (c.size < 0.6 || isDigit(c)) && !isHand(c) && over.length && !numbers.includes(c)) {
      if (!isDigit(c) || c.p <= Math.max(...over.map((d) => d.p))) continue;
      taken = taken.filter((d) => !over.includes(d));
    }
    rest.push(c);
  }
  return [...rest, ...taken];
}

/** Rank and file numbers: a straight row of them along one edge. */
export function coordinates(chars: Char[]): Char[] {
  // Each stands at the middle of its rank or file, unlike a count nearby.
  const centred = (v: number) => 0 < v && v < 9 && Math.abs((v % 1) - 0.5) < 0.3;
  const marked = chars.filter((c) => c.name === "coord" || isCoord(c));
  const digits = chars.filter(isDigit);
  const found = new Set<Char>();
  for (const c of marked) {
    if (Math.max(-c.x, c.x - 9, -c.y, c.y - 9) >= 1.3) continue;
    const beside = 0 < c.y && c.y < 9;
    const level = beside ? (o: Char) => Math.abs(c.x - o.x) < 0.2 && centred(o.y) : (o: Char) => Math.abs(c.y - o.y) < 0.2 && centred(o.x);
    // A number read as a plain digit still belongs to the row.
    if (marked.filter(level).length >= 5) for (const o of [...marked, ...digits]) if (level(o)) found.add(o);
  }
  return [...found];
}

/** Whether rank and file numbers show the view from gote, or null. */
export function turnedBoard(numbers: Char[]): boolean | null {
  let votes = 0;
  for (const c of numbers) {
    if (!isCoord(c)) continue;
    const beside = 0 < c.y && c.y < 9 && !(0 < c.x && c.x < 9);
    // Files run right to left and ranks downwards for sente.
    const usual = beside ? c.y + 0.5 : 9.5 - c.x;
    const n = Number(c.name[1]);
    if (Math.abs(2 * usual - 10) > 1) votes += Number(Math.abs(n - usual) < 0.4) - Number(Math.abs(n - (10 - usual)) < 0.4);
  }
  return Math.abs(votes) >= 4 ? votes < 0 : null;
}

export interface Run {
  chars: Char[];
  vertical: boolean;
}

/** Text runs around the board, each ordered from left or top. */
export function lines(chars: Char[]): Run[] {
  const numbers = new Set(coordinates(chars));
  // A faint mark is no evidence of who owns the pieces next to it.
  const outside = chars.filter((c) => !within(c, 0.1) && !numbers.has(c) && !(c.name in MARKS && c.p < SURE));
  for (const c of outside) {
    if (c.name !== "other") continue;
    // Only な or 無 stands before し, so an unread glyph there is known.
    const tail = outside.find((s) => {
      const ahead = (s.rot ? c.x - s.x : s.x - c.x) / s.size;
      return s.name === "し" && s.p >= SURE && s.rot === c.rot && Math.abs(s.y - c.y) < 0.3 * s.size && 0.3 < ahead && ahead < 1.2;
    });
    if (tail) [c.name, c.p] = ["な", tail.p];
  }
  const isBeside = (c: Char) => -0.6 < c.y && c.y < 9.5 && !(-0.1 < c.x && c.x < 9.1);
  let beside = outside.filter(isBeside);
  let level = outside.filter((c) => !isBeside(c));
  // A row above or below the board may run past its side.
  for (;;) {
    const more = beside.filter(
      (c) =>
        level.some((o) => {
          const gap = Math.abs(c.x - o.x) / o.size;
          return Math.abs(c.y - o.y) < 0.25 * o.size && 0.4 < gap && gap < 2.2 && 0.6 < c.size / o.size && c.size / o.size < 1.6;
        }) &&
        !beside.some((b) => {
          const gap = Math.abs(c.y - b.y) / c.size;
          return Math.abs(c.x - b.x) < 0.3 * c.size && 0.5 < gap && gap < 1.8;
        }),
    );
    if (!more.length) break;
    level.push(...more);
    beside = beside.filter((c) => !more.includes(c));
  }
  // Columns may run past the corner of the board.
  for (;;) {
    const more = level.filter(
      (c) =>
        beside.some((b) => {
          const gap = Math.abs(c.y - b.y) / b.size;
          return Math.abs(c.x - b.x) < 0.25 * b.size && 0.5 < gap && gap < 1.3 && 0.45 < c.size / b.size && c.size / b.size < 1.6;
        }) && !level.some((o) => o !== c && Math.abs(o.y - c.y) < 0.3 * c.size && Math.abs(o.x - c.x) < 1.3 * c.size),
    );
    if (!more.length) break;
    beside.push(...more);
    level = level.filter((c) => !more.includes(c));
  }
  const found: Run[] = [];
  for (const [members, vertical] of [[beside, true], [level, false]] as const) {
    const along = vertical ? (c: Char) => c.y : (c: Char) => c.x;
    const across = vertical ? (c: Char) => c.x : (c: Char) => c.y;
    const group = vertical ? withCounts(members) : members;
    const rows: Char[][] = [];
    for (const c of [...group].sort((a, b) => Number(a.p < SURE) - Number(b.p < SURE) || along(a) - along(b))) {
      const row = rows.find((row) => {
        const ref = row.reduce((best, r) => (Math.abs(along(r) - along(c)) < Math.abs(along(best) - along(c)) ? r : best));
        const size = Math.max(ref.size, c.size);
        // Small print next to piece images is not part of their column.
        const joins = (k: Char) => (DIGITS + "、つ×枚").includes(k.name);
        if (vertical && Math.min(ref.size, c.size) < 0.6 * size && !joins(ref) && !joins(c)) return false;
        return Math.abs(across(ref) - across(c)) < 0.42 * size && Math.abs(along(ref) - along(c)) < 9;
      });
      if (row) row.push(c);
      else rows.push([c]);
    }
    for (const row of rows) {
      row.sort((a, b) => along(a) - along(b));
      // Break where the gap is too wide for one phrase.
      let part = [row[0]];
      for (let i = 1; i < row.length; i++) {
        const [a, b] = [row[i - 1], row[i]];
        const gap = along(b) - along(a);
        const reach = Math.max(a.size, b.size);
        let starts = (b.name in MARKS && !b.rot) || (a.name in MARKS && a.rot);
        // A lone mark far from the pieces is an icon or a move list.
        starts ||= (a.name in MARKS || b.name in MARKS) && gap > 2.6 * reach;
        if (starts || gap > 5.5 * reach) {
          found.push({ chars: part, vertical });
          part = [];
        }
        part.push(b);
      }
      found.push({ chars: part, vertical });
    }
  }
  return rejoined(found);
}

/**
 * Puts a mark that was cut off back at the head of its column.
 *
 * The two triangles look much the same either way up, so the pieces tell
 * which end of a column comes first.
 */
function rejoined(runs: Run[]): Run[] {
  let found = runs;
  for (const mark of runs) {
    const c = mark.chars[0];
    if (!mark.vertical || mark.chars.length !== 1 || !(c.name in MARKS)) continue;
    const options = found.flatMap((run) => {
      const items = run.chars.filter(isHand);
      if (!run.vertical || run === mark || !items.length || run.chars.some((k) => k.name in MARKS)) return [];
      const rot = items.filter((k) => k.rot).length * 2 > items.length;
      const head = run.chars[rot ? run.chars.length - 1 : 0];
      const ahead = rot ? c.y - head.y : head.y - c.y;
      const size = Math.max(head.size, c.size);
      return Math.abs(head.x - c.x) < 0.42 * size && 0 < ahead && ahead < 2.6 * size ? [{ rot, run }] : [];
    });
    if (options.length !== 1) continue;
    const [{ rot, run }] = options;
    for (const k of [c, ...run.chars.filter((k) => k.name === "other")]) k.rot = rot;
    const joined: Run = { chars: rot ? [...run.chars, c] : [c, ...run.chars], vertical: true };
    found = found.filter((r) => r !== mark).map((r) => (r === run ? joined : r));
  }
  return found;
}

/** Attaches digits to the piece beside them in vertical text. */
function withCounts(group: Char[]): Char[] {
  const used = new Set<Char>();
  for (const c of group) {
    if (!isHand(c)) continue;
    const count = group
      .filter((d) => isDigit(d) && 0.3 < Math.abs(d.x - c.x) && Math.abs(d.x - c.x) < 2 && Math.abs(d.y - c.y) < 0.4 && d.size < c.size * 1.3)
      .sort((a, b) => a.x - b.x);
    const closer = (d: Char) => group.some((o) => o !== c && isHand(o) && Math.abs(o.y - d.y) < 0.4 && Math.abs(o.x - d.x) < Math.abs(c.x - d.x));
    if (count.length && !count.some(closer)) {
      c.count = count[0].rot && c.rot ? count.reverse() : count;
      for (const d of count) used.add(d);
    }
  }
  return group.filter((c) => !used.has(c));
}

const plain = (c: Char) => (c.name.length > 1 ? "?" : c.name);

/** Second rows of hands that are too long for one, by the head of the first. */
export function wrapped(runs: Run[]): Map<Char, Char[]> {
  const found = new Map<Char, Char[]>();
  const level = runs
    .filter((r) => !r.vertical && r.chars.every((c) => c.rot === r.chars[0].rot))
    .map((r) => (r.chars[0].rot ? [...r.chars].reverse() : r.chars));
  for (const first of level) {
    const m = LINE.exec(spell(first)[0])?.groups;
    if (!m?.word || !m.items) continue;
    const head = first.find(isHand)!;
    for (const run of level) {
      const c = run[0];
      const down = (c.rot ? head.y - c.y : c.y - head.y) / head.size;
      if (c.rot === head.rot && 0.8 < down && down < 2 && Math.abs(c.x - head.x) < 0.4 * head.size && ITEMS.test(spell(run)[0])) found.set(first[0], run);
    }
  }
  return found;
}

/** Text of a run and the certainty of its weakest character. */
export function spell(run: Char[]): [string, number] {
  const all = run.flatMap((c) => [c, ...(c.count ?? [])]);
  return [all.map(plain).join(""), Math.min(1, ...all.map((c) => c.p))];
}

/** First piece after an owner and a player name, and whether a gap marks it. */
export function named(run: Char[], vertical: boolean): [number | null, boolean] {
  const text = run.map(plain).join("");
  const label = LABEL.exec(text)!;
  const end = label[0].length;
  const late = end ? null : /持ち?駒/.exec(text);
  if (late && !new RegExp(`[${HAND}▲△先後上下手攻受方玉]`).test(text.slice(0, late.index))) {
    // A problem number may stand in line with the hand.
    const tail = LINE.exec(text.slice(late.index));
    return [tail ? late.index + (tail.groups!.items ? tail[0].lastIndexOf(tail.groups!.items) : late[0].length) : null, true];
  }
  if (!end || run.length < 3 || run.some((c) => c.count?.length)) return [null, true];
  const gaps = steps(run.map((c) => (vertical ? c.y : c.x))).map(Math.abs);
  for (let i = end + 1; i < run.length; i++) {
    // Piece images under a caption are much larger than its print.
    if (run[i].size > 1.2 * median(run.slice(0, i).map((c) => c.size))) continue;
    const size = Math.max(run[i].size, run[i - 1].size);
    // The mark may stand apart from the name as well.
    const usual = Math.min(median(gaps.slice(label.groups!.mark && i > 2 ? 1 : 0, i - 1)), median(gaps));
    if (gaps[i - 1] > Math.max(1.3 * usual, 1.25 * size) && ITEMS.test(text.slice(i))) return [i, true];
  }
  // Without a gap, a piece at the end of the name cannot be told apart.
  if (vertical && label.groups!.mark) {
    for (let i = end + 3; i < run.length; i++) {
      // Moves such as △七二金 and captions look similar.
      const free = [...text.slice(end, i)].every((k) => !(HAND + DIGITS + "持駒手まで図").includes(k));
      if (free && ITEMS.test(text.slice(i))) return [i, false];
    }
  }
  return [null, true];
}

const isItem = (c: Char) => isHand(c) || isDigit(c) || "×枚つ、".includes(c.name);
const byPlace = (vertical: boolean) => (a: Char, b: Char) => (vertical ? a.y - b.y : a.x - b.x);

/**
 * Widest step between hand pieces and counts, in character sizes.
 *
 * A missed character would otherwise shorten the hand silently.
 */
export function widestGap(run: Char[], vertical: boolean): number {
  const items = run.filter(isItem).sort(byPlace(vertical));
  if (run.some((c) => c.count?.length) || items.length < 2) return 0;
  return Math.max(...steps(items.map((c) => (vertical ? c.y : c.x)))) / median(items.map((c) => c.size));
}

/**
 * Whether some pieces stand further apart than others.
 *
 * An overlooked count leaves room between two pieces that would otherwise
 * touch, and the shortened hand would still read well.
 */
export function uneven(run: Char[], vertical: boolean): boolean {
  if (run.some((c) => c.count?.length)) return false;
  const items = run.filter(isItem).sort(byPlace(vertical));
  const gaps = items
    .slice(1)
    .flatMap((b, i) => (isHand(items[i]) && isHand(b) ? [Math.abs(vertical ? b.y - items[i].y : b.x - items[i].x)] : []));
  return gaps.length > 1 && Math.max(...gaps) > 1.3 * Math.min(...gaps);
}

/**
 * Finds 先手番 or 後手番 standing alone around the board.
 *
 * The detector does not know 番, so it counts as any unknown character there.
 * Labels such as 先手の持駒 go on after it, and names come for both players.
 */
export function turnWord(chars: Char[]): string | null {
  const outside = chars.filter((c) => !within(c));
  const found = new Set<string>();
  for (const first of outside) {
    if (!"先後".includes(first.name) || first.p < SURE) continue;
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const step = (from: Char, by: 1 | -1) =>
        outside.find((c) => {
          const [along, across] = [((c.x - from.x) * dx + (c.y - from.y) * dy) * by, Math.abs((c.x - from.x) * dy + (c.y - from.y) * dx)];
          return c !== from && 0.4 * first.size < along && along < 1.7 * first.size && across < 0.35 * first.size;
        });
      const second = step(first, 1);
      const third = second?.name === "手" && second.p >= SURE ? step(second, 1) : undefined;
      const alike = third && third.size > 0.6 * first.size && third.size < 1.6 * first.size;
      if (third?.name === "other" && alike && !step(third, 1) && !step(first, -1)) found.add(first.name);
    }
  }
  return found.size === 1 ? `${[...found][0]}手番` : null;
}
