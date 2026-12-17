/// <reference types="@webgpu/types" />
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as T from "three/webgpu";
import { attribute, lights } from "three/tsl";
import { createHybridPass, type HybridOptions } from "../src/hybrid.ts";

// Exercise the real preview and draw gathers, stopping at the first
// background request. No GPU or native host is needed.
function fixture(limit: number, options: HybridOptions = {}, cutout = false) {
  const modules: string[] = [];
  let raster = 0;
  const viewport = new T.Vector4(0, 0, 640, 480);
  const calls = { begin: 0, add: 0, destroy: 0 };
  const device = {
    limits: {
      maxStorageBuffersPerShaderStage: limit,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxSampledTexturesPerShaderStage: 16,
      maxSamplersPerShaderStage: 16,
      maxTextureArrayLayers: 256,
    },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createShaderModule(descriptor: GPUShaderModuleDescriptor) {
      if (descriptor.label === "ThreeRT visibility") modules.push(descriptor.code);
      return descriptor;
    },
    async createComputePipelineAsync() {
      return {};
    },
    createComputePipeline(descriptor: GPUComputePipelineDescriptor) {
      // This independent depth pass is created by screen-first.
      assert.equal(descriptor.label, "ThreeRT reflection depth");
      return {};
    },
    createRayScene: () => ({
      supportsSections: true,
      library: "fn clearcoat_ggx(",
      begin() {
        calls.begin++;
      },
      add() {
        calls.add++;
        return 0;
      },
      destroy() {
        calls.destroy++;
      },
    }),
  };
  const texture = {
    sampleCount: 1,
    dimension: "2d",
    usage: GPUTextureUsage.TEXTURE_BINDING,
    depthOrArrayLayers: 1,
    format: "rgba8unorm",
  };
  const size = (v: T.Vector2) => v.set(640, 480);
  const renderer = {
    backend: { device, get: () => ({ texture, buffer: {} }) },
    _attributes: { update() {} },
    initTexture() {},
    shadowMap: { transmitted: false },
    getScissorTest: () => false,
    getRenderObjectFunction: () => null,
    getRenderTarget: () => null,
    getMRT: () => null,
    getDrawingBufferSize: size,
    getSize: size,
    getViewport: (v: T.Vector4) => v.copy(viewport),
    getAnimationLoop: () => () => {},
    render() {
      raster++;
    },
    async compileAsync() {},
  } as unknown as T.WebGPURenderer;
  const material = new T.MeshStandardNodeMaterial();
  material.map = new T.DataTexture(new Uint8Array(4), 1, 1);
  material.roughnessNode = attribute("custom", "float");
  material.lightsNode = lights([new T.PointLight()]);
  if (cutout) {
    material.alphaTest = 0.5;
    material.opacityNode = attribute("custom", "float");
  }
  const geometry = new T.PlaneGeometry();
  geometry.setAttribute("custom", new T.BufferAttribute(new Float32Array(4), 1));
  geometry.addGroup(0, 3, 0);
  geometry.addGroup(3, 3, 1);
  const scene = new T.Scene().add(new T.Mesh(geometry, [material, material]));
  const camera = new T.PerspectiveCamera();
  camera.position.z = 3;
  camera.updateMatrixWorld();
  const pass = createHybridPass(renderer, {
    reflectionSamples: 1,
    denoiser: "temporal",
    backgroundCompile: true,
    ...options,
  });
  return {
    modules,
    material,
    calls,
    viewport,
    compile: () => pass.compileAsync(scene, camera),
    draw() {
      const before = raster;
      pass.render(scene, camera);
      assert.equal(raster, before + 1);
      return pass.stats.rasterReason;
    },
    dispose() {
      pass.dispose();
      geometry.dispose();
      material.map?.dispose();
      material.dispose();
    },
  };
}

function installUsageFlags(t: TestContext) {
  for (const [key, value] of Object.entries({
    GPUTextureUsage: { TEXTURE_BINDING: 4 },
    GPUBufferUsage: { STORAGE: 128, UNIFORM: 64, COPY_DST: 8, COPY_SRC: 4 },
  })) {
    if (!(key in globalThis)) {
      Reflect.set(globalThis, key, value);
      t.after(() => {
        Reflect.deleteProperty(globalThis, key);
      });
    }
  }
}

test("previews skip partial views and never advance the live ray scene", async t => {
  installUsageFlags(t);
  const view = fixture(9);
  try {
    view.viewport.z = 320;
    await view.compile();
    assert.equal(view.modules.length, 0);
    assert.equal(view.draw(), "viewport");
    view.viewport.z = 640;
    await Promise.all([view.compile(), view.compile()]);
    assert.equal(view.modules.length, 1);
    assert.deepEqual(view.calls, { begin: 0, add: 0, destroy: 0 });
    view.viewport.z = 320;
    assert.equal(view.draw(), "viewport");
  } finally {
    view.dispose();
  }
  assert.equal(view.calls.destroy, 1);
  await assert.rejects(view.compile(), /disposed/);
});

test("the draw and compile preview enforce the same per-stage storage binding budget", async t => {
  installUsageFlags(t);
  const variants: [HybridOptions, number, boolean?][] = [
    [{}, 9],
    [{ denoiser: "off" }, 8],
    [{ reflectionMode: "screen-first", reflectionCounters: true, samplingCounters: true }, 11],
    [{ reflectionSamples: 0 }, 8, true],
    [{ reflectionSamples: 0 }, 1],
  ];
  for (const [options, required, cutout] of variants) {
    for (const limit of [required - 1, required]) {
      const view = fixture(limit, options, cutout);
      try {
        if (limit < required) {
          await view.compile();
          assert.equal(view.draw(), "storage-limit");
          assert.equal(view.modules.length, 0);
        } else {
          assert.equal(view.draw(), "pipeline-compiling");
          await view.compile();
          assert.equal(view.modules.length, 1);
          assert.equal(view.modules[0]!.match(/@binding\(\d+\) var<storage,/g)?.length, required);
          const preview = fixture(limit, options, cutout);
          try {
            await preview.compile();
            assert.deepEqual(preview.modules, view.modules);
          } finally {
            preview.dispose();
          }
        }
      } finally {
        view.dispose();
      }
    }
  }
  const view = fixture(8);
  try {
    assert.equal(view.draw(), "storage-limit");
    // Dropping the material light list puts the same view back in budget.
    view.material.lightsNode = null;
    assert.equal(view.draw(), "pipeline-compiling");
    await view.compile();
    assert.equal(view.modules.length, 1);
  } finally {
    view.dispose();
  }
});
