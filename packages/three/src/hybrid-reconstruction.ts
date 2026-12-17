import * as THREE from "three/webgpu";
import { ivec2, screenCoordinate, textureLoad } from "three/tsl";
import type { HybridOptions, HybridStats } from "./hybrid.ts";
import type { TemporalFilter } from "./hybrid-temporal.ts";

export type Upscaler = "off" | "auto" | "fsr" | "dlss" | "metalfx";
type Joint = "dlss-rr" | "metalfx-denoised";
type Status = { method: Exclude<Upscaler, "auto" | "off"> | Joint; reason: string | null; input: [number, number] };

export interface ReconstructionAPI {
  readonly hasOidn: boolean;
  prepareReconstruction(mode: string, iw: number, ih: number, w: number, h: number): Status;
  reconstruct(color: GPUTexture, output: GPUTexture, depth: GPUTexture, normals: GPUTexture,
    velocity: GPUTexture | undefined, movement: GPUBuffer | undefined, specular: GPUTexture | undefined, camera: Float32Array): Status;
  denoiseHdr(color: GPUTexture, exposure: number): boolean;
}

function halton(i: number, b: number) {
  let f = 1, s = 0;
  while (i > 0) { f /= b; s += f * (i % b); i = Math.floor(i / b); }
  return s - 0.5;
}

// PassNode attaches a sampled depth texture by default. Reading the resolved
// beauty after Three has drawn is safe even when redirecting the draw would
// lose depth or a second color attachment. MRT order belongs to the caller.
export function historyAttachment(target: THREE.RenderTarget, mrt: boolean) {
  if (target.samples > 1 && !target.resolveColorBuffer) return;
  let color = target.texture;
  if (mrt) {
    const outputs = target.textures.filter(t => t.name === "output");
    if (outputs.length !== 1) return;
    color = outputs[0]!;
  }
  if (color.type === THREE.HalfFloatType && color.format === THREE.RGBAFormat &&
      !color.internalFormat && (!color.colorSpace || color.colorSpace === THREE.LinearSRGBColorSpace)) return color;
}

/** One linear HDR target, reconstructed before the application's bloom,
 * display transform and presentation. Never reads pixels for real-time modes. */
export class Reconstruction {
  private readonly input = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType });
  private readonly output = new THREE.StorageTexture();
  private readonly size = new THREE.Vector2();
  private readonly projection = new THREE.Matrix4();
  private readonly inverse = new THREE.Matrix4();
  private readonly params = new Float32Array(35);
  private readonly renderer: THREE.WebGPURenderer;
  private readonly native: ReconstructionAPI;
  private readonly get: (t: THREE.Texture) => GPUTexture;
  private readonly material = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, fog: false });
  private readonly quad = new THREE.QuadMesh(this.material);
  private readonly mode: Upscaler | Joint;
  private readonly scale: number;
  private readonly offline: boolean;
  private prepared?: Status;
  private target?: THREE.RenderTarget | null;
  private key = "";
  private frame = 0;

  constructor(renderer: THREE.WebGPURenderer, native: ReconstructionAPI, get: (t: THREE.Texture) => GPUTexture, options: HybridOptions) {
    this.renderer = renderer;
    this.native = native;
    this.get = get;
    this.offline = options.denoiser === "oidn";
    this.mode = options.denoiser === "dlss-rr" || options.denoiser === "metalfx-denoised" ?
      options.denoiser : options.upscaler ?? "off";
    this.scale = this.mode === "off" ? 1 : options.renderScale ?? 2/3;
    if (!(this.scale >= 1/3 && this.scale <= 1)) throw new RangeError("renderScale must be between 1/3 and 1");
    this.output.type = THREE.HalfFloatType;
    this.output.generateMipmaps = false;
    this.material.fragmentNode = textureLoad(this.mode === "off" ? this.input.texture : this.output, ivec2(screenCoordinate));
  }

  reset() { this.frame = 0; }

  render(camera: THREE.Camera, gbuffer: THREE.RenderTarget, temporal: TemporalFilter | undefined,
      outputs: GPUTexture[], stats: HybridStats, draw: (previousColor?: GPUTexture) => void, medium: boolean) {
    const { renderer, input, output, params, get, native } = this;
    const target = renderer.getRenderTarget();
    // Do not consume an application's depth attachment, viewport or prior draw.
    if (this.target !== target) {
      this.target = target;
      this.reset();
      temporal?.reset();
    }
    const mrt = !!renderer.getMRT();
    const preserveHdr = this.mode === "off" && !this.offline && target && historyAttachment(target,mrt);
    if (mrt && !preserveHdr) {
      this.reset();
      stats.reconstructionFallback = "multiple-render-targets";
      draw();
      return;
    }
    if ((target?.depthTexture && !preserveHdr) || (target && target.samples > 1 && !target.resolveColorBuffer) ||
        !renderer.autoClear || !renderer.autoClearColor || !renderer.autoClearDepth ||
        (!(camera instanceof THREE.PerspectiveCamera) && !(this.mode === "off" && camera instanceof THREE.OrthographicCamera)) ||
        camera.view?.enabled || renderer.xr?.isPresenting) {
      this.reset();
      stats.reconstructionFallback = this.mode === "off" ? "HDR history needs a complete color view" :
        "Reconstruction needs a complete perspective color view";
      draw();
      return;
    }
    if (this.offline && !native.hasOidn) {
      stats.reconstructionFallback = "OIDN is unavailable in this build";
      if (this.mode === "off") { this.reset(); draw(); return; }
    }
    const size = target ? this.size.set(target.width, target.height) : renderer.getDrawingBufferSize(this.size);
    const [w,h] = [size.x, size.y];
    const desired: [number, number] = [Math.ceil(w * this.scale), Math.ceil(h * this.scale)];
    const key = [...desired,w,h,target?.samples ?? renderer.samples,!!preserveHdr].join(",");
    if (key !== this.key) {
      this.prepared = this.mode === "off" ? undefined : native.prepareReconstruction(this.mode,...desired,w,h);
      input.setSize(...(this.prepared?.input ?? desired));
      output.setSize(w,h,1);
      this.input.samples = this.prepared && this.prepared.method !== "fsr" ? 0 : target?.samples ?? renderer.samples;
      this.key = key;
      this.reset();
      temporal?.reset();
    }
    if (preserveHdr) {
      // The view's fog or volume attenuation is specific to the camera ray.
      // It cannot be used now or on the first clear frame after the medium.
      if (medium) {
        this.reset();
        draw();
        return;
      }
      // A complete linear HDR view already exists. Preserve the resolved
      // color before the caller reuses it, without another MSAA color/depth
      // attachment or fullscreen draw. The copy stays on the GPU.
      draw(this.frame ? get(output) : undefined);
      renderer.copyTextureToTexture(preserveHdr, output);
      this.frame++;
      return;
    }
    const iw = input.width, ih = input.height;
    const jitter = this.prepared && this.prepared.method !== "fsr";
    if (camera.coordinateSystem !== renderer.coordinateSystem) {
      camera.coordinateSystem = renderer.coordinateSystem;
      camera.updateProjectionMatrix();
    }
    this.projection.copy(camera.projectionMatrix);
    this.inverse.copy(camera.projectionMatrixInverse);
    const i = this.frame % 32 + 1;
    const dx = jitter ? halton(i,2) : 0, dy = jitter ? halton(i,3) : 0;
    if (temporal) {
      temporal.jitter.set(dx,dy);
      temporal.joint = this.prepared?.method === "dlss-rr" || this.prepared?.method === "metalfx-denoised";
    }
    try {
      if (jitter) {
        camera.projectionMatrix.elements[8] += 2 * dx / iw;
        camera.projectionMatrix.elements[9] -= 2 * dy / ih;
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      }
      renderer.setRenderTarget(input);
      // The G-buffer and ray dispatch complete before the main draw clears
      // this target. Its last linear HDR color can be sampled in place.
      draw(this.frame ? get(input.texture) : undefined);
    } finally {
      camera.projectionMatrix.copy(this.projection);
      camera.projectionMatrixInverse.copy(this.inverse);
      renderer.setRenderTarget(target);
      if (temporal) { temporal.jitter.set(0,0); temporal.joint = false; }
    }
    const color = get(input.texture);
    if (this.offline && native.hasOidn) {
      if (native.denoiseHdr(color, Math.max(renderer.toneMappingExposure, 1e-5))) stats.denoiser = "oidn";
      else stats.reconstructionFallback = "OIDN did not return an image";
    }
    if (this.prepared) {
      camera.matrixWorldInverse.toArray(params);
      this.projection.toArray(params,16);
      params[32] = dx;
      params[33] = dy;
      params[34] = this.frame === 0 || stats.historyFrames <= 1 ? 1 : 0;
      renderer.initTexture(output);
      this.prepared = native.reconstruct(color, get(output), get(gbuffer.depthTexture!), get(gbuffer.texture),
        temporal?.velocity, temporal?.motion.rows.buffer, outputs[2], params);
      const { method, reason } = this.prepared;
      if (method === "dlss-rr" || method === "metalfx-denoised") stats.denoiser = method;
      stats.upscaler = method;
      if (reason) stats.reconstructionFallback = reason;
    }
    this.frame++;
    this.quad.render(renderer);
  }

  dispose() {
    this.input.dispose();
    this.output.dispose();
    this.material.dispose();
  }
}
