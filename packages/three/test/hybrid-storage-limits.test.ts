/// <reference types="@webgpu/types" />
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as T from "three/webgpu";
import { attribute, lights } from "three/tsl";
import { createHybridPass, type HybridOptions } from "../src/hybrid.ts";

// Exercise the real preview and draw gathers, stopping at the first
// background request. No GPU or native host is needed.
function fixture(limit: number, options: HybridOptions = {}, cutout = false, cacheLibrary = false) {
  const modules: string[] = [];
  const layouts: GPUBindGroupLayoutEntry[][] = [];
  const pipelines: GPUComputePipelineDescriptor[] = [];
  let raster = 0;
  const viewport = new T.Vector4(0, 0, 640, 480);
  const calls = { begin: 0, add: 0, destroy: 0 };
  const device = {
    limits: {
      maxStorageBuffersPerShaderStage: limit,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxColorAttachments: 4,
      maxColorAttachmentBytesPerSample: 32,
      maxSampledTexturesPerShaderStage: 16,
      maxSamplersPerShaderStage: 16,
      maxTextureArrayLayers: 256,
    },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createShaderModule(descriptor: GPUShaderModuleDescriptor) {
      if (descriptor.label === "ThreeRT visibility") modules.push(descriptor.code);
      return descriptor;
    },
    createBindGroupLayout({ entries }: GPUBindGroupLayoutDescriptor) {
      layouts.push(Array.from(entries));
      return {};
    },
    createPipelineLayout({ bindGroupLayouts }: GPUPipelineLayoutDescriptor) {
      return { bindGroupLayouts };
    },
    async createComputePipelineAsync(descriptor: GPUComputePipelineDescriptor) {
      pipelines.push(descriptor);
      return {};
    },
    createComputePipeline(descriptor: GPUComputePipelineDescriptor) {
      // This independent depth pass is created by screen-first.
      assert.equal(descriptor.label, "ThreeRT reflection depth");
      return {};
    },
    createRayScene: () => ({
      supportsSections: true,
      library: "fn clearcoat_ggx( // fn radiance_history( is not a capability",
      radianceLibrary: cacheLibrary ? "// optional irradiance helpers" : undefined,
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
    stats: pass.stats,
    limits: device.limits,
    layouts,
    pipelines,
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
    GPUShaderStage: { COMPUTE: 4 },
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
    [{ splitVisibility: true, reflectionMode: "screen-first", samplingCounters: true }, 11, true],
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
            assert.deepEqual(preview.layouts, view.layouts);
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

test("split visibility shares a trace layout, retains preview-only groups and never splits a shadow-only view", async t => {
  installUsageFlags(t);
  const mixed = fixture(
    11,
    {
      splitVisibility: true,
      reflectionMode: "screen-first",
      samplingCounters: true,
      raySampling: "adaptive",
    },
    true
  );
  const shadows = fixture(8, { reflectionSamples: 0, splitVisibility: true }, true);
  try {
    await mixed.compile();
    const { layouts, pipelines } = mixed;
    assert.equal(layouts.length, 1);
    const bindings = new Map(layouts[0]!.map(entry => [entry.binding, entry]));
    assert.equal(bindings.size, layouts[0]!.length);
    for (const id of [6, 11, 12, 13, 14, 28, 37, 39, 50, 52]) {
      assert.equal(bindings.get(id)?.buffer?.type, "read-only-storage", "buffer " + id);
    }
    assert.equal(bindings.get(38)?.buffer?.type, "storage");
    assert.ok(bindings.get(32)?.texture && bindings.get(36)?.texture && bindings.get(70)?.texture);
    assert.ok(bindings.get(16)?.texture && bindings.get(73)?.sampler);
    assert.deepEqual(
      pipelines.map(p => p.compute.entryPoint),
      ["main", "resolve", "reproject", "accumulate", "indirectLight"]
    );
    assert.notEqual(pipelines[0]!.layout, "auto");
    assert.equal(pipelines[0]!.layout, pipelines.at(-1)!.layout);
    assert.ok(pipelines.slice(1, -1).every(p => p.layout === "auto"));
    assert.equal(mixed.calls.begin, 0);
    await shadows.compile();
    assert.equal(shadows.layouts.length, 0);
    assert.doesNotMatch(shadows.modules[0]!, /fn indirectLight\(/);
  } finally {
    mixed.dispose();
    shadows.dispose();
  }
});

test("world-space cache uses a spare trace binding or keeps the entire uncached pass", async t => {
  installUsageFlags(t);
  const options = { radianceCache: true, diffuseSamples: 2, splitVisibility: true, samplingCounters: true };
  for (const [limit, library, reason] of [
    [11, true, null],
    [10, true, "storage-limit"],
    [11, false, "native-library"],
  ] as const) {
    const view = fixture(limit, options, true, library);
    try {
      assert.equal(view.draw(), "pipeline-compiling");
      assert.equal(view.stats.radianceCacheReason, reason);
      await view.compile();
      assert.equal(view.modules.length, 1);
      const bindings = new Map(view.layouts[0]!.map(entry => [entry.binding, entry]));
      assert.equal(bindings.get(71)?.buffer?.type, reason ? undefined : "storage");
      assert.equal(!!bindings.get(32)?.texture, !reason);
      assert.equal(view.pipelines.some(p => p.compute.entryPoint === "resolveIrradiance"), !reason);
      assert.equal(view.modules[0]!.includes("struct IrradianceCell"), !reason);
      assert.equal(view.modules[0]!.includes("// optional irradiance helpers"), !reason);
      assert.ok(view.pipelines.some(p => p.compute.entryPoint === "indirectLight"));
    } finally {
      view.dispose();
    }
  }
});

test("camera guides use the same layout at compile and draw, with a scalar fallback on small devices", async t => {
  installUsageFlags(t);
  for (const limit of [null, "attachment-count", "attachment-size", "texture", "off", "scalar"] as const) {
    const view = fixture(16, {
      splitVisibility: true,
      reflectionSamples: limit === "off" ? 0 : 2,
      reflectionGuide: limit !== "scalar",
      reflectionMode: limit === "texture" ? "hit-reuse" : "hardware",
      diffuseSamples: 1,
    });
    try {
      if (limit === "attachment-count") view.limits.maxColorAttachments = 1;
      if (limit === "attachment-size") view.limits.maxColorAttachmentBytesPerSample = 8;
      if (limit === "texture") view.limits.maxSampledTexturesPerShaderStage = 5;
      assert.equal(view.draw(), "pipeline-compiling");
      await view.compile();
      assert.equal(view.modules.length, 1);
      assert.equal(view.stats.reflectionGuide, limit === null);
      const reason = limit === "texture" ? "texture-limit" : limit?.startsWith("attachment") ? "attachment-limit" : null;
      assert.equal(view.stats.reflectionGuideReason, reason);
      assert.equal(view.layouts[0]!.some(b => b.binding === 70), limit === null);
      assert.equal(view.modules[0]!.includes("var reflectionSurface:"), limit === null);
    } finally {
      view.dispose();
    }
  }
});

test("shadow and reflection-only views never schedule an irradiance resolve", async t => {
  installUsageFlags(t);
  for (const reflectionSamples of [0, 1]) {
    for (const cutout of [false, true]) {
      const options = { radianceCache: true, diffuseSamples: 0, reflectionSamples, splitVisibility: true };
      const view = fixture(16, options, cutout, true);
      try {
        assert.equal(view.draw(), "pipeline-compiling");
        await view.compile();
        assert.equal(view.stats.radianceCache, false);
        assert.equal(view.stats.radianceCacheReason, "no-diffuse");
        assert.equal(view.modules.length, 1);
        const code = view.modules[0]!;
        assert.doesNotMatch(code, /IrradianceCell|resolveIrradiance|optional irradiance helpers/);
        const entries = view.pipelines.map(p => p.compute.entryPoint!);
        assert.ok(entries.includes("main"));
        assert.equal(entries.includes("indirectLight"), reflectionSamples > 0);
        for (const entry of entries) assert.ok(code.includes("fn " + entry + "("), entry);
      } finally {
        view.dispose();
      }
    }
  }
});
