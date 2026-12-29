import type { Candidate, Corners } from "../vision/board.ts";
import { BASE, PIECES } from "../vision/chars.ts";
import type { Point } from "../vision/image.ts";
import { KINDS, toKif, toSfen, type Owner, type Piece } from "../shogi/position.ts";
import { LOST, SHOT, files, type Reply, type Request, type Shot } from "./messages.ts";
import {
  MOST, acceptBoard, acceptHand, blankState, fromReading, handsOf, hints, issues, missing, setHand, setSquare, setTurn, swapHands, swapSides, takeMissing, toPosition,
  turnAround, type State,
} from "./state.ts";

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const SVG = "http://www.w3.org/2000/svg";

/** Started by the first picture, since on the web it downloads the model. */
let worker: Worker | null = null;
/** Whether the model has loaded, after which errors come from the picture. */
let ready = false;
/** The extension brings the model along. */
let agreed = location.protocol === "chrome-extension:";
let serial = 0;
let state: State | null = null;
let boards: Candidate[] = [];
let corners: Corners | null = null;
let about = "";
/** The whole picture, of which the canvas shows the chosen part. */
let original: HTMLCanvasElement | null = null;
type Area = [x: number, y: number, w: number, h: number];
let area: Area = [0, 0, 0, 0];
/** Whether the user is choosing that part anew. */
let trimming = false;
/** Whether the user changed the board or a hand, which a new reading would undo. */
let edited = false;
/** The position as it was read, before any change. */
let asRead: State | null = null;
/** Readings under way, during which nothing can be changed or copied. */
let busy = 0;

/** The picture that readings are about, for a worker that has not got it. */
let pictured: Pick<Request, "image" | "near"> = {};
let fed = false;
/** Requests that the worker still has to answer. */
const waiting = new Map<number, { resolve(reply: Reply | null): void; reject(error: Error): void }>();
/** What the user had corrected before the last reading replaced it. */
let undo: { state: State; asRead: State | null; boards: Candidate[]; corners: Corners | null; about: string; area: Area } | null = null;

function begin(): Worker {
  const current = new Worker(files.worker, { type: "module" });
  const fail = () => {
    if (worker !== current) return;
    // With the next request everything is tried again.
    current.terminate();
    worker = null;
    ready = fed = false;
    for (const { reject } of waiting.values()) reject(new Error("データを読み込めませんでした。ページを読み込み直すか、もう一度お試しください"));
    waiting.clear();
  };
  current.onerror = fail;
  current.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (data.error && !ready) return fail();
    const request = waiting.get(data.id);
    waiting.delete(data.id);
    ready ||= !!data.reading;
    if (data.error) request?.reject(new Error(data.error));
    // A newer picture has replaced this one.
    else request?.resolve(data.id === serial ? data : null);
  };
  return current;
}

function ask(request: Omit<Request, "id">): Promise<Reply | null> {
  const id = ++serial;
  worker ??= begin();
  if (request.image) pictured = { image: request.image, near: request.near };
  const full = fed ? request : { ...pictured, corners: corners ?? undefined, ...request };
  fed = true;
  worker.postMessage({ ...full, id });
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}

const progress = (text: string) => void ($("progress").textContent = text);

async function show(request: Omit<Request, "id">) {
  progress(ready || location.protocol === "chrome-extension:" ? "読み取っています…" : "データを読み込んで、読み取っています…");
  document.body.setAttribute("aria-busy", "true");
  $<HTMLDialogElement>("palette").close();
  busy++;
  $("result").inert = true;
  try {
    const reply = await ask(request);
    if (!reply) return;
    if (state && edited) undo = { state, asRead, boards, corners, about, area };
    ({ boards, corners } = reply);
    state = reply.reading ? fromReading(reply.reading, about) : blankState();
    asRead = reply.reading ? state : null;
    edited = false;
    progress(reply.reading ? "読み取りました。元の図と見比べてからコピーしてください" : "盤が見つかりません。元の図で盤を囲むようにドラッグするか、下の盤に入力してください");
    draw();
  } catch (error) {
    progress(`読み取れませんでした: ${(error as Error).message}`);
    drawOverlay();
  } finally {
    if (!--busy) {
      document.body.removeAttribute("aria-busy");
      $("result").inert = false;
    }
  }
}

/** Whether the browser still has the model from an earlier visit in its own cache. */
async function cached(): Promise<boolean> {
  const has = async (path: string) => {
    const response = await fetch(path, { cache: "only-if-cached", mode: "same-origin" });
    void response.body?.cancel();
    return response.ok;
  };
  return (await Promise.all([files.runtime, files.model].map((path) => has(path).catch(() => false)))).every(Boolean);
}

/** Asks before the first picture makes the page download the model. */
async function agree(): Promise<boolean> {
  const dialog = $<HTMLDialogElement>("consent");
  if (agreed ||= await cached()) return true;
  if (!dialog.open) {
    dialog.returnValue = "";
    dialog.showModal();
  }
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve((agreed = dialog.returnValue === "yes")), { once: true }));
}

/** Pictures received so far. */
let loads = 0;

async function load(blob: Blob, near?: Point, text = "", crop?: Area) {
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) return progress("画像として開けませんでした");
  const turn = ++loads;
  // Only the last of several pictures counts.
  if (!(await agree()) || turn !== loads) return;
  undo = null;
  state = null;
  about = text;
  const canvas = document.createElement("canvas");
  // A page seldom has more pixels; larger pictures gain nothing from them.
  const scale = Math.min(1, 4000 / Math.max(bitmap.width, bitmap.height));
  [canvas.width, canvas.height] = [bitmap.width, bitmap.height].map((v) => Math.max(1, Math.round(v * scale)));
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  original = canvas;
  $("empty").hidden = true;
  $("source").hidden = false;
  await use(crop ? (crop.map((v) => Math.round(v * scale)) as Area) : [0, 0, canvas.width, canvas.height], near && [near[0] * scale, near[1] * scale]);
}

function paint([x, y, w, h]: Area) {
  const canvas = $<HTMLCanvasElement>("image");
  [canvas.width, canvas.height] = [w, h];
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(original!, -x, -y);
  return context;
}

/** Reads one part of the picture. */
async function use(part: Area, near?: Point) {
  if (state && edited) undo = { state, asRead, boards, corners, about, area };
  area = part;
  state = null;
  boards = [];
  corners = null;
  const context = paint(part);
  trim(false);
  draw();
  await show({ image: context.getImageData(0, 0, part[2], part[3]), near });
}

/** Reads another part, to which the caption of the picked one need not belong. */
async function recut(part: Area) {
  const reading = use(part);
  about = "";
  await reading;
}

/** Takes back a reading that replaced what the user had corrected. */
function restore() {
  if (!undo) return;
  ({ state, asRead, boards, corners, about, area } = undo);
  undo = null;
  edited = true;
  const context = paint(area);
  pictured = { image: context.getImageData(0, 0, area[2], area[3]) };
  fed = false;
  trim(false);
  progress("直した内容に戻しました");
  draw();
}

function trim(on: boolean) {
  if (on) paint([0, 0, original!.width, original!.height]);
  else if (trimming) paint(area);
  trimming = on;
  $("trim").textContent = on ? "切り抜きをやめる" : "画像を切り抜き直す";
  $("tip").textContent = on
    ? "読み取る範囲を、持ち駒まで囲むようにドラッグしてください。"
    : "青い枠が盤に合わないときは、四隅の丸を動かすか、図の盤を囲むようにドラッグしてください。";
  drawOverlay();
}

function change(next: State, touched = true) {
  state = next;
  edited ||= touched;
  draw();
}

function draw() {
  drawOverlay();
  $("result").hidden = !state;
  $("undo").hidden = !undo;
  if (!state) return;
  const pending = new Set(issues(state).map((i) => i.field));
  for (const [name, value] of [["view", state.directed && (state.flip ? "w" : "b")], ["turn", state.turn]])
    for (const input of document.querySelectorAll<HTMLInputElement>(`input[name=${name}]`)) input.checked = input.value === value;
  $("view").classList.toggle("open", pending.has("view"));
  $("turn").classList.toggle("open", !state.turnKnown);
  $("turnNote").textContent = state.turnNote;
  drawBoard(state);
  drawHand(state, "w", pending.has("w"));
  drawHand(state, "b", pending.has("b"));
  $("acceptBoard").hidden = !state.doubts.size;
  drawSwap(state);
  drawOutput(state);
}

function drawSwap(state: State) {
  const { b, w } = handsOf(state);
  $<HTMLButtonElement>("swapHands").disabled = !Object.keys(b).length && !Object.keys(w).length;
}

/** Everything that follows from the position, apart from its editors. */
function drawOutput(state: State) {
  const open = issues(state);
  $("issues").replaceChildren(
    ...open.map(({ text }) => Object.assign(document.createElement("li"), { textContent: text })),
    ...hints(state).map((text) => Object.assign(document.createElement("li"), { textContent: text, className: "hint" })),
  );
  const position = toPosition(state);
  $("sfen").textContent = toSfen(position);
  $("copied").textContent = "";
}

const glyph = ({ name, owner }: Piece) => {
  const span = document.createElement("span");
  span.textContent = name;
  span.className = owner;
  return span;
};

const button = (text: string, act: () => void, label?: string) => {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (label) b.ariaLabel = label;
  b.onclick = act;
  return b;
};

const who = (owner: Owner) => (owner === "b" ? "先手" : "後手");
const RANKS = "一二三四五六七八九";

function drawBoard({ board, doubts, seen: flip }: State) {
  // Shown the way the diagram is, so that both can be compared at a glance.
  const at = (i: number) => (flip ? 80 - i : i);
  const label = (text: string) => Object.assign(document.createElement("div"), { className: "label", textContent: text });
  const focused = (document.activeElement as HTMLElement | null)?.dataset.square;
  const cells: HTMLElement[] = [label("")];
  for (let c = 0; c < 9; c++) cells.push(label(String(flip ? c + 1 : 9 - c)));
  cells.push(label(""));
  for (let r = 0; r < 9; r++) {
    cells.push(label(""));
    for (let c = 0; c < 9; c++) {
      const i = at(r * 9 + c);
      const piece = board[i];
      const place = `${9 - (i % 9)}${RANKS[Math.floor(i / 9)]}`;
      const b = button("", () => choose(i, place), `${place} ${piece ? who(piece.owner) + piece.name : "空"}${doubts.has(i) ? " 要確認" : ""}`);
      if (piece) b.append(glyph({ ...piece, owner: flip ? (piece.owner === "b" ? "w" : "b") : piece.owner }));
      b.classList.toggle("doubt", doubts.has(i));
      b.dataset.square = String(i);
      cells.push(b);
    }
    cells.push(label(RANKS[flip ? 8 - r : r]));
  }
  $("board").replaceChildren(...cells);
  if (focused) document.querySelector<HTMLElement>(`[data-square="${focused}"]`)?.focus();
}

function handTitle(current: State, owner: Owner, open: boolean) {
  const { status, note } = current.hands[owner];
  const hand = handsOf(current)[owner];
  const title = document.createElement("div");
  title.className = "title";
  title.append(
    Object.assign(document.createElement("strong"), { textContent: `${owner === "b" ? "☗先手" : "☖後手"}の持ち駒` }),
    Object.assign(document.createElement("span"), { className: "note", textContent: status === "rest" ? `${note}（計算）` : note }),
  );
  if (open) title.append(button(Object.keys(hand).length ? "これで確定" : "なしで確定", () => change(acceptHand(state!, owner)), `${who(owner)}の持ち駒を確定`));
  const left = missing(current);
  if (status === "rest") title.append(button("なしにする", () => change(setHand(state!, owner, {})), `${who(owner)}の持ち駒をなしにする`));
  if (Object.keys(left).length) title.append(button("残り全部を加える", () => change(takeMissing(state!, owner))));
  return title;
}

function drawHand(current: State, owner: Owner, open: boolean) {
  const box = $(owner === "b" ? "handB" : "handW");
  const hand = handsOf(current)[owner];
  const title = handTitle(current, owner, open);
  const kinds = document.createElement("div");
  kinds.className = "kinds";
  for (const k of KINDS) {
    const n = hand[k] ?? 0;
    const kind = document.createElement("span");
    kind.className = n ? "kind" : "kind none";
    const set = (count: number) => setHand(state!, owner, { ...handsOf(state!)[owner], [k]: count });
    const step = (by: number) => change(set((handsOf(state!)[owner][k] ?? 0) + by));
    const count = Object.assign(document.createElement("input"), { type: "number", min: "0", max: String(MOST), value: String(n), ariaLabel: `${k}の枚数` });
    // Replacing this editor while it is in use would swallow the next click.
    count.onchange = () => void (count.value = String(handsOf(state!)[owner][k] ?? 0));
    count.oninput = () => {
      if (Number(count.value) > MOST) count.value = String(MOST);
      state = set(Math.max(0, Math.trunc(Number(count.value)) || 0));
      edited = true;
      box.classList.remove("open");
      kind.classList.toggle("none", !Number(count.value));
      box.querySelector(".title")!.replaceWith(handTitle(state, owner, false));
      const rival = owner === "b" ? "w" : "b";
      drawHand(state, rival, issues(state).some((i) => i.field === rival));
      drawSwap(state);
      drawOutput(state);
    };
    const less = button("−", () => step(-1), `${k}を減らす`);
    const more = button("＋", () => step(1), `${k}を増やす`);
    kind.append(Object.assign(document.createElement("b"), { textContent: k }), less, count, more);
    kinds.append(kind);
  }
  box.classList.toggle("open", open);
  // Drawing anew must not take the keyboard away from the count being changed.
  const had = box.contains(document.activeElement);
  const focused = had ? document.activeElement!.ariaLabel : null;
  box.replaceChildren(title, kinds);
  // A button that settles something goes away with it.
  if (had) ([...box.querySelectorAll<HTMLElement>("[aria-label]")].find((e) => focused && e.ariaLabel === focused) ?? box).focus({ preventScroll: true });
}

function choose(i: number, place: string) {
  const palette = $<HTMLDialogElement>("palette");
  const pick = (piece: Piece | null) => {
    palette.close();
    change(setSquare(state!, i, piece));
  };
  const plain = [...PIECES].filter((k) => !(k in BASE)).reverse();
  const rows = (["b", "w"] as const).flatMap((owner) =>
    [plain, [...PIECES].filter((k) => k in BASE)].map((names) => {
      const row = document.createElement("div");
      row.className = "row";
      row.append(who(owner), ...names.map((name) => {
        const b = button("", () => pick({ name, owner }), `${who(owner)}${name}`);
        b.append(glyph({ name, owner: (owner === "w") !== state!.seen ? "w" : "b" }));
        return b;
      }));
      return row;
    }),
  );
  const keep = state!.doubts.has(i) ? [button("このままでよい", () => pick(state!.board[i]))] : [];
  palette.replaceChildren(
    Object.assign(document.createElement("h2"), { textContent: place }),
    ...rows, ...keep, button("空にする", () => pick(null)), button("閉じる", () => palette.close()),
  );
  palette.showModal();
}

function drawOverlay(box?: [Point, Point]) {
  const canvas = $<HTMLCanvasElement>("image");
  const svg = $<SVGSVGElement>("overlay");
  svg.setAttribute("viewBox", `0 0 ${canvas.width} ${canvas.height}`);
  svg.style.width = `${canvas.clientWidth}px`;
  svg.style.height = `${canvas.clientHeight}px`;
  const unit = canvas.width / (canvas.clientWidth || 1);
  const make = (name: string, attributes: Record<string, string | number>) => {
    const element = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attributes)) element.setAttribute(k, String(v));
    return element;
  };
  const outline = (points: Corners) => points.map((p) => p.join(",")).join(" ");
  const parts: SVGElement[] = [];
  const near = (a: Corners, b: Corners) => Math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1]) < 0.3 * Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
  for (const board of boards.filter((b) => !trimming && b.score > 0.4 && !(corners && near(b.corners, corners)))) {
    const other = make("polygon", { points: outline(board.corners), class: "other", "data-board": boards.indexOf(board), "vector-effect": "non-scaling-stroke" });
    parts.push(other);
  }
  if (trimming && !box) box = [[area[0], area[1]], [area[0] + area[2], area[1] + area[3]]];
  if (corners && !trimming) {
    parts.push(make("polygon", { points: outline(corners), class: "frame", "vector-effect": "non-scaling-stroke" }));
    corners.forEach(([cx, cy], i) => parts.push(make("circle", { cx, cy, r: 7 * unit, "data-corner": i, "vector-effect": "non-scaling-stroke" })));
  }
  if (box) {
    const [[a, b], [c, d]] = box;
    parts.push(make("rect", { x: Math.min(a, c), y: Math.min(b, d), width: Math.abs(c - a), height: Math.abs(d - b), class: "drawn", "vector-effect": "non-scaling-stroke" }));
  }
  svg.replaceChildren(...parts);
  $<HTMLButtonElement>("reread").disabled = trimming || (!corners && !!state);
  $("reread").textContent = corners ? "この枠で読み直す" : "もう一度読み取る";
  svg.classList.toggle("trimming", trimming);
}

function watchOverlay() {
  const svg = $<SVGSVGElement>("overlay");
  const canvas = $<HTMLCanvasElement>("image");
  const at = (event: PointerEvent): Point => {
    const r = canvas.getBoundingClientRect();
    return [((event.clientX - r.x) * canvas.width) / r.width, ((event.clientY - r.y) * canvas.height) / r.height];
  };
  let drag: { corner: number } | { from: Point; to: Point; board: string | null; still: boolean } | null = null;
  svg.addEventListener("pointerdown", (event) => {
    const corner = (event.target as Element).getAttribute("data-corner");
    if (event.button) return;
    drag = corner !== null ? { corner: Number(corner) } : { from: at(event), to: at(event), board: (event.target as Element).getAttribute("data-board"), still: true };
    if (corner !== null) svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener("pointermove", (event) => {
    if (!drag) return;
    if ("corner" in drag) {
      const index = drag.corner;
      corners = corners!.map((p, i) => (i === index ? at(event) : p)) as Corners;
      return drawOverlay();
    }
    // A finger moves the page, unless it is choosing a part.
    if (event.pointerType === "touch" && !trimming) return;
    drag.to = at(event);
    if (Math.hypot(drag.to[0] - drag.from[0], drag.to[1] - drag.from[1]) > canvas.width / 60) {
      drag.still = false;
      if (!svg.hasPointerCapture(event.pointerId)) svg.setPointerCapture(event.pointerId);
      drawOverlay([drag.from, drag.to]);
    }
  });
  svg.addEventListener("pointercancel", () => {
    drag = null;
    drawOverlay();
  });
  svg.addEventListener("pointerup", () => {
    const last = drag;
    drag = null;
    if (!last || "corner" in last) return;
    // Another board of the same picture.
    if (last.still && last.board !== null && !trimming) return void show({ corners: boards[Number(last.board)].corners });
    const [[a, b], [c, d]] = [last.from, last.to];
    const least = (40 * canvas.width) / (canvas.clientWidth || canvas.width);
    if (trimming) {
      const [left, right] = [a, c].map((v) => Math.round(Math.min(canvas.width, Math.max(0, v)))).sort((p, q) => p - q);
      const [top, bottom] = [b, d].map((v) => Math.round(Math.min(canvas.height, Math.max(0, v)))).sort((p, q) => p - q);
      return Math.min(right - left, bottom - top) < least ? drawOverlay() : void recut([left, top, right - left, bottom - top]);
    }
    if (Math.min(Math.abs(c - a), Math.abs(d - b)) < least) return drawOverlay();
    const [x, y] = [Math.min(a, c), Math.min(b, d)];
    const [w, h] = [Math.abs(c - a), Math.abs(d - b)];
    // Look for the board inside the drawn box, or else take the box itself.
    const inside = boards.find(({ corners: k }) => k.every(([px, py]) => x - w / 9 < px && px < x + w * 1.11 && y - h / 9 < py && py < y + h * 1.11));
    void show({ corners: inside?.corners ?? [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
  });
  new ResizeObserver(() => drawOverlay()).observe(canvas);
  $("reread").onclick = () => void show(corners ? { corners } : pictured);
  $("undo").onclick = restore;
  $("trim").onclick = () => trim(!trimming);
  document.addEventListener("keydown", (event) => event.key === "Escape" && trimming && trim(false));
}

async function turn(flip: boolean) {
  // Labels in the diagram keep their owner whichever way it is seen.
  let reply: Reply | null = null;
  try {
    reply = asRead && (await ask({ view: flip }));
  } catch (error) {
    progress(`読み取れませんでした: ${(error as Error).message}`);
    return draw();
  }
  // A newer request takes over.
  if (!state || (asRead && !reply)) return;
  const read = reply?.reading ? fromReading(reply.reading, about) : null;
  state = turnAround(state, flip, read, edited || !read, asRead);
  if (read) asRead = read;
  draw();
}

async function copy(text: string, what: string) {
  $("copied").textContent = "";
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    $("copied").textContent = `${what}をコピーできませんでした。上の SFEN を選んでコピーするか、.kifu を保存してください`;
    return;
  }
  const open = issues(state!).length;
  $("copied").textContent = `${what}をコピーしました${open ? `（未確認または不正な点が${open}件あります）` : ""}`;
}

function watchControls() {
  for (const input of document.querySelectorAll<HTMLInputElement>("input[name=view]")) input.onchange = () => void turn(input.value === "w");
  // A click also confirms the turn that is already chosen.
  for (const input of document.querySelectorAll<HTMLInputElement>("input[name=turn]")) input.onclick = () => change(setTurn(state!, input.value as Owner), false);
  $("swapSides").onclick = () => change(swapSides(state!));
  $("swapHands").onclick = () => change(swapHands(state!));
  $("acceptBoard").onclick = () => {
    change(acceptBoard(state!));
    $("copySfen").focus({ preventScroll: true });
  };
  $("copySfen").onclick = () => void copy(toSfen(toPosition(state!)), "SFEN");
  $("copyKif").onclick = () => void copy(toKif(toPosition(state!)), "KIF");
  $("saveKif").onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([toKif(toPosition(state!))], { type: "text/plain" }));
    link.download = "position.kifu";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const file = $<HTMLInputElement>("file");
  file.onchange = () => {
    if (file.files?.[0]) void load(file.files[0]);
    file.value = "";
  };
  document.addEventListener("paste", (event) => {
    const item = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
    if (item) void load(item);
    // Numbers may be pasted into the counts.
    else if (!(event.target instanceof HTMLInputElement)) progress("貼り付けた内容に画像がありません");
  });
  const over = (on: boolean) => document.body.classList.toggle("over", on);
  document.addEventListener("dragover", (event) => {
    event.preventDefault();
    over(true);
  });
  // Leaving for another element of the page is no departure.
  document.addEventListener("dragleave", (event) => event.relatedTarget || over(false));
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    over(false);
    const files = [...(event.dataTransfer?.files ?? [])];
    const item = files.find((f) => f.type.startsWith("image/")) ?? files[0];
    if (item) void load(item);
    else progress("画像を受け取れませんでした。画像をコピーしてこのページに貼り付けるか、保存したファイルをドロップしてください");
  });
}

watchOverlay();
watchControls();
if (location.protocol === "chrome-extension:") {
  // There is nothing to photograph here, which the grey icon tells.
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) await chrome.action.disable(tab.id);
}
const key = location.hash.slice(1);
if (key === LOST) progress("画像を受け取れませんでした。もう一度撮影するか、画像を保存して、このタブにドロップしてください");
else if (key.startsWith(SHOT) && location.protocol === "chrome-extension:") {
  history.replaceState(null, "", location.pathname);
  const { [key]: shot } = await chrome.storage.session.get<Record<string, Shot | undefined>>(key);
  await chrome.storage.session.remove(key);
  if (shot) await load(await (await fetch(shot.image)).blob(), shot.near ?? undefined, shot.about, shot.crop);
  else progress("画像を受け取れませんでした。もう一度撮影してください");
}
