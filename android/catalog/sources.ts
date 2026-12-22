// Node-only. Reads configured sources and per-game threert.json manifests into one roster
// shared by admission checks, plan preparation, previews and APK builds.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { extname, join } from "node:path";
import type { TitleInput } from "./capabilities.ts";
import type { RendererPreference } from "../../runtime/js/core/capabilities.ts";
import { rendererPreference } from "../../runtime/js/core/requirements.ts";
import {
  manifestToCatalogGame,
  projectControls,
  flatControlsSummary,
  type ControlsSpec,
  validateManifestSchema,
  type ThreeRTManifest,
} from "./manifest.ts";
import type { Entry } from "../tools/plan-cache.ts";

type Listing = { slug: string; title: string; input?: TitleInput; badge?: string; rendererRequirements?: RendererPreference };
export type Hosted = Entry & Listing & { shortTitle?: string; aliases?: string[] } & Record<string, any>;
type Source = { id: string; name?: string; default?: boolean; kind: string; url?: string; updated?: string; description?: string; collection?: string;
  /** Listed by default only on game handhelds (Menu.java defaultHidden): elsewhere the user turns it on. */
  handheldsOnly?: boolean };
type Config = Source & { manifests?: string; catalog?: string; games?: Listing[] };
type Feed<T> = { games: T[]; supplemental?: T[]; pinned?: T[] };

const coverTypes: Record<string, string> = { ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** A manifest's cover image (threert.json cover: a file beside it) as a data: URL. */
export function coverImage(m: ThreeRTManifest): string | undefined {
  if (typeof m.cover !== "string") return undefined;
  const bytes = readFileSync(join(manifestFolders.get(m)!, m.cover));
  return `data:${coverTypes[extname(m.cover).toLowerCase()]};base64,${bytes.toString("base64")}`;
}

function installed<T>(feed: Feed<T>): T[] {
  return [...feed.games, ...(feed.supplemental ?? []).slice(0, 1), ...(feed.pinned ?? [])];
}

/** The folder each loaded sidecar came from: files it names (a splash or cover image) sit beside it. */
export const manifestFolders = new WeakMap<ThreeRTManifest, string>();

export function loadCatalogManifests(dir: string): ThreeRTManifest[] {
  if (!existsSync(dir)) throw Error(`Catalog manifests folder missing: ${dir}`);
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith("."))
    .map(d => d.name)
    .sort();
  const out: ThreeRTManifest[] = [];
  for (const sub of entries) {
    const file = join(dir, sub, "threert.json");
    if (!existsSync(file)) continue;
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const problems = validateManifestSchema(raw);
    if (problems.length) {
      throw Error(`${file}:\n  ${problems.join("\n  ")}`);
    }
    const m = raw as ThreeRTManifest;
    if (m.origin?.slug && m.origin.slug !== sub) {
      throw Error(`${file}: origin.slug (${m.origin.slug}) must match folder name (${sub})`);
    }
    if (typeof m.splash === "object" && m.splash.image) {
      const image = join(dir, sub, m.splash.image);
      if (m.splash.image.includes("..") || m.splash.image.startsWith("/") || !existsSync(image)) {
        throw Error(`${file}: splash.image ${m.splash.image} must be a PNG in ${join(dir, sub)}`);
      }
    }
    if (typeof m.cover === "string") {
      if (m.cover.includes("..") || m.cover.startsWith("/") || !coverTypes[extname(m.cover).toLowerCase()] ||
          !existsSync(join(dir, sub, m.cover))) {
        throw Error(`${file}: cover ${m.cover} must be a WebP, PNG or JPEG in ${join(dir, sub)}`);
      }
    }
    manifestFolders.set(m, join(dir, sub));
    out.push(m);
  }
  out.sort((a, b) => (a.origin?.rank ?? 999) - (b.origin?.rank ?? 999) || a.id.localeCompare(b.id, "en"));
  return out;
}

export function readSources(root = import.meta.dirname) {
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
  const config: Config[] = read("sources.json").sources;
  const sources: Source[] = [];
  const games: (Listing & { source: string } & Record<string, any>)[] = [];
  // The library realm reads no files, so each cover image travels inside catalog.json:
  // by slug, beside the games, so a launched game's boot does not carry it.
  const coverImages: Record<string, string> = {};
  const hosted: (Hosted & { source: string })[] = [];
  const manifests: ThreeRTManifest[] = [];

  for (const { manifests: manifestDir, catalog: file, games: listed = [], ...source } of config) {
    if (manifestDir) {
      const loaded = loadCatalogManifests(join(root, manifestDir));
      for (const m of loaded) {
        manifests.push(m);
        const game = manifestToCatalogGame(m, source.id) as Hosted & { source: string };
        // build.ts packs the image as assets/splash/<slug>.png.
        if (game.splash?.image) game.splash = { ...game.splash, file: join(manifestFolders.get(m)!, game.splash.image) };
        const image = coverImage(m);
        if (image) coverImages[game.slug] = image;
        hosted.push(game);
        games.push(game);
      }
    } else if (file) {
      const feed: Feed<Hosted> & { provider?: string; source?: string; asOf?: string } = read(file);
      source.name ??= feed.provider;
      source.url ??= feed.source;
      if (feed.asOf) {
        source.updated = new Date(feed.asOf).toLocaleDateString("en-US", {
          month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
        });
      }
      for (const entry of installed(feed)) {
        if (entry.rendererRequirements !== undefined) rendererPreference(entry.rendererRequirements);
        const game = { ...entry, source: source.id };
        if (game.roomRequired) game.badge = "Room required";
        hosted.push(game);
        games.push(game);
      }
    }
    for (const { cover, ...entry } of listed as (Listing & { cover?: string; controls?: ControlsSpec })[]) {
      if (entry.rendererRequirements !== undefined) rendererPreference(entry.rendererRequirements);
      // A listed title's cover (a file beside sources.json) travels in catalog.json as hosted covers do.
      if (cover) {
        const type = coverTypes[extname(cover).toLowerCase()];
        if (!type || cover.includes("..") || !existsSync(join(root, cover))) throw Error(`sources.json: cover ${cover} must be a WebP, PNG or JPEG beside it`);
        coverImages[entry.slug] = `data:${type};base64,${readFileSync(join(root, cover)).toString("base64")}`;
      }
      // Keep the shipped GitHub snapshot in manifest form. Projects.java
      // makes the same conversion after a repository refresh or package update.
      const spec = source.kind === "github" && projectControls(entry.input, entry.controls);
      games.push({ ...entry, source: source.id,
        ...(spec ? { controlSpec: spec, controls: flatControlsSummary(spec) } : {}),
      });
    }
    sources.push(source);
  }

  const defaults = sources.filter(s => s.default);
  if (defaults.length !== 1) throw Error("catalog/sources.json needs exactly one default source");
  if (new Set(games.map(g => g.slug)).size !== games.length) throw Error("Duplicate game slug in configured sources");
  return { catalog: { provider: defaults[0].name, sources, coverImages, games }, hosted, manifests };
}
