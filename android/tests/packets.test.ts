import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { installPrograms,instanceRanges,vertexRanges } from "../../raster/js/programs.ts";

test("visible submeshes reuse the live material and preserve holes in the index buffer",()=>{
  const fallback:number[][]=[];
  const backend:any = {isWebGPUBackend:true,get:(v:any)=>v,
    _draw:(...args:any[])=>fallback.push([args[6].firstVertex,args[6].vertexCount])};
  installPrograms({backend});
  const spans={data:new Uint32Array([0,3,12,9,0,0]),used:4};
  const object={[vertexRanges]:spans};
  const index={buffer:{_id:151},array:new Uint16Array(60)};
  const ro = {object,context:{},material:{},getIndex:()=>index,getIndirect:()=>null};
  const packets:number[][]=[],draws:number[][]=[];
  const pass={_raster:(words:Uint32Array)=>packets.push(Array.from(words.slice(1,6)))};
  const info={update:(_:unknown,count:number,n:number)=>draws.push([count,n])};
  const params={firstVertex:6,vertexCount:30,instanceCount:1};
  const draw=(p:any=pass)=>backend._draw(ro,info,null,{_id:28},[],[],params,p,{pipeline:null});
  assert.equal(backend[vertexRanges],true);
  draw();
  assert.deepEqual(packets,[[3,1,6,0,151],[9,1,18,0,151]]);
  assert.deepEqual(draws,[[3,1],[9,1]]);
  draw({});
  assert.deepEqual(fallback,[[6,3],[18,9]]);
  assert.deepEqual(params,{firstVertex:6,vertexCount:30,instanceCount:1});
  for(const [used,first,count] of [[5,4,2],[4,1,1],[4,4,0],[4,28,3],[8,3,2]]){
    spans.used=used;spans.data[2]=first;spans.data[3]=count;
    assert.throws(()=>draw(),/vertex ranges/);
  }
  assert.equal(packets.length,2);
});

test("adjacent native TSL packets reuse views and copy only live slots", () => {
  const backend:any = {isWebGPUBackend:true, get:(item:any)=>item,
    _draw:() => { throw new Error("unexpected fallback"); }};
  installPrograms({backend});
  const views:Uint32Array[] = [], packets:number[][] = [];
  const pass = {_raster(words:Uint32Array, length:number) {
    assert.equal(words.length, length);
    views.push(words);
    packets.push(Array.from(words)); // the encoder consumes each view synchronously
  }};
  const sets = {pipeline:1,attributes:{},bindingGroups:[1],index:1};
  const object = {}, updates: unknown[][] = [];
  const attribute = (id:number) => ({buffer:{_id:id}});
  const group = (id:number) => ({group:{_id:id}});
  function draw(id:number, groups:unknown[], attributes:unknown[], index?:unknown) {
    const ro = {object,context:{},material:{},getIndex:()=>index,getIndirect:()=>null};
    backend._draw(ro,{update:(...args:unknown[])=>updates.push(args)},null,{_id:id},
      groups,attributes,{vertexCount:30,instanceCount:2,firstVertex:4},pass,sets);
  }
  draw(1,[group(6)],[attribute(7)],{...attribute(9),array:new Uint32Array()});
  draw(0xffea0001,[],[]);
  draw(2,[],[attribute(8),attribute(11)],{...attribute(12),array:new Uint16Array()});
  draw(3,Array(8).fill(group(13)),Array(16).fill(attribute(14)));
  assert.equal(views[0],views[2]);
  for (const view of views) assert.equal(view.buffer,views[0].buffer);
  assert.deepEqual(packets,[
    [1,30,2,4,0,9,1,1,1,6,7],
    [0xffea0001,30,2,4,0,0,0,0,0],
    [2,30,2,4,0,12,0,0,2,8,11],
    [3,30,2,4,0,0,0,8,16,...Array(8).fill(13),...Array(16).fill(14)]
  ]);
  assert.deepEqual(sets,{pipeline:null,attributes:{},bindingGroups:[],index:null});
  assert.deepEqual(updates,Array(4).fill([object,30,2]));
});

test("instance ranges retain offsets and report actual draws, with validation before emission",()=>{
  const backend:any = {isWebGPUBackend:true,_draw:()=>"fallback"};
  installPrograms({backend});
  const ro = {object:{},context:{},material:{},getIndex:()=>null,getIndirect:()=>null};
  const params = {vertexCount:720,instanceCount:12,firstVertex:6};
  const packets:number[][]=[], draws:number[][]=[];
  const pass={_raster:(words:Uint32Array)=>packets.push(Array.from(words.slice(1,5)))};
  const info={update:(_:unknown,count:number,n:number)=>draws.push([count,n])};
  const draw=(slot=-1)=>backend._draw(ro,info,null,{_id:123},[],[],params,pass,{pipeline:null},slot);
  for (const data of [[1],[3,0],[3,5,6,1],[1,4,9,4],[0xffffffff,2]]) {
    backend[instanceRanges]=()=>new Uint32Array(data);
    assert.throws(()=>draw(),/instance ranges/);
  }
  backend[instanceRanges]=()=>new Uint32Array();
  draw();
  assert.deepEqual(packets,[]);
  assert.deepEqual(draws,[]);
  backend[instanceRanges]=()=>new Uint32Array([2,5,9,3]);
  assert.equal(draw(0),"fallback");
  draw();
  assert.deepEqual(packets,[[720,5,6,2],[720,3,6,9]]);
  assert.deepEqual(draws,[[720,5],[720,3]]);
  assert.equal(params.instanceCount,12);
});

test("a nested submit retains live IDs and reclaims abandoned recordings exactly once", () => {
  const source = buildSync({
    entryPoints:[fileURLToPath(new URL("../../webgpu/js/webgpu.ts",import.meta.url))],
    format:"iife",globalName:"web",bundle:true,write:false,
  }).outputFiles[0].text;
  // Drive finalizers explicitly. A real GC cycle is allowed to defer them forever.
  const finalizers = new Map<object,()=>void>();
  class Registry {
    callback:(held:unknown)=>void;
    constructor(cb:(held:unknown)=>void) { this.callback=cb; }
    register(target:object, held:unknown, key=target) { finalizers.set(key,()=>this.callback(held)); }
    unregister(key:object) { return finalizers.delete(key); }
  }
  function collect(key:object) {
    const drop = finalizers.get(key);
    assert.ok(drop);
    finalizers.delete(key);
    drop();
  }
  const released:number[] = [], submitted:number[] = [];
  let id = 501;
  const gpu = {
    raster:1, finish:()=>id++, takeErrors:()=>null,
    release:(ids:number[])=>released.push(...ids),
    submit:(ids:number[])=>submitted.push(...ids),
  };
  const web = runInNewContext(source+"\nweb.installWebGPU(); web",{
    __native:{gpu}, FinalizationRegistry:Registry, Uint32Array,
  });
  const queue = new web.GPUQueue();
  const encoder = new web.GPUCommandEncoder();
  const pass = encoder.beginRenderPass({});
  const live = new web.GPURenderPipeline(0xfe002351), unused = new web.GPURenderPipeline(413);
  const words = new Uint32Array([live._id,3,1,0,0,0,0,0,0]);
  pass._raster(words,words.length);
  words.fill(0);
  collect(live); collect(unused);
  queue.submit([]);
  assert.deepEqual(released,[413]);
  pass.end();
  const first = encoder.finish();
  const second = new web.GPUCommandEncoder().finish();
  const token = second._token;
  function *commands() { yield second; }
  queue.submit(commands());
  assert.ok(!finalizers.has(token));
  assert.deepEqual(released,[413]);
  assert.throws(()=>queue.submit([live]),/GPUCommandBuffer/);
  queue.submit([first]);
  assert.deepEqual(submitted,[502,501]);
  assert.deepEqual(released,[413,live._id]);
  const abandoned = new web.GPUCommandEncoder().finish();
  collect(abandoned._token);
  collect(new web.GPUCommandEncoder()._token);
  queue.submit([]);
  queue.submit([]);
  assert.deepEqual(released,[413,live._id,503]);
  assert.equal(finalizers.size,0);
});

test("switching back from a reduced stream uploads a previously unseen source index once",()=>{
  const backend:any={isWebGPUBackend:true,get:(a:any)=>a,_draw:()=>{}};
  const full:any={array:new Uint32Array(48),isBufferAttribute:true};
  const reduced={array:new Uint16Array(12),buffer:{_id:51},isBufferAttribute:true};
  let current:any=reduced,uploads=0;
  const ids:number[][]=[];
  const pass={_raster:(w:Uint32Array)=>ids.push(Array.from(w.slice(5,7)))};
  const renderer={backend,_geometries:{attributes:{update(index:any,type:number){
    assert.equal(index,full);
    assert.equal(type,2);
    uploads++;
    index.buffer={_id:52};
  }}}};
  installPrograms(renderer);
  const ro={object:{},context:{},material:{},getIndex:()=>current,getIndirect:()=>null};
  const draw=()=>backend._draw(ro,{update(){}},null,{_id:21},[],[],
    {vertexCount:current.array.length,instanceCount:1,firstVertex:0},pass,{pipeline:null});
  for(current of [reduced,full,reduced,full])draw();
  assert.deepEqual(ids,[[51,0],[52,1],[51,0],[52,1]]);
  assert.equal(uploads,1);
  current={array:new Uint16Array(3)};
  assert.throws(draw,/lost an index/);
  assert.equal(ids.length,4);
});
