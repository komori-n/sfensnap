/** Drives the extension and the page for the web through less usual pages, orders and failures. */

import assert from "node:assert/strict";
import type { Page } from "playwright";
import { GAME, PROBLEM, SITE, close, context, copied, diagram, fault, pages, pictures, url } from "./harness.ts";

const READ = GAME.replace(" w ", " b ");
const style = `<!doctype html><meta charset="utf-8"><style>@font-face{font-family:Diagram;src:url(/font.ttf)} body{margin:20px} svg{display:block}</style>`;
const game = `<div id="game" style="width:480px">${diagram(GAME)}</div>`;
Object.assign(pages, {
  "/far": `${style}<div style="height:1300px"></div>${game}<div style="height:1500px"></div>`,
  "/plain": `${style}<div id="gap"></div>${game}<iframe id="inner" srcdoc="<input id=i>" style="width:200px;height:60px"></iframe>`,
  "/dialog": `${style}<dialog id="d">${game}</dialog><script>d.showModal()</script>`,
  "/shadow": `${style}<div id="host"></div><template id="t">${game}</template><script>host.attachShadow({mode:"closed"}).append(t.content)</script>`,
  "/frame": `${style}<iframe src="/plain" style="width:640px;height:460px;border:0"></iframe>`,
  "/scroller": `${style}<div id="box" style="height:500px;width:600px;overflow:auto"><div style="height:900px"></div>${game}<div style="height:900px"></div></div>`,
  "/zoomed": `${style.replace("<style>", "<style>html{zoom:1.5}")}${game}`,
  "/hanging": `${style}${game}<script src="/never"></script>`,
  "/pair": `${style}<figure id="pair" style="margin:0;width:980px;display:flex">${diagram(PROBLEM, { gote: false, labels: false })}${diagram(GAME)}</figure>`,
});

const OURS = context.serviceWorkers()[0].url().replace("background.js", "app.html");
const settled = (app: Page) =>
  app.waitForFunction(() => /読み取りました|見つかりません|できませんでした|読み取れません/.test(document.getElementById("progress")!.textContent!) && !document.body.hasAttribute("aria-busy"), null, { timeout: 30000 });
const sfen = (app: Page) => app.textContent("#sfen");
const layer = (page: Page) => page.evaluate(() => !!document.querySelector("[popover=manual]"));
async function chosen(act: () => Promise<unknown>): Promise<Page> {
  const opened = context.waitForEvent("page");
  await act();
  const app = await opened;
  await settled(app);
  return app;
}
async function visit(path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url + path, { waitUntil: path === "hanging" ? "commit" : "load" });
  if (path !== "hanging") await page.evaluate(() => document.fonts.ready);
  return page;
}
const start = async (page: Page) => {
  await context.serviceWorkers()[0].evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    (chrome.action.onClicked as unknown as { dispatch(tab: chrome.tabs.Tab): void }).dispatch(tab);
  });
  await page.waitForFunction(() => document.querySelector("[popover=manual]"));
};

const steps: [string, () => Promise<void>][] = [
  ["a click right after scrolling, without moving the pointer", async () => {
    const page = await visit("far");
    await page.mouse.move(300, 300);
    await start(page);
    await page.mouse.wheel(0, 1200);
    await page.waitForFunction(() => scrollY === 1200);
    const app = await chosen(async () => {
      await page.mouse.down();
      await page.mouse.up();
    });
    assert.equal(await sfen(app), READ);
    assert.equal(await layer(page), false);
  }],
  ["a tap, which must not press what lies below", async () => {
    const page = await visit("plain");
    await page.evaluate(() => {
      document.getElementById("game")!.onclick = () => (document.title = "pressed");
    });
    await start(page);
    const client = await context.newCDPSession(page);
    const app = await chosen(async () => {
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 250, y: 250 }] });
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    });
    assert.equal(await sfen(app), READ);
    assert.notEqual(await page.title(), "pressed");
  }],
  ["the icon pressed twice, and the page moved before the click", async () => {
    const page = await visit("plain");
    await start(page);
    await page.mouse.move(250, 250);
    await start(page);
    await page.evaluate(() => (document.getElementById("gap")!.style.height = "250px"));
    const app = await chosen(() => page.mouse.click(250, 500));
    assert.equal(await sfen(app), READ);
  }],
  ["Escape with the keyboard in an embedded page, and the button", async () => {
    const page = await visit("plain");
    await page.frameLocator("#inner").locator("#i").click();
    await start(page);
    await page.keyboard.press("Escape");
    assert.equal(await layer(page), false);
    await start(page);
    const place = await page.evaluate(() => innerWidth / 2);
    // The button ends the centred line.
    for (let x = place; x < place + 480 && (await layer(page)); x += 25) await page.mouse.click(x, 32);
    assert.equal(await layer(page), false);
    assert.equal(context.pages().at(-1), page);
  }],
  ["a diagram in a modal dialog", async () => {
    const page = await visit("dialog");
    await start(page);
    const box = (await page.locator("#game").boundingBox())!;
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.matches("[popover]"), [box.x + 200, box.y + 200]), true);
    const app = await chosen(() => page.mouse.click(box.x + 200, box.y + 200));
    assert.equal(await sfen(app), READ);
  }],
  ["a diagram in a web component and in an embedded page", async () => {
    for (const path of ["shadow", "frame"]) {
      const page = await visit(path);
      await start(page);
      const app = await chosen(() => page.mouse.click(260, 260));
      assert.equal(await sfen(app), READ, path);
    }
  }],
  ["a part of the page that scrolls by itself", async () => {
    const page = await visit("scroller");
    await start(page);
    await page.mouse.move(300, 300);
    await page.mouse.wheel(0, 880);
    // An emulated pixel ratio shortens the way of the wheel.
    await page.waitForFunction(() => document.getElementById("box")!.scrollTop > 400);
    await page.evaluate(() => (document.getElementById("box")!.scrollTop = 880));
    const app = await chosen(() => page.mouse.click(300, 300));
    assert.equal(await sfen(app), READ);
  }],
  ["a page enlarged by a pinch or by its style", async () => {
    const page = await visit("plain");
    const client = await context.newCDPSession(page);
    await client.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.5 });
    await start(page);
    const app = await chosen(() => page.mouse.click(250, 250));
    assert.equal(await sfen(app), READ);
    const zoomed = await visit("zoomed");
    await start(zoomed);
    assert.equal(await sfen(await chosen(() => zoomed.mouse.click(400, 400))), READ);
  }],
  ["the icon on our own page, which must not open another", async () => {
    const app = await context.newPage();
    await app.goto(OURS);
    await app.waitForTimeout(300);
    const count = context.pages().length;
    const enabled = await context.serviceWorkers()[0].evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      (chrome.action.onClicked as unknown as { dispatch(tab: chrome.tabs.Tab): void }).dispatch(tab);
      return chrome.action.isEnabled(tab.id);
    });
    await app.waitForTimeout(1500);
    assert.equal(context.pages().length, count);
    assert.equal(enabled, false);
    // The same tab works again once it shows another page.
    await app.goto(url + "plain");
    assert.equal(await context.serviceWorkers()[0].evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return chrome.action.isEnabled(tab.id);
    }), true);
    await start(app);
    await app.keyboard.press("Escape");
  }],
  ["a page that never finishes loading", async () => {
    const page = await visit("hanging");
    await page.waitForFunction(() => document.querySelector("#game svg"));
    await start(page);
    await page.keyboard.press("Escape");
  }],
  ["corrections survive a new reading, another board and a new part", async () => {
    const page = await visit("pair");
    pictures["/pair.png"] = await page.locator("#pair").screenshot();
    const app = await context.newPage();
    await app.goto(OURS);
    await app.setInputFiles("#file", { name: "a.png", mimeType: "image/png", buffer: Buffer.from(pictures["/pair.png"]) });
    await settled(app);
    const first = await sfen(app);
    // The dashed board takes over with a click.
    const other = (await app.locator("#overlay .other").boundingBox())!;
    await app.mouse.click(other.x + other.width / 2, other.y + other.height / 2);
    await app.waitForFunction((old) => document.getElementById("sfen")!.textContent !== old, first);
    await settled(app);
    const boards = [first, await sfen(app)].map((s) => s!.split(" ")[0]).sort();
    assert.deepEqual(boards, [GAME, PROBLEM].map((s) => s.split(" ")[0]).sort());
    assert.equal(await app.locator("#undo").isVisible(), false);
    await app.click("#handB [aria-label='歩を増やす']");
    const mine = await sfen(app);
    await app.click("#reread");
    await settled(app);
    assert.notEqual(await sfen(app), mine);
    await app.click("#undo");
    assert.equal(await sfen(app), mine);
    // The direction still works from there.
    await app.click("#view input[value=w]");
    await app.waitForFunction((old) => document.getElementById("sfen")!.textContent !== old, mine);
    // Counts that are no numbers of pieces are set right.
    await app.fill("#handB [aria-label='金の枚数']", "-3");
    await app.locator("#handB [aria-label='金の枚数']").blur();
    assert.equal(await app.inputValue("#handB [aria-label='金の枚数']"), "0");
    // A refused copy says so.
    await copied(app, "#copySfen");
    await app.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("no"))));
    await app.click("#copyKif");
    await app.waitForFunction(() => /できませんでした/.test(document.getElementById("copied")!.textContent!));
  }],
  ["a finger scrolls the page over the picture", async () => {
    const app = await context.newPage();
    await app.setViewportSize({ width: 390, height: 700 });
    await app.goto(OURS);
    await app.setInputFiles("#file", { name: "a.png", mimeType: "image/png", buffer: Buffer.from(pictures["/pair.png"]) });
    await settled(app);
    await app.click("#handB [aria-label='歩を増やす']");
    const mine = await sfen(app);
    await app.evaluate(() => scrollTo(0, 0));
    const box = (await app.locator("#overlay").boundingBox())!;
    const client = await context.newCDPSession(app);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) => client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const [x, y] = [box.x + box.width * 0.52, box.y + box.height - 8];
    await touch("touchStart", x, y);
    for (let i = 1; i <= 10; i++) await touch("touchMove", x + i * 5, y - i * 12);
    await touch("touchEnd");
    await app.waitForFunction(() => scrollY > 20);
    assert.equal(await sfen(app), mine);
  }],
  ["a download that fails under two pictures", async () => {
    const web = await context.newPage();
    const put = (name: string) => web.setInputFiles("#file", { name, mimeType: "image/png", buffer: Buffer.from(pictures["/pair.png"]) });
    await web.goto(url + SITE.slice(1));
    fault.broken = true;
    await put("a.png");
    await web.waitForSelector("#consent[open]");
    await web.click("#consent .main");
    await put("b.png");
    await settled(web);
    assert.match((await web.textContent("#progress"))!, /読み込めませんでした/);
    fault.broken = false;
    // The picture is still there to be tried again.
    await web.click("#reread");
    await web.waitForFunction(() => /読み取りました/.test(document.getElementById("progress")!.textContent!), null, { timeout: 30000 });
    assert.equal(await web.evaluate(() => document.getElementById("result")!.inert), false);
  }],
];

let failed = 0;
try {
  for (const [name, run] of steps) {
    try {
      await run();
      console.log("ok:", name);
    } catch (error) {
      failed++;
      console.log("FAILED:", name, "\n ", String((error as Error).stack).split("\n").slice(0, 14).join("\n  "));
    }
    for (const page of context.pages().slice(1)) await page.close();
  }
} finally {
  await close();
}
process.exitCode = failed ? 1 : 0;
