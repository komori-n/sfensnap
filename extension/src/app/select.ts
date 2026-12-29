/** Lets the user point at a diagram on the page, and photographs it then. */

import type { Picked, Shot } from "./messages.ts";

type Box = { x: number; y: number; w: number; h: number };
type Spot = { x: number; y: number };

declare global {
  interface Window {
    sfensnapStop?: () => void;
  }
}

/** Session storage takes ten megabytes in all. */
const LIMIT = 8_000_000;
const DRAWN = "table, svg, picture, canvas, img";
/** Pages within the page, whose pictures are out of reach. */
const FRAMES = "iframe, embed, object";

const send = (message: Picked) => chrome.runtime.sendMessage(message);

/** The part of the page on the screen, which a pinch makes smaller than the window. */
function view(): Box {
  const { offsetLeft: x, offsetTop: y, scale } = window.visualViewport!;
  return { x, y, w: window.innerWidth / scale, h: window.innerHeight / scale };
}

function boxOf(element: Element): Box {
  const { x, y, width: w, height: h } = element.getBoundingClientRect();
  return { x, y, w, h };
}

/** Everything at a point from top to bottom apart from our own layer, inside web components too. */
function stack(spot: Spot, host: Element, root: Document | ShadowRoot = document): Element[] {
  return root.elementsFromPoint(spot.x, spot.y).flatMap((element) => {
    if (element === host || !root.contains(element)) return [];
    const inner = element instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(element) : null;
    return inner ? [...stack(spot, host, inner), element] : [element];
  });
}

/** The diagram at a point, as far as the page tells. */
function under(spot: Spot, host: Element): Element | null {
  const elements = stack(spot, host);
  for (const element of elements) {
    const whole = element.closest(DRAWN) ?? element;
    const { w, h } = boxOf(whole);
    const drawn = whole.matches(DRAWN) || getComputedStyle(whole).backgroundImage !== "none";
    if (drawn && Math.min(w, h) >= 100 && w / h < 4 && h / w < 4) return whole;
  }
  return elements.find((element) => element.matches(FRAMES) && Math.min(boxOf(element).w, boxOf(element).h) >= 100) ?? null;
}

function start() {
  window.sfensnapStop?.();
  const host = document.createElement("div");
  // The top layer keeps it above dialogs, and a zoomed page must not move the frame.
  host.popover = "manual";
  host.tabIndex = -1;
  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  host.style.cssText = `all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none;zoom:${1 / zoom}`;
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .frame { position: absolute; border: 3px solid #1677ff; background: rgb(22 119 255 / 12%); pointer-events: none; }
    .tip { position: absolute; transform: translateX(-50%); padding: 8px 14px; border-radius: 8px; width: max-content; max-width: 90%;
      box-sizing: border-box; background: #1b1b1b; color: #fff; font: 14px/1.5 system-ui, sans-serif; }
    button { margin-left: 10px; padding: 2px 10px; border: 1px solid #999; border-radius: 6px; background: #333; color: #fff; font: inherit; cursor: pointer; }
    [hidden] { display: none; }
  `);
  root.adoptedStyleSheets = [sheet];
  const frame = document.createElement("div");
  frame.className = "frame";
  frame.hidden = true;
  const tip = document.createElement("div");
  tip.className = "tip";
  const words = document.createElement("span");
  words.textContent = "青い枠の中だけを読み取ります。図をクリックするか、持ち駒まで囲むようにドラッグしてください";
  const cancel = document.createElement("button");
  cancel.textContent = "中止（Esc）";
  tip.append(words, cancel);
  root.append(frame, tip);
  const before = document.activeElement;
  // Whatever lies outside a modal dialog cannot be used.
  ([...document.querySelectorAll("dialog:modal")].at(-1) ?? document.documentElement).append(host);
  host.showPopover();
  // Keys pressed inside an embedded page would not arrive here.
  host.focus({ preventScroll: true });

  const abort = new AbortController();
  const stop = () => {
    abort.abort();
    host.remove();
    delete window.sfensnapStop;
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  };
  window.sfensnapStop = stop;
  const on = <K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void) =>
    window.addEventListener(type, listener, { signal: abort.signal, capture: true, passive: false });
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  let pointer: Spot | null = null;
  let from: Spot | null = null;
  let box: Box | null = null;
  let target: Element | null = null;
  /** Set once the user has chosen, until the picture is on its way. */
  let finish: (() => void) | null = null;
  let done = false;

  const show = (next: Box | null) => {
    box = next;
    frame.hidden = !next;
    if (next) Object.assign(frame.style, { left: `${next.x}px`, top: `${next.y}px`, width: `${next.w}px`, height: `${next.h}px` });
  };
  const point = () => {
    target = pointer && under(pointer, host);
    show(target && boxOf(target));
  };
  const place = () => {
    const { x, y, w } = view();
    Object.assign(tip.style, { left: `${x + w / 2}px`, top: `${y + 12}px` });
  };
  const onCancel = (event: MouseEvent) => {
    const { left, right, top, bottom } = cancel.getBoundingClientRect();
    return event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom;
  };
  /** The page moved under the pointer. */
  const moved = () => {
    if (done || finish) return;
    place();
    if (!from) point();
  };
  place();

  on("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (done || finish) return;
    if (!from) return point();
    const [x, y] = [Math.min(from.x, pointer.x), Math.min(from.y, pointer.y)];
    const [w, h] = [Math.abs(pointer.x - from.x), Math.abs(pointer.y - from.y)];
    if (Math.max(w, h) > 8) {
      target = null;
      show({ x, y, w, h });
    }
  });
  on("pointerdown", (event) => {
    swallow(event);
    if (event.button || done || finish || onCancel(event)) return;
    from = pointer = { x: event.clientX, y: event.clientY };
    // The pointer may not have moved since the page did, and a finger never hovers.
    point();
  });
  on("pointercancel", () => {
    from = null;
    show(null);
  });
  on("pointerup", (event) => {
    swallow(event);
    if (!from) return;
    from = null;
    const picked = target;
    if (!box || Math.min(box.w, box.h) < 40) {
      words.textContent = "ここには図が見つかりません。持ち駒まで囲むようにドラッグしてください";
      return show(null);
    }
    const chosen = box;
    const at = { x: event.clientX, y: event.clientY };
    finish = () => {
      finish = null;
      done = true;
      void take(picked, chosen, at);
    };
    // The click that follows must not reach the page. A dragging finger makes none.
    setTimeout(() => finish?.(), 400);
  });
  for (const type of ["mousedown", "mouseup", "dblclick", "contextmenu"] as const) on(type, swallow);
  on("click", (event) => {
    swallow(event);
    if (finish) finish();
    // The keyboard presses the button without a place.
    else if (!done && (onCancel(event) || !event.detail)) stop();
  });
  on("keydown", (event) => {
    if (event.key !== "Escape") return;
    swallow(event);
    stop();
  });
  on("wheel", (event) => {
    // Our layer stands between the wheel and parts of the page that scroll by themselves.
    if (event.ctrlKey) return;
    const inner = stack({ x: event.clientX, y: event.clientY }, host).find((element) => {
      if (element === document.documentElement || element === document.body) return false;
      const { overflowX, overflowY } = getComputedStyle(element);
      const free = (style: string, size: number, shown: number, at: number, by: number) =>
        /auto|scroll/.test(style) && by !== 0 && (by < 0 ? at > 0 : at + shown < size - 1);
      return free(overflowY, element.scrollHeight, element.clientHeight, element.scrollTop, event.deltaY) ||
        free(overflowX, element.scrollWidth, element.clientWidth, element.scrollLeft, event.deltaX);
    });
    if (!inner) return;
    swallow(event);
    const unit = event.deltaMode ? 16 : 1;
    inner.scrollBy({ left: event.deltaX * unit, top: event.deltaY * unit, behavior: "instant" });
  });
  on("scroll", moved);
  on("resize", moved);
  for (const type of ["scroll", "resize"]) window.visualViewport!.addEventListener(type, moved, { signal: abort.signal });

  /** Photographs the page without our own marks, but still shielded from the pointer. */
  const take = async (picked: Element | null, chosen: Box, at: Spot) => {
    frame.hidden = tip.hidden = true;
    host.style.cursor = "progress";
    const drawn = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.race([drawn(), new Promise((resolve) => setTimeout(resolve, 300))]);
    try {
      const area = view();
      const image: string | null = await send({ type: "photograph" });
      if (!abort.signal.aborted && image) {
        const photo = await photograph(image);
        await send({ type: "picked", shot: whole(photo, area, picked, chosen, at) ?? cut(image, photo, area, chosen, picked, at) });
      }
    } catch {
      // The extension was updated meanwhile; the next click on its icon works again.
    } finally {
      if (!abort.signal.aborted) stop();
    }
  };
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
function shownAsIs(photo: ImageBitmap, area: Box, picture: HTMLCanvasElement, box: Box): boolean {
  const [left, top] = [Math.max(area.x, box.x), Math.max(area.y, box.y)];
  const [w, h] = [Math.min(area.x + area.w, box.x + box.w) - left, Math.min(area.y + area.h, box.y + box.h) - top];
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
  const [sx, sy] = [photo.width / area.w, photo.height / area.h];
  const [px, py] = [picture.width / box.w, picture.height / box.h];
  const shown = grey(photo, (left - area.x) * sx, (top - area.y) * sy, w * sx, h * sy);
  const file = grey(picture, (left - box.x) * px, (top - box.y) * py, w * px, h * py);
  return shown.every((v, i) => Math.abs(v - file[i]) < 24);
}

/** A picture itself, which may be sharper than the page shows it or run off the screen. */
function whole(photo: ImageBitmap, area: Box, picked: Element | null, box: Box, at: Spot): Shot | null {
  const picture = picked?.matches("picture") ? picked.querySelector("img") : picked;
  if (!(picture instanceof HTMLImageElement) || !picture.complete || !picture.naturalWidth) return null;
  const [w, h] = [picture.naturalWidth, picture.naturalHeight];
  // Styles that crop or squeeze the picture make it differ from what the user sees.
  if (w < box.w || Math.abs((w / h) * (box.h / box.w) - 1) > 0.02) return null;
  const scale = Math.min(1, 4000 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [Math.round(w * scale), Math.round(h * scale)];
  try {
    const context = canvas.getContext("2d")!;
    // JPEG would turn what is transparent black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    // Pictures from other sites may not be read, which leaves the photograph.
    if (!shownAsIs(photo, area, canvas, box)) return null;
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
function cut(image: string, photo: ImageBitmap, area: Box, box: Box, picked: Element | null, at: Spot): Shot {
  const scale = photo.width / area.w;
  const x = Math.max(0, Math.floor((box.x - area.x) * scale));
  const y = Math.max(0, Math.floor((box.y - area.y) * scale));
  const w = Math.min(photo.width, Math.ceil((box.x - area.x + box.w) * scale)) - x;
  const h = Math.min(photo.height, Math.ceil((box.y - area.y + box.h) * scale)) - y;
  const middle = picked ? at : { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const near: [number, number] = [(middle.x - area.x) * scale - x, (middle.y - area.y) * scale - y];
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

start();
