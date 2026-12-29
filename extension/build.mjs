/**
 * Bundles the extension into dist/, ready for "Load unpacked", and the page
 * for the web into dist-web/. Both show the same app.
 */

import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const shared = { bundle: true, target: "chrome123", minify: true, legalComments: "none", logLevel: "warning" };
/** Keeps the parts of a page meant for one edition. */
const only = (html, edition) => html.replace(/ *<!-- (extension|web) -->\r?\n([\s\S]*?) *<!-- \/\1 -->\r?\n/g, (_, name, part) => (name === edition ? part : ""));

const runtime = "ort-wasm-simd-threaded";
const modules = "node_modules/onnxruntime-web/dist";

for (const [edition, dist] of [["extension", "dist"], ["web", "dist-web"]]) {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(`${dist}/ort`, { recursive: true });
  const web = edition === "web";
  /** Writes a file, on the web under a name that changes with its content. */
  const put = (name, data) => {
    const path = web ? name.replace(".", `-${createHash("sha256").update(data).digest("hex").slice(0, 10)}.`) : name;
    writeFileSync(`${dist}/${path}`, data);
    return `./${path}`;
  };
  const large = (name, from) => (web ? put(`${name}.gz`, gzipSync(readFileSync(from), { level: 9 })) : put(name, readFileSync(from)));
  const files = {
    loader: put(`ort/${runtime}.mjs`, readFileSync(`${modules}/${runtime}.mjs`)),
    runtime: large(`ort/${runtime}.wasm`, `${modules}/${runtime}.wasm`),
    model: large("detector.onnx", "../model/detector.onnx"),
  };
  const bundle = async (name) => {
    const { outputFiles } = await build({
      ...shared,
      entryPoints: [`src/app/${name}.ts`],
      format: "esm",
      write: false,
      define: { FILES: JSON.stringify(files) },
      // The runtime loads its own files, which must not come from another server.
      conditions: ["onnxruntime-web-use-extern-wasm"],
    });
    return outputFiles[0].contents;
  };
  files.worker = put("worker.js", await bundle("worker"));
  for (const name of web ? ["app"] : ["app", "background"]) writeFileSync(`${dist}/${name}.js`, await bundle(name));
  for (const file of ["app.css", "icon32.png", "icon48.png", "icon128.png", "THIRD_PARTY.txt", "ONNXRUNTIME_NOTICES.txt"]) cpSync(`static/${file}`, `${dist}/${file}`);
  cpSync("../LICENSE", `${dist}/LICENSE.txt`);
  for (const [from, to] of [["app.html", edition === "web" ? "index.html" : "app.html"], ["privacy.html", "privacy.html"]])
    writeFileSync(`${dist}/${to}`, only(readFileSync(`static/${from}`, "utf8"), edition));
  if (edition === "web") cpSync("../store/banner.png", `${dist}/banner.png`);
}
await build({ ...shared, outdir: "dist", entryPoints: ["src/app/select.ts"], format: "iife" });
cpSync("static/manifest.json", "dist/manifest.json");
