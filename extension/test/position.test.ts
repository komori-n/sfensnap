import assert from "node:assert/strict";
import { test } from "node:test";
import { importKIF, Position as Checked } from "tsshogi";
import { faults, parseSfen, remaining, toKif, toSfen } from "../src/shogi/position.ts";

const SFENS = {
  start: "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1",
  gote: "l3k2nl/3+R5/p1pp1pppp/9/9/2P6/P2P1PPPP/2+n2+l3/LN1GK1SN1 w RB2GS2Pbg2s2p 1",
  "one king": "4k4/9/4P4/9/9/9/9/9/9 b G2r2b3g4s4n4l17p 1",
  handicap: "4k4/9/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL w - 1",
  "many pawns": "4k4/9/9/9/9/9/9/9/4K4 b R2G18P 1",
  "too many pawns": "4k4/9/9/9/9/9/9/9/4K4 b 3R30P21p 1",
  promoted: "4k4/1+p+l+n+s+b+r2/9/9/9/9/1+P+L+N+S+B+R2/9/4K4 b - 1",
};

for (const [name, sfen] of Object.entries(SFENS)) {
  test(`${name}: SFEN and KIF keep the position`, () => {
    const position = parseSfen(sfen);
    assert.equal(toSfen(position), sfen);
    // An independent library must read the KIF back as the same position.
    const record = importKIF(toKif(position));
    assert.ok(!(record instanceof Error), String(record));
    assert.equal(record.position.sfen, Checked.newBySFEN(sfen)!.sfen);
  });
}

test("the rest of a problem goes to the defender", () => {
  const { board } = parseSfen("4k4/9/9/9/4+R4/9/9/9/9 b 2G 1");
  assert.deepEqual(remaining(board, { 金: 2 }), { 飛: 1, 角: 2, 金: 2, 銀: 4, 桂: 4, 香: 4, 歩: 18 });
});

test("impossible positions are reported", () => {
  assert.deepEqual(faults(parseSfen(SFENS.gote)).length, 0);
  const text = (sfen: string) => faults(parseSfen(sfen)).join();
  assert.match(text("4k4/9/4P4/4P4/9/9/9/9/4K4 b - 1"), /5筋で先手が二歩/);
  assert.match(text("4k4/9/9/9/9/9/9/9/4K1n2 b - 1"), /3九の桂|3九/);
  assert.match(text("4k4/9/9/9/9/9/9/9/4K4 b 3R 1"), /飛1枚/);
});
