/** What the browser tests share: a page with diagrams, a server and Chromium with the extension. */

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { KINDS, parseSfen } from "../src/shogi/position.ts";

const root = new URL("..", import.meta.url).pathname;
const fonts = join(root, "../data/fonts");

export const GAME = "l3k2nl/3+R5/p1pp1pppp/9/9/2P6/P2P1PPPP/2+n2+l3/LN1GK1SN1 w RB2GS2Pbg2s2p 1";
export const PROBLEM = "6snk/6gpl/5+R3/9/9/9/9/9/9 b GS 1";
const NUMERALS = "一二三四五六七八九十";
const number = (n: number) => (n > 10 ? "十" + NUMERALS[n - 11] : NUMERALS[n - 1]);

/** A plain diagram like those in books and articles. */
export function diagram(sfen: string, { flip = false, numbers = true, gote = true, labels = true } = {}): string {
  const { board, hands } = parseSfen(sfen);
  const c = 36;
  const [left, top] = [70, 50];
  const parts: string[] = [];
  const text = (x: number, y: number, size: number, t: string, turned = false) =>
    parts.push(`<text x="${x}" y="${y}" font-size="${size}" text-anchor="middle" dominant-baseline="central" ${turned ? `transform="rotate(180 ${x} ${y})"` : ""}>${t}</text>`);
  for (let i = 0; i <= 9; i++) {
    const w = i % 9 ? 1 : 2;
    parts.push(`<path d="M${left + i * c} ${top}v${9 * c}M${left} ${top + i * c}h${9 * c}" stroke="#000" stroke-width="${w}"/>`);
  }
  board.forEach((p, i) => {
    const at = flip ? 80 - i : i;
    if (p) text(left + ((at % 9) + 0.5) * c, top + (Math.floor(at / 9) + 0.5) * c, 27, p.name, (p.owner === "w") !== flip);
  });
  if (numbers)
    for (let i = 0; i < 9; i++) {
      text(left + (i + 0.5) * c, top - 11, 13, String(flip ? i + 1 : 9 - i));
      text(left + 9 * c + 11, top + (i + 0.5) * c, 13, NUMERALS[flip ? 8 - i : i]);
    }
  for (const owner of ["b", "w"] as const) {
    if (owner === "w" && !gote) continue;
    const near = (owner === "b") !== flip;
    const held = KINDS.filter((k) => hands[owner][k]).map((k) => k + (hands[owner][k] > 1 ? number(hands[owner][k]) : "")).join("") || "なし";
    const line = [...(labels ? (owner === "b" ? "▲先手持駒" : "△後手持駒") : ""), ...held];
    line.forEach((t, i) => (near ? text(left + 9 * c + 44, top + 20 + i * 24, 20, t) : text(left - 34, top + 9 * c - 20 - i * 24, 20, t, true)));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="400" font-family="Diagram">${parts.join("")}</svg>`;
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>test</title>
<style>@font-face{font-family:Diagram;src:url(/font.ttf)} body{margin:20px;font:16px sans-serif} figure{margin:30px 0}</style>
<p>△後手の持ち駒は飛角金と書いた本文です。</p>
<figure id="game">${diagram(GAME)}</figure>
<figure id="problem">${diagram(PROBLEM, { gote: false, labels: false })}<figcaption>詰将棋 3手詰</figcaption></figure>
<figure id="blind">${diagram(GAME, { flip: true, numbers: false, labels: false })}</figure>
<div id="picture" style="display:flex;width:2700px"><img class="target" src="/game.png" width="1200" height="1000"><img src="/game.png" width="1200" height="1000"></div>
<figure id="none"><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Ccircle cx='200' cy='150' r='90'/%3E%3C/svg%3E" width="400" height="300"></figure>
<div id="layered" style="position:relative;width:480px"><img src="/plain.png" width="480" height="400"><b style="position:absolute;left:214px;top:194px;font:27px/36px Diagram;width:36px;text-align:center">金</b></div>
<div id="ticker" style="height:20px;width:200px;overflow:hidden;position:fixed;right:0;bottom:0"><div style="height:9000px"></div></div>
<div style="height:1500px"></div>`;

export async function photograph(context: BrowserContext, page: Page) {
  await context.serviceWorkers()[0].evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    (chrome.action.onClicked as unknown as { dispatch(tab: chrome.tabs.Tab): void }).dispatch(tab);
  });
  await page.waitForFunction(() => document.documentElement.lastElementChild?.tagName === "DIV");
}

export async function pick(context: BrowserContext, page: Page, id: string, kind = "svg"): Promise<Page> {
  await page.bringToFront();
  await page.locator(`#${id} ${kind}`).first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(700);
  await photograph(context, page);
  const box = (await page.locator(`#${id} ${kind}`).first().boundingBox())!;
  const opened = context.waitForEvent("page");
  await page.mouse.move(box.x + 200, box.y + 200, { steps: 3 });
  await page.mouse.click(box.x + 200, box.y + 200);
  const app = await opened;
  app.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
  await app.waitForFunction(() => /読み取りました|見つかりません|できませんでした/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
  return app;
}

export const copied = async (app: Page, button: string) => {
  await app.bringToFront();
  // The note of an earlier copy would end the wait too soon.
  await app.evaluate(() => void (document.getElementById("copied")!.textContent = ""));
  await app.click(button);
  await app.waitForFunction(() => document.getElementById("copied")!.textContent);
  return app.evaluate(() => navigator.clipboard.readText());
};

const work = mkdtempSync(join(tmpdir(), "sfensnap-"));
const font = ["bizudmincho.ttf"].map((f) => join(fonts, f)).find(existsSync) ?? process.env.FONT;
assert.ok(font, "no font for the test page");
/** Pictures that the page shows, made by the tests from its own diagrams. */
export const pictures: Record<string, Uint8Array> = {};
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png", ".txt": "text/plain" };
/** Pages by path. */
export const pages: Record<string, string> = { "/": PAGE };
/** The page for the web lies in a directory of its server, as on GitHub Pages. */
export const SITE = "/sfensnap/";
/** Whether the server has lost the model. */
export const fault = { broken: false };
/** The large files that the server handed out. */
export const sent: string[] = [];
const server = createServer((request, response) => {
  if (!request.url!.startsWith(SITE)) return serve(request.url!, response);
  const file = join(root, "dist-web", request.url!.slice(SITE.length) || "index.html");
  if (!existsSync(file) || (fault.broken && file.endsWith(".onnx.gz"))) return response.writeHead(404).end();
  if (/worker-|\.wasm|\.onnx/.test(file)) sent.push(file);
  // As GitHub Pages does.
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "max-age=600" }).end(readFileSync(file));
}).listen(0, "127.0.0.1");
const serve = (path: string, response: ServerResponse) => {
  // One file never arrives.
  if (path !== "/never") response.end(path === "/font.ttf" ? readFileSync(font) : pictures[path] ?? pages[path] ?? "");
};
await new Promise((done) => server.once("listening", done));
export const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
cpSync(join(root, "dist"), join(work, "extension"), { recursive: true });
const path = join(work, "extension/manifest.json");
writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), host_permissions: ["<all_urls>"] }));

export const context = await chromium.launchPersistentContext(join(work, "profile"), {
  channel: "chromium",
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: Number(process.env.DPR ?? 1),
  args: [`--disable-extensions-except=${work}/extension`, `--load-extension=${work}/extension`],
});
if (!context.serviceWorkers().length) await context.waitForEvent("serviceworker");
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
context.setDefaultTimeout(6000);

export async function close() {
  await context.close();
  server.close();
  server.closeAllConnections();
  rmSync(work, { recursive: true, force: true });
}
