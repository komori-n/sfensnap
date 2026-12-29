import type { Candidate, Corners } from "../vision/board.ts";
import type { Net } from "../vision/detect.ts";
import { fromRgba, type Gray } from "../vision/image.ts";
import { open } from "../vision/net.ts";
import { decide, locate, scan, type Scan } from "../vision/read.ts";
import { files, type Reply, type Request } from "./messages.ts";

/** The web edition keeps this large file compressed, whatever its server does. Its name changes with its content. */
async function unpacked(path: string): Promise<ArrayBuffer> {
  let response = await fetch(path, { cache: "force-cache" });
  // The cache remembers failures as well.
  if (!response.ok) response = await fetch(path, { cache: "reload" });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const packed = await response.arrayBuffer();
  // Some servers have the browser unpack such files on the way.
  const [a, b] = new Uint8Array(packed);
  if (a !== 0x1f || b !== 0x8b) return packed;
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

const opened = unpacked(files.detector).then(open);
// Whoever asks for a reading hears of a failure.
opened.catch(() => {});
const net: Net = async (image) => (await opened)(image);

let image: Gray | null = null;
let boards: Candidate[] = [];
let last: Scan | null = null;

async function answer(request: Request): Promise<Reply> {
  let corners: Corners | null = request.corners ?? null;
  if (request.image) {
    image = fromRgba(request.image.width, request.image.height, request.image.data);
    last = null;
    const found = locate(image, request.near);
    boards = found.boards;
    corners ??= found.best?.corners ?? null;
  }
  if (image && corners) last = await scan(net, image, corners);
  return { id: request.id, boards, corners: last?.corners ?? null, reading: last && (await decide(last, request.view)) };
}

// One at a time: a later request may rely on the scan of an earlier one.
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    try {
      postMessage(await answer(data));
    } catch (error) {
      postMessage({ id: data.id, boards: [], corners: null, reading: null, error: String(error) } satisfies Reply);
    }
  });
};
