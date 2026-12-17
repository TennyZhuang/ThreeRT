// Run after build:hybrid. Compare the same entry in an actual WebGPU
// browser and in the native raster path, including intermediate readbacks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { bundleHybridEntry } from "./hybrid-entry.ts";

function option(name: string, fallback: string) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw Error("Missing value for " + name);
  return value;
}
const root = join(import.meta.dirname, "..");
const out = resolve(option("--out", join(root, "out/hybrid")));
const bin = join(out, "threert-hybrid" + (process.platform === "win32" ? ".exe" : ""));
if (!existsSync(bin)) throw Error("Run npm run build:hybrid first");
const dir = join(out, "test/parity");
mkdirSync(dir, { recursive: true });
const entry = join(root, "webgpu/tests/entries/render-parity.ts");
const width = 384,
  height = 256;
const names = ["direct", "mrt", "bloom", "blit", "resize", "msaa", "viewports", "sprite"];
const frame = (platform: string, name: string) => join(dir, platform + "-" + name + ".png");
for (const platform of ["native", "browser"]) for (const name of names) rmSync(frame(platform, name), { force: true });
const script = join(dir, "native.js");
const adapted = await bundleHybridEntry(entry);
writeFileSync(
  script,
  `
globalThis.captureFrame = name => __native.sys.shot(${JSON.stringify(join(dir, "native-"))} + name + ".png");
globalThis.finishFrames = report => { console.log("parity-result",JSON.stringify(report)); __native.sys.exit(0); };
` + adapted
);
const result = spawnSync(
  bin,
  [
    "--size",
    width + "x" + height,
    "--mode",
    "raster",
    "--live",
    "--script",
    script,
    "--frames",
    "150",
    "--timeout",
    "90",
  ],
  { cwd: root, encoding: "utf8", timeout: 110_000, windowsHide: true }
);
const log = result.stdout + "\n" + result.stderr;
writeFileSync(join(dir, "native.log"), log);
assert.equal(result.status, 0, result.error?.message ?? log.slice(-2000));
assert.doesNotMatch(log, /\[error\]|\bvalidation error\b|uncaptured |panicked at/i);
const report = log.match(/parity-result (\{[^\r\n]+\})/);
assert.ok(report, log.slice(-2000));
type Report = { stamps: number[][]; pixels: number[] };
const native: Report = JSON.parse(report[1]);
const original = await build({ entryPoints: [entry], format: "esm", target: "es2022", bundle: true, write: false });
const channel = option("--browser", "chrome");
const browser = await chromium.launch({
  channel,
  headless: true,
  args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist"],
});
let reference: Report;
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors: string[] = [];
  let finish: (data: Report) => void, fail: (e: Error) => void;
  const done = new Promise<Report>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  page.on("pageerror", error => fail(error));
  page.on("console", m => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.exposeFunction("captureFrame", async (name: string) => {
    assert.ok(names.includes(name));
    await page.screenshot({ path: frame("browser", name) });
  });
  await page.exposeFunction("finishFrames", (data: Report) => finish(data));
  // Intercept the secure localhost origin in memory. No listening server.
  await page.route("http://127.0.0.1/**", route =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><style>body{margin:0}canvas{display:block}</style><body></body>",
    })
  );
  await page.goto("http://127.0.0.1/");
  const timer = setTimeout(() => fail(Error("Timed out rendering WebGPU frames " + errors.join("\n"))), 90_000);
  try {
    const render = page.addScriptTag({ type: "module", content: original.outputFiles[0].text });
    [reference] = await Promise.all([done, render]);
  } finally {
    clearTimeout(timer);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

assert.deepEqual(native.stamps, reference.stamps);
assert.equal(reference.stamps.length, names.length);
assert.deepEqual(reference.stamps[names.indexOf("viewports")], [2, 2, 2, 2]);
assert.ok(
  reference.stamps.some(stamp => stamp.every(count => count > 0)),
  "missing render callbacks"
);
assert.equal(native.pixels.length, reference.pixels.length);
assert.equal(reference.pixels.length, 120);
const readback = Math.max(...native.pixels.map((v, i) => Math.abs(v - reference.pixels[i])));
const frames = names.map(name => {
  const a = PNG.sync.read(readFileSync(frame("native", name))),
    b = PNG.sync.read(readFileSync(frame("browser", name)));
  for (const image of [a, b]) assert.deepEqual([image.width, image.height], [width, height]);
  let total = 0,
    changed = 0,
    nonuniform = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const delta = Math.max(...[0, 1, 2].map(c => Math.abs(a.data[i + c] - b.data[i + c])));
    total += delta;
    if (delta > 8) changed++;
    if (Math.abs(b.data[i] - b.data[0]) > 16 || Math.abs(b.data[i + 1] - b.data[1]) > 16) nonuniform++;
  }
  return { name, mean: total / (width * height), changed: changed / (width * height), nonuniform };
});
const summary = { browser: channel, width, height, frames, readback, callbacks: native.stamps };
console.log(JSON.stringify(summary, null, 2));
writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
assert.ok(readback <= 2, "render target readback differs");
for (const f of frames) {
  assert.ok(f.nonuniform > width * height * 0.1, f.name + " browser reference was empty");
  assert.ok(f.mean < 1 && f.changed < 0.01, f.name + " differs from browser WebGPU");
}
