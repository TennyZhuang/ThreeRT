import type { RendererPreference } from "./capabilities.ts";

// Capability names stay extensible. Unknown requirements must survive validation
// and fail matching until an installed backend actually reports support.
export function names(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
    value.every(x => typeof x === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(x));
}

export function rendererPreference(value: unknown): RendererPreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("renderer must be an object");
  }
  for (const [key, field] of Object.entries(value)) {
    switch (key) {
      case "prefer":
      case "requiredFeatures":
        if (!names(field)) throw new TypeError("renderer." + key + " needs a nonempty list of distinct identifiers");
        break;
      case "paradigm":
        if (field !== "auto" && field !== "raster" && field !== "path-tracing")
          throw new TypeError("renderer.paradigm must be auto, raster or path-tracing");
        break;
      case "fallback":
        if (field !== "best" && field !== "throw") throw new TypeError("renderer.fallback must be best or throw");
        break;
      default: throw new TypeError("unknown field renderer." + key);
    }
  }
  return value;
}
