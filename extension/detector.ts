/** Compiles net.rs with the weights of a model, a file of ONNX. Needs Rust. */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The fields of a protocol buffer that hold bytes; the others are plain numbers. */
function* fields(data: Uint8Array): Generator<[number, Uint8Array]> {
  let at = 0;
  const number = () => {
    for (let value = 0, unit = 1; ; unit *= 128) {
      const byte = data[at++];
      value += (byte & 127) * unit;
      if (byte < 128) return value;
    }
  };
  while (at < data.length) {
    const [key, value] = [number(), number()];
    if (key % 8 === 2) yield [key >> 3, data.subarray(at, (at += value))];
  }
}
const all = (data: Uint8Array, field: number) => [...fields(data)].filter(([key]) => key === field).map(([, value]) => value);

/** Weights and biases, layer after layer. */
function weights(model: Uint8Array): Uint8Array {
  const [graph] = all(model, 7);
  const layers = new Map<string, Uint8Array[]>();
  for (const tensor of all(graph, 5)) {
    const [name, part] = new TextDecoder().decode(all(tensor, 8)[0]).split(/\.(?=weight|bias)/);
    if (part) layers.set(name, [...(layers.get(name) ?? []), all(tensor, 9)[0]]);
  }
  return Buffer.concat([...layers.values()].flat());
}

export function compile(model: string | URL): Uint8Array<ArrayBuffer> {
  const work = mkdtempSync(join(tmpdir(), "sfensnap-net-"));
  try {
    const [raw, out] = ["weights", "net.wasm"].map((name) => join(work, name));
    writeFileSync(raw, weights(readFileSync(model)));
    const flags = ["--edition=2021", "--crate-type=cdylib", "--target=wasm32-unknown-unknown", "-Copt-level=3", "-Cpanic=abort", "-Cstrip=symbols", "-Ctarget-feature=+simd128"];
    // Named from its own directory, so that the program does not tell where it was built.
    execFileSync("rustc", [...flags, "net.rs", "-o", out], { cwd: fileURLToPath(new URL("src/vision", import.meta.url)), stdio: "inherit", env: { ...process.env, WEIGHTS: raw } });
    return readFileSync(out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
