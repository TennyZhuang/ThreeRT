// Render a matched sequence for each scene. The clock is deterministic, so
// PNG readback, file I/O and encoder throughput cannot change the simulation.
import sharp from "sharp";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { difference } from "./hybrid-pixels.ts";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = join(import.meta.dirname, "../out/hybrid");
const exe = join(out, "threert-hybrid" + (process.platform === "win32" ? ".exe" : ""));
const clips = [
  { scene: "circuit", frames: 360, rayScale: "1" },
  { scene: "gallery", frames: 420, rayScale: "0.5" },
  { scene: "kaleido", frames: 468, rayScale: "1" },
  { scene: "orrery", frames: 456, rayScale: "0.5" },
];
const fps = 60;
const work = process.env.THREERT_FILM_DIR || join(out,"film");
const folder = (scene: string, mode: string) => join(work, scene + "-" + mode);
const frame = (scene: string, mode: string, n: number) => join(folder(scene, mode), String(n).padStart(5, "0") + ".png");

const ffmpeg = process.env.FFMPEG || "ffmpeg";
const analyze = process.argv.includes("--analyze");
const reconstruction = process.argv.includes("--reconstruction");
if (analyze && reconstruction) throw new Error("The reconstruction reel measures its inputs during encoding");
const methods = [
  { mode: "native", label: "Native", provider: "off", args: ["--upscaler", "off"] },
  { mode: "fsr", label: "AMD FSR", provider: "fsr", args: ["--upscaler", "fsr"] },
  { mode: "dlss", label: "DLSS SR", provider: "dlss", args: ["--upscaler", "dlss"] },
  { mode: "rr", label: "DLSS RR", provider: "dlss-rr", args: ["--denoiser", "dlss-rr"] },
];
const cropFrames = 4 * fps;
if (!analyze) {
  const encoders = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" });
  if (encoders.status !== 0 || !/\blibx264\b/.test(encoders.stdout)) {
    throw new Error("Set FFMPEG to an ffmpeg executable with libx264 before recording the reel");
  }
}

const program = reconstruction ? join(out, "../hybrid-vendor", "threert-hybrid" + (process.platform === "win32" ? ".exe" : "")) : exe;
for (const mode of reconstruction ? methods.map(m => m.mode) : ["maps", "hybrid", "live"]) {
  const method = methods.find(m => m.mode === mode);
  for (const { scene, frames: duration, rayScale } of clips) {
    const frames = method ? cropFrames : duration;
    const dir = folder(scene, mode);
    if (!analyze && !process.argv.includes("--reuse")) {
      mkdirSync(dir, { recursive: true });
      console.log("[hybrid] recording", scene, mode, frames);
      const args = ["--scene", scene, "--size", "1920x1080", "--mode", mode === "maps" ? "maps" : "hybrid",
        "--sequence", dir, "--frames", String(frames), "--fps", "1000", "--duration", String(frames / fps),
        "--timeout", "900", ...(mode === "live" ? ["--live", "--quality", "medium", "--upscaler", "off", "--ray-scale", rayScale] : []), ...(mode === "hybrid" ? ["--denoiser","temporal"] : [])];
      if (method) args.push("--live", "--quality", "medium", "--ray-scale", "1", "--render-scale", String(2/3), ...method.args);
      const run = spawnSync(program, args, { timeout: 930_000, encoding: "utf8", maxBuffer: 8 << 20 });
      if (run.error) throw run.error;
      const log = run.stderr + run.stdout;
      if (run.status !== 0 || !log.includes("frames=" + frames + " ") || !log.includes("hardware ray queries: true")
        || !log.includes('"active":' + (mode !== "maps")) || /\[error\]|uncaptured|validation error|device lost/i.test(log)) {
        throw new Error(log.slice(-4000));
      }
      if (method) {
        const result = [...log.matchAll(/\[log\] hybrid (\{[^\n]+\})/g)].at(-1);
        const stats = result && JSON.parse(result[1]);
        const width = mode === "native" ? 1920 : 1280;
        if (!stats || stats.upscaler !== method.provider || stats.reconstructionFallback ||
            stats.renderWidth !== width || stats.rayWidth !== width ||
            stats.renderHeight !== width * 9 / 16 || stats.rayHeight !== stats.renderHeight) {
          throw new Error("Expected " + mode + " with a full ray grid.\n" + log.slice(-1900));
        }
      }
      console.log(log.trim().split("\n").at(-1));
    }
    for (let i = 0; i < frames; i++) {
      const path = frame(scene, mode, i);
      if (!existsSync(path)) throw new Error("Missing " + path);
    }
  }
}

// Encode once from the originals. Supply a local ffmpeg with libx264 through
// FFMPEG, or put ffmpeg on PATH. No third-party binaries in the source tree.
const W = 1920, H = 1080;
const color = "scale=out_color_matrix=bt709,format=yuv420p";
const codec = ["-an", "-c:v", "libx264", "-preset", "fast", "-crf", "16",
  "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart"];
const common = ["-loglevel", "error", "-y"];
const titles = ["NEON CIRCUIT", "PORCELAIN GALLERY", "KALEIDO", "SOLAR ORRERY"];
const smooth = (x: number) => (x = Math.max(0, Math.min(1, x)), x * x * (3 - 2 * x));
const read = (path: string) => sharp(path).removeAlpha().raw().toBuffer();

function summary(samples: ReturnType<typeof difference>[]) {
  const sorted = samples.map(s => s.over16).sort((a, b) => a - b);
  const frames = samples.length;
  return { frames, mae: samples.reduce((n, s) => n + s.mae, 0) / frames,
    medianOver16: sorted[Math.ceil(frames / 2) - 1], p95Over16: sorted[Math.ceil(frames * 0.95) - 1] };
}

// Optional offline comparison of matched poses before adding the wipe,
// compositing labels or encoding. The live preset varies by scene.
if (analyze) {
  const analysis: object[] = [];
  for (const { scene, frames, rayScale } of clips) {
    const samples: ReturnType<typeof difference>[] = [];
    for (let i = 0; i < frames; i++) {
      const [hq, test] = await Promise.all(["hybrid", "live"].map(mode => read(frame(scene, mode, i))));
      if (hq.length !== W * H * 3 || test.length !== hq.length) throw new Error("Unexpected frame size");
      samples.push(difference(hq, test));
    }
    const result = { scene, rayScale, ...summary(samples) };
    console.log("[hybrid]", result);
    analysis.push({ ...result, samples });
  }
  writeFileSync(join(out, "reel-quality.json"), JSON.stringify(analysis));
  process.exit(0);
}

async function badge(text: string, width: number, color: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="62">
    <rect x="1" y="1" width="${width - 2}" height="60" rx="12" fill="#060c18" fill-opacity="0.85" stroke="white" stroke-opacity=".21"/>
    <rect x="23" y="19" width="6" height="24" rx="3" fill="${color}"/>
    <text x="46" y="41" fill="${color}" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="27" font-weight="600">${text}</text>
  </svg>`;
  return { width, bytes: await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer() };
}

function overlay(buf: Buffer, { width, bytes }: Awaited<ReturnType<typeof badge>>, x: number, y: number, opacity: number) {
  if (opacity <= 0) return;
  for (let j = 0; j < 62; j++) {
    let dst = 3 * ((y + j) * W + x);
    for (let i = j * width * 4; i < (j + 1) * width * 4; i += 4) {
      const alpha = opacity * bytes[i + 3] / 255;
      for (let c = 0; c < 3; c++, dst++) buf[dst] += (bytes[i + c] - buf[dst]) * alpha;
    }
  }
}

async function comparison() {
  const zh = process.platform === "win32";
  const left = await badge(zh ? "WebGPU   /   阴影贴图" : "WebGPU   /   Shadows", 340, "#f0f6ff");
  const right = await badge(zh ? "ThreeRT   /   混合光追" : "ThreeRT   /   Hybrid", 340, "#7ef2d7");
  const film = spawn(ffmpeg, [...common, "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", W + "x" + H,
    "-r", String(fps), "-i", "-", "-vf", color, ...codec, join(out, "showreel.mp4")], { stdio: ["pipe", "ignore", "inherit"] });
  const done = once(film, "close");
  film.stdin.on("error", err => console.error(err));
  try {
    for (const [index, { scene, frames }] of clips.entries()) {
      console.log("[hybrid] encoding", scene);
      const title = await badge("0" + (index + 1) + "    /    " + titles[index], [323, 415, 240, 320][index], "#e0e9f8");
      for (let i = 0; i < frames; i++) {
        const t = i / fps;
        // Hold both sides in view before revealing the entire traced frame.
        const cut = Math.round(W * (1 - .5 * smooth((t - .6) / 1.1) - .5 * smooth((t - 2.6) / 1.1)));
        const [buf, raster] = await Promise.all([read(frame(scene, "hybrid", i)),
          cut ? read(frame(scene, "maps", i)) : undefined]);
        if (raster) {
          for (let j = 0; j < H; j++) {
            const start = 3 * j * W, end = start + 3 * cut;
            raster.copy(buf, start, start, end);
            if (cut < W) buf.fill(241, end - 3, end + 3);
          }
        }
        overlay(buf, left, 52, 46, smooth((cut - 400) / 160));
        overlay(buf, right, W - right.width - 52, 46, smooth((W - cut - 400) / 160) * smooth((frames / fps - t - .5) / .5));
        overlay(buf, title, 52, H - 110, smooth((2.65 - t) / .55));
        if (!film.stdin.write(buf)) await once(film.stdin, "drain");
      }
    }
  } finally {
    film.stdin.end();
  }
  if ((await done)[0] !== 0) throw new Error("Comparison encoding failed");
}

// Align four crops exactly at the center of the same camera path. The metric
// uses the entire decoded frames before cropping, overlay and video compression.
async function compareReconstruction() {
  const tile = W / methods.length, start = (W - tile) / 2;
  const labels = await Promise.all(methods.map(({ label }, i) =>
    badge(label + (i ? "   /   720p" : "   /   1080p"), 317, i ? "#7ef2d7" : "#f0f6ff")));
  const film = spawn(ffmpeg, [...common, "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", W + "x" + H,
    "-r", String(fps), "-i", "-", "-vf", color, ...codec, join(out, "reconstruction.mp4")], { stdio: ["pipe", "ignore", "inherit"] });
  const done = once(film, "close");
  film.stdin.on("error", err => console.error(err));
  const data: object[] = [];
  try {
    for (const [index, { scene }] of clips.entries()) {
      const samples = methods.slice(1).map(() => [] as ReturnType<typeof difference>[]);
      const title = await badge("0" + (index + 1) + "    /    " + titles[index], [323, 415, 240, 320][index], "#e0e9f8");
      for (let i = 0; i < cropFrames; i++) {
        const sources = await Promise.all(methods.map(m => read(frame(scene, m.mode, i))));
        const buf = Buffer.allocUnsafe(W * H * 3);
        for (const [column, pixels] of sources.entries()) {
          if (pixels.length !== buf.length) throw new Error("Unexpected reconstruction output size");
          if (column) samples[column - 1].push(difference(sources[0], pixels));
          const x = column * tile;
          for (let row = 0; row < H; row++) {
            const from = (row * W + start) * 3, to = (row * W + x) * 3;
            pixels.copy(buf, to, from, from + tile * 3);
            if (column) buf.fill(223, to - 3, to + 3);
          }
          overlay(buf, labels[column], x + 32, 34, 1);
        }
        overlay(buf, title, 32, H - 96, smooth((1.8 - i / fps) / .45));
        if (!film.stdin.write(buf)) await once(film.stdin, "drain");
      }
      for (const [i, frames] of samples.entries()) {
        const result = { scene, mode: methods[i+1].mode, reference: "native", ...summary(frames) };
        console.log("[hybrid]", result);
        data.push({ ...result, samples: frames });
      }
    }
  } finally {
    film.stdin.end();
  }
  if ((await done)[0] !== 0) throw new Error("Reconstruction encoding failed");
  writeFileSync(join(out, "reconstruction-quality.json"), JSON.stringify(data));
}

if (reconstruction) {
  await compareReconstruction();
  process.exit(0);
}
await comparison();
console.log("[hybrid] encoding live presets");
const inputs = clips.flatMap(({ scene }) => ["-framerate", String(fps), "-i", join(folder(scene, "live"), "%05d.png")]);
const graph = clips.map(({ frames }, i) => `[${i}:v]trim=end_frame=${frames}[v${i}]`).join(";") +
  ";" + clips.map((_,i) => "[v"+i+"]").join("") + "concat=n=" + clips.length + ":v=1:a=0," + color;
const live = spawnSync(ffmpeg, [...common, ...inputs, "-filter_complex", graph, ...codec, join(out, "realtime.mp4")], { stdio: "inherit" });
if (live.error) throw live.error;
if (live.status !== 0) throw new Error("Live encoding failed");
