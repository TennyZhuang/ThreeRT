import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {build, type Plugin} from 'esbuild';
import {threeGlobals} from '../../cli/src/bundle.ts';
import {packageProject} from '../../cli/src/package.ts';
import {catalogEntry} from '../../tools/renderer-entry.ts';
import {verifyMeshlet} from '../../webgpu/js/admission.ts';
import {nativeThree} from '../tools/three-plugin.ts';

const root=resolve(import.meta.dirname,'..');
async function bundle(file:string,plugins:Plugin[]=[]) {
  const {outputFiles}=await build({
    entryPoints:[resolve(root,file)],plugins,bundle:true,format:'iife',write:false,
    target:'es2020',define:{__ANDROID_HOST__:'true',__DEVELOPMENT__:'false'},
  });
  return outputFiles[0].text;
}

test('page hosts expose their own platform and install only the verified drawing pipeline at init',async()=>{
  const boot=await bundle('runtime/boot.ts');
  const headless:any={__native:{sys:{now:()=>0}},__boot:{width:960,height:540,dpr:1,url:'https://example.org/'}};
  runInNewContext(boot,headless);
  assert.equal(headless.ThreeRT.capabilities.installedRenderers.length,0);
  assert.equal(headless.ThreeRT.capabilities.compute.backend,'js-fallback');
  const regular=await bundle('runtime/three.ts',[nativeThree()]);
  const hybrid=await bundle('runtime/three-hybrid.ts',[nativeThree()]);
  assert.doesNotMatch(boot+regular+hybrid,/Meshlet draw fell back|meshopt_clusterizer/);
  const pref={requiredFeatures:['meshlet']};
  const {outputFiles}=await build({
    stdin:{contents:catalogEntry(resolve(root,'catalog/player.ts'),[pref]),resolveDir:root},
    plugins:[threeGlobals({allowHostSources:true})],bundle:true,format:'iife',target:'es2019',write:false,
    define:{__ANDROID_HOST__:'true',__DEVELOPMENT__:'false'},
  });
  for(const [platform,three] of [['android',regular],['ios',regular],['android',hybrid],['macos',hybrid],['windows',regular]]) {
    const events:any[]=[];
    const host:any={
      __native:{sys:{now:()=>0},gpu:{}},
      __boot:{width:960,height:540,dpr:1,tune:'stock',url:'https://example.org/',
        game:{rendererRequirements:pref},...(platform==='ios'?{platform}:platform==='android'?{}:{desktop:platform})},
      __androidPost:(msg:string)=>events.push(JSON.parse(msg)),WebAssembly:undefined,
    };
    runInNewContext(boot,host);
    assert.equal(host.ThreeRT.capabilities.platform,platform);
    runInNewContext(three,host);
    assert.equal(host.THREE.REVISION,'188');
    runInNewContext(outputFiles[0].text,host);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(events.length,1);
    assert.match(events[0].message,/WebAssembly unavailable/);
    assert.throws(()=>host.ThreeRT.resolveRenderer(pref),/meshlet/);

    // Exercise the real renderer classes with a CPU stand-in for a successful
    // probe. Rendering and readback are covered by the device diagnostic.
    const device={features:new Set(['core-features-and-limits']),lost:{then(){}}};
    const make=()=>new host.THREE.WebGPURenderer({device,
      canvas:{width:8,height:8,style:{},addEventListener(){},removeEventListener(){}}});
    const plain=make();
    await plain.init();
    assert.equal(plain.drawingPipeline.constructor,host.THREE.StandardDrawingPipeline);
    await plain.dispose();
    class Verified extends host.THREE.StandardDrawingPipeline {}
    class Custom extends host.THREE.StandardDrawingPipeline {}
    await verifyMeshlet(host.ThreeRT,'raster',async()=>Verified);
    const automatic=make();
    await automatic.init();
    assert.equal(automatic.drawingPipeline.constructor,Verified);
    assert.equal(automatic.drawingPipeline.renderer,automatic);
    await automatic.dispose();
    const custom=make();
    const selected=custom.drawingPipeline=new Custom();
    await custom.init();
    assert.equal(custom.drawingPipeline,selected);
    await custom.dispose();
  }
});

test('a hybrid package requiring hardware ray tracing starts only where the client traces it',async t=>{
  const project=mkdtempSync(join(tmpdir(),'threert-rays-'));
  t.after(()=>rmSync(project,{recursive:true,force:true}));
  writeFileSync(join(project,'main.ts'),'globalThis.entered=true;');
  const {out}=await packageProject(project,{name:'Game',id:'org.example.game',version:'1',build:1,entry:'main.ts',resolution:720,
    renderer:'hybrid',rendererRequirements:{requiredFeatures:['hw-rt']},input:{touch:{needs:['input.touch'],controls:'page'}}});
  const game='(async()=>{\n'+readFileSync(join(out,'game.js'),'utf8')+'\n})()';
  const boot=await bundle('runtime/boot.ts');
  const gpu={createRayScene(){},rayLibrary:'fn clearcoat_ggx('};
  async function start(native:object,session:object) {
    const host:any={__native:{sys:{now:()=>0},gpu:native},
      __boot:{width:960,height:540,dpr:1,tune:'stock',url:'https://example.org/',game:{},...session}};
    runInNewContext(boot,host);
    await runInNewContext(game,host);
    return host.entered;
  }
  for(const client of [{},{platform:'ios'},{desktop:'macos'},{desktop:'windows'}])
    assert.equal(await start(gpu,{...client,rayTracing:true}),true);
  // Switched off, a raster title, no ray queries, and a host with an older shader library.
  await assert.rejects(start(gpu,{rayTracing:false}),/hw-rt/);
  await assert.rejects(start(gpu,{}),/hw-rt/);
  await assert.rejects(start({},{rayTracing:true}),/hw-rt/);
  await assert.rejects(start({...gpu,rayLibrary:''},{rayTracing:true}),/hw-rt/);
});
