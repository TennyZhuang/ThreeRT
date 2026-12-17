import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three/webgpu';
import { installLOD, lodStats } from '../../runtime/lod.ts';
import { installProfileBridge } from '../../runtime/profile.ts';

function fixture() {
  const retired: any[] = [];
  const wireframe = new T.Uint16BufferAttribute([0,1,1,2,2,0], 1);
  const manager = {
    attributes:{delete: (index: any) => retired.push(index)},
    getIndex: (ro: any) => ro.material.wireframe ? wireframe : ro.geometry.index,
  };
  const renderer = {
    _geometries: manager,
    init: async () => 42,
  };
  return {renderer, manager, retired, wireframe};
}

async function setup(preset = 'lod') {
  const f = fixture();
  const { renderer } = f;
  installLOD(renderer, {preset});
  const init = renderer.init;
  installLOD(renderer, {preset});
  assert.equal(init, renderer.init);
  assert.deepEqual(await Promise.all([renderer.init(),renderer.init()]), [42,42]);
  assert.equal(lodStats(renderer)?.ready, true);
  return f;
}

function renderObject(geometry: T.BufferGeometry, object: T.Mesh = new T.Mesh(geometry)) {
  return {object, geometry, material:object.material, group:null};
}

test('the stock and equal-quality paths never install a simplification hook', () => {
  const {renderer, manager} = fixture();
  const {getIndex} = manager;
  const {init} = renderer;
  for (const preset of [undefined,'stock','quality']) {
    installLOD(renderer, {preset});
    assert.equal(manager.getIndex, getIndex);
    assert.equal(renderer.init, init);
    assert.equal(lodStats(renderer), undefined);
  }
});

test("declarative threert.json geometryLod reduces indexed meshes while preserving boundary seams",async()=>{
  const geometry=new T.PlaneGeometry(1,1,14,14);
  geometry.deleteAttribute("uv");
  const material=new T.MeshPhysicalNodeMaterial();
  const o=new T.Mesh(geometry,material);
  const original=geometry.index!;
  const ro=renderObject(geometry,o);
  assert.ok(original.count>=600 && original.count<1440);

  const host:any={
    __boot:{
      adaptive:true,
      quality:"performance",
      preset:"rapid",
      deviceProfile:{tier:"low",tileBandwidthConstrained:true},
      game:{
        quality:{
          gpu:[
            {label:"ultra"},
            {label:"low",geometryLod:{ratio:0.15,tolerance:0.008,minIndices:600}},
          ],
        },
      },
    },
  };
  installProfileBridge(host,()=>{});
  const {renderer,manager}=fixture();
  installLOD(renderer,host.__boot);
  await renderer.init();
  const stream=manager.getIndex(ro);
  assert.ok(stream.count<original.count);
  assert.equal(geometry.index,original);
  const vertices=new Set(stream.array);
  for(let y=0;y<=14;y++)for(let x=0;x<=14;x++){
    if(x===0||x===14||y===0||y===14)assert.ok(vertices.has(y*15+x));
  }
  geometry.attributes.normal.needsUpdate=true;
  assert.equal(manager.getIndex(ro),original);
});

test('shared instanced geometry keeps its material, bounds, transforms, attributes and full source index', async () => {
  const {renderer,manager,retired,wireframe} = await setup();
  const g = new T.SphereGeometry(2,80,50);
  g.scale(1,2,3);
  g.computeBoundingSphere();
  const original = g.index!;
  const bounds = g.boundingSphere!.clone();
  const attrs = Object.values(g.attributes);
  const buffers = attrs.map(a => a.array.slice());
  const source = original.array.slice();
  const material = new T.MeshStandardMaterial();
  const instanced = new T.InstancedMesh(g,material,36);
  const transforms = instanced.instanceMatrix.array.slice();
  const ro = renderObject(g, instanced);
  const index = manager.getIndex(ro);
  assert.ok(index.count < original.count * .7);
  assert.equal(index.count % 3, 0);
  assert.ok(index.array.every((i: number) => i < g.attributes.position.count));
  assert.equal(manager.getIndex(renderObject(g)), index);
  assert.equal(manager.getIndex({...ro,material:{wireframe:true}}), wireframe);
  assert.equal(manager.getIndex({...ro,material:{isShaderMaterial:true}}), original);
  assert.equal(manager.getIndex({...ro,group:{start:0,count:30}}), original);
  g.setDrawRange(0, 600);
  assert.equal(manager.getIndex(ro), original);
  assert.equal(g.index, original);
  assert.deepEqual(g.index!.array, source);
  assert.deepEqual(attrs.map(a => a.array), buffers);
  assert.ok(g.boundingSphere!.equals(bounds));
  assert.equal(instanced.material, material);
  assert.equal(instanced.count, 36);
  assert.deepEqual(instanced.instanceMatrix.array, transforms);
  assert.equal(lodStats(renderer)?.checked,1);
  assert.equal(lodStats(renderer)?.reduced,1);
  g.dispose();
  assert.deepEqual(retired,[index]);
});

test('normalized interleaved coordinates reduce without touching staged data; streamed changes revert', async () => {
  const {renderer,manager} = await setup();
  const g = new T.SphereGeometry(1,80,52);
  const points = g.attributes.position;
  const packed = new Int16Array(points.count * 4);
  for (let i=0; i<points.count; i++) {
    for (let axis=0; axis<3; axis++) packed[4*i+axis] = Math.round(points.getComponent(i,axis)*32767);
  }
  const buffer = new T.InterleavedBuffer(packed,4);
  g.setAttribute('position',new T.InterleavedBufferAttribute(buffer,3,0,true));
  const copy = packed.slice();
  const ro = renderObject(g);
  assert.ok(manager.getIndex(ro).count < g.index!.count * .8);
  assert.deepEqual(packed,copy);
  buffer.needsUpdate = true;
  assert.equal(manager.getIndex(ro),g.index);
  assert.equal(manager.getIndex(ro),g.index);
  assert.equal(lodStats(renderer)?.invalidated,1);
  assert.equal(lodStats(renderer)?.checked,1);
});

test('skinning keeps all original bone IDs and weights and shares the reduced stream', async () => {
  const {manager} = await setup();
  const g = new T.TorusGeometry(.85,.10,60,130);
  const p = g.attributes.position;
  const ids = new T.Uint16BufferAttribute(new Uint16Array(p.count*4),4);
  const weights = new T.Float32BufferAttribute(new Float32Array(p.count*4),4);
  for (let i=0; i<p.count; i++) {
    const y = .5 + p.getY(i)*.5;
    ids.setXYZW(i,1,5,0,0);
    weights.setXYZW(i,y,1-y,0,0);
  }
  g.setAttribute('skinWeight',weights);
  g.setAttribute('skinIndex',ids);
  const before = [weights.array.slice(),ids.array.slice()];
  const mesh = new T.SkinnedMesh(g);
  const index = manager.getIndex(renderObject(g,mesh));
  assert.ok(index.count < g.index!.count*.7);
  assert.equal(index, manager.getIndex(renderObject(g,new T.SkinnedMesh(g))));
  assert.deepEqual([g.attributes.skinWeight.array,g.attributes.skinIndex.array],before);
});

test('a non-indexed static surface gains a GPU-only index; unsafe geometry stays untouched', async () => {
  const {renderer,manager} = await setup();
  const g = new T.PlaneGeometry(1,1,80,80).toNonIndexed();
  const reduced = manager.getIndex(renderObject(g));
  assert.ok(reduced.count < g.attributes.position.count*.7);
  assert.equal(g.index,null);
  for (const edit of [
    (mesh: T.BufferGeometry) => mesh.addGroup(0,300,0),
    (mesh: T.BufferGeometry) => (mesh.attributes.position as T.BufferAttribute).setUsage(T.DynamicDrawUsage),
    (mesh: T.BufferGeometry) => mesh.morphAttributes.position = [mesh.attributes.position],
    (mesh: T.BufferGeometry) => mesh.setAttribute('custom',mesh.attributes.position),
    (mesh: T.BufferGeometry) => mesh.index!.setX(0,65535),
    (mesh: T.BufferGeometry) => mesh.attributes.position.setX(0,NaN),
  ]) {
    const m = new T.SphereGeometry(1,60,50);
    edit(m);
    assert.equal(manager.getIndex(renderObject(m)), m.index);
  }
  assert.equal(lodStats(renderer)?.errors,0);
});

test('incompatible backends preserve their own initialization and surface a diagnostic', async () => {
  const renderer = {init:async () => 'done'};
  installLOD(renderer,{preset:'lod'});
  assert.equal(await renderer.init(),'done');
  assert.equal(lodStats(renderer)?.ready,false);
  assert.equal(lodStats(renderer)?.errors,1);
});

test('mobile reduces repeated geometry further and rapid uses the same mobile index stream', async () => {
  const g = new T.SphereGeometry(2,96,64);
  const ro = renderObject(g,new T.InstancedMesh(g,new T.MeshStandardMaterial(),10));
  const standard = await setup('lod');
  const rapid = await setup('rapid');
  const mobile = await setup('mobile');
  const a = standard.manager.getIndex(ro);
  const b = rapid.manager.getIndex(ro);
  const c = mobile.manager.getIndex(ro);
  assert.deepEqual(c.array,b.array);
  assert.ok(c.count < a.count*.65);
  assert.equal(lodStats(rapid.renderer)?.tier,'mobile');
  const stats = lodStats(mobile.renderer)!;
  assert.equal(stats.tier,'mobile');
  assert.ok(stats.maxError <= .015);
});

test('a first skin bind-pose correction permits one mobile rebuild, then streamed edits revert', async () => {
  const {renderer,manager,retired} = await setup('mobile');
  const g = new T.TorusGeometry(.85,.10,60,130);
  const p = g.attributes.position;
  const ids = new T.Uint16BufferAttribute(new Uint16Array(p.count*4),4);
  const weights = new T.Float32BufferAttribute(new Float32Array(p.count*4),4);
  for (let i=0; i<p.count; i++) weights.setX(i,1);
  g.setAttribute('skinWeight',weights);
  g.setAttribute('skinIndex',ids);
  const ro = renderObject(g,new T.SkinnedMesh(g));
  const first = manager.getIndex(ro);
  assert.notEqual(first,g.index);
  p.needsUpdate = true;
  const second = manager.getIndex(ro);
  assert.notEqual(first,second);
  assert.notEqual(second,g.index);
  assert.equal(lodStats(renderer)?.rebuilt,1);
  assert.ok(lodStats(renderer)!.maxError <= .003);
  p.needsUpdate = true;
  assert.equal(manager.getIndex(ro),g.index);
  assert.equal(lodStats(renderer)?.invalidated,1);
  assert.equal(lodStats(renderer)?.checked,2);
  g.dispose();
  assert.deepEqual(retired,[first,second]);
});

test('declaring custom channels preserves their data and never opts moving vertices into a stale index',async()=>{
  const {renderer,manager}=fixture();
  const boot:any={adaptive:true,quality:'auto',preset:'high',deviceProfile:{tier:'high'},
    game:{quality:{gpu:[{geometryLod:{ratio:.32,tolerance:.007,preserveAttributes:['flex']}}]}}};
  installProfileBridge({__boot:boot},()=>{});
  installLOD(renderer,boot);
  await renderer.init();
  for(const key of ['position','flex','uv']){
    const g=new T.PlaneGeometry(2,2,64,64);
    const data=new Int16Array(g.attributes.position.count);
    for(let i=0;i<data.length;i++)data[i]=i%65<32?0:32767;
    g.setAttribute('flex',new T.BufferAttribute(data,1,true));
    const original=data.slice(),index=g.index,ro=renderObject(g);
    const reduced=manager.getIndex(ro);
    assert.ok(reduced.count<index!.count);
    assert.equal(g.index,index);
    assert.deepEqual(data,original);
    g.attributes[key].needsUpdate=true;
    assert.equal(manager.getIndex(ro),index);
  }
  assert.equal(lodStats(renderer)?.invalidated,3);
});

test('mobile keeps atlas boundaries even when repeated geometry requests aggressive reduction',async()=>{
  const {renderer,manager}=await setup('mobile');
  const tile=new T.PlaneGeometry(1,1,32,32);
  const count=tile.attributes.position.count;
  const g=new T.BufferGeometry();
  for(const name of ['position','normal','uv']){
    const a=tile.attributes[name];
    const data=new Float32Array(2*a.array.length);
    data.set(a.array);data.set(a.array,a.array.length);
    const copy=new T.BufferAttribute(data,a.itemSize);
    for(let i=0;i<count;i++){
      if(name==='position')copy.setX(count+i,a.getX(i)+1);
      if(name==='uv'){
        copy.setX(i,a.getX(i)*.2);
        copy.setX(count+i,.8+a.getX(i)*.2);
      }
    }
    g.setAttribute(name,copy);
  }
  g.setIndex([...tile.index!.array,...Array.from(tile.index!.array,i=>i+count)]);
  const ro=renderObject(g,new T.InstancedMesh(g,new T.MeshStandardMaterial(),12));
  const reduced=manager.getIndex(ro);
  assert.ok(reduced.count<g.index!.count);
  for(let i=0;i<reduced.count;i+=3){
    const left=reduced.getX(i)<count;
    assert.equal(reduced.getX(i+1)<count,left);
    assert.equal(reduced.getX(i+2)<count,left);
  }
  assert.ok(lodStats(renderer)!.maxError<=.005);
});

test('a level without geometryLod restores the original stream, including high tier switching both ways',async()=>{
  const host:any={__boot:{adaptive:true,quality:'auto',preset:'high',deviceProfile:{tier:'high'},
    game:{quality:{gpu:[{label:'full'},
      {geometryLod:{ratio:.45,tolerance:.01,minIndices:90}},
      {geometryLod:{ratio:.18,tolerance:.01,minIndices:90}}]}}}};
  const bridge=installProfileBridge(host,()=>{});
  const {renderer,manager,retired}=fixture();
  const g=new T.PlaneGeometry(2,2,42,42);
  const ro=renderObject(g);
  installLOD(renderer,host.__boot);
  await renderer.init();
  assert.equal(manager.getIndex(ro),g.index);
  bridge.onBudgetEvent({gpuLevel:1});
  const medium=manager.getIndex(ro);
  assert.ok(medium.count<g.index!.count);
  bridge.onBudgetEvent({gpuLevel:2});
  const low=manager.getIndex(ro);
  assert.ok(low.count<medium.count);
  bridge.onBudgetEvent({gpuLevel:0});
  assert.equal(manager.getIndex(ro),g.index);
  bridge.onBudgetEvent({gpuLevel:1});
  assert.equal(manager.getIndex(ro),medium);
  assert.equal(lodStats(renderer)?.checked,2);
  g.dispose();
  assert.deepEqual(retired,[medium,low]);
});

test('a ready draw-index provider shares LOD validation and disposal without renderer.init', async()=>{
  const {manager,retired}=fixture();
  const renderer={};
  const g=new T.PlaneGeometry(2,2,64,64);
  const ro=renderObject(g);
  const original=g.index!;
  await installLOD(renderer,{preset:'mobile'},manager);
  const index=manager.getIndex(ro);
  assert.ok(index.count<original.count);
  assert.equal(g.index,original);
  assert.equal(Object.hasOwn(renderer,'init'),false);
  assert.equal(manager.getIndex({...ro,group:{start:0,count:18}}),original);
  g.attributes.position.needsUpdate=true;
  assert.equal(manager.getIndex(ro),original);
  g.dispose();
  assert.deepEqual(retired,[index]);
  assert.equal(lodStats(renderer)?.invalidated,1);
});
