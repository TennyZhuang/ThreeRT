import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {nativeThree} from '../tools/three-plugin.ts';

test('a transient renderer with a borrowed device is ready for same-turn export and leaves the owner intact', async () => {
  // Exercise the actual r188 sources and the APK plugin. Only the GPU and canvas
  // are stand-ins here. Pixel correctness needs a native run.
  const {outputFiles} = await build({
    stdin:{contents:"export {WebGPURenderer} from 'three/webgpu'",resolveDir:import.meta.dirname},
    bundle:true,write:false,format:'iife',globalName:'runtime',plugins:[nativeThree()],
  });
  const {WebGPURenderer}=Function('GPUTextureUsage',outputFiles[0].text+'\nreturn runtime;')({RENDER_ATTACHMENT:16,COPY_SRC:1});
  let registered=0,configured=0;
  const device={
    features:new Set(['core-features-and-limits']),
    lost:{then(){registered++;}},
    onuncapturederror:()=>{},
    destroy(){assert.fail('destroyed the supplied device');},
  };
  const context={configure(config:any){assert.equal(config.device,device);configured++;}};
  const canvas={width:32,height:24,style:{},addEventListener(){},removeEventListener(){},getContext(){return context;}};
  const owned=new WebGPURenderer({canvas,device});
  owned.backend.utils.getPreferredCanvasFormat=()=>'bgra8unorm';
  const ownerReady=owned.init();
  assert.equal(owned.hasInitialized(),false);
  await ownerReady;
  assert.equal(configured,0);
  assert.equal(owned.backend.context,context);
  const observer=device.onuncapturederror;
  assert.equal(registered,1);
  for(let i=0;i<2;i++) {
    const renderer=new WebGPURenderer({canvas,device});
    renderer.backend.__threeRTBorrowed=true;
    renderer.backend.utils.getPreferredCanvasFormat=()=>'bgra8unorm';
    const pending=renderer.init();
    assert.equal(renderer.hasInitialized(),true);
    assert.equal(renderer.backend.device,device);
    assert.equal(renderer.backend.renderer,renderer);
    assert.equal(renderer.backend.context,context);
    assert.ok(renderer._textures&&renderer._nodes&&renderer._geometries);
    assert.equal(await pending,renderer);
    assert.equal(await renderer.init(),renderer);
    await renderer.dispose();
    assert.equal(device.onuncapturederror,observer);
    assert.equal(registered,1);
  }
  assert.equal(configured,3);
  await owned.dispose();
});
