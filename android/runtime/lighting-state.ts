// Fast material compilation and geometry selection share this per-renderer state.
export const active=new WeakSet<object>();
export const reducedLighting=(renderer:object)=>active.has(renderer);
