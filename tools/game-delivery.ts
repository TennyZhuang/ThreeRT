// Publisher, device lab and reference client. Stages private objects locally.
// Nothing here uploads a game, enrolls a remote machine or modifies the public releases.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import { unzipSync } from "fflate";
import { entryDigest } from "../cli/src/manifest.ts";
import { deviceProfile, gameBuild, type DeviceProfile } from "../runtime/js/core/delivery.ts";
import { rendererPreference } from "../runtime/js/core/requirements.ts";

const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const root = resolve(import.meta.dirname, "..");
const binary = (windows: boolean) => windows ? "threert-hybrid.exe" : "threert-hybrid";

// Match a test host to packages built with the same renderer and runtime.
// Desktop also pins the native executable (including architecture and build flags).
function revision(runtime: Uint8Array, engine: Uint8Array, native = "") {
  return hash("r188:" + hash(runtime) + ":" + hash(engine) + native);
}

export function inspectGame(file: string, bytes: Uint8Array) {
  const format = file.endsWith(".apk") ? "apk" : file.endsWith(".ipa") ? "ipa" : file.endsWith(".zip") ? "zip" : null;
  if (!format) throw new Error("Expected .zip, .apk or .ipa");
  const mobile = format !== "zip";
  const prefix = format === "apk" ? /^assets\// : format === "ipa" ? /^Payload\/[^/]+\.app\// : /^/;
  const wanted = new Set(["runtime.js", ...(mobile ? ["three.js", "renderer.sha256", "app/app.json", "app/game.js"]
    : ["app.json", "sample.js", binary(true), binary(false)])]);
  const files = new Map<string, Uint8Array>();
  const zip = unzipSync(bytes, { filter(entry) {
    const key = entry.name.replace(/^\.\//, "");
    if (!prefix.test(key) || !wanted.has(key.replace(prefix, ""))) return false;
    if (entry.originalSize > 128 << 20 || files.has(key.replace(prefix, ""))) throw new Error("Ambiguous or oversized package entry");
    files.set(key.replace(prefix, ""), new Uint8Array());
    return true;
  } });
  for (const [name, body] of Object.entries(zip)) files.set(name.replace(/^\.\//, "").replace(prefix, ""), body);
  function get(key: string) {
    const value = files.get(key);
    if (!value?.length) throw new Error(basename(file) + " missing " + key);
    return value;
  }
  const app = JSON.parse(new TextDecoder().decode(get(mobile ? "app/app.json" : "app.json")));
  const renderer = app.renderer === undefined ? {} : rendererPreference(app.renderer);
  if (entryDigest(app, get(mobile ? "app/game.js" : "sample.js")) !== app.entryDigest)
    throw new Error("Script and game metadata do not match, rebuild " + basename(file));
  const platform = format === "apk" ? "android" : format === "ipa" ? "ios" : app.platform;
  if (!mobile && !["windows", "linux", "macos"].includes(platform)) throw new Error("Invalid desktop platform");
  const native = mobile ? new TextDecoder().decode(get("renderer.sha256")) : "";
  if (mobile && !/^[a-f0-9]{64}$/.test(native)) throw new Error("Invalid native host fingerprint");
  const runtime = revision(get("runtime.js"), get(mobile ? "three.js" : binary(platform === "windows")), native);
  return gameBuild({ id: app.id, version: app.version, build: app.build, platform, runtime,
    backend: mobile ? "raster" : "webgpu", renderer, format, sha256: hash(bytes) });
}

export function stageGames(out: string, packages: string[]) {
  if (!packages.length) throw new Error("Supply the complete ordered set of release packages");
  const dir = join(out, "games/packages");
  mkdirSync(dir, { recursive: true });
  const catalog = packages.map(file => {
    const bytes = readFileSync(file);
    const build = inspectGame(file, bytes);
    const key = join(dir, build.sha256);
    if (!existsSync(key)) writeFileSync(key, bytes, { flag: "wx" });
    else if (hash(readFileSync(key)) !== build.sha256) throw new Error("Corrupt staged package " + key);
    return build;
  });
  writeFileSync(join(out, "games/catalog.json"), json(catalog));
  return catalog;
}

function probeSource(backend: "webgpu" | "raster") {
  const desktop = backend === "webgpu";
  return `
    import { verifyMeshlet } from ${JSON.stringify(join(root, "webgpu/js/admission.ts"))};
    import { probeMeshlet } from ${JSON.stringify(join(root, "packages/three/src/meshlet-probe.ts"))};
    (async () => {
      if (!globalThis.navigator?.gpu || !(await navigator.gpu.requestAdapter())) throw new Error("WebGPU adapter unavailable");
      try { await verifyMeshlet(ThreeRT, "${backend}", probeMeshlet); }
      catch (e) { console.warn(String(e)); }
      const { platform, renderers } = ThreeRT.capabilities;
      console.log("THREERT_PROFILE", JSON.stringify({ platform, renderers, measuredAt: Date.now() }));
      ${desktop ? "__native.sys.exit(0);" : ""}
    })().catch(e => { console.error(String(e)); ${desktop ? "__native.sys.exit(1);" : ""} });
  `;
}

export function mobileProbeProject(directory: string) {
  mkdirSync(directory, { recursive: true });
  const manifest = { id: "org.threert.probe", name: "Renderer Probe", version: "1", build: 1, entry: "probe.js",
    input: { touch: { needs: ["input.touch"], controls: "page" } } };
  writeFileSync(join(directory, "threert.json"), json(manifest), { flag: "wx" });
  writeFileSync(join(directory, manifest.entry), probeSource("raster"), { flag: "wx" });
}

function profileFromLog(log: string, runtime: string) {
  const records = [...log.matchAll(/THREERT_PROFILE (\{.*\})/g)];
  if (records.length !== 1) throw new Error("Expected a single renderer probe result");
  const { platform, renderers, measuredAt } = JSON.parse(records[0][1]);
  if (!Number.isSafeInteger(measuredAt) || measuredAt > Date.now() + 60000) throw new Error("Check probe device clock");
  return deviceProfile({ platform, renderers, runtime, expiresAt: measuredAt + 86400000 });
}

// Runs only the host and this bundled diagnostic. There is no dependency on a game's sample.js.
export async function probeDesktop(directory: string) {
  const exe = resolve(directory, binary(process.platform === "win32"));
  const runtime = resolve(directory, "runtime.js");
  const result = await build({
    stdin: { resolveDir: root, contents: probeSource("webgpu") },
    platform: "browser", format: "iife", target: "es2022", minify: true, bundle: true, write: false,
  });
  const scratch = mkdtempSync(join(tmpdir(), "threert-qualify-"));
  const script = join(scratch, "probe.js");
  writeFileSync(script, result.outputFiles[0].contents);
  try {
    const run = spawnSync(exe, ["--test-job", "--runtime", runtime, "--script", script,
      "--timeout", "30", "--size", "64x64", "--frames", "60"], { timeout: 40000, windowsHide: true, encoding: "utf8" });
    if (run.error) throw run.error;
    const log = run.stdout + run.stderr;
    if (run.status) throw new Error("Could not qualify host: " + log.slice(-600));
    return profileFromLog(log, revision(readFileSync(runtime), readFileSync(exe)));
  } finally {
    unlinkSync(script);
    rmdirSync(scratch);
  }
}

// Only the trusted operator/service can write device records. Send the token
// through device provisioning. Do not put it in the game, URL or bucket.
export function enroll(out: string, verified: DeviceProfile, secretFile: string) {
  const profile = deviceProfile(verified);
  if (profile.expiresAt <= Date.now()) throw new Error("Expired device profile");
  const path = relative(out, secretFile);
  if (!isAbsolute(path) && !path.startsWith(".." + sep)) throw new Error("Keep the device secret outside the staging directory");
  const token = randomBytes(32).toString("hex");
  const dir = join(out, "games/devices");
  mkdirSync(dir, { recursive: true });
  writeFileSync(secretFile, token, { mode: 0o600, flag: "wx" });
  writeFileSync(join(dir, hash(token) + ".json"), json(profile), { flag: "wx" });
}

// A reference client for the platform. Pin the catalog decision for this request,
// verify the complete archive and only then expose it to the installer.
export async function downloadGame(origin: string, id: string, secretFile: string, out: string) {
  const url = new URL("/games", origin);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new Error("Use HTTPS for remote game delivery");
  const token = readFileSync(secretFile, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid device credential");
  const headers = new Headers({ authorization: "Bearer " + token });
  const get = async (path: URL) => {
    const response = await fetch(path, { headers, redirect: "error" });
    if (response.status !== 200) throw new Error("Game service returned " + response.status);
    return response;
  };
  const catalog = await (await get(url)).json();
  if (!Array.isArray(catalog)) throw new Error("Invalid game catalog");
  const selected = catalog.map(gameBuild).find(build => build.id === id);
  if (!selected) throw new Error("No compatible build for " + id);
  if (!out.endsWith("." + selected.format)) throw new Error("Expected a ." + selected.format + " destination");
  headers.set("if-match", '"' + selected.sha256 + '"');
  const response = await get(new URL("/games/" + selected.id, url));
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (hash(bytes) !== selected.sha256) throw new Error("Downloaded package hash mismatch");
  writeFileSync(out, bytes, { flag: "wx" });
  return selected;
}

if (import.meta.main) {
  const [command, directory, ...args] = process.argv.slice(2);
  if (command === "stage" && directory && args.length) {
    console.log(json(stageGames(directory, args)));
  } else if (command === "probe" && directory && args.length === 1) {
    writeFileSync(args[0], json(await probeDesktop(directory)));
  } else if (command === "mobile-probe" && directory && !args.length) {
    mobileProbeProject(directory);
  } else if (command === "probe" && directory && args.length === 2) {
    const app = inspectGame(directory, readFileSync(directory));
    const profile = profileFromLog(readFileSync(args[0], "utf8"), app.runtime);
    if (app.id !== "org.threert.probe" || app.platform !== profile.platform) throw new Error("Unexpected probe package");
    writeFileSync(args[1], json(profile));
  } else if (command === "enroll" && directory && args.length === 2) {
    enroll(directory, JSON.parse(readFileSync(args[0], "utf8")), args[1]);
  } else if (command === "download" && directory && args.length === 3) {
    console.log(json(await downloadGame(directory, args[0], args[1], args[2])));
  } else throw new Error("probe <desktop-dir> <profile.json> | mobile-probe <project> | probe <probe.apk|probe.ipa> <device.log> <profile.json> | stage <private-dir> <preferred.zip> [base.zip ...] | enroll <private-dir> <verified-profile.json> <secret-file> | download <origin> <game-id> <secret-file> <destination>");
}
