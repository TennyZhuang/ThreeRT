// A render target matching the canvas dimensions and texture format may
// still contain simulation data. Only accept the screen and Three's own
// single-color display buffer. Shadow maps and user textures stay untouched.
export function displayTarget(renderer: any, target: any) {
  if (renderer.xr?.isPresenting || renderer.getMRT?.() || renderer.getOutputRenderTarget?.()) return false;
  return target == null || (target.isPostProcessingRenderTarget === true && target.textures?.length === 1);
}
