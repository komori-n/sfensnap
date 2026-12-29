/** Runs the model in Node with the same WebAssembly runtime as the extension. */

import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-web/wasm";
import type { Net } from "../src/vision/detect.ts";

export async function loadNet(path: string | URL): Promise<Net> {
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(readFileSync(path));
  return async ({ w, h, d }) => {
    const { maps } = await session.run({ image: new ort.Tensor("float32", Float32Array.from(d), [1, 1, h, w]) });
    return maps.data as Float32Array;
  };
}
