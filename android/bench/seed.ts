// Scope this to a fresh benchmark realm. This controls Math.random only, not the clock,
// cryptographic randomness, the order of async loads or a title's own random number stream.
export function seedRandom(seed: number) {
  let state = seed >>> 0;
  Math.random = () => {
    // Mulberry32, with explicit 32-bit operations for identical JSC and V8 results.
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
