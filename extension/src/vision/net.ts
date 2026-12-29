import type { Net } from "./detect.ts";

/** Starts the detector, which `net.rs` and the weights of the model are built into. */
export async function open(program: BufferSource): Promise<Net> {
  const { instance } = await WebAssembly.instantiate(program);
  const { memory, input, run } = instance.exports as { memory: WebAssembly.Memory; input(h: number, w: number): number; run(x: number, h: number, w: number): number };
  return async ({ w, h, d }) => {
    const x = input(h, w);
    new Float32Array(memory.buffer, x, w * h).set(d);
    const maps = run(x, h, w);
    return new Float32Array(memory.buffer, maps, (77 * w * h) / 16).slice();
  };
}
