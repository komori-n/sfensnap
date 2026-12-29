/** Positions, and their SFEN and KIF forms. */

import { BASE, MAX } from "../vision/chars.ts";

export type Owner = "b" | "w";
export type Hand = Record<string, number>;

export interface Piece {
  /** One character, with promoted pieces written と杏圭全馬龍. */
  name: string;
  owner: Owner;
}

export interface Position {
  /** Ranks from the top, each from file 9 to file 1, as sente sees them. */
  board: (Piece | null)[];
  hands: Record<Owner, Hand>;
  turn: Owner;
}

const LETTERS: Record<string, string> = { 玉: "K", 飛: "R", 角: "B", 金: "G", 銀: "S", 桂: "N", 香: "L", 歩: "P" };
const NUMERALS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
export const KINDS = Object.keys(MAX);

const letter = ({ name, owner }: Piece) => {
  const base = LETTERS[BASE[name] ?? name];
  return (name in BASE ? "+" : "") + (owner === "b" ? base : base.toLowerCase());
};

export function toSfen({ board, hands, turn }: Position): string {
  const ranks = NUMERALS.slice(1).map((_, r) =>
    board
      .slice(r * 9, r * 9 + 9)
      .map((p) => (p ? letter(p) : "1"))
      .join("")
      .replace(/1+/g, (gap) => String(gap.length)),
  );
  const held = (["b", "w"] as const).flatMap((owner) =>
    KINDS.filter((k) => hands[owner][k]).map((name) => (hands[owner][name] > 1 ? hands[owner][name] : "") + letter({ name, owner })),
  );
  return `${ranks.join("/")} ${turn} ${held.join("") || "-"} 1`;
}

export function parseSfen(sfen: string): Position {
  const [ranks, turn, held] = sfen.trim().split(/\s+/);
  const names = Object.fromEntries(Object.entries(LETTERS).map(([k, v]) => [v, k]));
  const promoted = Object.fromEntries(Object.entries(BASE).map(([k, v]) => [v, k]));
  const piece = (text: string): Piece => {
    const c = text[text.length - 1];
    const name = names[c.toUpperCase()];
    return { name: text.length > 1 ? promoted[name] : name, owner: c === c.toUpperCase() ? "b" : "w" };
  };
  const board = ranks.split("/").flatMap((rank) =>
    [...rank.matchAll(/\d|\+?[a-z]/gi)].flatMap(([t]): (Piece | null)[] => (/\d/.test(t) ? Array(Number(t)).fill(null) : [piece(t)])),
  );
  if (board.length !== 81) throw new Error(`not a board: ${sfen}`);
  const hands: Position["hands"] = { b: {}, w: {} };
  for (const [, n, c] of (held ?? "-").matchAll(/(\d*)([a-z])/gi)) {
    const { name, owner } = piece(c);
    hands[owner][name] = Number(n || 1);
  }
  return { board, hands, turn: turn === "w" ? "w" : "b" };
}

const count = (n: number) => (n < 10 ? NUMERALS[n] : `十${NUMERALS[n - 10]}`);

/** Readers know numbers up to 十八, so a larger count is written in parts that they add up. */
const held = (name: string, n: number): string => (n > 18 ? `${held(name, 18)}　${held(name, n - 18)}` : name + (n > 1 ? count(n) : ""));

/** Position diagram with no moves, in the format of 柿木将棋. */
export function toKif({ board, hands, turn }: Position): string {
  const listing = (owner: Owner) =>
    KINDS.filter((k) => hands[owner][k])
      .map((k) => held(k, hands[owner][k]))
      .join("　") || "なし";
  const ranks = NUMERALS.slice(1).map(
    (n, r) =>
      `|${board
        .slice(r * 9, r * 9 + 9)
        .map((p) => (p ? (p.owner === "w" ? "v" : " ") + p.name : " ・"))
        .join("")}|${n}`,
  );
  return [
    "手合割：その他",
    `後手の持駒：${listing("w")}`,
    "  ９ ８ ７ ６ ５ ４ ３ ２ １",
    "+---------------------------+",
    ...ranks,
    "+---------------------------+",
    `先手の持駒：${listing("b")}`,
    turn === "b" ? "先手番" : "後手番",
    "先手：",
    "後手：",
    "手数----指手---------消費時間--",
    "",
  ].join("\n");
}

/** Pieces of a full set that are neither on the board nor in the given hands. */
export function remaining(board: Position["board"], ...hands: Hand[]): Hand {
  const left: Hand = { ...MAX };
  for (const p of board) if (p && p.name !== "玉") left[BASE[p.name] ?? p.name]--;
  for (const hand of hands) for (const [k, n] of Object.entries(hand)) left[k] -= n;
  return left;
}

export const listed = (hand: Hand) =>
  KINDS.filter((k) => hand[k])
    .map((k) => k + (hand[k] > 1 ? hand[k] : ""))
    .join(" ");

const squareName = (i: number) => `${9 - (i % 9)}${NUMERALS[Math.floor(i / 9) + 1]}`;

/** Things that no legal position shows. */
export function faults({ board, hands }: Pick<Position, "board" | "hands">): string[] {
  const found: string[] = [];
  const over = Object.entries(remaining(board, hands.b, hands.w)).filter(([, n]) => n < 0);
  if (over.length) found.push(`駒が多すぎます: ${over.map(([k, n]) => `${k}${-n}枚`).join("、")}`);
  for (const owner of ["b", "w"] as const) {
    const who = owner === "b" ? "先手" : "後手";
    if (board.filter((p) => p?.name === "玉" && p.owner === owner).length > 1) found.push(`${who}の玉が2枚あります`);
    for (let c = 0; c < 9; c++) {
      if (board.filter((p, i) => i % 9 === c && p?.name === "歩" && p.owner === owner).length > 1) found.push(`${9 - c}筋で${who}が二歩です`);
    }
    board.forEach((p, i) => {
      if (p?.owner !== owner) return;
      const ahead = owner === "b" ? Math.floor(i / 9) : 8 - Math.floor(i / 9);
      if (("歩香".includes(p.name) && ahead < 1) || (p.name === "桂" && ahead < 2)) found.push(`${squareName(i)}の${p.name}は動けません`);
    });
  }
  return found;
}
