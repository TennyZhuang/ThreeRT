import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three";
import StandardDrawingPipeline from "three/src/renderers/common/StandardDrawingPipeline.js";
// @ts-expect-error r187's internal RenderList does not ship a declaration.
import RenderList from "three/src/renderers/common/RenderList.js";
import {installProjection,projectionStats} from "../../../raster/js/project.ts";

// Node has no JSC binding. Exercise the packet contract with Three's own
// math, plus run these same fixtures against native when embedded in JSC.
const host=globalThis as any;
const raster=host.__native?.raster??{createProjection() {
  const slots=new Map<number,Float64Array>();
  return (io:Float64Array)=>{
    const [count,changed,mode,capacity]=io;
    const frustum=new T.Frustum();
    for (let i=0;i<6;i++) {
      const k=8+4*i;
      frustum.planes[i].setComponents(io[k],io[k+1],io[k+2],io[k+3]);
    }
    for (let i=0;i<changed;i++) {
      const k=32+3*capacity+28*i;
      slots.set(io[k],io.slice(k,k+28));
    }
    const items=[];
    for (let index=0;index<count;index++) {
      const slot=io[32+index],row=slots.get(slot)!;
      const m=new T.Matrix4().fromArray(row,12);
      if ((row[2]&2) && !frustum.intersectsSphere(
          new T.Sphere(new T.Vector3().fromArray(row,8),row[11]).applyMatrix4(m))) continue;
      const v=new T.Vector4(row[5],row[6],row[7],1).applyMatrix4(m);
      const z=v.dot(new T.Vector4().fromArray(io,4));
      const trans=row[2]&1, depth=(trans^(mode>>1))?-z:z;
      items.push({slot,index,z,depth,trans,id:row[1],group:row[3],order:row[4]});
    }
    if (mode&1) items.sort((a,b)=>a.trans-b.trans||a.group-b.group||a.order-b.order||a.depth-b.depth||a.id-b.id);
    for (let i=0;i<items.length;i++) io.set([items[i].index,items[i].z,items[i].slot],32+3*i);
    return items.length;
  };
}};
function fixture(scene:T.Scene,camera:T.Camera,project=true,tune="",api=raster) {
  const pipeline:any=new StandardDrawingPipeline();
  const renderer:any={drawingPipeline:pipeline,backend:{},sortObjects:true};
  pipeline.renderer=renderer;
  const list=new RenderList({enabled:true,getNode:()=>({setLights(){}})},scene,camera);
  const context={frustumArray:null};
  const clip={id:0,getGroupContext:(g:any)=>({id:g.id,getGroupContext:clip.getGroupContext})};
  if (project) {
    const old=host.__native;
    host.__native={raster:api};
    try {installProjection(renderer,{tune});installProjection(renderer,{tune});}
    finally {host.__native=old;}
  }
  function frame() {
    pipeline.begin(camera,context);
    pipeline.beginRenderList(list);
    pipeline.project(scene,camera,0,list,clip);
    pipeline.finishRenderList(list);
    if (!renderer._compilationPromises && renderer.sortObjects) list.sort(renderer._opaqueSort,renderer._transparentSort);
  }
  function snapshot() {
    frame();
    const pack=(items:any[])=>items.map(i=>[i.id,i.geometry.id,i.material.id,i.groupOrder,i.renderOrder,i.group?.start,i.z,i.clippingContext?.id]);
    return [pack(list.opaque),pack(list.transparent),pack(list.transparentDoublePass),
      list.lightsArray.map((l:any)=>l.id),list.occlusionQueryCount];
  }
  return {pipeline,renderer,list,frame,snapshot,stats:()=>projectionStats(renderer)!};
}
function pair() {
  const scene=new T.Scene();
  const camera=new T.PerspectiveCamera(60,16/9,.1,100);
  camera.coordinateSystem=T.WebGPUCoordinateSystem;
  camera.position.z=10;
  const stock=fixture(scene,camera,false);
  const rt=fixture(scene,camera);
  function compare() {
    scene.updateMatrixWorld();
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const expected=stock.snapshot();
    assert.deepEqual(rt.snapshot(),expected);
  }
  return {scene,camera,stock,rt,compare};
}

test("native projection retains only dirty bounds and matches r187 on scene, camera and material changes",()=>{
  const {scene,camera,rt,compare}=pair();
  const geo=new T.BoxGeometry(.4,.4,.6);
  const mat=new T.MeshStandardMaterial();
  const second=new T.MeshPhysicalMaterial({transmission:.5,side:T.DoubleSide});
  const clipping=new T.Group() as any;
  clipping.isClippingGroup=clipping.enabled=true;
  clipping.renderOrder=-2;
  const nested=new T.Group();
  nested.layers.set(3);
  const light=new T.PointLight();
  nested.add(light,new T.Mesh(geo,[second,mat,mat,second,mat,second]));
  clipping.add(nested);
  scene.add(clipping);
  const meshes:T.Mesh[]=[];
  for (let i=0;i<260;i++) {
    const mesh=new T.Mesh(geo,i%11?mat:second);
    mesh.position.set(i%40-20,i%5,(i%17)/7);
    mesh.rotation.set(i/70,0,i/3);
    mesh.scale.set(i%7?-1:2,.8,1.5);
    mesh.renderOrder=i%3;
    meshes.push(mesh);
    scene.add(mesh);
  }
  compare();
  assert.equal(rt.stats().updated,266);
  assert.ok(rt.stats().culled>0);
  assert.equal(rt.stats().custom,0);
  assert.equal(rt.stats().sorted,1);
  camera.position.x+=.6;
  compare();
  assert.equal(rt.stats().updated,266);
  meshes[0].position.x=2;
  meshes[9].visible=false;
  meshes[10].layers.set(5);
  meshes[11].frustumCulled=false;
  meshes[15].renderOrder=-4;
  compare();
  assert.equal(rt.stats().updated,269);
  mat.transparent=true;
  second.visible=false;
  geo.boundingSphere!.radius*=3;
  clipping.enabled=false;
  camera.layers.enable(5);
  Object.defineProperty(camera,"reversedDepth",{value:true,configurable:true});
  compare();
  assert.equal(rt.stats().errors,0);
  assert.equal(rt.stats().passthrough,0);
});

test("sprite centers, independent skin and instance cull spheres, lines and points preserve depth",()=>{
  const {scene,rt,compare}=pair();
  const geo=new T.BoxGeometry();
  geo.computeBoundingSphere();
  const mat=new T.MeshBasicMaterial();
  const skin=new T.SkinnedMesh(geo,mat);
  skin.boundingSphere=new T.Sphere(new T.Vector3(2,0,7),1);
  const instance=new T.InstancedMesh(geo,mat,1);
  instance.setMatrixAt(0,new T.Matrix4().makeTranslation(110,0,-7));
  const sprite=new T.Sprite();
  sprite.center.set(.8,1.6);
  sprite.scale.set(2,3,1);
  sprite.position.set(13,0,0);
  const node=new T.MeshBasicMaterial();
  (node as any).backdropNode={isNode:true};
  scene.add(skin,instance,sprite,new T.Line(geo),new T.Points(geo),new T.Mesh(geo,node));
  compare();
  assert.equal(rt.stats().custom,0);
  assert.ok(rt.stats().culled>0);
  skin.boundingSphere.center.x=100;
  instance.setMatrixAt(0,new T.Matrix4().makeTranslation(0,0,-7));
  instance.computeBoundingSphere();
  sprite.center.set(.5,.5);
  compare();
  assert.equal(rt.stats().updated,9);
});

test("pooled opaque entries revalidate every identity, preserve custom list hooks and survive clear",()=>{
  const {scene,rt,compare}=pair();
  const g=new T.BoxGeometry(),m=new T.MeshBasicMaterial();
  const children=Array.from({length:100},()=>new T.Mesh(g,m));
  scene.add(...children);
  compare();
  compare();
  assert.equal(rt.stats().reused,100);
  children[2].geometry=new T.BoxGeometry(2,.5,.5);
  children[5].material=m.clone();
  scene.children.reverse();
  compare();
  assert.equal(rt.stats().reused,198);
  children[7].material=m.clone();
  children[7].material.transparent=true;
  children[7].visible=false;
  compare();
  children[7].visible=true;
  compare();
  const prior=rt.stats().reused;
  rt.list.clear();
  compare();
  assert.equal(rt.stats().reused,prior);
  let userPushes=0;
  const push=rt.list.push;
  rt.list.push=function(...args:any[]) {userPushes++;return push.apply(this,args);};
  compare();
  assert.equal(userPushes,100);
  assert.equal(rt.stats().reused,prior);
});

test("custom culling, compile and user sorting preserve callback order",()=>{
  const {scene,rt,stock,compare}=pair();
  const callbacks:number[]=[];
  const lod=new T.LOD();
  lod.update=()=>{callbacks.push(-1);};
  scene.add(lod);
  class Custom extends T.Mesh {
    intersectsFrustum(_:T.Frustum) { callbacks.push(this.id); return this.id%2===0; }
  }
  for (let i=0;i<8;i++) {
    const item=new Custom(new T.BoxGeometry(),new T.MeshBasicMaterial());
    item.position.z=i;
    scene.add(item);
  }
  const expected=scene.children.map((o,i)=>i?o.id:-1);
  compare();
  assert.deepEqual(callbacks,[...expected,...expected]);
  assert.equal(rt.stats().custom,8);
  for (const {renderer} of [rt,stock]) renderer._compilationPromises=[];
  compare();
  for (const {renderer} of [rt,stock]) {
    renderer._compilationPromises=null;
    renderer._opaqueSort=(a:any,b:any)=>b.id-a.id;
  }
  compare();
  for (const {renderer} of [rt,stock]) renderer._opaqueSort=null;
  (scene.children[1] as any).occlusionTest=true;
  compare();
  assert.equal(rt.stats().sorted,1);
  for (const {renderer} of [rt,stock]) renderer.sortObjects=false;
  compare();
  assert.equal(rt.stats().passthrough,1);
});

test("stock and bridge bypass native; packet errors finish without replaying callbacks",()=>{
  const scene=new T.Scene(),camera=new T.PerspectiveCamera();
  for (const tune of ["stock","bridge"]) assert.equal(fixture(scene,camera,true,tune).stats(),undefined);
  const rt=fixture(scene,camera,true,"",{createProjection:()=>()=>-1});
  const stock=fixture(scene,camera,false);
  let updates=0;
  const lod=new T.LOD();
  lod.update=()=>{updates++;};
  const mesh=new T.Mesh(new T.BoxGeometry(),new T.MeshBasicMaterial());
  mesh.position.z=-5;
  scene.add(lod,new T.DirectionalLight(),mesh);
  scene.updateMatrixWorld();
  assert.deepEqual(rt.snapshot(),stock.snapshot());
  assert.equal(updates,2);
  assert.equal(rt.stats().errors,1);
  assert.deepEqual(rt.snapshot(),stock.snapshot());
  assert.equal(updates,4);
  assert.equal(rt.stats().passthrough,1);
});

test("per-instance culling can replace geometry and material; array cameras use stock multiview",()=>{
  const {scene,camera,stock,rt}=pair();
  const g=new T.BoxGeometry(),m=new T.MeshBasicMaterial();
  const first=new T.Mesh(g,m),replacement=new T.BoxGeometry(.5,.5,.5),second=m.clone();
  second.transparent=true;
  const mesh=new T.Mesh(g,m);
  let calls=0;
  mesh.intersectsFrustum=()=>{
    calls++;
    mesh.geometry=replacement;
    mesh.material=second;
    return true;
  };
  scene.add(first,mesh);
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  const expected=stock.snapshot();
  mesh.geometry=g;
  mesh.material=m;
  assert.deepEqual(rt.snapshot(),expected);
  assert.equal(calls,2);
  const multi=new T.ArrayCamera([camera]);
  const baseline=fixture(scene,multi,false),native=fixture(scene,multi);
  assert.deepEqual(native.snapshot(),baseline.snapshot());
  assert.equal(native.stats().passthrough,1);
  assert.equal(calls,4);
});
