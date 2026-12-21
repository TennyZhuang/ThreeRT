/** Fractions of each screen dimension, independent of lighting quality. */
export const renderScales = Object.freeze({
  performance: 1 / 2,
  balanced: 7 / 12,
  quality: 2 / 3,
  native: 1,
});

// The renderer only consumes the expanded options. Keep this module free of
// renderer imports so the build CLI can validate the same names as the API.
const low = {
  renderScale: renderScales.performance, rayScale: 0.5,
  shadowSamples: 4, aoSamples: 4, diffuseSamples: 0, reflectionSamples: 0,
  reflectionBounces: 1, maxTransparentLayers: 4, maxTransmissionCrossings: 4,
} as const;
const medium = {
  ...low, renderScale: renderScales.quality,
  shadowSamples: 6, aoSamples: 8, diffuseSamples: 3, reflectionSamples: 4,
} as const;
const high = {
  ...medium, renderScale: 0.87,
  shadowSamples: 10, aoSamples: 12, diffuseSamples: 6, reflectionSamples: 8,
  maxTransparentLayers: 8, maxTransmissionCrossings: 8,
} as const;
const ultra = {
  ...high, renderScale: renderScales.native, rayScale: 1,
  shadowSamples: 16, aoSamples: 24, diffuseSamples: 12, reflectionSamples: 12,
  reflectionBounces: 2, maxTransparentLayers: 12,
} as const;

export const qualityProfiles = { low, medium, high, ultra } as const;
export type RayTracingQuality = keyof typeof qualityProfiles;
export const qualityNames = Object.freeze(Object.keys(qualityProfiles));
