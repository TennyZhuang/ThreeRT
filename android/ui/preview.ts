// Run the library through the real JSC/PocketJS/wgpu host on a development
// machine. From the repository root: node android/ui/preview.ts [right|down|x ...]
import { readSources } from "../catalog/sources.ts";
import { buildSync } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const generated = resolve(root, "out/android/assets/catalog.json");
const catalog = existsSync(generated) ? JSON.parse(readFileSync(generated, "utf8")) : readSources().catalog;
const boot = {
  width: Number(process.env.W || 960), height: Number(process.env.H || 540), dpr: Number(process.env.DPR || 2),
  catalog, dual: process.env.DUAL === "1",
};
const out = resolve(root, "out/ui");
mkdirSync(out, { recursive: true });
buildSync({
  absWorkingDir: root,
  stdin: { contents: `
    import { installCanvas2D } from "./runtime/js/canvas2d.ts";
    installCanvas2D();
    globalThis.__androidPost = () => {};
    require("./android/ui/index.ts");
  `, loader: "ts", resolveDir: root },
  outfile: resolve(out, "preview.js"), bundle: true, format: "iife",
});
const events = process.argv.slice(2).map(code => code.startsWith("{") ? code : JSON.stringify({ type: "button", code, down: true }));
execFileSync("cargo", [
  "run", "--quiet", "--locked", "--manifest-path", "runtime/Cargo.toml", "-p", "threert-pocket-host", "--example", "library", "--",
  resolve(out, "preview.js"), JSON.stringify(boot), resolve(out, "library.png"), ...events,
], { cwd: root, stdio: "inherit" });
console.log(resolve(out, "library.png"));
