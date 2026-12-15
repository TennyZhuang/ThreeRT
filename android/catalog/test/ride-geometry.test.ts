import {entry,policy} from './tuning.ts';
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import {installRideGeometry,orderTriangles,rideGeometryStats} from "../tuning/arena/ride-geometry.ts";
import {instanceRanges} from "../../../raster/js/programs.ts";

const boot={game:entry('arena'),preset:"rapid"};

// Interleave unrelated strips of an otherwise ordinary 64 x 64 grid.
function shuffled() {
  const src=new Uint32Array(63*63*6);
  for (let i=0;i<63*63;i++) {
    const k=i*149%(63*63);
    const a=k%63+64*Math.floor(k/63);
    src.set([a,a+64,a+1,a+1,a+64,a+65],i*6);
  }
  return src;
}

test("reordering preserves every oriented triangle and declines malformed or already local streams",()=>{
  const src=shuffled(), original=src.slice();
  const result=orderTriangles(src,4096)!;
  assert.ok(result.after<result.before*.9);
  assert.deepEqual(src,original);
  const faces=(a:Uint16Array|Uint32Array)=>Array.from({length:a.length/3},(_,i)=>
    [a[i*3],a[i*3+1],a[i*3+2]].join("/")).sort();
  assert.deepEqual(faces(result.indices),faces(src));
  assert.ok(result.indices instanceof Uint16Array);
  assert.equal(orderTriangles(src.subarray(1),4096),undefined);
  assert.equal(orderTriangles(src,100),undefined);
  assert.equal(orderTriangles(new Uint16Array([1,2,3,3,4,1]),5),undefined);
});

function fixture() {
  const stream=new T.Uint32BufferAttribute(shuffled(),1);
  const retired:any[]=[], primed:any[]=[];
  const storage=new Uint32Array(480);
  const writes:number[][]=[];
  const target={usage:0x2c,size:storage.byteLength,mapState:"unmapped"};
  const backend={
    isWebGPUBackend:true,get:()=>({buffer:target}),
    updateAttribute(a:any) {
      writes.push([0,a.array.length]);
      storage.set(new Uint32Array(a.array.buffer,a.array.byteOffset,a.array.length));
    },
    device:{queue:{writeBuffer(b:any,offset:number,a:Float32Array,start:number,count:number) {
      assert.equal(b,target);
      writes.push([offset,count]);
      storage.set(new Uint32Array(a.buffer,a.byteOffset+start*4,count),offset/4);
    }}},
  };
  const manager={getIndex:(_ro:any)=>stream,
    updateAttribute:(a:any)=>primed.push(a),attributes:{delete:(a:any)=>retired.push(a)}};
  const renderer={backend,_geometries:manager,init:async()=>42,render:()=>15};
  return {renderer,manager,stream,backend,retired,primed,storage,writes,target};
}

test("rapid frustum selection preserves instance slots, edge coverage and shadow casters",()=>{
  const {renderer,backend}=fixture();
  installRideGeometry(renderer,{...boot,preset:"rapid"});
  const ranges=(backend as any)[instanceRanges];
  const camera=new T.PerspectiveCamera(90,1,.1,100);
  camera.coordinateSystem=T.WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  const geometry=new T.SphereGeometry(1);
  geometry.computeBoundingSphere();
  const material=new T.MeshStandardMaterial();
  material.name="bark";
  const object=new T.InstancedMesh(geometry,material,12);
  for(let i=0;i<12;i++) {
    const m=new T.Matrix4().makeTranslation([2,3,4,8].includes(i)?0:100,0,-10);
    if(i===9)m.makeScale(4,1,1).setPosition(13,0,-10);
    object.setMatrixAt(i,m);
  }
  const original=object.instanceMatrix.array.slice();
  const ro={camera,geometry,material,object,context:{renderTarget:null as any}};
  const draw={instanceCount:12,vertexCount:1440};
  const select=()=>ranges(ro,draw);
  assert.deepEqual(Array.from(select()),[2,3,8,2]);
  assert.equal(rideGeometryStats(renderer)?.skippedIndices,7*1440);
  ro.context.renderTarget={};
  assert.equal(select(),undefined);
  ro.context.renderTarget=null;
  object.matrixWorld.makeTranslation(0,0,30);
  assert.equal(select().length,0);
  object.matrixWorld.identity();
  assert.deepEqual(object.instanceMatrix.array,original);
  assert.equal(object.count,12);
  material.name="unknown";
  assert.equal(select(),undefined);
  material.name="bark";
  object.instanceMatrix.needsUpdate=true;
  assert.equal(select(),undefined);
  const mobile=fixture();
  installRideGeometry(mobile.renderer,{...boot,preset:"mobile"});
  assert.equal((mobile.backend as any)[instanceRanges],undefined);
});

test("ride work runs once after LOD, keeps material and geometry guards and releases its upload",async()=>{
  for (const setup of [{...boot,tune:"stock"},{...boot,preset:"original"},{...boot,game:entry('derby')}]) {
    const {renderer}=fixture();
    const init=renderer.init;
    policy(setup).beforeDisplay?.(renderer,setup);
    assert.equal(renderer.init,init);
  }
  const {renderer,manager,stream,primed,retired}=fixture();
  installRideGeometry(renderer,boot);
  installRideGeometry(renderer,boot);
  assert.deepEqual(await Promise.all([renderer.init(),renderer.init()]),[42,42]);
  const geometry=new T.BufferGeometry();
  geometry.setAttribute("position",new T.Float32BufferAttribute(new Float32Array(4096*3),3));
  geometry.setAttribute("skinWeight",new T.Float32BufferAttribute(new Float32Array(4096*4),4));
  geometry.setAttribute("skinIndex",new T.Uint16BufferAttribute(new Uint16Array(4096*4),4));
  geometry.setIndex(new T.Uint32BufferAttribute(shuffled(),1));
  const material=new T.MeshStandardMaterial();
  const object=new T.SkinnedMesh(geometry,material);
  const ro={geometry,object,material};
  const first=manager.getIndex(ro);
  assert.notEqual(first,stream);
  assert.equal(manager.getIndex(ro),first);
  assert.deepEqual(primed,[first]);
  for (const change of [{transparent:true},{stencilWrite:true},{depthTest:false},{wireframe:true}]) {
    assert.equal(manager.getIndex({...ro,material:{...material,...change}}),stream);
  }
  geometry.setDrawRange(0,120);
  assert.equal(manager.getIndex(ro),stream);
  geometry.setDrawRange(0,Infinity);
  assert.equal(manager.getIndex({...ro,group:{}}),stream);
  assert.equal(manager.getIndex({...ro,object:new T.Mesh()}),stream);
  assert.equal(rideGeometryStats(renderer)?.reordered,1);
  stream.needsUpdate=true;
  assert.equal(manager.getIndex(ro),stream);
  geometry.dispose();
  assert.deepEqual(retired,[first]);
});

test("dynamic uploads are bit-exact without version changes and reset on explicit ranges or GPU writes",async()=>{
  const {renderer,backend,storage,writes,target}=fixture();
  installRideGeometry(renderer,{...boot,preset:"mobile"});
  await renderer.init();
  const a=new T.BufferAttribute(new Float32Array(new ArrayBuffer(2048),16,480),3).setUsage(T.DynamicDrawUsage);
  const words=new Uint32Array(a.array.buffer,16,480);
  function draw() {
    backend.updateAttribute(a);
    assert.deepEqual(storage,words);
  }
  draw(); draw();
  words[90]=0x80000000; // -0 instead of +0
  words[93]=0x7fc00012; // specific NaN payload
  draw(); draw();
  assert.deepEqual(writes,[[0,480],[360,4]]);
  assert.equal(rideGeometryStats(renderer)?.skipped,2);
  a.addUpdateRange(0,3);
  draw();
  a.clearUpdateRanges();
  draw();
  target.usage|=0x80;
  storage.fill(1);
  draw();
  assert.deepEqual(writes.slice(-3),[[0,480],[0,480],[0,480]]);
});
