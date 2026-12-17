// Opt-in adaptation of a source entry using the r187 three/webgpu export.
// Resolve the app and the pass against the same Three.js instance, even
// when the supplied source tree is outside this workspace.
import { build, transform, type Loader } from "esbuild";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface EntryOptions {
  base?: string;
  html?: string;
  assets?: string;
  out?: string;
  defaults?: { prewarm?: boolean; effects?: string; raySampling?: string; reflectionSamples?: number; reflectionBounces?: number; maxTransparentLayers?: number; maxTransmissionCrossings?: number; reflectionMode?: string; quality?: string; upscaler?: string; denoiser?: string; renderScale?: number };
}

const types: Record<string, string> = {
  css: "text/css", svg: "image/svg+xml", gif: "image/gif", avif: "image/avif",
  ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", ktx2: "image/ktx2",
  json: "application/json", glb: "model/gltf-binary", gltf: "model/gltf+json", wasm: "application/wasm",
  wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", txt: "text/plain",
};

function localPath(base: string, file: string) {
  const path = relative(base, file);
  if (isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) {
    throw new Error("Entry and assets must be inside the project " + base);
  }
  return "/" + path.split(sep).join("/");
}

function moduleURL(base: string, file: string) {
  const encoded = localPath(base, file).split("/").map(encodeURIComponent).join("/");
  return new URL(encoded, "http://localhost/").href;
}

function collectAssets(base: string, options: EntryOptions) {
  const files: Record<string, [string,string]> = {};
  if (!options.assets) return files;
  if (!options.out) throw new Error("Bundled assets require an output directory");
  const dir = resolve(options.assets), out = join(options.out, "_assets");
  if (localPath(base, dir) === "/" || localPath(realpathSync(base), realpathSync(dir)) === "/") {
    throw new Error("Choose a dedicated asset folder inside the project");
  }
  const path = relative(dir, out);
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) throw new Error("Output must be outside the asset folder");
  if (!lstatSync(dir).isDirectory()) throw new Error("Expected an asset directory");
  mkdirSync(out, { recursive: true });
  function collect(directory: string) {
    for (const f of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, f.name);
      if (f.isSymbolicLink()) throw new Error("Asset links are not bundled: " + file);
      if (f.isDirectory()) collect(file);
      else if (f.isFile()) {
        const bytes = readFileSync(file);
        const id = createHash("sha256").update(bytes).digest("hex");
        writeFileSync(join(out, id), bytes);
        files[localPath(base,file)] = [id, types[extname(file).slice(1).toLowerCase()] ?? "application/octet-stream"];
      }
    }
  }
  collect(dir);
  return files;
}

export async function bundleHybridEntry(entry: string, opts: EntryOptions = {}) {
  const path = resolve(entry);
  const root = join(import.meta.dirname, "..");
  const base = opts.base ?? dirname(resolve(opts.html ?? opts.assets ?? path));
  const entryURL = moduleURL(base, path);
  localPath(realpathSync(base), realpathSync(path));
  let html: string | undefined, documentURL: string | undefined;
  if (opts.html) {
    const page = resolve(opts.html);
    documentURL = moduleURL(base, page);
    localPath(realpathSync(base), realpathSync(page));
    html = readFileSync(page, "utf8");
    if (!/<html[\s>]/i.test(html)) {
      html = /<(head|body)[\s>]/i.test(html) ? `<html>${html}</html>` : `<html><head></head><body>${html}</body></html>`;
    }
  }
  const shim = join(root, "webgpu/entry/renderer.ts");
  const bundle = await build({
    // Import for side effects. Wrapping the linked module in an async function
    // permits top-level await renderer.init() in the original application.
    stdin: { contents: "import " + JSON.stringify(join(root, "webgpu/entry/platform.ts")) + "; import " + JSON.stringify(path), resolveDir: dirname(path) },
    bundle: true, format: "esm", platform: "browser", target: "es2022",
    outfile: "sample.js", minify: true, write: false, metafile: true,
    loader: { ".glb": "binary", ".png": "dataurl", ".jpg": "dataurl", ".jpeg": "dataurl", ".webp": "dataurl",
      ".svg": "dataurl", ".gif": "dataurl", ".avif": "dataurl", ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".otf": "dataurl" },
    nodePaths: [join(root, "node_modules")],
    define: { "import.meta.url": JSON.stringify(entryURL), __THREERT_HYBRID_OPTIONS__: JSON.stringify(opts.defaults ?? {}) },
    plugins: [{
      name: "native-three-webgpu",
      setup(build) {
        // Linkedom's optional Node canvas package has native bindings. Use its
        // bundled element shim and the same ThreeRT contexts as the mobile host.
        build.onResolve({ filter: /^canvas$/ }, ({ importer }) => {
          if (importer.endsWith(join("linkedom", "commonjs", "canvas.cjs"))) {
            return { path: join(dirname(importer), "canvas-shim.cjs") };
          }
        });
        // Each source module resolves its own URLs, even after bundling.
        // Let esbuild do the substitution so strings and comments stay intact.
        build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path: file }) => {
          const rel = relative(base, file);
          if (file === path || isAbsolute(rel) || rel.startsWith(".." + sep) || rel.split(sep).includes("node_modules")) return;
          const source = readFileSync(file, "utf8");
          if (!/import\s*\.\s*meta\s*\.\s*url/.test(source)) return;
          const loader = extname(file).replace(/^\.[cm]?/, "") as Loader;
          const js = await transform(source, {
            loader, sourcefile: file, target: "es2022",
            define: { "import.meta.url": JSON.stringify(moduleURL(base, file)) },
          });
          return { contents: js.code, loader: "js" };
        });
        build.onResolve({ filter: /^three(\/webgpu|\/tsl)?$/ }, ({ path, importer }) => {
          if (path === "three/webgpu" && importer !== shim && !importer.startsWith(join(root, "packages/three/src"))) {
            return { path: shim };
          }
          return { path: fileURLToPath(import.meta.resolve(path)) };
        });
      },
    }],
  });
  const output = bundle.metafile.outputs["sample.js"];
  if (!Object.entries(output.inputs).some(([name, item]) => resolve(name) === shim && item.bytesInOutput > 0)) {
    throw new Error("Expected a source entry importing WebGPURenderer from three/webgpu");
  }
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css"))?.text;
  if (output.imports.length || output.exports.length || bundle.outputFiles.length !== (css !== undefined ? 2 : 1)) {
    throw new Error("The native entry must bundle into a single JavaScript module");
  }
  const page = { files: collectAssets(base, opts), html, css, documentURL };
  const source = bundle.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  return "Object.assign(__native.sys," + JSON.stringify(page) + ");\n(async()=>{\n" + source +
    "\n__native.sys.documentReady();\n})().catch(e=>{ console.error('native entry failed', e, e.stack); __native.sys.exit(1); });\n";
}
