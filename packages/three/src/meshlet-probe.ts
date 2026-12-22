// Only the host's qualification tool and builds that require Meshlet import this.
// Use a disposable canvas so the game's presentation surface and pipeline stay untouched.
import { BoxGeometry, Color, Mesh, MeshBasicMaterial, PerspectiveCamera, RenderTarget, Scene, WebGPURenderer } from "three/webgpu";

export async function probeMeshlet() {
  if (!globalThis.navigator?.gpu) throw new Error("WebGPU unavailable");
  if (typeof globalThis.WebAssembly?.instantiate !== "function") throw new Error("WebAssembly unavailable");
  const geometry = await import("three/addons/utils/MeshletGeometryUtils.js");
  await geometry.ready; // includes both meshoptimizer modules, subject to the host's Wasm policy
  const { MeshletDrawingPipeline } = await import("three/addons/pipelines/MeshletDrawingPipeline.js");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  // r188 deliberately switches off clustering for a custom setRenderObjectFunction.
  class ProbeRenderer extends WebGPURenderer {
    indirect = false;
    override renderObject(...args: Parameters<WebGPURenderer["renderObject"]>) {
      if (args[3].indirect) this.indirect = true;
      super.renderObject(...args);
    }
  }
  const renderer = new ProbeRenderer({ canvas });
  const box = new BoxGeometry(1, 1, 1, 3, 3, 3);
  const material = new MeshBasicMaterial({ color: 0x00ff00 });
  const target = new RenderTarget(16, 16);
  try {
    renderer.drawingPipeline = new MeshletDrawingPipeline();
    await renderer.init();
    const backend = renderer.backend as { isWebGPUBackend?: boolean; device?: GPUDevice };
    const device = backend.device;
    if (!backend.isWebGPUBackend || !device) throw new Error("WebGPU backend unavailable");
    // r188 uses 64-lane culling workgroups. The actual draw below exercises the
    // storage bindings and indirect dispatch, including adapter-specific limits.
    const limits = device.limits;
    if (!(limits.maxComputeWorkgroupSizeX >= 64 && limits.maxComputeInvocationsPerWorkgroup >= 64 &&
          limits.maxStorageBuffersPerShaderStage > 0)) throw new Error("WebGPU compute/storage limits");
    const scene = new Scene(), camera = new PerspectiveCamera(45, 1, 0.1, 10);
    camera.position.z = 2;
    scene.background = new Color(0);
    scene.add(new Mesh(box, material));
    device.pushErrorScope("validation");
    try {
      renderer.setRenderTarget(target);
      await renderer.compileAsync(scene, camera);
      renderer.indirect = false;
      renderer.render(scene, camera);
      if (!renderer.indirect) throw new Error("Meshlet draw fell back to ordinary geometry");
      const pixel = await renderer.readRenderTargetPixelsAsync(target, 8, 8, 1, 1);
      if (!(pixel[1] > 200 && pixel[0] < 20 && pixel[2] < 20)) throw new Error("Meshlet draw returned no green pixel");
    } finally {
      const error = await device.popErrorScope();
      if (error) throw new Error(error.message);
    }
    return MeshletDrawingPipeline;
  } finally {
    target.dispose();
    box.dispose();
    material.dispose();
    await renderer.dispose();
  }
}
