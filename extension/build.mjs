/**
 * Bundles the extension into dist/, ready for "Load unpacked", and the page
 * for the web into dist-web/. Both show the same app.
 */

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const shared = { bundle: true, target: "chrome123", minify: true, legalComments: "none", logLevel: "warning" };
/** Keeps the parts of a page meant for one edition. */
const only = (html, edition) => html.replace(/ *<!-- (extension|web) -->\r?\n([\s\S]*?) *<!-- \/\1 -->\r?\n/g, (_, name, part) => (name === edition ? part : ""));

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
  for (const file of ["app.css", "icon32.png", "icon128.png", "THIRD_PARTY.txt", "ONNXRUNTIME_NOTICES.txt"]) cpSync(`static/${file}`, `${dist}/${file}`);
  cpSync("../LICENSE", `${dist}/LICENSE.txt`);
  for (const [from, to] of [["app.html", edition === "web" ? "index.html" : "app.html"], ["privacy.html", "privacy.html"]])
    writeFileSync(`${dist}/${to}`, only(readFileSync(`static/${from}`, "utf8"), edition));
  if (edition === "web") cpSync("../store/banner.png", `${dist}/banner.png`);
  const ort = "ort-wasm-simd-threaded";
  cpSync(`node_modules/onnxruntime-web/dist/${ort}.mjs`, `${dist}/ort/${ort}.mjs`);
  for (const [from, to] of [["../model/detector.onnx", "detector.onnx"], [`node_modules/onnxruntime-web/dist/${ort}.wasm`, `ort/${ort}.wasm`]])
    if (edition === "web") writeFileSync(`${dist}/${to}.gz`, gzipSync(readFileSync(from), { level: 9 }));
    else cpSync(from, `${dist}/${to}`);
}
await build({ ...shared, outdir: "dist", entryPoints: ["src/app/select.ts"], format: "iife" });
cpSync("static/manifest.json", "dist/manifest.json");
