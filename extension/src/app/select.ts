/** Lets the user point at a diagram on the photographed page. */

import type { Picked, Shot } from "./messages.ts";

type Box = { x: number; y: number; w: number; h: number };

declare global {
  interface Window {
    sfensnapStop?: () => void;
  }
}

/** Session storage takes ten megabytes in all. */
const LIMIT = 8_000_000;

const send = (message: Picked) => void chrome.runtime.sendMessage(message);

function start(image: string) {
  window.sfensnapStop?.();
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none";
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .frame { position: absolute; border: 3px solid #1677ff; background: rgb(22 119 255 / 12%); pointer-events: none; }
    .tip { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); padding: 8px 14px; border-radius: 8px;
      background: #1b1b1b; color: #fff; font: 14px/1.5 system-ui, sans-serif; pointer-events: none; }
  `);
  root.adoptedStyleSheets = [sheet];
  const frame = document.createElement("div");
  frame.className = "frame";
  frame.hidden = true;
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.textContent = "青い枠の中だけを読み取ります。図をクリックするか、持ち駒まで囲むようにドラッグ（Escで中止）";
  root.append(frame, tip);
  document.documentElement.append(host);

  const abort = new AbortController();
  let timer = 0;
  const stop = () => {
    abort.abort();
    clearTimeout(timer);
    host.remove();
    delete window.sfensnapStop;
  };
  window.sfensnapStop = stop;
  const on = <K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void, target: EventTarget = window) =>
    target.addEventListener(type, listener as EventListener, { signal: abort.signal, capture: true });

  let from: { x: number; y: number } | null = null;
  let box: Box | null = null;
  let target: Element | null = null;

  const under = (x: number, y: number) => {
    for (const element of document.elementsFromPoint(x, y)) {
      if (element === host) continue;
      const whole = element.closest("table, svg, picture, canvas, img") ?? element;
      const { width, height } = whole.getBoundingClientRect();
      const drawn = whole.matches("table, svg, canvas, img, picture") || getComputedStyle(whole).backgroundImage !== "none";
      if (drawn && Math.min(width, height) >= 100 && width / height < 4 && height / width < 4) return whole;
    }
    return null;
  };
  const show = (next: Box | null) => {
    box = next;
    frame.hidden = !next;
    if (next) Object.assign(frame.style, { left: `${next.x}px`, top: `${next.y}px`, width: `${next.w}px`, height: `${next.h}px` });
  };

  /** Where the pointer is, once it has moved. */
  let pointer: { x: number; y: number } | null = null;
  /** While a new photograph is on its way the page works as usual. */
  let hidden = false;
  /** Parts of the page that scrolled away from the photograph. */
  const stale = new Set<Element>();
  const overStale = () =>
    [...stale].some((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return !!pointer && pointer.x >= left && pointer.x <= right && pointer.y >= top && pointer.y <= bottom;
    });

  on("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (hidden) return;
    if (overStale()) return moved();
    if (from) {
      const [x, y] = [Math.min(from.x, event.clientX), Math.min(from.y, event.clientY)];
      const [w, h] = [Math.abs(event.clientX - from.x), Math.abs(event.clientY - from.y)];
      if (Math.max(w, h) > 8) {
        target = null;
        show({ x, y, w, h });
      }
      return;
    }
    target = under(event.clientX, event.clientY);
    const r = target?.getBoundingClientRect();
    show(r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null);
  });
  on("pointerdown", (event) => {
    if (event.button || hidden) return;
    event.preventDefault();
    event.stopPropagation();
    from = { x: event.clientX, y: event.clientY };
  });
  for (const type of ["click", "mousedown", "mouseup"] as const) {
    on(type, (event) => {
      if (hidden) return;
      event.preventDefault();
      event.stopPropagation();
    });
  }
  on("pointerup", (event) => {
    if (!from) return;
    event.preventDefault();
    event.stopPropagation();
    from = null;
    const picked = target ?? null;
    if (!box || Math.min(box.w, box.h) < 40) return show(null);
    const chosen = box;
    const at = { x: event.clientX, y: event.clientY };
    // Let the click that follows reach our own layer, not the page.
    setTimeout(() => {
      stop();
      void photograph(image).then((photo) => whole(photo, picked, chosen, at) ?? cut(image, photo, chosen, picked, at)).then((shot) => send({ type: "picked", shot }));
    });
  });
  on("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  });
  // The photograph no longer matches the page, so take another one.
  const moved = () => {
    hidden = true;
    from = null;
    host.style.display = "none";
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      stop();
      send({ type: "again" });
    }, 600);
  };
  on("scroll", (event) => {
    // A ticker elsewhere on the page scrolls for ever and does not matter until it is pointed at.
    if (event.target instanceof Element) stale.add(event.target);
    if (!(event.target instanceof Element) || overStale()) moved();
  });
  on("resize", moved);
}

async function photograph(image: string): Promise<ImageBitmap> {
  const bytes = Uint8Array.from(atob(image.slice(image.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: "image/png" }));
}

/**
 * Whether the page shows a picture as its file has it.
 *
 * Pieces may be laid over a picture of the board, and an animation may have
 * moved on. Both are compared in blocks about as large as a small piece.
 */
function shownAsIs(photo: ImageBitmap, picture: HTMLCanvasElement, box: Box): boolean {
  const [left, top] = [Math.max(0, box.x), Math.max(0, box.y)];
  const [w, h] = [Math.min(window.innerWidth, box.x + box.w) - left, Math.min(window.innerHeight, box.y + box.h) - top];
  const blocks = 24;
  const grey = (source: CanvasImageSource, x: number, y: number, sw: number, sh: number) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [blocks * 8, blocks * 8];
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.imageSmoothingQuality = "high";
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, x, y, sw, sh, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const sums = new Float64Array(blocks * blocks);
    for (let i = 0; i < data.length; i += 4) {
      const [px, py] = [(i / 4) % canvas.width, Math.floor(i / 4 / canvas.width)];
      sums[Math.floor(py / 8) * blocks + Math.floor(px / 8)] += (data[i] + data[i + 1] + data[i + 2]) / 3 / 64;
    }
    return sums;
  };
  const [sx, sy] = [photo.width / window.innerWidth, photo.height / window.innerHeight];
  const [px, py] = [picture.width / box.w, picture.height / box.h];
  const shown = grey(photo, left * sx, top * sy, w * sx, h * sy);
  const file = grey(picture, (left - box.x) * px, (top - box.y) * py, w * px, h * py);
  return shown.every((v, i) => Math.abs(v - file[i]) < 24);
}

/** A picture itself, which may be sharper than the page shows it or run off the screen. */
function whole(photo: ImageBitmap, picked: Element | null, box: Box, at: { x: number; y: number }): Shot | null {
  const picture = picked?.matches("picture") ? picked.querySelector("img") : picked;
  if (!(picture instanceof HTMLImageElement) || !picture.complete || !picture.naturalWidth) return null;
  const [w, h] = [picture.naturalWidth, picture.naturalHeight];
  // Styles that crop or squeeze the picture make it differ from what the user sees.
  if (w < box.w || Math.abs((w / h) * (box.h / box.w) - 1) > 0.02) return null;
  const scale = Math.min(1, 4000 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [Math.round(w * scale), Math.round(h * scale)];
  try {
    canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height);
    // Pictures from other sites may not be read, which leaves the photograph.
    if (!shownAsIs(photo, canvas, box)) return null;
    return shotOf(canvas, [((at.x - box.x) / box.w) * canvas.width, ((at.y - box.y) / box.h) * canvas.height], picked);
  } catch {
    return null;
  }
}

function shotOf(canvas: HTMLCanvasElement, near: [number, number], picked: Element | null): Shot {
  const png = canvas.toDataURL("image/png");
  return { image: png.length < LIMIT ? png : canvas.toDataURL("image/jpeg", 0.92), near, about: picked ? describe(picked) : "" };
}

/** The framed part of the photographed page, along with the rest of it for a second choice. */
function cut(image: string, photo: ImageBitmap, box: Box, picked: Element | null, at: { x: number; y: number }): Shot {
  const scale = photo.width / window.innerWidth;
  const x = Math.max(0, Math.floor(box.x * scale));
  const y = Math.max(0, Math.floor(box.y * scale));
  const w = Math.min(photo.width, Math.ceil((box.x + box.w) * scale)) - x;
  const h = Math.min(photo.height, Math.ceil((box.y + box.h) * scale)) - y;
  const middle = picked ? at : { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const near: [number, number] = [middle.x * scale - x, middle.y * scale - y];
  if (image.length < LIMIT) return { image, crop: [x, y, w, h], near, about: picked ? describe(picked) : "" };
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [w, h];
  canvas.getContext("2d")!.drawImage(photo, -x, -y);
  return shotOf(canvas, near, picked);
}

/** Title and caption of the picked element itself. */
function describe(picked: Element): string {
  const image = picked.matches("img") ? picked : picked.querySelector("img");
  const caption = picked.closest("figure")?.querySelector("figcaption") ?? picked.querySelector("caption, title");
  return [image?.getAttribute("alt"), image?.getAttribute("title"), caption?.textContent].filter(Boolean).join(" ").slice(0, 300);
}

function listen(message: { type: string; image: string }) {
  if (message.type === "choose") start(message.image);
}

const page = window as Window & { sfensnapReady?: boolean };
if (!page.sfensnapReady) {
  page.sfensnapReady = true;
  chrome.runtime.onMessage.addListener(listen);
}
