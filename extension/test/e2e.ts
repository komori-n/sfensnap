/**
 * Drives the built extension in Chromium: capture, pick, correct and copy.
 * Then drops a picture on the page for the web.
 *
 * Chrome grants activeTab only to a real click on the toolbar, which cannot
 * be simulated, so the copy under test may read every page instead.
 */

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { importKIF } from "tsshogi";
import { KINDS, parseSfen } from "../src/shogi/position.ts";

const root = new URL("..", import.meta.url).pathname;
const fonts = join(root, "../data/fonts");
const shots = process.argv[2];

const GAME = "l3k2nl/3+R5/p1pp1pppp/9/9/2P6/P2P1PPPP/2+n2+l3/LN1GK1SN1 w RB2GS2Pbg2s2p 1";
const PROBLEM = "6snk/6gpl/5+R3/9/9/9/9/9/9 b GS 1";
const NUMERALS = "一二三四五六七八九十";
const number = (n: number) => (n > 10 ? "十" + NUMERALS[n - 11] : NUMERALS[n - 1]);

/** A plain diagram like those in books and articles. */
function diagram(sfen: string, { flip = false, numbers = true, gote = true, labels = true } = {}): string {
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

async function photograph(context: BrowserContext, page: Page) {
  await context.serviceWorkers()[0].evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    (chrome.action.onClicked as unknown as { dispatch(tab: chrome.tabs.Tab): void }).dispatch(tab);
  });
  await page.waitForFunction(() => document.documentElement.lastElementChild?.tagName === "DIV");
}

async function pick(context: BrowserContext, page: Page, id: string, kind = "svg"): Promise<Page> {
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

const copied = async (app: Page, button: string) => {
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
let picture: Uint8Array = new Uint8Array();
let plain: Uint8Array = new Uint8Array();
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png", ".txt": "text/plain" };
/** The page for the web lies in a directory of its server, as on GitHub Pages. */
const SITE = "/sfensnap/";
let broken = false;
/** The large files that the server handed out. */
const sent: string[] = [];
const server = createServer((request, response) => {
  if (!request.url!.startsWith(SITE)) return serve(request.url!, response);
  const file = join(root, "dist-web", request.url!.slice(SITE.length) || "index.html");
  if (!existsSync(file) || (broken && file.endsWith(".onnx.gz"))) return response.writeHead(404).end();
  if (/worker\.js|\.wasm|\.onnx/.test(file)) sent.push(file);
  // As GitHub Pages does.
  response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "max-age=600" }).end(readFileSync(file));
}).listen(0, "127.0.0.1");
const serve = (path: string, response: ServerResponse) => void response.end(path === "/font.ttf" ? readFileSync(font) : path === "/game.png" ? picture : path === "/plain.png" ? plain : path === "/" ? PAGE : "");
await new Promise((done) => server.once("listening", done));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
cpSync(join(root, "dist"), join(work, "extension"), { recursive: true });
const path = join(work, "extension/manifest.json");
writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), host_permissions: ["<all_urls>"] }));

const context = await chromium.launchPersistentContext(join(work, "profile"), {
  channel: "chromium",
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: Number(process.env.DPR ?? 1),
  args: [`--disable-extensions-except=${work}/extension`, `--load-extension=${work}/extension`],
});
try {
  if (!context.serviceWorkers().length) await context.waitForEvent("serviceworker");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  context.setDefaultTimeout(6000);
  const outside: string[] = [];
  context.on("request", (r) => {
    if (!r.url().startsWith(url) && !/^(chrome-extension|blob|data):/.test(r.url())) outside.push(r.url());
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: "#game svg { zoom: 3 }" }).then(async (style) => {
    picture = await page.locator("#game svg").screenshot();
    await style.evaluate((element) => (element as Element).remove());
    plain = await page.locator("#game svg").screenshot();
  });
  await page.reload();
  await page.evaluate(() => document.fonts.ready);

  // A labelled game diagram: only the turn is not shown.
  const game = await pick(context, page, "game");
  if (shots) await game.screenshot({ path: join(shots, "game.png"), fullPage: true });
  console.log("game:", await game.textContent("#progress"), "|", await game.textContent("#issues"));
  // An unknown turn counts as sente's.
  assert.equal(await copied(game, "#copySfen"), GAME.replace(" w ", " b "));
  assert.equal(await game.locator("#turn.open").count(), 1);
  // The copy buttons are in reach on a small screen without scrolling.
  await game.setViewportSize({ width: 1280, height: 800 });
  // Both hands are in view at once on a common laptop.
  const hands = (await game.locator("#handB").boundingBox())!;
  assert.ok(hands.y + hands.height <= (await game.locator("#output").boundingBox())!.y);
  if (shots) await game.screenshot({ path: join(shots, "small.png") });
  await game.setViewportSize({ width: 1280, height: 640 });
  await game.evaluate(() => scrollTo(0, 0));
  const reach = (await game.locator("#copySfen").boundingBox())!;
  assert.ok(reach.y + reach.height <= 640);
  await game.setViewportSize({ width: 1280, height: 900 });
  await game.check("#turn input[value=w]");
  assert.equal(await copied(game, "#copySfen"), GAME);
  const record = importKIF(await copied(game, "#copyKif"));
  assert.ok(!(record instanceof Error));
  assert.equal(record.position.sfen, GAME);
  assert.deepEqual(await game.evaluate(() => chrome.storage.session.get()), {});

  // Hands given to the wrong side change places in one click, and back.
  await game.click("#swapHands");
  assert.notEqual(await copied(game, "#copySfen"), GAME);
  await game.click("#swapHands");
  assert.equal(await copied(game, "#copySfen"), GAME);

  // Correcting the board and a hand by hand.
  await game.click("[aria-label^='5一']");
  if (shots) await game.screenshot({ path: join(shots, "palette.png") });
  await game.click("#palette >> text=空にする");
  await game.click("[aria-label='先手の持ち駒'] [aria-label='歩を減らす']");
  assert.match(await copied(game, "#copySfen"), /^l6nl.* w RB2GSPbg2s2p 1$/);

  // Any count can be typed, even one that no real set of pieces has.
  await game.fill("[aria-label='先手の持ち駒'] [aria-label='歩の枚数']", "30");
  await game.click("[aria-label='先手の持ち駒'] [aria-label='飛を増やす']");
  assert.match(await copied(game, "#copySfen"), / w 2RB2GS30Pbg2s2p 1$/);
  assert.match((await game.textContent("#copied"))!, /不正/);
  // The editor never shows a count that the output does not have.
  await game.fill("[aria-label='先手の持ち駒'] [aria-label='歩の枚数']", "300");
  assert.equal(await game.inputValue("[aria-label='先手の持ち駒'] [aria-label='歩の枚数']"), "99");
  assert.match((await game.textContent("#sfen"))!, /99P/);

  // A picked picture is read whole and alone, though it runs off the screen and has neighbours.
  const large = await pick(context, page, "picture", "img");
  if (shots) await large.screenshot({ path: join(shots, "picture.png"), fullPage: true });
  assert.deepEqual(await large.evaluate(() => [...["width", "height"].map((k) => (document.getElementById("image") as HTMLCanvasElement)[k as "width"])]), [1440, 1200].map((v) => v * Number(process.env.DPR ?? 1)));
  assert.equal(await copied(large, "#copySfen"), GAME.replace(" w ", " b "));

  // The part to read can be chosen again from everything that was on the screen.
  const again = await pick(context, page, "game");
  const box = (await page.locator("#game svg").boundingBox())!;
  const size = () => again.evaluate(() => [...["width", "height"].map((k) => (document.getElementById("image") as HTMLCanvasElement)[k as "width"])]);
  const first = await size();
  await again.click("#trim");
  // An emulated pixel ratio does not reach the photograph.
  const ratio = (await size())[0] / 1280;
  assert.deepEqual(await size(), [1280 * ratio, 900 * ratio]);
  assert.ok(first[0] < 600 * ratio);
  if (shots) await again.screenshot({ path: join(shots, "trim.png"), fullPage: true });
  await again.keyboard.press("Escape");
  assert.deepEqual(await size(), first);
  await again.click("#trim");
  const shown = (await again.locator("#image").boundingBox())!;
  const spot = (x: number, y: number) => [shown.x + (x * shown.width) / 1280, shown.y + (y * shown.height) / 900] as const;
  await again.mouse.move(...spot(box.x + 5, box.y + 5));
  await again.mouse.down();
  await again.mouse.move(...spot(box.x + 200, box.y + 200), { steps: 4 });
  await again.mouse.move(...spot(box.x + 475, box.y + 395), { steps: 4 });
  await again.mouse.up();
  await again.waitForFunction(() => /読み取りました/.test(document.getElementById("progress")!.textContent!) && document.querySelector("#overlay .frame"), null, { timeout: 30000 });
  assert.ok(Math.abs((await size())[0] - 470 * ratio) < 8);
  assert.equal(await copied(again, "#copySfen"), GAME.replace(" w ", " b "));

  // Without a board there is still an empty one to fill in.
  const none = await pick(context, page, "none", "img");
  assert.match((await none.textContent("#progress"))!, /見つかりません/);
  assert.equal(await copied(none, "#copySfen"), "9/9/9/9/9/9/9/9/9 b - 1");

  // A captioned problem without the defender's hand is complete at once.
  const problem = await pick(context, page, "problem");
  if (shots) await problem.screenshot({ path: join(shots, "problem.png"), fullPage: true });
  console.log("problem:", await problem.textContent("#progress"), "|", await problem.textContent("#issues"));
  assert.equal(await copied(problem, "#copySfen"), "6snk/6gpl/5+R3/9/9/9/9/9/9 b GSr2b2g2s3n3l17p 1");

  // Without numbers or labels, naming the near side settles everything else.
  const blind = await pick(context, page, "blind");
  if (shots) await blind.screenshot({ path: join(shots, "blind.png"), fullPage: true });
  console.log("blind:", await blind.textContent("#progress"), "|", await blind.textContent("#issues"));
  await blind.click("#view input[value=w]");
  await blind.waitForFunction(() => !document.querySelector("#view.open"));
  console.log("  after the direction:", await blind.textContent("#issues"));
  await blind.click("#turn input[value=w]");
  assert.equal(await copied(blind, "#copySfen"), GAME);

  // Labelled hands stay with their owner when the turn was named first; typing in a worked-out hand settles its heading.
  const named = await pick(context, page, "game");
  await named.click("#turn input[value=w]");
  await named.click("[aria-label='先手の持ち駒'] [aria-label='歩を増やす']");
  await named.click("#view input[value=w]");
  await named.waitForFunction(() => document.querySelector("#board .label:nth-child(2)")!.textContent === "1");
  assert.match((await named.textContent("#sfen"))!, / w RB2GS3Pbg2s2p 1$/);
  const typed = await pick(context, page, "problem");
  assert.match((await typed.textContent("#handW .title"))!, /計算/);
  await typed.fill("#handW [aria-label='歩の枚数']", "3");
  assert.doesNotMatch((await typed.textContent("#handW .title"))!, /計算/);

  // Scrolling while choosing takes a new photograph.
  await page.bringToFront();
  await photograph(context, page);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => document.documentElement.lastElementChild?.tagName !== "DIV");
  await page.waitForFunction(() => document.documentElement.lastElementChild?.tagName === "DIV");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.documentElement.lastElementChild?.tagName), "BODY");
  // Giving up right after a scroll stays given up.
  await photograph(context, page);
  await page.evaluate(() => scrollTo(0, 40));
  await page.waitForFunction(() => (document.documentElement.lastElementChild as HTMLElement).style.display === "none");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1200);
  assert.equal(await page.evaluate(() => document.documentElement.lastElementChild?.tagName), "BODY");

  // Something that scrolls for ever elsewhere does not get in the way.
  await page.evaluate(() => void setInterval(() => (document.getElementById("ticker")!.scrollTop += 1), 50));
  const ticking = await pick(context, page, "game");
  assert.equal(await copied(ticking, "#copySfen"), GAME.replace(" w ", " b "));

  // Pieces laid over a picture of the board are read as they are seen.
  const layered = await pick(context, page, "layered", "img");
  const seen = await copied(layered, "#copySfen");
  assert.equal(parseSfen(seen).board[40]?.name, "金", seen);

  // Pictures handed over at the same time reach their own pages.
  const pages = context.pages().length;
  await context.serviceWorkers()[0].evaluate(async (images) => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const message = chrome.runtime.onMessage as unknown as { dispatch(message: unknown, sender: unknown, reply: unknown): void };
    for (const image of images) message.dispatch({ type: "picked", shot: { image, near: null, about: "" } }, { tab }, () => {});
  }, [plain, await page.locator("#problem svg").screenshot()].map((png) => `data:image/png;base64,${Buffer.from(png).toString("base64")}`));
  while (context.pages().length < pages + 2) await page.waitForTimeout(50);
  const both = await Promise.all(context.pages().slice(pages).map(async (app) => {
    await app.waitForFunction(() => /読み取りました/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
    return (await app.textContent("#sfen"))!.split(" ")[0];
  }));
  assert.deepEqual(both.sort(), [GAME, PROBLEM].map((sfen) => sfen.split(" ")[0]).sort());

  // Without a network the extension still starts and reads a file.
  await context.setOffline(true);
  const fresh = await context.newPage();
  await fresh.goto(game.url());
  if (shots) await fresh.screenshot({ path: join(shots, "empty.png") });
  const svg = await page.locator("#game svg").screenshot();
  await fresh.setInputFiles("#file", { name: "a.png", mimeType: "image/png", buffer: svg });
  await fresh.waitForFunction(() => /読み取りました/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
  console.log("offline:", await fresh.textContent("#progress"), "threads allowed:", await fresh.evaluate(() => crossOriginIsolated));
  await context.setOffline(false);

  // The page for the web takes a dropped picture and asks no other server for anything.
  const web = await context.newPage();
  const troubles: string[] = [];
  web.on("console", (m) => m.type() === "error" && troubles.push(m.text()));
  web.on("pageerror", (e) => troubles.push(String(e)));
  await web.goto(url + SITE.slice(1), { waitUntil: "networkidle" });
  // The model and its runtime are large, so they wait for a picture.
  const heavy = () => sent.length;
  assert.equal(heavy(), 0);
  if (shots) await web.screenshot({ path: join(shots, "web-empty.png") });
  const drag = (kind: string) =>
    web.evaluate(([type, data]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "a.png", { type: "image/png" }));
      document.getElementById("empty")!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }, [kind, svg.toString("base64")]);
  await drag("dragover");
  assert.equal(await web.locator("body.over").count(), 1);
  const began = Date.now();
  await drag("drop");
  // The page asks before it downloads anything, and takes no for an answer.
  await web.waitForSelector("#consent[open]");
  if (shots) await web.screenshot({ path: join(shots, "web-consent.png") });
  await web.click("#consent >> text=やめる");
  await web.waitForSelector("#empty");
  assert.equal(heavy(), 0);
  // A download that fails is tried again with the next picture, without asking.
  broken = true;
  await drag("drop");
  await web.click("#consent .main");
  await web.waitForFunction(() => /読み取れませんでした/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
  broken = false;
  troubles.length = 0;
  await web.evaluate(() => (document.getElementById("empty")!.hidden = false));
  await drag("drop");
  assert.equal(await web.locator("body.over").count(), 0);
  await web.waitForFunction(() => /読み取りました/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
  console.log(`web: read in ${((Date.now() - began) / 1000).toFixed(1)}s`);
  assert.ok(heavy() > 0);
  assert.equal(await copied(web, "#copySfen"), GAME.replace(" w ", " b "));
  if (shots) await web.screenshot({ path: join(shots, "web.png") });
  // On the next visit the browser still has the files, so there is nothing to ask.
  const before = heavy();
  await web.reload();
  await drag("drop");
  await web.waitForFunction(() => /読み取りました/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
  assert.equal(await web.locator("#consent[open]").count(), 0);
  assert.equal(heavy(), before);
  await web.setViewportSize({ width: 390, height: 800 });
  // The outline follows the picture one frame later.
  await web.waitForFunction(() => document.documentElement.scrollWidth === 390);
  if (shots) await web.screenshot({ path: join(shots, "web-phone.png"), fullPage: true });
  await web.goto(`${url}${SITE.slice(1)}privacy.html`);
  if (shots) await web.screenshot({ path: join(shots, "privacy.png"), fullPage: true });
  assert.deepEqual(troubles, []);
  assert.deepEqual(outside, []);
  console.log("ok");
} finally {
  await context.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
