/// <reference types="@webgpu/types" />
import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import { attribute, lights } from "three/tsl";
import { createHybridPass, type HybridOptions } from "../src/hybrid.ts";

// Exercise the real preview and draw gathers, stopping at the first
// background request. No GPU or native host is needed.
function fixture(limit: number, options: HybridOptions = {}, cutout = false) {
  const modules: string[] = [];
  let raster = 0;
  const device = {
    limits: {
      maxStorageBuffersPerShaderStage:limit, maxStorageBufferBindingSize:128*1024*1024,
      maxSampledTexturesPerShaderStage:16, maxSamplersPerShaderStage:16, maxTextureArrayLayers:256,
    },
    createBuffer: ({size}:GPUBufferDescriptor) => ({size,destroy(){}}),
    createShaderModule(descriptor:GPUShaderModuleDescriptor) {
      if (descriptor.label === "ThreeRT visibility") modules.push(descriptor.code);
      return descriptor;
    },
    async createComputePipelineAsync() { return {}; },
    createComputePipeline(descriptor:GPUComputePipelineDescriptor) {
      // This independent depth pass is created by screen-first.
      assert.equal(descriptor.label,"ThreeRT reflection depth");
      return {};
    },
    createRayScene: () => ({
      supportsSections:true, library:"fn clearcoat_ggx(", begin(){}, add:()=>0, destroy(){},
    }),
  };
  const texture = {sampleCount:1, dimension:"2d", usage:GPUTextureUsage.TEXTURE_BINDING, depthOrArrayLayers:1, format:"rgba8unorm"};
  const size = (v:T.Vector2) => v.set(640,480);
  const renderer = {
    backend:{device,get:()=>({texture,buffer:{}})}, _attributes:{update(){}}, initTexture(){},
    shadowMap:{transmitted:false}, getScissorTest:()=>false, getRenderObjectFunction:()=>null,
    getRenderTarget:()=>null, getMRT:()=>null, getDrawingBufferSize:size, getSize:size,
    getViewport:(v:T.Vector4)=>v.set(0,0,640,480), getAnimationLoop:()=>()=>{},
    render(){ raster++; }, async compileAsync(){},
  } as unknown as T.WebGPURenderer;
  const material = new T.MeshStandardNodeMaterial();
  material.map = new T.DataTexture(new Uint8Array(4),1,1);
  material.roughnessNode = attribute("custom","float");
  material.lightsNode = lights([new T.PointLight()]);
  if (cutout) {
    material.alphaTest = .5;
    material.opacityNode = attribute("custom","float");
  }
  const geometry = new T.PlaneGeometry();
  geometry.setAttribute("custom",new T.BufferAttribute(new Float32Array(4),1));
  geometry.addGroup(0,3,0);
  geometry.addGroup(3,3,1);
  const scene = new T.Scene().add(new T.Mesh(geometry,[material,material]));
  const camera = new T.PerspectiveCamera();
  camera.position.z = 3;
  camera.updateMatrixWorld();
  const pass = createHybridPass(renderer,{reflectionSamples:1,denoiser:"temporal",backgroundCompile:true,...options});
  return {
    modules,material,
    compile:()=>pass.compileAsync(scene,camera),
    draw() {
      const before = raster;
      pass.render(scene,camera);
      assert.equal(raster,before+1);
      return pass.stats.rasterReason;
    },
    dispose(){ pass.dispose(); geometry.dispose(); material.map?.dispose(); material.dispose(); },
  };
}

test("the draw and compile preview enforce the same per-stage storage binding budget", async t => {
  for (const [key,value] of Object.entries({
    GPUTextureUsage:{TEXTURE_BINDING:4}, GPUBufferUsage:{STORAGE:128,UNIFORM:64,COPY_DST:8,COPY_SRC:4},
  })) {
    if (!(key in globalThis)) {
      Reflect.set(globalThis,key,value);
      t.after(()=>{ Reflect.deleteProperty(globalThis,key); });
    }
  }
  const variants: [HybridOptions,number,boolean?][] = [
    [{},9],
    [{denoiser:"off"},8],
    [{reflectionMode:"screen-first",reflectionCounters:true,samplingCounters:true},11],
    [{reflectionSamples:0},8,true],
    [{reflectionSamples:0},1],
  ];
  for (const [options,required,cutout] of variants) {
    for (const limit of [required-1,required]) {
      const view = fixture(limit,options,cutout);
      try {
        if (limit < required) {
          await view.compile();
          assert.equal(view.draw(),"storage-limit");
          assert.equal(view.modules.length,0);
        } else {
          assert.equal(view.draw(),"pipeline-compiling");
          await view.compile();
          assert.equal(view.modules.length,1);
          assert.equal(view.modules[0]!.match(/@binding\(\d+\) var<storage,/g)?.length,required);
          const preview = fixture(limit,options,cutout);
          try {
            await preview.compile();
            assert.deepEqual(preview.modules,view.modules);
          } finally { preview.dispose(); }
        }
      } finally { view.dispose(); }
    }
  }
  const view = fixture(8);
  try {
    assert.equal(view.draw(),"storage-limit");
    // Dropping the material light list puts the same view back in budget.
    view.material.lightsNode = null;
    assert.equal(view.draw(),"pipeline-compiling");
    await view.compile();
    assert.equal(view.modules.length,1);
  } finally { view.dispose(); }
});
