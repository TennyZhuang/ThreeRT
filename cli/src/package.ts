// threert package: what the desktop clients (ThreeRT for macOS and Windows)
// download to play a project from GitHub (docs/PROJECTS.md).
//
//   index.html    the page's markup and styles (threert.json html, or an empty page)
//   game.js       the entry and everything it imports, as one ES module: three.js
//                 comes from the client (THREE, TSL; for renderer "hybrid" with
//                 ThreeRT's ray tracing), top-level await works
//   <assets>/     the asset folder, under the same path from the site root
//   files.json    every file above with its size and SHA-256, and the page's
//                 module plan; the clients check each file against it
//
// Publish the folder anywhere on https (one origin) and name it in threert.json
// "package". The folder is the site root to the page: "/scene/a.bin" in the
// game reads <package>/scene/a.bin, as on a web server whose root is threert.json
// "root" (default: the project).
import { build } from "esbuild";
import { DOMParser } from "linkedom";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import { threeGlobals } from "./bundle.ts";
import type { AppManifest } from "./manifest.ts";

const FILES = [".png", ".jpg", ".jpeg", ".webp", ".ktx2", ".glb", ".gltf", ".bin", ".hdr", ".mp3", ".ogg", ".wav", ".m4a", ".txt", ".woff2", ".ttf"];
/** The page reads one script of up to this size. */
const MAX_SCRIPT = 32 << 20;

export interface PackageOptions { out?: string; release?: boolean }

const blank = (name: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${name.replace(/[<&]/g, c => c === "<" ? "&lt;" : "&amp;")}</title>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000}canvas{display:block}</style>
</head>
<body></body>
</html>
`;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) walk(path, out); else if (e.isFile()) out.push(path);
  }
  return out;
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export async function packageProject(project: string, m: AppManifest, opts: PackageOptions = {}) {
  const out = resolve(opts.out ?? join(project, ".threert", "package"));
  const root = resolve(project, m.root ?? ".");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const release = opts.release ?? true;
  let exports: string[] = [];
  try {
    const result = await build({
      metafile: true,
      entryPoints: [resolve(project, m.entry)],
      outfile: join(out, "game.js"),
      bundle: true,
      // An ES module without imports: the page evaluates it as an async function body.
      format: "esm",
      platform: "browser",
      target: "es2022",
      minify: release,
      keepNames: !release,
      legalComments: release ? "eof" : "inline",
      logLevel: "silent",
      loader: Object.fromEntries(FILES.map(ext => [ext, "file"])),
      assetNames: "_imports/[name]-[hash]",
      define: { "process.env.NODE_ENV": release ? '"production"' : '"development"', "__THREERT__": "true" },
      plugins: [threeGlobals()],
      absWorkingDir: project,
    });
    exports = Object.values(result.metafile!.outputs).flatMap(o => o.entryPoint ? o.exports : []);
  } catch (e) {
    const errors = (e as { errors?: { text: string; location?: { file: string; line: number } | null }[] }).errors;
    throw new Error(errors?.map(x => x.location ? `${x.location.file}:${x.location.line}: ${x.text}` : x.text).join("\n") ?? String(e));
  }
  const code = readFileSync(join(out, "game.js"), "utf8");
  // The page evaluates the module as a function body: an entry that exports is a library, not a game.
  if (exports.length) throw new Error(`${m.entry} exports ${exports.slice(0, 3).join(", ")}: the entry must be the game itself`);
  if (Buffer.byteLength(code) > MAX_SCRIPT) throw new Error(`game.js is ${(Buffer.byteLength(code) / 1048576).toFixed(1)} MiB; keep it under ${MAX_SCRIPT >> 20} MiB and fetch data from the assets folder`);
  let html = m.html ? readFileSync(resolve(project, m.html), "utf8") : blank(m.name);
  // esbuild emits imports such as the Edinburgh time slider as a sibling
  // CSS bundle. The native page only receives styles in the document head.
  if (existsSync(join(out, "game.css"))) {
    if (!/<html[\s>]/i.test(html)) {
      html = /<(head|body)[\s>]/i.test(html) ? `<html>${html}</html>` : `<html><head></head><body>${html}</body></html>`;
    }
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (!doc.head.querySelector('link[rel="stylesheet"]:is([href="game.css"],[href="./game.css"])')) {
      const link = doc.createElement("link", {});
      link.rel = "stylesheet";
      link.setAttribute("href", "./game.css");
      doc.head.appendChild(link);
    }
    html = doc.toString();
  }
  writeFileSync(join(out, "index.html"), html);
  if (m.assets) {
    const from = resolve(project, m.assets);
    const at = relative(root, from);
    if (at.startsWith("..")) throw new Error("assets must be inside root");
    cpSync(from, join(out, at), { recursive: true, dereference: true, filter: src => !src.split(/[\\/]/).pop()!.startsWith(".") });
  }

  const files: Record<string, { bytes: number; sha256: string }> = {};
  for (const path of walk(out)) {
    const data = readFileSync(path);
    files[relative(out, path).split(sep).join("/")] = { bytes: data.length, sha256: sha256(data) };
  }
  const plan = {
    format: 1,
    name: m.name,
    id: m.id,
    version: m.version,
    renderer: m.renderer ?? "webgpu",
    entry: "game.js",
    html: "index.html",
    resolution: m.resolution,
    ...(m.hybrid ? { hybrid: m.hybrid } : {}),
    // android/runtime/modules.ts: the length is in UTF-16 code units, as the page's strings count.
    modules: { "game.js": { sha256: files["game.js"].sha256, length: code.length, edits: [] } },
    files,
  };
  writeFileSync(join(out, "files.json"), JSON.stringify(plan, null, 1) + "\n");
  const total = Object.values(files).reduce((n, f) => n + f.bytes, 0);
  return { out, files: Object.keys(files).length, bytes: total, script: Buffer.byteLength(code) };
}
