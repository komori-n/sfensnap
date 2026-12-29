/**
 * Drives the built extension in Chromium: capture, pick, correct and copy.
 * Then drops a picture on the page for the web.
 *
 * Chrome grants activeTab only to a real click on the toolbar, which cannot
 * be simulated, so the copy under test may read every page instead.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { importKIF } from "tsshogi";
import { parseSfen } from "../src/shogi/position.ts";
import { GAME, PROBLEM, SITE, close, context, copied, fault, photograph, pick, pictures, sent, url } from "./harness.ts";

const shots = process.argv[2];
try {
  const outside: string[] = [];
  context.on("request", (r) => {
    if (!r.url().startsWith(url) && !/^(chrome-extension|blob|data):/.test(r.url())) outside.push(r.url());
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: "#game svg { zoom: 3 }" }).then(async (style) => {
    pictures["/game.png"] = await page.locator("#game svg").screenshot();
    await style.evaluate((element) => (element as Element).remove());
    pictures["/plain.png"] = await page.locator("#game svg").screenshot();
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

  // A diagram seen from gote is set right as a whole; the board on the screen turns too.
  const corner = () => game.evaluate(() => document.querySelector("#board button")!.ariaLabel);
  assert.match((await corner())!, /^9一 後手香/);
  await game.click("#swapSides");
  assert.equal(await copied(game, "#copySfen"), "1ns1kg1nl/3+L2+N2/pppp1p2p/6p2/9/9/PPPP1PP1P/5+r3/LN2K3L w BG2S2Prb2gs2p 1");
  assert.match((await corner())!, /^9一 空/);
  assert.equal(await game.isChecked("#view input[value=w]"), true);
  await game.click("#swapSides");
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

  // Escape leaves the page as it was.
  await page.bringToFront();
  await photograph(context, page);
  await page.keyboard.press("Escape");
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
  }, [pictures["/plain.png"], await page.locator("#problem svg").screenshot()].map((png) => `data:image/png;base64,${Buffer.from(png).toString("base64")}`));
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
  fault.broken = true;
  await drag("drop");
  await web.click("#consent .main");
  await web.waitForFunction(() => /読み取れませんでした/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
  fault.broken = false;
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
  await close();
}
