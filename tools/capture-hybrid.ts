// Capture the native examples. The self-contained HTML can be viewed
// offline on a machine without hardware ray tracing. Keep the source PNGs.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { difference } from "./hybrid-pixels.ts";

const root = join(import.meta.dirname, "..");
const out = join(root, "out/hybrid");
const exe = join(out, "threert-hybrid" + (process.platform === "win32" ? ".exe" : ""));
const reuse = process.argv.includes("--reuse");
const stills = join(out, "stills");
const info = join(stills, "captures.json");
const measurements = join(out, "bench.json");
if (!reuse && !existsSync(exe)) throw new Error("Run npm run build:hybrid first");
mkdirSync(stills, { recursive: true });

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const metadata = reuse ? read(info) : { adapter: "", views: {} };
const accelerated = reuse ? !!(metadata.views.circuit.dlss || metadata.views.circuit.oidn || metadata.views.circuit.fsr) : process.argv.includes("--vendor");
const vendor = join(root, "out/hybrid-vendor", "threert-hybrid" + (process.platform === "win32" ? ".exe" : ""));
if (!reuse && accelerated && !existsSync(vendor)) throw new Error("Build the requested SDKs before --vendor");
const liveFlags = ["--live", "--quality", "medium", "--ray-scale", "1"];
const baseSR = [...liveFlags, "--render-scale", String(2/3)];
const methods: Record<string, string[]> = {
  live: [...liveFlags, "--upscaler", "off"],
  merged: [...liveFlags, "--upscaler", "off", "--merged"],
  balanced: ["--live", "--quality", "medium", "--upscaler", "off", "--ray-scale", "0.5"],
  spatial: [...liveFlags, "--upscaler", "off", "--denoiser", "spatial"],
  fsr: [...baseSR, "--upscaler", "fsr"],
  temporal: [...baseSR, "--upscaler", "temporal"],
  dlss: [...baseSR, "--upscaler", "dlss"],
  rr: baseSR,
  dlaa: [...liveFlags, "--upscaler", "dlss", "--render-scale", "1"],
  oidn: ["--denoiser", "oidn", "--upscaler", "off"],
};
function available(mode: string, dll: string) {
  if (reuse) return !!metadata.views.circuit[mode];
  if (!accelerated) return false;
  return process.platform === "win32" ? existsSync(join(root, "out/hybrid-vendor", dll)) : mode !== "fsr";
}
const extras = available("dlss", "nvngx_dlss.dll") ? ["dlss", "rr", "dlaa"] : [];
if (available("oidn", "OpenImageDenoise.dll")) extras.push("oidn");
const upscale = available("fsr", "amd_fidelityfx_upscaler_vk.dll") ? "fsr" : "temporal";
const views: Record<string, Record<string, string>> = {};
const differences: Record<string, Record<string, { mae: number; over16: number }>> = {};

for (const view of ["circuit", "orrery", "gallery", "kaleido", "studio", "polished"]) {
  const scene = view === "polished" ? "studio" : view;
  const size = scene === "studio" ? "1280x800" : "1920x1080";
  const frames: Record<string, string> = views[view] = {};
  const modes = ["maps", "raster", "shadows", "ao", "visibility", "indirect", "reflection", "hybrid", "live", "balanced"];
  modes.push("spatial", upscale);
  modes.push(...extras);
  if (scene === "kaleido" || scene === "orrery") modes.push("single");
  if (scene === "circuit") modes.push("merged");
  for (const mode of modes) {
    const png = join(stills, view + "-" + mode + ".png");
    if (!reuse) {
      const base = mode === "single" || methods[mode] ? "hybrid" : mode;
      const res = spawnSync(mode === "fsr" || extras.includes(mode) ? vendor : exe, [
        "--scene", scene, "--mode", base, "--size", size, "--shot", png,
        "--duration", "0", "--timeout", "90",
        ...(base === "hybrid" && mode !== "spatial" && mode !== "oidn" ? ["--frames", "16", "--denoiser",
          mode === "rr" ? "dlss-rr" : "temporal"] : []),
        ...(methods[mode] ?? []),
        ...(view === "polished" ? ["--polished"] : []),
        ...(mode === "single" ? ["--bounces", "1"] : []),
      ], { cwd: root, encoding: "utf8", timeout: 120_000 });
      if (res.error) throw res.error;
      const log = res.stderr + res.stdout;
      if (res.status !== 0 || /\[error\]|uncaptured|validation error|device lost/i.test(log)) throw new Error(log);
      const gpu = log.match(/\[hybrid\] (.+), hardware ray queries: true/);
      if (!gpu) throw new Error("Comparison requires native ray queries.\n" + log);
      if (metadata.adapter && metadata.adapter !== gpu[1]) throw new Error("Adapter changed between captures");
      metadata.adapter = gpu[1];
      const samples = [...log.matchAll(/\[log\] hybrid (\{[^\n]+\})/g)].map(m => JSON.parse(m[1]));
      const stats = samples[0], last = samples.at(-1);
      // The two transmissive assemblies are rasterized in visibility-only modes.
      const skipped = scene === "orrery" && ["ao","shadows","visibility"].includes(mode) ? 2 : 0;
      if (stats.active !== !["raster", "maps"].includes(mode) || stats.skippedMeshes !== skipped ||
          (base === "hybrid" && !stats.bounce)) throw new Error("Missing ray effect.\n" + log);
      const expected = ({ temporal: "temporal", fsr: "fsr", dlss: "dlss", dlaa: "dlss", rr: "dlss-rr" } as Record<string,string>)[mode];
      if (!last || last.reconstructionFallback || last.upscaler !== (expected ?? "off") ||
        (mode === "oidn" && last.denoiser !== "oidn")) throw new Error("Missing reconstruction.\n" + log);
      metadata.views[view] ??= {};
      metadata.views[view][mode] = { ...stats, historyFrames: last.historyFrames };
      const { channels } = await sharp(png).stats();
      if (channels.slice(0, 3).every(c => c.stdev < 3)) throw new Error("Flat image: " + png);
      console.log("[hybrid] " + view + " / " + mode);
    }
    const bytes = await sharp(png).webp({ quality: 96, effort: 3 }).toBuffer();
    frames[mode] = "data:image/webp;base64," + bytes.toString("base64");
  }
  const rgb = (mode: string) => sharp(join(stills, view + "-" + mode + ".png")).removeAlpha().raw().toBuffer();
  const hq = await rgb("hybrid");
  differences[view] = {};
  for (const mode of ["maps", "live", "balanced", "spatial", upscale, ...extras]) {
    differences[view][mode] = difference(hq, await rgb(mode));
  }
  if (scene === "circuit") {
    const { live, merged } = metadata.views[view];
    if (live.instances <= merged.instances || live.triangles !== merged.triangles)
      throw new Error("Expected the same track in both layouts");
    const delta = difference(await rgb("live"), await rgb("merged"));
    if (delta.over16 > 1) throw new Error("Track layout changed more than 1% of the image");
    differences[view].mergedVsLive = delta;
  }
}
writeFileSync(join(stills, "differences.json"), JSON.stringify(differences, null, 2));
if (!reuse) writeFileSync(info, JSON.stringify(metadata, null, 2));
// A compact side-by-side sheet for viewers without a browser.
const sheet: { input: Buffer; left: number; top: number }[] = [];
for (const [row, view] of ["orrery", "circuit", "gallery", "kaleido"].entries()) {
  for (const [column, mode] of ["maps", "hybrid"].entries()) {
    const input = await sharp(join(stills, view + "-" + mode + ".png")).resize(800, 450).png().toBuffer();
    sheet.push({ input, left: column * 804, top: 80 + row * 454 });
  }
}
const caption = (x: number, title: string, detail: string, color: string) => `
  <g transform="translate(${x} 0)" font-family="Segoe UI, sans-serif">
    <rect x="28" y="27" width="6" height="26" rx="3" fill="${color}"/>
    <text x="51" y="50" font-size="28" font-weight="600" fill="${color}">${title}</text>
    <text x="770" y="48" text-anchor="end" font-size="21" fill="#bccada">${detail}</text>
  </g>`;
const header = '<svg xmlns="http://www.w3.org/2000/svg" width="1604" height="80">' +
  caption(0, "WebGPU", "PCF shadow maps", "#e4ebfa") +
  caption(804, "ThreeRT", "Hybrid lighting", "#7bf2d6") + "</svg>";
sheet.push({ input: Buffer.from(header), left: 0, top: 0 });
await sharp({ create: { width: 1604, height: 1892, channels: 3, background: "#0c1019" } })
  .composite(sheet).jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toFile(join(out, "overview.jpg"));
const timings = existsSync(measurements) ? read(measurements) : null;
const bench = timings?.adapter === metadata.adapter ? timings : null;
const profileFile = join(out, "gpu-profile.json");
const timingFile = join(root, "out/hybrid-vendor/bench.json");
const profile = existsSync(profileFile) ? read(profileFile) : null;
const extraBench = accelerated && existsSync(timingFile) ? read(timingFile) : null;
const fullFile = join(root, "out/hybrid-vendor/bench-full.json");
const fullBench = accelerated && existsSync(fullFile) ? read(fullFile) : null;
if (bench && extraBench?.adapter === metadata.adapter) {
  bench.results.push(...extraBench.results.filter((r:{ mode: string })=>r.mode !== "native"));
}
if (bench && fullBench?.adapter === metadata.adapter) {
  for (const r of fullBench.results) if (r.mode !== "native") {
    bench.results.push({ ...r, mode: r.mode + "-full" });
  }
}
const template = readFileSync(join(root, "webgpu/sample/compare.html"), "utf8");
const data = JSON.stringify({ adapter: metadata.adapter, views, stats: metadata.views, differences, bench,
  timings: profile?.adapter === metadata.adapter ? profile.runs : [] }).replaceAll("<", "\\u003c");
const page = join(out, "compare.html");
writeFileSync(page, template.replace("/* capture */ null", () => data));
console.log("[hybrid] " + metadata.adapter + "   " + page);
