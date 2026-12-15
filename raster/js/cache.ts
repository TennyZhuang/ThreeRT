// A pipeline can have no users for a few frames during a quality change,
// a visibility transition or a round reset. Keep a small renderer-local
// working set of compiled programs. Retain neither scene objects nor mutable
// TSL node graphs. Three still computes and checks every original cache key.
const installed=new WeakSet<object>();
type Counts={pipelines:number;stages:number;evicted:number;hits:number};
const counters=new WeakMap<object,Counts>();

export function pipelineStats(renderer:object){const s=counters.get(renderer);return s&&{...s};}

export function retainPipelines(renderer:any){
  const manager=renderer._pipelines;
  if(!manager||installed.has(manager)||!(manager.caches instanceof Map)||
     !(manager.programs?.vertex instanceof Map)||!(manager.programs?.fragment instanceof Map)||
     !manager._releaseProgram||!manager._releasePipeline)return;
  installed.add(manager);
  const pipeline=manager._releasePipeline,shader=manager._releaseProgram;
  const dispose=manager.dispose;
  const stats={pipelines:0,stages:0,evicted:0,hits:0};
  counters.set(renderer,stats);
  const pipes=new Set<any>();
  const stages=new Set<any>();
  let units=0;
  // A revived entry remains in Three's cache and is released again on the
  // next transition to zero. Never destroy a revived or recycled entry.
  function pop(warm:Set<any>,x:any){
    warm.delete(x);
    const pipe=warm===pipes;
    if(!pipe)units-=x.code.length;
    const stillOwned=pipe?manager.caches.get(x.cacheKey)===x:manager.programs[x.stage].get(x.code)===x;
    if(x.usedTimes===0&&stillOwned){
      stats.evicted++;
      // A pipeline key includes both stage IDs. A retired stage is never
      // looked up again, so don't pin its source via an unreachable pipeline.
      if(!pipe)for(const p of pipes)
        if(p.vertexProgram===x||p.fragmentProgram===x)pop(pipes,p);
      (pipe?pipeline:shader).call(manager,x);
    }else if(x.usedTimes>0)stats.hits++;
  }
  manager._releasePipeline=function(p:any){
    if(p.isComputePipeline||p.usedTimes!==0||!p.vertexProgram||!p.fragmentProgram||
       p.vertexProgram.code?.length>256*1024||p.fragmentProgram.code?.length>256*1024||
       this.caches.get(p.cacheKey)!==p||!this.backend.get(p).pipeline)return pipeline.call(this,p);
    if(pipes.delete(p))stats.hits++;
    pipes.add(p);
    stats.pipelines++;
    if(pipes.size>24)pop(pipes,pipes.values().next().value);
  };
  manager._releaseProgram=function(p:any){
    if((p.stage!=='vertex'&&p.stage!=='fragment')||p.usedTimes!==0||
       this.programs[p.stage].get(p.code)!==p||typeof p.code!=='string'||p.code.length>256*1024)
      return shader.call(this,p);
    if(stages.delete(p))stats.hits++;
    else units+=p.code.length;
    stages.add(p);
    stats.stages++;
    while(stages.size>48||units>1024*1024)pop(stages,stages.values().next().value);
  };
  manager.dispose=function(){
    for(const p of pipes)pop(pipes,p);
    for(const p of stages)pop(stages,p);
    return dispose.call(this);
  };
}

export function installPipelineCache(renderer:any){
  if(renderer._pipelines)return retainPipelines(renderer);
  const draw=renderer._renderObjects;
  let ready=false;
  renderer._renderObjects=function attach(...args:any[]){
    if(!ready&&this._pipelines){
      retainPipelines(this);
      ready=true;
      if(this._renderObjects===attach)this._renderObjects=draw;
    }
    return draw.apply(this,args);
  };
}
