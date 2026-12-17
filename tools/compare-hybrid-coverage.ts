// Capture the same view using plain raster, stock three.js SSR, and one
// hardware reflection. Compare adding/removing one object *within* each
// algorithm so a different BRDF or tone map cannot explain the result.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { PNG } from "pngjs";

const root = join(import.meta.dirname, "..");
const reuse = process.argv.includes("--with-reuse");
const base = resolve(process.argv.slice(2).find(a => !a.startsWith("--")) ?? join(root, "out/hybrid"));
const exe = join(base, "threert-hybrid" + (process.platform === "win32" ? ".exe" : ""));
assert.ok(existsSync(exe), "Build the native hybrid renderer first");
const dir = join(base, "coverage");
mkdirSync(dir, { recursive: true });
const methods = ["base", "ssr", "rt"];
const positions = Array.from({ length: 41 }, (_, i) => [
  i === 0 ? "inside" : i === 24 ? "edge" : i === 40 ? "outside" : "rise-" + i,
  1.19 + (3.38 - 1.19) * (i / 40),
] as const);
const poses = [...positions.map(([name]) => name), "hidden"];
const names = [...poses.flatMap(p => methods.map(m => p + "-" + m)), "overview"];
const variants = reuse ? ["screen-first","hit-reuse"] : [];
const file = (name: string) => join(dir, name + ".png");
for (const name of [...names,...poses.flatMap(p => variants.map(m => p + "-" + m))]) if (existsSync(file(name))) unlinkSync(file(name));
const script = join(dir, "comparison.js");
await build({
  entryPoints: [join(root, "webgpu/sample/coverage.ts")],
  define: { __THREERT_SHOT_DIR__: JSON.stringify(dir), __THREERT_CAPTURE_REUSE__: JSON.stringify(reuse),
    __THREERT_POSES__: JSON.stringify([...positions, ["hidden", 0]]) },
  format: "iife", target: "es2022", bundle: true, outfile: script,
});
const size = "1280x720";
const run = spawnSync(exe, ["--size", size, "--script", script, "--timeout", "120"], {
  cwd: root, windowsHide: true, encoding: "utf8", timeout: 150_000, maxBuffer: 32 << 20,
});
if (run.error) throw run.error;
const log = run.stdout + run.stderr;
assert.equal(run.status, 0, log.slice(-3000));
assert.doesNotMatch(log, /\[error\]|uncaptured|validation error|device lost/i);
assert.match(log, /hardware ray queries: true/);
function imageAt(name: string) {
  const image = PNG.sync.read(readFileSync(file(name)));
  assert.equal(`${image.width}x${image.height}`, size);
  return image;
}
imageAt("overview");

function difference(name: string, other: Buffer) {
  const { data, width, height } = imageAt(name);
  let changed = 0, over2 = 0, lowerHalf = 0, warm = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const delta = Math.max(Math.abs(r-other[i]), Math.abs(g-other[i+1]), Math.abs(b-other[i+2]));
    if (delta || data[i+3] !== other[i+3]) changed++;
    if (delta <= 2) continue;
    over2++;
    if (i >= 2 * width * height) {
      lowerHalf++;
      if (r > Math.max(g, b) + 40) warm++;
    }
  }
  return { changed, over2, lowerHalf, warm };
}
const comparisons = Object.fromEntries([...methods, ...variants].flatMap(m => {
  const other = imageAt("hidden-" + m).data;
  return positions.map(([p]) => [p + "-" + m, difference(p + "-" + m, other)] as const);
}));
console.table(Object.fromEntries(Object.entries(comparisons).filter(([key]) => !key.startsWith("rise-"))));
assert.equal(comparisons["outside-base"].changed, 0, "Source remained visible to the primary camera");
assert.equal(comparisons["outside-ssr"].changed, 0, "Current-view SSR saw the missing source");
assert.ok(comparisons["inside-ssr"].warm > 200, "SSR must reflect the visible source");
assert.ok(comparisons["inside-rt"].warm > 200, "Missing on-screen ray reflection");
assert.ok(comparisons["outside-rt"].warm > 200, "Missing off-screen ray reflection");
const missing = positions.filter(([p]) => !comparisons[p + "-base"].changed);
assert.ok(missing.length > 0);
for (const [p] of missing) {
  assert.equal(comparisons[p + "-ssr"].changed, 0);
  assert.ok(comparisons[p + "-rt"].warm > 200);
  for (const mode of variants) {
    assert.ok(comparisons[p + "-" + mode].warm > 200, mode + " lost the off-screen reflection in " + p);
  }
}
const report = {
  adapter: log.match(/\[hybrid\] (.+), hardware ray queries/)?.[1],
  size, comparisons, poses, positions, methods, variants, reference: "hidden", files: names.map(n => n + ".png"),
};
writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
const images = Object.fromEntries(names.map(name =>
  [name, "data:image/png;base64," + readFileSync(file(name)).toString("base64")]));
const template = readFileSync(join(root, "webgpu/sample/coverage.html"), "utf8");
writeFileSync(join(base, "coverage.html"), template.replace("__CAPTURE__", () => JSON.stringify({ report, images })));
console.log("Reflection coverage verified in", dir);
