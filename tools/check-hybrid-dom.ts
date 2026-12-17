// Exercise the real WKWebView / WebView2 child and the native renderer together.
// Usage: node tools/check-hybrid-dom.ts [--out out/hybrid]
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bundleHybridEntry } from "./hybrid-entry.ts";

const root = join(import.meta.dirname, "..");
const flag = process.argv.indexOf("--out");
const out = flag >= 0 ? resolve(process.argv[flag + 1]) : join(root, "out/hybrid");
const bin = join(out, "threert-hybrid" + (process.platform === "win32" ? ".exe" : ""));
const base = join(root, "webgpu/tests/entries");
const test = join(out, "test/dom");
const runtime = join(test, "runtime.js");
const script = join(test, "sample.js");
mkdirSync(test, { recursive: true });
copyFileSync(join(out, "runtime.js"), runtime);
writeFileSync(join(test, "hud.js"), readFileSync(join(out, "hud.js"), "utf8") + "\n" +
  readFileSync(join(root, "webgpu/tests/dom-driver.js"), "utf8"));
writeFileSync(script, await bundleHybridEntry(join(base, "dom.ts"), {
  base, html: join(base, "dom.html"), assets: join(base, "dom-assets"), out: test,
}));
const windows = process.platform === "win32";
const probe = windows ? readFileSync(join(root, "webgpu/tests/dom-pixels.ps1"), "utf8") : "";
function exercise(size: string) {
  const result = windows
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe], {
      cwd: test, encoding: "utf8", timeout: 40000,
      env: { ...process.env, DOM_TEST_BIN: bin, DOM_TEST_SIZE: size },
    })
    : spawnSync(bin, ["--window", "--runtime", runtime, "--script", script,
      "--size", size, "--mode", "raster"], { encoding: "utf8", timeout: 35000 });
  if (result.error) throw result.error;
  const log = result.stdout + result.stderr;
  process.stdout.write(log);
  assert.equal(result.status, 0, "Failed at " + size);
  assert.match(log, /DOM overlay ready/);
  assert.match(log, /DOM round trip passed/);
  return log;
}
for (const size of ["720x432@1", "640x400@1.25", "480x320@2"]) {
  let log = exercise(size);
  if (windows) {
    // Retry only if the sampler could not see the window at all. Never
    // discard a colour mismatch or a failed application round trip.
    if (!log.includes("DOM pixels ")) {
      console.warn("No visible test window at " + size + ". Retrying once.");
      log = exercise(size);
    }
    const control = Buffer.from("fa7820", "hex"), scene = Buffer.from("1a4058", "hex");
    const samples = Array.from(log.matchAll(/DOM pixels ([0-9a-f]{6} [0-9a-f]{6} [0-9a-f]{6})/g),
      m => Buffer.from(m[1].replaceAll(" ", ""), "hex"));
    assert.ok(samples.length, "No visible samples at " + size + ". Keep the test window uncovered on the interactive desktop.");
    // Display profiles can transform CSS colours. Check that the middle
    // swatch blends the actual foreground and background in the same frame.
    assert.ok(samples.some(s => control.every((v, i) => Math.abs(s[i] - v) <= 32 &&
      Math.abs(s[6 + i] - scene[i]) <= 18 &&
      Math.abs(s[3 + i] - (s[i] + s[6 + i]) / 2) <= 12)),
      "Expected DOM, blended and native pixels in one visible window at " + size);
  }
}
