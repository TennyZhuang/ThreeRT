import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three/src/Three.WebGPU.js';
import {packCpuAttributes} from '../runtime/attributes.ts';
import {installStaticBatching} from '../runtime/static-batch.ts';
import {installProfileBridge} from '../runtime/profile.ts';

test('packing uses the declared set, normalized components and real interleaved layout',()=>{
  const g=new T.BufferGeometry();
  const data=new T.InterleavedBuffer(new Int16Array([41,32767,-32768,0,2, 8,0,-1234,32767,1]),5);
  const coords=new T.InterleavedBufferAttribute(data,3,1,true);
  const weight=new T.InterleavedBufferAttribute(data,1,4,false);
  g.setAttribute('position',new T.BufferAttribute(new Float32Array(6),3));
  g.setAttribute('offsets',coords);
  g.setAttribute('strength',weight);
  g.setAttribute('unrelated',coords);
  packCpuAttributes(g,undefined);
  assert.equal(g.attributes.offsets,coords);
  packCpuAttributes(g,['offsets','missing']);
  assert.equal(g.attributes.offsets,coords);
  packCpuAttributes(g,['offsets','strength']);
  assert.deepEqual(g.attributes.offsets.array,new Float32Array([1,-1,0,0,-1234/32767,1]));
  assert.deepEqual(g.attributes.strength.array,new Float32Array([2,1]));
  assert.equal(g.attributes.unrelated,coords);
  const packed=g.attributes.offsets;
  packCpuAttributes(g,['offsets','strength']);
  assert.equal(g.attributes.offsets,packed);
});

test('a batch follows changes in selected indices without changing source materials',()=>{
  const host:any={__boot:{adaptive:true,quality:'auto',preset:'high',deviceProfile:{tier:'high'},
    game:{quality:{gpu:[{staticBatching:true},{staticBatching:true,shaderFastMath:true,
      geometryLod:{ratio:.5,tolerance:.01}},{staticBatching:false}]}}}};
  const bridge=installProfileBridge(host,()=>{});
  const material=new T.MeshStandardMaterial();
  const version=material.version;
  const scene=new T.Scene();
  const list=Array.from({length:4},(_,i)=>{
    const geometry=new T.BufferGeometry();
    geometry.setIndex(new T.BufferAttribute(new Uint16Array([0,1,2,2,3,0]),1));
    geometry.setAttribute('position',new T.BufferAttribute(new Float32Array([0,0,0,1,0,0,1,1,0,0,1,0]),3));
    geometry.setAttribute('normal',new T.BufferAttribute(new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1]),3));
    const object=new T.Mesh(geometry,material);
    scene.add(object);
    object.position.x=i*2;
    object.updateMatrixWorld();
    return {object,geometry,material,group:null,groupOrder:0};
  });
  const compact=new T.BufferAttribute(new Uint16Array([0,1,2]),1);
  const seen:number[]=[];
  let retired=0;
  const postScene=new T.Scene();
  const renderer:any={
    _geometries:{getIndex({geometry}:any){return host.__boot.renderPolicy.current.geometryLod?compact:geometry.index;}},
    _renderObjects(original:any[],_camera:any,s:any){
      if(s===postScene)return this._renderObjects(list,{},scene,{});
      seen.push(original.length);
    },
    _currentRenderObjectFunction(_mesh:any,s:any,_camera:any,g:any,m:any){
      assert.equal(s,scene);
      assert.equal(m,material);
      assert.ok(g.__threeRTBatch);
      seen.push(g.index.count);
      if(!g.userData.tracked)g.addEventListener('dispose',()=>retired++);
      g.userData.tracked=true;
    }
  };
  installStaticBatching(renderer,host.__boot);
  const draw=()=>renderer._renderObjects(list,{},scene,{});
  draw();
  // A quad's material invokes a nested pass while the outer list is drawn.
  renderer._renderObjects([{object:{}}],{},postScene,{});
  bridge.onBudgetEvent({gpuLevel:1}); draw();
  bridge.onBudgetEvent({gpuLevel:2}); draw();
  bridge.onBudgetEvent({gpuLevel:0}); draw();
  renderer.dispose();
  assert.deepEqual(seen,[24,24,12,4,24]);
  assert.equal(retired,3);
  assert.equal(material.version,version);
  for(const {geometry,object} of list){
    assert.equal(geometry.index!.count,6);
    assert.equal((object as any).__trtPart,undefined);
  }
});
