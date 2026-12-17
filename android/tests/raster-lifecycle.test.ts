import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three/src/Three.WebGPU.js';
import {geometryCache} from '../../raster/js/forward.ts';
import {directOutput} from '../../raster/js/output.ts';
import {installLighting} from '../runtime/lighting.ts';

test('retire immutable meshes only after submission, clear listeners on renderer disposal',()=>{
  const cache=geometryCache();
  const removed:number[]=[];
  const kernel=(op:number,id:number)=>{assert.equal(op,5);return removed.push(id);};
  const entry=(id:number)=>({id,p:null,n:null,c:null,index:null,pv:0,nv:0,cv:0,iv:0,count:3});
  const g=new THREE.BoxGeometry();
  cache.set(g,entry(1));
  assert.equal(cache.get(g)?.id,1);
  g.dispose();g.dispose();
  assert.equal(cache.get(g),undefined);
  cache.set(g,entry(2));
  cache.set(g,null);
  assert.equal(cache.get(g),null);
  assert.deepEqual(removed,[]);
  cache.collect(kernel);
  cache.collect(kernel);
  assert.deepEqual(removed,[1,2]);
  cache.set(g,entry(3));
  cache.clear();
  g.dispose();
  cache.collect(kernel);
  assert.equal(cache.get(g),undefined);
  assert.deepEqual(removed,[1,2]);
  assert.equal((g as any)._listeners?.dispose?.length??0,0);
});

test('inline transfer leaves material keys stable and other renderers untouched',()=>{
  const node=new THREE.MeshStandardNodeMaterial() as any;
  class Local extends THREE.MeshBasicNodeMaterial{}
  const proto=Local.prototype as any;
  proto.setupOutput=(_b:any,c:any)=>c;
  const custom=new Local() as any;
  const own=(x:any)=>Object.keys(x).slice();
  const before=[own(node),own(custom)];
  function fixture(){
    let target:any=null;
    return {library:{fromMaterial:(m:any)=>m},toneMapping:4,outputColorSpace:'srgb',
      getRenderTarget:()=>target,offscreen:()=>{target={};}};
  }
  const a=fixture(),b=fixture(),c=fixture();
  directOutput(a);directOutput(b);
  for(const renderer of [a,b,a]){
    renderer.library.fromMaterial(node);
    renderer.library.fromMaterial(custom);
  }
  assert.deepEqual(before,[own(node),own(custom)]);
  const transfer={renderOutput:(exposure:number,space:string)=>[exposure,space]};
  for(const renderer of [a,b])assert.deepEqual(custom.setupOutput({renderer},transfer),[4,'srgb']);
  assert.equal(custom.setupOutput({renderer:c},transfer),transfer);
  a.offscreen();
  assert.equal(custom.setupOutput({renderer:a},transfer),transfer);
  assert.deepEqual(custom.setupOutput({renderer:b},transfer),[4,'srgb']);
});

test('shadow changes never suppress a publisher material update in the same turn',()=>{
  const before=Object.getOwnPropertyDescriptor(THREE.Material.prototype,'needsUpdate');
  const install=installLighting({preset:'high',adaptive:true});
  install('isMeshPhysicalNodeMaterial',THREE.MeshPhysicalNodeMaterial);
  const material=new THREE.MeshPhysicalNodeMaterial();
  const version=material.version;
  material.needsUpdate=true;
  assert.equal(material.version,version+1);
  assert.deepEqual(Object.getOwnPropertyDescriptor(THREE.Material.prototype,'needsUpdate'),before);
});

test('two bundled copies of directOutput apply one transfer however often a material rebuilds',async()=>{
  // runtime.js and player.js each carry a copy of output.ts around one renderer.
  const copy=new URL('../../raster/js/output.ts?second-bundle',import.meta.url).href;
  const second=await import(copy) as typeof import('../../raster/js/output.ts');
  assert.notEqual(second.directOutput,directOutput);
  const renderer:any={library:{fromMaterial:(m:any)=>m},toneMapping:4,outputColorSpace:'srgb',getRenderTarget:()=>null};
  directOutput(renderer);
  second.directOutput(renderer);
  const material=new THREE.MeshStandardNodeMaterial() as any;
  const layer=(n:number):any=>({n,renderOutput:()=>layer(n+1)});
  for(let round=1;round<=4;round++){
    renderer.library.fromMaterial(material);
    assert.equal(material.setupOutput({renderer},layer(0)).n,1,`round ${round}`);
  }
});
