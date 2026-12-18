import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {nativeThree} from '../tools/three-plugin.ts';

test('a transient renderer with a borrowed device is ready for same-turn export and leaves the owner intact', async () => {
  // Exercise the actual r187 sources and the APK plugin. Only the GPU and canvas
  // are stand-ins here. Pixel correctness needs a native run.
  const {outputFiles} = await build({
    stdin:{contents:"export {WebGPURenderer} from 'three/webgpu'",resolveDir:import.meta.dirname},
    bundle:true,write:false,format:'iife',globalName:'runtime',plugins:[nativeThree()],
  });
  const {WebGPURenderer}=Function(outputFiles[0].text+'\nreturn runtime;')();
  const canvas={width:32,height:24,style:{},addEventListener(){},removeEventListener(){}};
  let registered=0,configured=0;
  const device={
    features:new Set(['core-features-and-limits']),
    lost:{then(){registered++;}},
    onuncapturederror:()=>{},
    destroy(){assert.fail('destroyed the supplied device');},
  };
  const owned=new WebGPURenderer({canvas,device});
  owned.backend.updateSize=()=>{configured++;};
  const ownerReady=owned.init();
  assert.equal(owned.hasInitialized(),false);
  await ownerReady;
  const observer=device.onuncapturederror;
  assert.equal(registered,1);
  for(let i=0;i<2;i++) {
    const renderer=new WebGPURenderer({canvas,device});
    renderer.backend.__threeRTBorrowed=true;
    renderer.backend.updateSize=()=>{configured++;};
    const pending=renderer.init();
    assert.equal(renderer.hasInitialized(),true);
    assert.equal(renderer.backend.device,device);
    assert.equal(renderer.backend.renderer,renderer);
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

test('the Hybrid player shares one Three.js core with helpers that import three', async () => {
  const {outputFiles,metafile} = await build({
    stdin:{
      contents:`import '../runtime/three-hybrid.ts';
        export {Vector3} from 'three';`,
      resolveDir:import.meta.dirname,
    },
    bundle:true,write:false,format:'iife',globalName:'player',metafile:true,plugins:[nativeThree()],
  });
  // Execute in a private host so the player does not install its globals on Node.
  const host:{THREE?:typeof import('three/webgpu')}={};
  const api=Function('globalThis',outputFiles[0].text+'\nreturn player;')(host);
  assert.equal(api.Vector3,host.THREE?.Vector3);
  const files=Object.keys(metafile.inputs).map(file=>file.replaceAll('\\','/'));
  assert.ok(!files.some(file=>file.includes('/three/build/three.')));
  assert.ok(!files.some(file=>file.includes('/webgl-fallback/')));
});
