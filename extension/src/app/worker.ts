import * as ort from "onnxruntime-web/wasm";
import type { Candidate, Corners } from "../vision/board.ts";
import type { Net } from "../vision/detect.ts";
import { fromRgba, type Gray } from "../vision/image.ts";
import { decide, locate, scan, type Scan } from "../vision/read.ts";
import type { Reply, Request } from "./messages.ts";

ort.env.wasm.wasmPaths = new URL("./ort/", self.location.href).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency) : 1;

/** The web edition keeps its large files compressed, whatever its server does. */
async function unpacked(path: string): Promise<ArrayBuffer> {
  const response = await fetch(new URL(path, self.location.href));
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const packed = await response.arrayBuffer();
  // Some servers have the browser unpack such files on the way.
  const [a, b] = new Uint8Array(packed);
  if (a !== 0x1f || b !== 0x8b) return packed;
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

async function start(): Promise<ort.InferenceSession> {
  const options = { executionProviders: ["wasm"] };
  if (self.location.protocol === "chrome-extension:") return ort.InferenceSession.create(new URL("./detector.onnx", self.location.href).href, options);
  const [runtime, model] = await Promise.all(["./ort/ort-wasm-simd-threaded.wasm.gz", "./detector.onnx.gz"].map(unpacked));
  ort.env.wasm.wasmBinary = runtime;
  return ort.InferenceSession.create(model, options);
}

const session = start();
// Whoever asks for a reading hears of a failure.
session.catch(() => {});

const net: Net = async ({ w, h, d }) => {
  const { maps } = await (await session).run({ image: new ort.Tensor("float32", Float32Array.from(d), [1, 1, h, w]) });
  return maps.data as Float32Array;
};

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
