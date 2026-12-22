// Data shared by a trusted catalog, the package service and offline hosts.
// The device record is supplied by the host, never by a guest or request body.
import { matchRenderer, RendererUnavailable, type PlatformId, type RendererDescriptor, type RendererPreference } from "./capabilities.ts";
import { names, rendererPreference } from "./requirements.ts";

interface Target {
  platform: Exclude<PlatformId, "unknown">;
  /** Exact host ABI / runtime revision including the target architecture. */
  runtime: string;
}

export interface DeviceProfile extends Target {
  expiresAt: number; // Unix milliseconds
  renderers: readonly RendererDescriptor[];
}

export interface GameBuild extends Target {
  id: string;
  version: string;
  build: number;
  backend: string;
  renderer: RendererPreference;
  format: "zip" | "apk" | "ipa";
  sha256: string;
}

function validTarget(target: Target) {
  return target && ["windows", "linux", "macos", "android", "ios", "web", "ps3", "vita", "3ds"].includes(target.platform)
    && names([target.runtime]);
}

export function deviceProfile(data: unknown): DeviceProfile {
  const p = data as DeviceProfile;
  if (!validTarget(p) || !Number.isSafeInteger(p.expiresAt) || !Array.isArray(p.renderers) ||
      !names(p.renderers.map(d => d?.id)) || !p.renderers.every(d =>
        typeof d.installed === "boolean" && Number.isFinite(d.priority) &&
        (d.paradigm === "raster" || d.paradigm === "path-tracing") &&
        Array.isArray(d.features) && (d.features.length === 0 || names(d.features)))) {
    throw new TypeError("Invalid renderer profile");
  }
  return p;
}

export function gameBuild(data: unknown): GameBuild {
  const b = data as GameBuild;
  if (!validTarget(b) || !names([b.backend]) || typeof b.id !== "string" ||
      !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(b.id) ||
      !Number.isSafeInteger(b.build) || b.build < 1 || typeof b.version !== "string" ||
      !/^\d+(\.\d+){0,2}$/.test(b.version) || !["zip", "apk", "ipa"].includes(b.format) ||
      typeof b.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(b.sha256)) {
    throw new TypeError("Invalid game build");
  }
  // A missing or misspelled requirements field must not silently create a base build.
  rendererPreference(b.renderer);
  return b;
}

/** Publisher order breaks ties within a release. Never cross target runtimes
 * or install a different backend to satisfy this particular artifact. */
export function compatibleGames(catalog: unknown, profile: unknown, now = Date.now()): GameBuild[] {
  if (!profile) return [];
  const device = deviceProfile(profile);
  if (device.expiresAt <= now) return [];
  if (!Array.isArray(catalog)) throw new TypeError("Invalid game catalog");
  const selected = new Map<string, GameBuild>();
  for (const item of catalog) {
    const build = gameBuild(item);
    if (build.platform !== device.platform || build.runtime !== device.runtime || selected.has(build.id)) continue;
    const candidates = device.renderers.filter(r => r.id === build.backend);
    try {
      matchRenderer(device.platform, candidates, build.renderer);
      selected.set(build.id, build);
    } catch (error) {
      if (!(error instanceof RendererUnavailable)) throw error;
    }
  }
  return [...selected.values()];
}
