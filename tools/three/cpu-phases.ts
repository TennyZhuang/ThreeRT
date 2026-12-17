// These buckets partition one host frame. In particular, the native calls
// inside a render phase must not be added to that phase a second time.
export type HostFrame = {
  frameNs: number; turnNs: number; callbackNs: number;
  js: { nativeMs: number; phases?: Record<string, number> };
};

export function hostPhases({ frameNs, turnNs, callbackNs, js }: HostFrame): Record<string, number> {
  let outside = callbackNs / 1e6 - js.nativeMs;
  const parts: Record<string, number> = {};
  for (const [key, ms] of Object.entries(js.phases ?? {})) {
    parts[key] = ms;
    outside -= ms;
  }
  // Includes application logic, event delivery inside the callback and
  // any code outside instrumented scopes. Never infer a game-only cost.
  return { ...parts, outside, native: js.nativeMs, endFrame: (turnNs - callbackNs) / 1e6,
    waitIdle: (frameNs - turnNs) / 1e6 };
}

export function summarizeHostPhases(samples: HostFrame[]) {
  if (!samples.length || !samples.some(s => s.js.phases)) return;
  const rows = samples.map(hostPhases);
  const keys = new Set(rows.flatMap(r => Object.keys(r)));
  const mean = samples.reduce((n,s) => n + s.frameNs, 0) / 1e6 / rows.length;
  const data = Array.from(keys, key => {
    // Auxiliary passes (e.g. staggered cube faces) can skip entire frames.
    const series = rows.map(r => r[key] ?? 0).sort((a,b) => a-b);
    const ms = series.reduce((a,b) => a+b, 0) / rows.length;
    const at = (p: number) => series[Math.ceil(series.length * p) - 1];
    return { key, mean: ms, pct: mean ? 100 * ms / mean : 0, p50: at(.5), p95: at(.95) };
  }).sort((a,b) => b.mean-a.mean);
  return { mean, data };
}
