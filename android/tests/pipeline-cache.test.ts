import assert from 'node:assert/strict';
import {test} from 'node:test';
import {installPipelineCache,pipelineStats} from '../../raster/js/cache.ts';

// r187's real private pipeline manager, with tiny mock GPU handles. Exercise
// its reference counters and stage IDs, including revived shared stages.
const path='three/src/renderers/common/Pipelines.js';
const Pipelines=(await import(path)).default;
function fixture(){
  const states=new WeakMap(),live=new Set(),released=new Set();
  function allocate(x:any){live.add(x);}
  function destroy(x:any){
    assert.equal(x.usedTimes,0);
    assert.ok(live.delete(x),'program was released more than once');
    released.add(x);
  }
  const backend={
    get:(x:any)=>states.get(x)??{},
    getRenderCacheKey:(ro:any)=>ro.variant,needsRenderUpdate:()=>true,
    createProgram:allocate,destroyProgram:destroy,
    createRenderPipeline(ro:any,promises:any){
      allocate(ro.pipeline);
      if(promises===null)states.set(ro.pipeline,{pipeline:{}});
    },
    destroyPipeline:destroy
  };
  const manager=new Pipelines(backend,null,{createProgram(){},destroyProgram(){}});
  const renderer={_pipelines:manager};
  installPipelineCache(renderer);
  installPipelineCache(renderer);
  function bind(variant:string,v='vertex',f='fragment',async=false){
    const ro={variant,getNodeBuilderState(){return {vertexShader:v,fragmentShader:f};}};
    const pipeline=manager.getForRender(ro,async?[]:null);
    return {ro,pipeline,drop:()=>manager.delete(ro)};
  }
  return {renderer,manager,bind,live,released};
}

test('reappearing materials reuse only matching live stages and GPU pipeline variants',()=>{
  const {bind,manager,renderer,live,released}=fixture();
  const first=bind('default');
  first.drop();
  const recovered=bind('default');
  const msaa=bind('msaa');
  const other=bind('default','vertex','changed');
  assert.equal(first.pipeline,recovered.pipeline);
  assert.notEqual(msaa.pipeline,first.pipeline);
  assert.notEqual(other.pipeline,first.pipeline);
  assert.equal(msaa.pipeline.vertexProgram,other.pipeline.vertexProgram);
  assert.equal(first.pipeline.vertexProgram.usedTimes,3);
  assert.equal(released.size,0);
  msaa.drop();other.drop();recovered.drop();
  assert.ok(pipelineStats(renderer)!.hits>=1);
  manager.dispose();
  manager.dispose();
  assert.equal(live.size,0);
});

test('eviction respects revived entries even when hundreds of shaders churn',()=>{
  const {bind,manager,live,released}=fixture();
  const original=bind('depth');
  original.drop();
  const revived=bind('depth');
  for(let i=0;i<100;i++)bind('depth','v'+i,'f'+i).drop();
  assert.equal(manager.caches.size,25);
  assert.equal(manager.programs.vertex.size,25);
  assert.ok(!released.has(revived.pipeline));
  assert.ok(!released.has(revived.pipeline.vertexProgram));
  assert.ok(!released.has(revived.pipeline.fragmentProgram));
  revived.drop();
  manager.dispose();
  assert.equal(live.size,0);
});

test('retiring long shaders frees unreachable pipelines and unready handles are never retained',()=>{
  const {bind,manager,live,released}=fixture();
  const ready=bind('one','v','f');
  ready.drop();
  for(let i=0;i<9;i++)bind('many','v'+i+' '.repeat(150000),'f').drop();
  assert.ok(released.has(ready.pipeline));
  assert.ok(manager.caches.size<=6);
  const huge=bind('x','v'.repeat(262145),'f');
  huge.drop();
  assert.ok(released.has(huge.pipeline));
  assert.ok(released.has(huge.pipeline.vertexProgram));
  const pending=bind('one','vs','fs',true);
  pending.drop();
  assert.ok(released.has(pending.pipeline));
  manager.dispose();
  assert.equal(live.size,0);
});
