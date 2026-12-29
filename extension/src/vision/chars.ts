/** Characters that the detector knows. Positions are in board cells. */

export interface Char {
  x: number;
  y: number;
  size: number;
  name: string;
  p: number;
  /** Whether it stands upside down. */
  rot: boolean;
  /** Certainty of the orientation. */
  pRot?: number;
  /** Digits set beside a piece in vertical text. */
  count?: Char[];
}

export const PIECES = "歩香桂銀金角飛玉と杏圭全馬龍";
export const DIGITS = "一二三四五六七八九十0123456789";
export const KANJI = DIGITS.slice(0, 10);
const WORDS = "持駒ちなし無残りべすてつ先後上下手攻受方図はま▲△:×枚、";
const COORDS = Array.from({ length: 9 }, (_, i) => `c${i + 1}`);
/** Outputs of the model in order; must equal CLASSES in tools/synth.py. */
export const CLASSES = ["", "coord", "other", ...PIECES, ...DIGITS, ...WORDS, ...COORDS];

/** Pieces of a full set, apart from the kings. */
export const MAX: Record<string, number> = { 飛: 2, 角: 2, 金: 4, 銀: 4, 桂: 4, 香: 4, 歩: 18 };
export const HAND = Object.keys(MAX).join("");
/** Unpromoted piece behind each promoted one. */
export const BASE: Record<string, string> = { と: "歩", 杏: "香", 圭: "桂", 全: "銀", 馬: "角", 龍: "飛" };

/** Readings below this certainty need another witness or the user. */
export const SURE = 0.9;

export const isHand = (c: Char) => HAND.includes(c.name);
export const isDigit = (c: Char) => DIGITS.includes(c.name);
export const isCoord = (c: Char) => /^c\d$/.test(c.name);
export const within = (c: { x: number; y: number }, slack = 0) => -slack < c.x && c.x < 9 + slack && -slack < c.y && c.y < 9 + slack;
export const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
