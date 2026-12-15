import {entry,policy} from './tuning.ts';
import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import {batchSourceIndices,batchStats,installBatches} from "../tuning/anatomy/batches.ts";
import {vertexRanges} from "../../../raster/js/programs.ts";

const options = {game:entry('anatomy'),preset:"rapid"};

function fixture(size=8) {
  const calls:any[]=[];
  const material = new T.MeshPhysicalNodeMaterial();
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera();
  const lights = {}, clip = {};
  const list = Array.from({length:size},(_,i)=>{
    const g = new T.BufferGeometry();
    g.setAttribute("position",new T.Float32BufferAttribute([0,0,0,1,0,0,0,1,0,1,1,0],3));
    g.setAttribute("normal",new T.Float32BufferAttribute(Array(4).fill([.6,0,.8]).flat(),3));
    g.setIndex([0,1,2,1,3,2]);
    const object = new T.Mesh(g,material);
    object.position.set(i*.5,-i,i*.25);
    object.scale.set(.5+i,1.5,3);
    object.rotation.set(.2,.5,i*.1);
    scene.add(object);
    object.updateMatrixWorld(true);
    return {object,geometry:g,material,group:null,groupOrder:0,clippingContext:clip} as any;
  });
  const renderer:any = {
    contextNode:(N as any).context(),
    _geometries:{getIndex:({geometry}:any)=>geometry.index},
    _currentRenderObjectFunction(object:any,s:any,c:any,geometry:any,mat:any,group:any,l:any,clip:any,pass:any) {
      calls.push({object,geometry,mat,group,s,c,l,clip,pass,context:this.contextNode,range:{...geometry.drawRange}});
    },
    _renderObjects(rows:any[],c:any,s:any,l:any,pass:any=null) {
      for (const row of rows) this._currentRenderObjectFunction(row.object,s,c,row.geometry,row.material,row.group,l,row.clippingContext,pass);
    },
    dispose() {},
  };
  const draw = (rows=list,pass:any=null)=>{
    calls.length=0;
    renderer._renderObjects(rows,camera,scene,lights,pass);
    return calls;
  };
  return {renderer,scene,camera,list,material,lights,clip,draw};
}

test("a native pass resolves one TSL material for all surviving pieces and retires its span",()=>{
  const {renderer,draw,list}=fixture();
  renderer.backend={[vertexRanges]:true};
  const direct=renderer._currentRenderObjectFunction;
  const seen:number[][]=[];
  renderer._currentRenderObjectFunction=function(...args:any[]){
    const split=args[0][vertexRanges];
    if(split)seen.push(Array.from(split.data.slice(0,split.used)));
    return direct.call(this,...args);
  };
  installBatches(renderer,options);
  draw();
  const partial=draw(list.filter((_,i)=>i!==2&&i!==6));
  assert.equal(partial.length,1);
  assert.deepEqual(seen,[[0,12,18,18,42,6]]);
  assert.equal(partial[0].object[vertexRanges],undefined);
  draw();
  assert.equal(seen.length,1);
});

test("batch installation is scoped to mobile anatomy and preserves built-in submission paths",()=>{
  for(const boot of [undefined,{...options,preset:"stock"},{...options,preset:"lod"},
    {...options,game:entry('derby')}]){
    const {renderer}=fixture();
    const original=renderer._renderObjects;
    policy(boot).beforeDisplay?.(renderer,boot);
    assert.equal(renderer._renderObjects,original);
    assert.equal(batchStats(renderer),undefined);
  }
  for(const preset of ["mobile","rapid"]){
    const {renderer,draw,list,scene}=fixture();
    installBatches(renderer,{...options,preset});
    const installed=renderer._renderObjects;
    installBatches(renderer,options);
    assert.equal(renderer._renderObjects,installed);
    assert.equal(draw(list,"backSide").length,8);
    scene.overrideMaterial=new T.MeshNormalMaterial();
    assert.equal(draw().length,8);
    scene.overrideMaterial=null;
    renderer.getRenderObjectFunction=()=>()=>{};
    assert.equal(draw().length,8);
    renderer.getRenderObjectFunction=()=>null;
    assert.equal(draw().length,1);
  }
});

test("world positions, inverse transpose normals, LOD indices and original scene identity",()=>{
  const {renderer,scene,camera,list,draw,material,clip,lights}=fixture();
  const simplified = new T.Uint16BufferAttribute([0,1,2],1);
  const source = list.map(row=>row.geometry.index.array.slice());
  const ray = new T.Raycaster(new T.Vector3(.1,.1,20),new T.Vector3(0,0,-1));
  const pick = () => ray.intersectObjects(scene.children).map(i=>[i.object.id,i.faceIndex,i.distance]);
  const before = pick();
  renderer._geometries.getIndex=(row:any)=>{
    assert.equal(row.material,material);
    assert.equal(row.geometry,row.object.geometry);
    return simplified;
  };
  installBatches(renderer,options);
  const rows=draw();
  assert.equal(rows.length,1);
  const record=rows[0];
  const out=record.geometry;
  assert.equal(out.__threeRTBatch,true);
  assert.equal(record.mat,material);
  assert.equal(record.s,scene);
  assert.equal(record.c,camera);
  assert.equal(record.clip,clip);
  assert.equal(record.l,lights);
  assert.equal(out.index.count,24);
  assert.equal(batchSourceIndices(out,0,24),48);
  assert.equal(batchSourceIndices(out,3,6),12);
  assert.throws(()=>batchSourceIndices(out,3,5),/range/);
  assert.equal(out.attributes.position.count,24);
  assert.equal(record.object.parent,null);
  for(let i=0;i<list.length;i++){
    const {object,geometry}=list[i];
    const offset=i*3;
    const expected=new T.Vector3(1,0,0).applyMatrix4(object.matrixWorld);
    const actual=new T.Vector3().fromBufferAttribute(out.attributes.position,offset+1);
    assert.ok(expected.distanceTo(actual)<1e-5);
    const normal=new T.Vector3(.6,0,.8).applyNormalMatrix(new T.Matrix3().getNormalMatrix(object.matrixWorld));
    assert.ok(normal.distanceTo(new T.Vector3().fromBufferAttribute(out.attributes.normal,offset))<1e-6);
    assert.equal(object.geometry,geometry);
    assert.equal(scene.children[i],object);
    assert.deepEqual(geometry.index.array,source[i]);
  }
  assert.deepEqual(pick(),before);
  assert.equal(draw()[0].geometry,out);
  assert.equal(batchStats(renderer)?.plans,1);
});

test("source accounting follows visible index ranges across mixed LOD levels",()=>{
  const {renderer,list,draw}=fixture();
  const reduced = new T.Uint16BufferAttribute([0,1,2],1);
  renderer._geometries.getIndex=({object,geometry}:any)=>object===list[4].object ? geometry.index : reduced;
  installBatches(renderer,options);
  const out=draw()[0].geometry;
  assert.equal(batchSourceIndices(out,0,27),48);
  const visible=draw(list.filter((_,i)=>i!==2 && i!==6));
  assert.deepEqual(visible.map(r=>r.range.count),[6,12,3]);
  assert.deepEqual(visible.map(r=>batchSourceIndices(r.geometry,r.range.start,r.range.count)),[12,18,6]);
});

test("culled, animated and edited parts leave holes in the merged index without stale draws or repacks",()=>{
  const {renderer,draw,list,material}=fixture();
  installBatches(renderer,options);
  const batch=draw()[0].geometry;
  const ranges=(rows:any[])=>rows.filter(r=>r.geometry===batch).map(r=>[r.range.start,r.range.count]);
  for(let i=0;i<20;i++){
    const visible=list.filter((_,j)=>j!==2&&j!==5);
    assert.deepEqual(ranges(draw(visible)),[[0,12],[18,12],[36,12]]);
    assert.equal(draw()[0].geometry,batch);
  }
  list[2].object.matrixWorld.elements[12]+=.2;
  list[4].geometry.attributes.position.needsUpdate=true;
  list[6].geometry.index.needsUpdate=true;
  const rows=draw();
  assert.deepEqual(ranges(rows),[[0,12],[18,6],[30,6],[42,6]]);
  assert.deepEqual(rows.filter(r=>r.geometry!==batch).map(r=>r.object.id),[2,4,6].map(i=>list[i].object.id));
  assert.equal(batchStats(renderer)?.plans,1);
  material.transparent=true;
  assert.equal(draw().length,8);
  material.transparent=false;
  material.needsUpdate=true;
  assert.deepEqual(ranges(draw()),[[0,12],[18,6],[30,6],[42,6]]);
  assert.equal(draw().length,7);
  material.map=new T.Texture();
  material.needsUpdate=true;
  assert.equal(draw().length,8);
});

test("a new pipeline version retains audited opaque inputs but graph changes never reuse them",()=>{
  const {list,renderer,draw,material}=fixture();
  installBatches(renderer,options);
  const geometry=draw()[0].geometry;
  for (let i=0;i<4;i++) {
    material.needsUpdate=true;
    const calls=draw();
    assert.equal(calls.length,1);
    assert.equal(calls[0].geometry,geometry);
  }
  material.roughnessNode=N.positionLocal.x;
  material.needsUpdate=true;
  assert.equal(draw().length,list.length);
});

test("renders use the current target's clipping context after compile and isolate exceptions within one pass",()=>{
  const {renderer,list,draw,clip}=fixture();
  renderer._beginPreCompile=()=>{};
  renderer._finishPreCompile=()=>{};
  renderer._compilationPromises=[];
  installBatches(renderer,options);
  const compiled=draw()[0];
  assert.equal(compiled.clip,clip);
  renderer._compilationPromises=null;
  const target={}, exception={};
  for (const item of list) item.clippingContext=target;
  const current=draw();
  assert.equal(current.length,1);
  assert.equal(current[0].geometry,compiled.geometry);
  assert.equal(current[0].clip,target);
  list[2].clippingContext=exception;
  const mixed=draw();
  assert.deepEqual(mixed.map(r=>r.range.start),[0,18,0]);
  assert.equal(mixed[0].clip,target);
  assert.equal(mixed[1].clip,target);
  assert.equal(mixed[2].object,list[2].object);
  assert.equal(mixed[2].clip,exception);
  assert.equal(batchStats(renderer)?.plans,1);
});

test("shader user data becomes a per-vertex vector on the draw alone; local positions are declined",()=>{
  const {renderer,list,draw,material}=fixture();
  const user=N.userData("axis","vec3");
  const world=N.modelWorldMatrix.mul(N.vec4(N.attribute("position","vec3"),1)).xyz;
  material.colorNode=world.mul(user as any);
  for(let i=0;i<list.length;i++)list[i].object.userData.axis=new T.Vector3(i,1,0);
  const root=material.colorNode, context=renderer.contextNode;
  installBatches(renderer,options);
  const rows=draw();
  assert.equal(rows.length,1);
  assert.equal(rows[0].mat,material);
  assert.equal(root,material.colorNode);
  assert.equal(renderer.contextNode,context);
  assert.ok(rows[0].context.value.overrideNodes.has(user));
  const vector=rows[0].geometry.attributes.threeRTVector;
  for(let i=0;i<list.length;i++)assert.equal(vector.getX(i*4),i);
  list[3].object.userData.axis.x++;
  assert.ok(draw().some(r=>r.object===list[3].object));
  const unsafe=fixture();
  unsafe.material.colorNode=N.attribute("position","vec3");
  installBatches(unsafe.renderer,options);
  assert.equal(unsafe.draw().length,8);
});

test("live uniform tints stay shared; per-object uniforms and independent local nodes are excluded",()=>{
  const f=fixture();
  const tint=N.uniform(new T.Color(1,.5,.2));
  f.material.colorNode=tint;
  installBatches(f.renderer,options);
  const first=f.draw()[0];
  assert.equal(first.geometry.__threeRTBatch,true);
  tint.value.g=.25;
  assert.equal(f.draw()[0].mat.colorNode,tint);
  assert.equal(first.mat.colorNode.value.g,.25);
  f.material.colorNode=N.attribute("position","vec3");
  assert.equal(f.draw().length,8);
  const other=fixture();
  other.material.colorNode=N.userData("axis","vec3") as any;
  installBatches(other.renderer,options);
  assert.equal(other.draw().length,8);
});

test("deferred r187 pipeline setup restores the override across yields and leaves unrelated items untouched",()=>{
  const {renderer,list,material,draw}=fixture();
  const root=renderer.contextNode;
  renderer._beginPreCompile=function(state:any){this._precompilationState=state;};
  renderer._finishPreCompile=function(){this._precompilationState=null;};
  renderer._compilationPromises=[];
  material.colorNode=N.modelWorldMatrix.mul(N.vec4(N.attribute("position","vec3"),1)).xyz
    .mul(N.userData("axis","vec3") as any);
  for(const row of list)row.object.userData.axis=new T.Vector3(0,0,1);
  installBatches(renderer,options);
  const item=draw()[0];
  const state={item};
  assert.notEqual(item.context,root);
  for(let i=0;i<3;i++) {
    renderer._beginPreCompile(state);
    assert.equal(renderer.contextNode,item.context);
    renderer._finishPreCompile();
    assert.equal(renderer.contextNode,root);
    renderer._beginPreCompile({item:list[0]});
    assert.equal(renderer.contextNode,root);
    renderer._finishPreCompile();
  }
});

test("rejects callbacks, groups, mirrors, morphs, indirect draws, dynamic attributes and material changes",()=>{
  const {renderer,list,draw}=fixture(16);
  list[0].object.onBeforeRender=()=>{};
  list[1].geometry.addGroup(0,6,0);
  list[2].object.matrixWorld.makeScale(-1,1,1);
  list[3].geometry.morphAttributes.position=[list[3].geometry.attributes.position];
  list[4].geometry.indirect={};
  list[5].geometry.attributes.position.setUsage(T.DynamicDrawUsage);
  list[6].geometry.setAttribute("uv",new T.Float32BufferAttribute(new Float32Array(8),2));
  list[7].object.receiveShadow=true;
  list[8].object.material=list[8].material=new T.MeshPhysicalNodeMaterial({transparent:true});
  list[13].geometry.isInstancedBufferGeometry=true;
  list[14].geometry.attributes.position.isStorageBufferAttribute=true;
  list[15].geometry.attributes.normal.isInstancedBufferAttribute=true;
  installBatches(renderer,options);
  const rows=draw();
  const merged=rows.filter(r=>r.geometry.__threeRTBatch);
  assert.equal(merged.length,1);
  assert.equal(merged[0].geometry.index.count,24);
  assert.equal(rows.length,13);
  list[10].object.material=list[10].material=new T.MeshPhysicalNodeMaterial();
  assert.ok(draw().some(r=>r.object===list[10].object));
});

test("a throwing partial draw restores the range and does not resubmit geometry",()=>{
  const {renderer,list,draw}=fixture();
  installBatches(renderer,options);
  const batch=draw()[0].geometry;
  const original=renderer._currentRenderObjectFunction;
  let submissions=0;
  renderer._currentRenderObjectFunction=()=>{
    submissions++;
    throw Error("submission failed");
  };
  assert.throws(()=>draw(list.slice(2)),/submission failed/);
  assert.equal(submissions,1);
  assert.deepEqual(batch.drawRange,{start:0,count:Infinity});
  renderer._currentRenderObjectFunction=original;
  const fresh=draw();
  assert.equal(fresh.length,1);
  assert.equal(fresh[0].geometry,batch);
  assert.equal(fresh[0].range.start,0);
});

test("retires geometry on disposal and falls back without reissuing failed submissions",()=>{
  const f=fixture();
  installBatches(f.renderer,options);
  let retired=0;
  f.draw()[0].geometry.addEventListener("dispose",()=>retired++);
  f.list[0].geometry.dispose();
  assert.equal(f.draw().length,8);
  f.renderer.dispose();
  assert.equal(retired,1);
  const broken=fixture();
  broken.renderer._geometries.getIndex=()=>{throw Error("unsupported");};
  installBatches(broken.renderer,options);
  assert.equal(broken.draw().length,8);
  assert.equal(broken.draw().length,8);
  assert.equal(batchStats(broken.renderer)?.failures,1);
});
