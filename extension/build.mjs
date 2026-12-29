/**
 * Bundles the extension into dist/, ready for "Load unpacked", and the page
 * for the web into dist-web/. Both show the same app.
 */

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const shared = { bundle: true, target: "chrome120", minify: true, legalComments: "none", logLevel: "warning" };
/** Keeps the parts of a page meant for one edition. */
const only = (html, edition) => html.replace(/ *<!-- (extension|web) -->\n([\s\S]*?) *<!-- \/\1 -->\n/g, (_, name, part) => (name === edition ? part : ""));

for (const [edition, dist] of [["extension", "dist"], ["web", "dist-web"]]) {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(`${dist}/ort`, { recursive: true });
  const entries = edition === "web" ? ["app", "worker"] : ["app", "worker", "background"];
  await build({
    ...shared,
    outdir: dist,
    entryPoints: entries.map((name) => `src/app/${name}.ts`),
    format: "esm",
    // The runtime loads its own files, which must not come from another server.
    conditions: ["onnxruntime-web-use-extern-wasm"],
  });
  for (const file of ["app.css", "icon32.png", "icon128.png", "THIRD_PARTY.txt"]) cpSync(`static/${file}`, `${dist}/${file}`);
  for (const [from, to] of [["app.html", edition === "web" ? "index.html" : "app.html"], ["privacy.html", "privacy.html"]])
    writeFileSync(`${dist}/${to}`, only(readFileSync(`static/${from}`, "utf8"), edition));
  cpSync("../model/detector.onnx", `${dist}/detector.onnx`);
  for (const kind of ["mjs", "wasm"]) cpSync(`node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.${kind}`, `${dist}/ort/ort-wasm-simd-threaded.${kind}`);
}
await build({ ...shared, outdir: "dist", entryPoints: ["src/app/select.ts"], format: "iife" });
cpSync("static/manifest.json", "dist/manifest.json");
